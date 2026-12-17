"""
選股三型態歷史回測（Y7），結果寫入主 DB pattern_backtest，成績單與選股頁徽章讀它。

方法（成績單「方法說明」同步顯示）：
- 資料：backtest_data.db candles_adj（Fugle 還原權息日 K，2016 年起）；--source raw 用主 DB 原始日 K 跑「初步」版本
- 訊號日收盤後產生，次一交易日開盤價進場
- 成本：手續費 0.1425%×2、證交稅 0.3%（賣）、滑價 0.1%×2
- 出場：固定持有 5／10／20 日（第 N 個交易日收盤出場，進場日算第 1 日）；
  另一組套用 Y5 規則：盤中觸及參考停損／停利即出場（跳空則以開盤價），同一天兩者都碰到視為先停損，最多持有 60 日
- 超額報酬：同一持有期間加權指數報酬（開盤→收盤，不含成本）
- 大盤濾網：訊號日指數收盤 < MA60 → 「濾網觸發」組；其餘 → 「濾網放行」組
- 判定：20 日固定持有、全部訊號的平均超額報酬，門檻沿用成績單（≥2% 有效、≥0.5% 普通、其餘無效），樣本 < 100 筆為樣本不足
- 限制：股票池只含目前仍掛牌的股票（倖存者偏誤）；全額交割／處置股無歷史資料未排除；
  營收以「M 月營收 M+1 月 11 日起可用」近似公告日；法人歷史 2018 年起
用法：
  python3 scripts/pattern_backtest.py              # 還原日 K（正式）
  python3 scripts/pattern_backtest.py --source raw # 主 DB 原始日 K（回補完成前的初步版本）
"""
import os
import sys
import time
from array import array
from collections import defaultdict
from datetime import datetime

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from dotenv import load_dotenv
load_dotenv(os.path.join(os.path.dirname(__file__), "../.env"))

from app.db import _conn, get_index_daily, save_pattern_backtest
from app.backtest_db import bt_conn, init_bt_db
from app.services import pattern_screener as ps

FEE, TAX, SLIP = 0.001425, 0.003, 0.001
HOLDS = (5, 10, 20)
RULE_MAX_HOLD = 60
MIN_SAMPLES = 100
MAX_POSITIONS = 10      # 組合：同時最多 10 檔、每檔 10% 淨值，未滿倉現金閒置不計息


def net_return(entry: float, exit_: float) -> float:
    buy = entry * (1 + SLIP) * (1 + FEE)
    sell = exit_ * (1 - SLIP) * (1 - FEE - TAX)
    return (sell / buy - 1) * 100


def _verdict(n: int, excess: float | None) -> str | None:
    if n < MIN_SAMPLES:
        return "樣本不足"
    if excess is None:
        return None
    return "有效" if excess >= 2 else "普通" if excess >= 0.5 else "無效"


def load_bars(source: str, ticker: str) -> list[dict]:
    if source == "raw":
        with _conn() as conn:
            rows = conn.execute("SELECT date, open, high, low, close, volume FROM candles WHERE ticker=? ORDER BY date",
                                (ticker,)).fetchall()
        return [{**dict(r), "close_raw": r["close"], "volume_raw": r["volume"]} for r in rows]
    with bt_conn() as conn:
        rows = conn.execute("SELECT date, open, high, low, close, volume, close_raw, volume_raw FROM candles_adj"
                            " WHERE ticker=? ORDER BY date", (ticker,)).fetchall()
    return [dict(r) for r in rows]


def load_inst(ticker: str) -> dict[str, tuple]:
    out = {}
    with bt_conn() as conn:
        for r in conn.execute("SELECT date, foreign_net, trust_net FROM inst_hist WHERE ticker=?", (ticker,)):
            out[r["date"]] = (r["foreign_net"], r["trust_net"])
    with _conn() as conn:
        for r in conn.execute("SELECT date, foreign_net, trust_net FROM institutional_trades WHERE ticker=?", (ticker,)):
            out[r["date"]] = (r["foreign_net"], r["trust_net"])
    return out


def load_revenue() -> dict[str, dict[str, float]]:
    out = defaultdict(dict)
    with _conn() as conn:
        for r in conn.execute("SELECT ticker, ym, yoy_pct FROM monthly_revenue WHERE yoy_pct IS NOT NULL"):
            out[r["ticker"]][r["ym"]] = r["yoy_pct"]
    return out


def simulate(bars, i, idx, stop, target) -> dict:
    """訊號日 i → 各出場方式的淨報酬與超額報酬。"""
    out = {"_x": {}}     # _x：各出場版本的 (出場那根的 index, 出場價)，給組合回測用
    e = i + 1
    entry = bars[e]["open"]
    io = idx.get(bars[e]["date"])
    if not entry or not io:
        return out
    out["entry_open"] = entry
    for n in HOLDS:
        j = i + n
        if j < len(bars):
            ic = idx.get(bars[j]["date"])
            r = net_return(entry, bars[j]["close"])
            out[f"hold{n}"] = (r, r - (ic[1] / io[0] - 1) * 100 if ic else None)
            out["_x"][f"hold{n}"] = (j, bars[j]["close"])
    # Y5 規則：停損／停利（停損停利價以訊號日收盤為基準、還原價空間）
    for k in range(e, min(e + RULE_MAX_HOLD, len(bars))):
        b = bars[k]
        px = None
        if k > e and b["open"] <= stop:
            px = b["open"]
        elif b["low"] <= stop:
            px = min(stop, b["open"]) if k == e else stop
        elif k > e and b["open"] >= target:
            px = b["open"]
        elif b["high"] >= target:
            px = target
        if px is None and k == e + RULE_MAX_HOLD - 1:
            px = b["close"]
        if px is not None:
            ic = idx.get(b["date"])
            r = net_return(entry, px)
            out["rule"] = (r, r - (ic[1] / io[0] - 1) * 100 if ic else None, k - e + 1)
            out["_x"]["rule"] = (k, px)
            break
    return out


def run(source: str):
    init_bt_db()
    index = get_index_daily("2015-01-01")
    idx = {r["date"]: (r["open"], r["close"]) for r in index}
    idx_dates = [r["date"] for r in index]
    idx_closes = [r["close"] for r in index]
    idx_pos = {d: k for k, d in enumerate(idx_dates)}
    revenue = load_revenue()
    with bt_conn() as conn:
        listing = {r["ticker"]: r["listed_date"] for r in conn.execute("SELECT ticker, listed_date FROM listing")}
        tickers = [r["ticker"] for r in conn.execute("SELECT DISTINCT ticker FROM candles_adj")] if source == "adj" else []
    if source == "raw":
        with _conn() as conn:
            tickers = [r["ticker"] for r in conn.execute("SELECT DISTINCT ticker FROM candles")]
    tickers = sorted(t for t in tickers if ps.is_common_stock(t))
    print(f"[回測] 來源 {source}，股票 {len(tickers)} 檔", flush=True)

    trades = {p: [] for p in ps.PATTERNS}
    paths = {}
    first_day, last_day = "9999", "0000"
    inst_first = None
    t0 = time.time()
    for n_t, ticker in enumerate(tickers, 1):
        bars = load_bars(source, ticker)
        listed = listing.get(ticker)
        if listed:
            bars = [b for b in bars if b["date"] >= listed]
        bars = [b for b in bars if b["close"] and b["open"]]
        if len(bars) < ps.MIN_BARS + 1:
            continue
        # 組合回測逐日估值用：每檔的日期（指數日曆位置）與還原收盤價，用 array 壓記憶體
        paths[ticker] = (array("i", [idx_pos.get(b["date"], -1) for b in bars]), array("d", closes_of(bars)))
        inst = load_inst(ticker)
        rev = revenue.get(ticker, {})
        closes = [float(b["close"]) for b in bars]
        vols = [float(b["volume"] or 0) for b in bars]
        rc = [float(b["close_raw"] or b["close"]) for b in bars]
        rv = [float(b["volume_raw"] if b["volume_raw"] is not None else b["volume"] or 0) for b in bars]
        for i in range(ps.MIN_BARS - 1, len(bars) - 1):
            ok, uinfo = ps.universe_check(rc[i - 19:i + 1], rv[i - 19:i + 1], i + 1)
            if not ok:
                continue
            t = ps.tech(closes[i - 69:i + 1], vols[i - 69:i + 1])
            if not t:
                continue
            day = bars[i]["date"]
            first_day, last_day = min(first_day, day), max(last_day, day)
            win = bars[max(0, i - ps.SCORE_WINDOW + 1):i + 1]
            hits = []
            ok1, _, v1 = ps.check_y1(t, win)
            if ok1:
                hits.append(("pattern_y1", v1["score"]))
            ok2, _, v2 = ps.check_y2(t, win)
            if ok2:
                hits.append(("pattern_y2", v2["score"]))
            if day in inst:
                if inst_first is None or day < inst_first:
                    inst_first = day
                rows = []
                for k in range(i, max(-1, i - 30), -1):   # 往回最多 30 天；某天缺資料就斷（不跨缺口算連買）
                    r = inst.get(bars[k]["date"])
                    if r is None:
                        break
                    rows.append(r)
                fd, td = ps.inst_streak(list(reversed(rows)))
                ym = ps.revenue_available_ym(day)
                ok3, _, v3 = ps.check_y3(t, win, fd, td, ym, rev.get(ym))
                if ok3:
                    hits.append(("pattern_y3", v3["score"]))
            if not hits:
                continue
            p_ = idx_pos.get(day)
            below = ps.index_below_ma60(idx_closes[max(0, p_ - 59):p_ + 1]) if p_ is not None else None
            rl = ps.risk_levels(t)
            res = simulate(bars, i, idx, rl["stop"], rl["target"])
            for p, score in hits:
                trades[p].append({"date": day, "below": below, "ticker": ticker, "score": score,
                                  "value": uinfo["avg_value"], "e": i + 1, **res})
        if n_t % 200 == 0:
            print(f"[回測] {n_t}/{len(tickers)}，{time.time() - t0:.0f} 秒", flush=True)

    for p, rows in trades.items():
        result = summarize(rows)
        result["portfolio"] = {v: portfolio(rows, v, paths, idx_dates) for v in ("hold5", "hold10", "hold20", "rule")}
        result.update({
            "source": source, "universe": len(tickers),
            "period": [first_day, last_day],
            "inst_period_start": inst_first if p == "pattern_y3" else None,
            "assumptions": ASSUMPTIONS,
        })
        save_pattern_backtest(p, result)
        a = result["groups"]["all"]["hold20"]
        print(f"[回測] {p} 20日：樣本 {a['n']}、勝率 {a['win_rate']}%、平均 {a['avg_ret']}%、超額 {a['avg_excess']}% → {result['verdict']}", flush=True)
    print(f"JOB_RESULT rows={sum(len(v) for v in trades.values())} failed=0", flush=True)


def closes_of(bars):
    return [float(b["close"]) for b in bars]


def portfolio(rows: list[dict], variant: str, paths: dict, idx_dates: list[str]) -> dict:
    """組合層級回測（規格「回測決定」1）：同時最多 10 檔、每檔投入當時淨值 10%（現金不足就投剩下的），
    訊號多於空位時依綜合評分高→低、同分依 20 日均成交值大→小；同一檔已持有就不重複進場。
    次一交易日開盤進場（當天要出場的部位開盤時仍佔位），出場依該版本；每日收盤 mark-to-market，成本同 Y7。"""
    by_entry = defaultdict(list)
    for r in rows:
        x = r.get("_x", {}).get(variant)
        pos_arr, _ = paths[r["ticker"]]
        if x and pos_arr[r["e"]] >= 0:
            by_entry[pos_arr[r["e"]]].append(r)
    if not by_entry:
        return {"trades": 0}
    start, nav, cash = min(by_entry), 1.0, 1.0
    held = {}     # ticker → {units, e, k, exit_px, last}
    peak, mdd, taken, max_held = 1.0, 0.0, 0, 0
    end = max(max(paths[r["ticker"]][0][r["_x"][variant][0]] for r in rs) for rs in by_entry.values())
    curve = []
    for d in range(start, end + 1):
        # 開盤：依評分、成交值排序補空位
        cands = sorted(by_entry.get(d, []), key=lambda r: (-r["score"], -r["value"]))
        for r in cands:
            if len(held) >= MAX_POSITIONS:
                break
            if r["ticker"] in held:
                continue
            entry = r["entry_open"]   # 訊號次一交易日開盤（simulate 存的）
            alloc = min(nav * 0.1, cash)
            if alloc <= 0:
                break
            cash -= alloc
            held[r["ticker"]] = {"units": alloc / (entry * (1 + SLIP) * (1 + FEE)), "k": r["_x"][variant][0],
                                 "exit_px": r["_x"][variant][1], "e": r["e"], "last": entry}
            taken += 1
        max_held = max(max_held, len(held))
        # 收盤：到期／觸發的出場，其餘以收盤價估值
        mark = 0.0
        for t in list(held):
            h = held[t]
            pos_arr, closes = paths[t]
            # 找這檔今天（指數日曆位置 d）對應的 K 棒；暫停交易沒有 K 棒就沿用上次估值
            k = h["e"]
            while k <= h["k"] and pos_arr[k] < d:
                k += 1
            h["e"] = k
            if k <= h["k"] and pos_arr[k] == d:
                if k == h["k"]:
                    cash += h["units"] * h["exit_px"] * (1 - SLIP) * (1 - FEE - TAX)
                    del held[t]
                    continue
                h["last"] = closes[k]
            mark += h["units"] * h["last"]
        nav = cash + mark
        peak = max(peak, nav)
        mdd = max(mdd, (peak - nav) / peak)
        if d % 5 == 0 or d == end:
            curve.append((idx_dates[d], round(nav, 4)))
    years = max((end - start) / 245, 0.01)
    return {
        "trades": taken, "max_positions": MAX_POSITIONS, "max_held": max_held,
        "total_return": round((nav - 1) * 100, 2),
        "cagr": round((nav ** (1 / years) - 1) * 100, 2) if nav > 0 else None,
        "max_drawdown": round(mdd * 100, 2),
        "period": [idx_dates[start], idx_dates[end]],
        "curve": curve[::max(1, len(curve) // 120)],   # 約 120 點，前端要畫再用
    }


ASSUMPTIONS = {
    "entry": "訊號日收盤後產生訊號，次一交易日開盤價進場",
    "cost": "手續費 0.1425%×2（買賣）＋證交稅 0.3%（賣）＋滑價 0.1%×2",
    "exit": "固定持有 5／10／20 個交易日收盤出場；規則版：盤中觸及參考停損（收盤×0.92 與 MA60 取高，MA60 高於收盤時只用 -8%）或參考停利（+20%）即出場，跳空以開盤價、同日都碰到視為先停損，最多持有 60 日",
    "benchmark": "超額報酬＝扣成本後報酬 − 同期加權指數報酬（開盤→收盤）；既有策略的超額是對全市場平均，兩者基準不同",
    "verdict": "20 日固定持有、全部訊號的平均超額：≥2% 有效、≥0.5% 普通、其餘無效；樣本 < 100 筆標樣本不足",
    "bias": "股票池只含目前仍掛牌的股票（已下市股票不在內），有倖存者偏誤，績效可能高估",
    "gaps": "全額交割／處置股沒有歷史資料，回測未排除；營收以「M 月營收 M+1 月 11 日起可用」近似公告日；法人資料 2018 年起",
    "overlap": "同一檔連續多天符合條件時每天都算一筆，樣本彼此相關",
    "portfolio": "組合最大回撤：三型態各自獨立組合，同時最多持有 10 檔、每檔投入當時淨值 10%，未滿倉現金閒置不計息；訊號多於空位依綜合評分高→低、同分依 20 日均成交值大→小；同一檔不重複持有；每日收盤價估值，最大回撤為淨值高點到低點最大跌幅，成本同上",
    "stop_rule": "參考停損一般為「收盤×0.92 與 MA60 取較高者」，但 MA60 高於收盤時只用收盤×0.92，停損價一定低於參考進場價",
}


def _agg(rows, key):
    vals = [r[key] for r in rows if key in r]
    rets = [v[0] for v in vals]
    exc = [v[1] for v in vals if v[1] is not None]
    rnd = lambda x: round(x, 2) if x is not None else None
    out = {
        "n": len(rets),
        "win_rate": rnd(sum(1 for r in rets if r > 0) / len(rets) * 100) if rets else None,
        "avg_ret": rnd(sum(rets) / len(rets)) if rets else None,
        "avg_excess": rnd(sum(exc) / len(exc)) if exc else None,
    }
    if key == "rule" and vals:
        out["avg_days"] = rnd(sum(v[2] for v in vals) / len(vals))
    return out


def summarize(rows: list[dict]) -> dict:
    groups = {
        "all": rows,
        "filter_pass": [r for r in rows if r["below"] is False],
        "filter_hit": [r for r in rows if r["below"] is True],
    }
    out = {"groups": {g: {k: _agg(rs, k) for k in ("hold5", "hold10", "hold20", "rule")} for g, rs in groups.items()}}
    a20 = out["groups"]["all"]["hold20"]
    out["verdict"] = _verdict(a20["n"], a20["avg_excess"])
    out["excess_20d"] = a20["avg_excess"]
    out["count"] = a20["n"]
    by_year = defaultdict(list)
    for r in rows:
        by_year[r["date"][:4]].append(r)
    out["by_year"] = [{"year": y, **_agg(rs, "hold20")} for y, rs in sorted(by_year.items())]
    out["computed_at"] = datetime.now().isoformat(timespec="seconds")
    return out


if __name__ == "__main__":
    run("raw" if "--source" in sys.argv and sys.argv[sys.argv.index("--source") + 1] == "raw" else "adj")
