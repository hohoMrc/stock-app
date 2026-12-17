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
    out = {}
    e = i + 1
    entry = bars[e]["open"]
    io = idx.get(bars[e]["date"])
    if not entry or not io:
        return out
    for n in HOLDS:
        j = i + n
        if j < len(bars):
            ic = idx.get(bars[j]["date"])
            r = net_return(entry, bars[j]["close"])
            out[f"hold{n}"] = (r, r - (ic[1] / io[0] - 1) * 100 if ic else None)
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
        inst = load_inst(ticker)
        rev = revenue.get(ticker, {})
        closes = [float(b["close"]) for b in bars]
        vols = [float(b["volume"] or 0) for b in bars]
        rc = [float(b["close_raw"] or b["close"]) for b in bars]
        rv = [float(b["volume_raw"] if b["volume_raw"] is not None else b["volume"] or 0) for b in bars]
        for i in range(ps.MIN_BARS - 1, len(bars) - 1):
            ok, _ = ps.universe_check(rc[i - 19:i + 1], rv[i - 19:i + 1], i + 1)
            if not ok:
                continue
            t = ps.tech(closes[i - 69:i + 1], vols[i - 69:i + 1])
            if not t:
                continue
            day = bars[i]["date"]
            first_day, last_day = min(first_day, day), max(last_day, day)
            win = bars[max(0, i - ps.SCORE_WINDOW + 1):i + 1]
            hits = []
            ok1, _, _ = ps.check_y1(t, win)
            if ok1:
                hits.append("pattern_y1")
            ok2, _, _ = ps.check_y2(t, win)
            if ok2:
                hits.append("pattern_y2")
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
                ok3, _, _ = ps.check_y3(t, win, fd, td, ym, rev.get(ym))
                if ok3:
                    hits.append("pattern_y3")
            if not hits:
                continue
            p_ = idx_pos.get(day)
            below = ps.index_below_ma60(idx_closes[max(0, p_ - 59):p_ + 1]) if p_ is not None else None
            rl = ps.risk_levels(t)
            res = simulate(bars, i, idx, rl["stop"], rl["target"])
            for p in hits:
                trades[p].append({"date": day, "below": below, **res})
        if n_t % 200 == 0:
            print(f"[回測] {n_t}/{len(tickers)}，{time.time() - t0:.0f} 秒", flush=True)

    for p, rows in trades.items():
        result = summarize(rows)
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


ASSUMPTIONS = {
    "entry": "訊號日收盤後產生訊號，次一交易日開盤價進場",
    "cost": "手續費 0.1425%×2（買賣）＋證交稅 0.3%（賣）＋滑價 0.1%×2",
    "exit": "固定持有 5／10／20 個交易日收盤出場；規則版：盤中觸及參考停損（收盤×0.92 與 MA60 取高，MA60 高於收盤時只用 -8%）或參考停利（+20%）即出場，跳空以開盤價、同日都碰到視為先停損，最多持有 60 日",
    "benchmark": "超額報酬＝扣成本後報酬 − 同期加權指數報酬（開盤→收盤）；既有策略的超額是對全市場平均，兩者基準不同",
    "verdict": "20 日固定持有、全部訊號的平均超額：≥2% 有效、≥0.5% 普通、其餘無效；樣本 < 100 筆標樣本不足",
    "bias": "股票池只含目前仍掛牌的股票（已下市股票不在內），有倖存者偏誤，績效可能高估",
    "gaps": "全額交割／處置股沒有歷史資料，回測未排除；營收以「M 月營收 M+1 月 11 日起可用」近似公告日；法人資料 2018 年起",
    "overlap": "同一檔連續多天符合條件時每天都算一筆，樣本彼此相關",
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
