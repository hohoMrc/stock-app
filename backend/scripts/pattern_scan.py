"""
選股三型態每日盤後掃描（Y8），結果寫入 pattern_scan_results；API 只讀表，不在盤中即時掃全市場。

流程：
1. 等 daily_update 把今天收盤日 K 寫進 DB（最多等 90 分鐘），掃描基準日＝DB 最新收盤日
2. 同步加權指數日 K（大盤濾網 Y4）
3. 用 DB 原始日 K 先粗篩（Y0 股票池精確；型態條件放寬，容忍除權息造成的原始／還原價差）
4. 候選股向 Fugle 抓還原日 K，用跟回測同一份 pattern_screener 規則精確判斷
5. 入選股再查 Fugle 處置／暫停交易旗標，命中就排除（全額交割無欄位，未排除）
"""
import os
import sys
import time
from collections import defaultdict
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from dotenv import load_dotenv
load_dotenv(os.path.join(os.path.dirname(__file__), "../.env"))

from app.db import _conn, get_latest_candle_date, get_index_daily, save_pattern_scan
from app.services import pattern_screener as ps
from app.services.index_history import sync_taiex_history

TZ = ZoneInfo("Asia/Taipei")
MIN_INTERVAL = 60 / 40


def _wait_for_today_close() -> str:
    today = datetime.now(TZ).date().isoformat()
    for _ in range(18):
        d = get_latest_candle_date()
        if d == today:
            return d
        print(f"[型態掃描] DB 最新收盤日 {d}，等 daily_update 寫入今天資料…", flush=True)
        time.sleep(300)
    return get_latest_candle_date()


def _load_raw(since: str) -> dict[str, list[dict]]:
    out = defaultdict(list)
    with _conn() as conn:
        for r in conn.execute("SELECT ticker, date, open, high, low, close, volume FROM candles WHERE date >= ?"
                              " ORDER BY ticker, date", (since,)):
            if ps.is_common_stock(r["ticker"]):
                out[r["ticker"]].append(dict(r))
    return out


def _prefilter(bars: list[dict], inst_streaks: dict, rev: dict) -> set[str]:
    """原始價粗篩：條件刻意放寬，讓除權息造成的原始／還原價差不會漏掉真正符合的股票。"""
    closes = [float(b["close"]) for b in bars]
    vols = [float(b["volume"] or 0) for b in bars]
    t = ps.tech(closes[-70:], vols[-70:])
    if not t or t["vol_ratio"] is None:
        return set()
    out = set()
    vr = t["vol_ratio"]
    if t["close"] >= t["high59"] * 0.9 and vr >= 1.4 and t["ma20"] > t["ma60"] * 0.95:
        out.add("pattern_y1")
    if vr <= 0.9 and abs(t["close"] / t["ma20"] - 1) <= 0.08:
        out.add("pattern_y2")
    if max(inst_streaks) >= 3 and rev.get("yoy") is not None and rev["yoy"] >= 20 and t["close"] > t["ma20"] * 0.95:
        out.add("pattern_y3")
    return out


def _inst_streaks(scan_date: str, trading_days: list[str]) -> dict[str, tuple[int, int]]:
    days = [d for d in trading_days if d <= scan_date][-20:]
    per = defaultdict(dict)
    with _conn() as conn:
        for r in conn.execute("SELECT ticker, date, foreign_net, trust_net FROM institutional_trades WHERE date >= ?",
                              (days[0],)):
            per[r["ticker"]][r["date"]] = (r["foreign_net"], r["trust_net"])
    out = {}
    for t, m in per.items():
        rows = []
        for d in reversed(days):
            if d not in m:
                break
            rows.append(m[d])
        out[t] = ps.inst_streak(list(reversed(rows)))
    return out


def _latest_revenue() -> dict[str, dict]:
    """每檔最新一個已公告月份的營收年增（DB 只會有已公告的月份）。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT m.ticker, m.ym, m.yoy_pct FROM monthly_revenue m JOIN "
            "(SELECT ticker, MAX(ym) AS ym FROM monthly_revenue GROUP BY ticker) x USING (ticker, ym)").fetchall()
    return {r["ticker"]: {"ym": r["ym"], "yoy": r["yoy_pct"]} for r in rows}


def main():
    from app.services.stock_data import _get_fugle, _fugle_ticker, shutdown_fugle
    from app.services.stock_score import _adjusted_bars
    from app.db import get_first_candle_date
    from app.services.market_calendar import is_trading_day
    if is_trading_day(datetime.now(TZ).date()) is False:
        print("[型態掃描] 今天休市，不掃描", flush=True)
        print("JOB_RESULT rows=0 failed=0", flush=True)
        return
    _get_fugle()
    scan_date = _wait_for_today_close()
    print(f"[型態掃描] 掃描基準日 {scan_date}", flush=True)

    try:
        sync_taiex_history((date.fromisoformat(scan_date) - timedelta(days=62)).strftime("%Y-%m"))
    except Exception as e:
        print(f"[型態掃描] 加權指數同步失敗，沿用 DB 既有資料: {e}", flush=True)
    index = [r for r in get_index_daily((date.fromisoformat(scan_date) - timedelta(days=200)).isoformat())
             if r["date"] <= scan_date]
    idx_closes = [r["close"] for r in index]
    below = ps.index_below_ma60(idx_closes) if index and index[-1]["date"] == scan_date else None
    idx_ma60 = sum(idx_closes[-60:]) / 60 if len(idx_closes) >= 60 else None
    if below is None:
        print("[型態掃描] 加權指數缺基準日資料，大盤濾網本次不標示", flush=True)

    raw = _load_raw((date.fromisoformat(scan_date) - timedelta(days=260)).isoformat())
    trading_days = [b["date"] for b in raw.get("2330", [])]
    streaks = _inst_streaks(scan_date, trading_days)
    revenue = _latest_revenue()
    with _conn() as conn:
        meta = {r["ticker"]: dict(r) for r in conn.execute("SELECT ticker, name, exchange FROM stock_meta")}

    candidates = {}
    for ticker, bars in raw.items():
        if not bars or bars[-1]["date"] != scan_date:
            continue   # 今天沒有交易（暫停交易或資料缺）的不掃
        listed = get_first_candle_date(ticker)
        n_listed = sum(1 for b in bars if not listed or b["date"] >= listed)
        ok, _ = ps.universe_check([float(b["close"]) for b in bars[-20:]],
                                  [float(b["volume"] or 0) for b in bars[-20:]], n_listed)
        if not ok:
            continue
        hit = _prefilter(bars, streaks.get(ticker, (0, 0)), revenue.get(ticker, {}))
        if hit:
            candidates[ticker] = hit
    print(f"[型態掃描] 粗篩候選 {len(candidates)} 檔，逐檔抓還原日 K 精確判斷", flush=True)

    results, fails, last = [], 0, 0.0
    frm = (date.fromisoformat(scan_date) - timedelta(days=240)).isoformat()
    for ticker, hit in candidates.items():
        wait = MIN_INTERVAL - (time.time() - last)
        if wait > 0:
            time.sleep(wait)
        last = time.time()
        try:
            adj = [b for b in _adjusted_bars(ticker, frm, scan_date) if b["date"] <= scan_date]
        except Exception as e:
            fails += 1
            print(f"[型態掃描] {ticker} 還原日 K 失敗: {e}", flush=True)
            continue
        listed = get_first_candle_date(ticker)
        adj = [b for b in adj if not listed or b["date"] >= listed]
        if len(adj) < 70 or adj[-1]["date"] != scan_date:
            continue
        closes = [float(b["close"]) for b in adj]
        vols = [float(b["volume"] or 0) for b in adj]
        t = ps.tech(closes[-70:], vols[-70:])
        win = adj[-ps.SCORE_WINDOW:]
        checks = {
            "pattern_y1": lambda: ps.check_y1(t, win),
            "pattern_y2": lambda: ps.check_y2(t, win),
            "pattern_y3": lambda: ps.check_y3(t, win, *streaks.get(ticker, (0, 0)),
                                              revenue.get(ticker, {}).get("ym"), revenue.get(ticker, {}).get("yoy")),
        }
        raw_bars = raw[ticker]
        close_raw, prev_raw = float(raw_bars[-1]["close"]), float(raw_bars[-2]["close"])
        for p in hit:
            ok, reasons, vals = checks[p]()
            if not ok:
                continue
            rl = ps.risk_levels(t)
            m = meta.get(ticker, {})
            results.append({
                "pattern": p, "ticker": ticker, "name": m.get("name"), "exchange": m.get("exchange"),
                "close": close_raw, "change_pct": round((close_raw / prev_raw - 1) * 100, 2) if prev_raw else None,
                "score": vals.get("score"), "vol_ratio": round(vals["vol_ratio"], 2) if vals.get("vol_ratio") else None,
                "reasons": reasons, **rl, "market_below_ma60": below,
            })

    # C：處置／暫停交易排除（Fugle 目前旗標；全額交割無欄位）
    flagged = set()
    for ticker in {r["ticker"] for r in results}:
        info = _fugle_ticker(ticker)
        if info.get("is_disposition") or info.get("is_halted"):
            flagged.add(ticker)
        time.sleep(MIN_INTERVAL)
    if flagged:
        print(f"[型態掃描] 處置／暫停交易排除：{sorted(flagged)}", flush=True)
    results = [r for r in results if r["ticker"] not in flagged]

    counts = {p: sum(1 for r in results if r["pattern"] == p) for p in ps.PATTERNS}
    save_pattern_scan(scan_date, results, counts, idx_closes[-1] if index else None, idx_ma60)
    print(f"[型態掃描] {scan_date} 結果 {counts}，大盤濾網 {'觸發' if below else '未觸發' if below is False else '未知'}", flush=True)
    print(f"JOB_RESULT rows={len(results)} failed={fails}" + (" steps_failed=adj_fetch" if fails else ""), flush=True)
    shutdown_fugle()
    if candidates and fails > len(candidates) / 2:
        sys.exit(1)   # 大半候選抓不到還原價：結果不可信，記為失敗


if __name__ == "__main__":
    main()
