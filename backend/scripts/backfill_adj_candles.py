"""
選股三型態（A）：回補全市場還原權息日 K（2016-01-01 起）到 backtest_data.db 的 candles_adj。

- 來源 Fugle historical candles：還原（adjusted=true）＋原始各抓一次（股價 ≥10 元、成交值門檻要原始值），
  單次區間要「少於一年」→ 每次 360 天，由近往遠抓
- 限速：Fugle 60 次/分鐘且跟網站排程共用額度，這裡壓在約 40 次/分鐘；遇 429 退避 60 秒
- 盤中（平日 08:30–14:00）與 daily_update 時段（15:25–17:30）自動暫停，不跟網站搶額度
- checkpoint：adj_backfill 記每檔抓到哪裡，中斷後重跑會接續；同一檔的所有區段在同一輪連續抓完，
  除權息縮放才一致（中途中斷的那檔下次整檔重抓）
- 只抓目前存在的股票（stock_meta），不含已下市股 → 回測有倖存者偏誤，成績單要揭露
用法：
  python3 scripts/backfill_adj_candles.py            # 全部
  python3 scripts/backfill_adj_candles.py 2330 2454  # 指定代號（測試用）
"""
import os
import sys
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from dotenv import load_dotenv
load_dotenv(os.path.join(os.path.dirname(__file__), "../.env"))

from app.backtest_db import bt_conn, init_bt_db
from app.db import _conn

START = date(2016, 1, 1)
CHUNK_DAYS = 360
MIN_INTERVAL = 60 / 40          # 約 40 次/分鐘
TZ = ZoneInfo("Asia/Taipei")
_last_call = 0.0


def _busy(now: datetime) -> bool:
    hm = (now.hour, now.minute)
    return now.weekday() < 5 and ((8, 30) <= hm < (14, 0) or (15, 25) <= hm < (17, 30))


def _wait_off_hours():
    """平日盤中、daily_update 時段暫停（網站與每日排程優先用 Fugle 額度）。"""
    while _busy(datetime.now(TZ)):
        print(f"[還原日K] {datetime.now(TZ):%H:%M} 網站忙碌時段，暫停 10 分鐘", flush=True)
        time.sleep(600)


def _fetch(ticker: str, frm: date, to: date, adjusted: bool = True) -> list[dict]:
    """抓一段日 K（還原或原始）；429 就退避重試，其他錯誤重試 3 次。"""
    global _last_call
    from app.services.stock_score import _adjusted_bars
    from app.services.stock_data import _call_fugle
    for attempt in range(6):
        wait = MIN_INTERVAL - (time.time() - _last_call)
        if wait > 0:
            time.sleep(wait)
        _last_call = time.time()
        try:
            if adjusted:
                return _adjusted_bars(ticker, frm.isoformat(), to.isoformat())
            # 原始價：不用 _fugle_candles（它吞例外回空，分不出「沒資料」跟「被限速」）
            resp = _call_fugle(lambda c: c.stock.historical.candles(**{
                "symbol": ticker, "from": frm.isoformat(), "to": to.isoformat(), "fields": "close,volume"}))
            raw = resp.get("data", []) if isinstance(resp, dict) else []
            return [{"date": str(c["date"])[:10], "close": c.get("close"), "volume": c.get("volume") or 0}
                    for c in raw if c.get("close")]
        except Exception as e:
            msg = str(e)
            if "429" in msg or "Rate limit" in msg or "rate limit" in msg:
                print(f"[還原日K] {ticker} 觸發限速，退避 60 秒", flush=True)
                time.sleep(60)
            elif attempt >= 2:
                raise
            else:
                time.sleep(5)
    raise RuntimeError(f"{ticker} 連續限速")


def _tickers(only: list[str]) -> list[str]:
    if only:
        return only
    with _conn() as conn:
        rows = conn.execute("SELECT ticker FROM stock_meta ORDER BY ticker").fetchall()
    # 排除 ETF／ETN（00 開頭）：選股三型態只做個股
    return [r["ticker"] for r in rows if not r["ticker"].startswith("00")]


def backfill_one(ticker: str) -> int:
    """整檔由今天往回抓到 2016-01-01（或抓到空＝上市前），寫入 candles_adj。"""
    end = date.today()
    bars_all = []
    while end > START:
        frm = max(START, end - timedelta(days=CHUNK_DAYS - 1))
        bars = _fetch(ticker, frm, end)
        if not bars:
            break
        bars_all.extend(bars)
        end = frm - timedelta(days=1)
    raw = {}
    if bars_all:
        end, oldest = date.today(), date.fromisoformat(min(b["date"] for b in bars_all))
        while end >= oldest:
            frm = max(oldest, end - timedelta(days=CHUNK_DAYS - 1))
            for r in _fetch(ticker, frm, end, adjusted=False):
                raw[r["date"]] = r
            end = frm - timedelta(days=1)
    with bt_conn() as conn:
        conn.execute("DELETE FROM candles_adj WHERE ticker=?", (ticker,))   # 整檔同一次抓取，縮放一致
        conn.executemany(
            "INSERT OR REPLACE INTO candles_adj(ticker,date,open,high,low,close,volume,close_raw,volume_raw)"
            " VALUES (?,?,?,?,?,?,?,?,?)",
            [(ticker, b["date"], b["open"], b["high"], b["low"], b["close"], int(b["volume"] or 0),
              raw.get(b["date"], {}).get("close"), int(raw.get(b["date"], {}).get("volume") or 0) or None)
             for b in bars_all],
        )
        conn.execute(
            "INSERT OR REPLACE INTO adj_backfill(ticker, oldest_fetched, done, fetched_at) VALUES (?,?,1,?)",
            (ticker, min((b["date"] for b in bars_all), default=None), datetime.now(TZ).isoformat(timespec="seconds")),
        )
    return len(bars_all)


def sync_listing_dates():
    """上市（TWSE OpenAPI t187ap03_L）、上櫃（TPEx mopsfin_t187ap03_O）的掛牌日期。
    轉市場的股票只記得最後一次掛牌日（例如上櫃轉上市），之前的上櫃期間會被一起切掉 → 樣本少一點但不會錯。"""
    import requests
    from app.services.stock_data import _TWSE_HEADERS
    rows = []
    for url, code_k, date_k, mkt in (
        ("https://openapi.twse.com.tw/v1/opendata/t187ap03_L", "公司代號", "上市日期", "TW"),
        ("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O", "SecuritiesCompanyCode", "DateOfListing", "TWO"),
    ):
        for r in requests.get(url, headers=_TWSE_HEADERS, timeout=60).json():
            d = str(r.get(date_k) or "").strip()
            if len(d) == 8 and d.isdigit():
                rows.append((str(r[code_k]).strip(), f"{d[:4]}-{d[4:6]}-{d[6:]}", mkt))
    with bt_conn() as conn:
        conn.executemany("INSERT OR REPLACE INTO listing VALUES (?,?,?)", rows)
    print(f"[還原日K] 掛牌日期 {len(rows)} 筆", flush=True)


def main():
    init_bt_db()
    sync_listing_dates()
    from app.services.stock_data import _get_fugle
    _get_fugle()
    only = sys.argv[1:]
    with bt_conn() as conn:
        done = {r["ticker"] for r in conn.execute("SELECT ticker FROM adj_backfill WHERE done=1")}
    todo = [t for t in _tickers(only) if only or t not in done]
    print(f"[還原日K] 待回補 {len(todo)} 檔（已完成 {len(done)} 檔）", flush=True)
    total = fails = 0
    for i, t in enumerate(todo, 1):
        _wait_off_hours()
        try:
            total += backfill_one(t)
        except Exception as e:
            fails += 1
            print(f"[還原日K] {t} 失敗，下次重跑再補: {e}", flush=True)
        if i % 25 == 0 or i == len(todo):
            print(f"[還原日K] {i}/{len(todo)} 最近 {t}，累計 {total} 筆，失敗 {fails} 檔", flush=True)
    print(f"JOB_RESULT rows={total} failed={fails}", flush=True)
    try:
        from app.services.stock_data import shutdown_fugle
        shutdown_fugle()
    except Exception:
        pass


if __name__ == "__main__":
    main()
