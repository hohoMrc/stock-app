"""
選股三型態（B）：回補個股三大法人歷史（外資、投信淨買超股數）到 backtest_data.db 的 inst_hist。

- 官方來源：上市 證交所 T86、上櫃 櫃買中心 insti/dailyTrade（沿用 stock_data 既有解析，口徑與法人卡一致）
- 範圍：2018-01-02 ～ 2026-06-30（上市 T86 現行格式自 2017-12 起、上櫃自 2018 年初起；
  2026-07-01 之後主 DB institutional_trades 已有每日資料）
- 交易日曆用 index_daily（證交所加權指數日 K），沒有就先同步
- 低頻：每次請求間隔 4 秒；平日盤中與 daily_update 時段（15:00–17:30）暫停，避免跟每日法人抓取搶官方額度
- checkpoint：inst_backfill 記錄每個交易日×市場是否抓過（含官方回空），中斷重跑會接續；
  連續失敗（被擋）就休息 30 分鐘
"""
import os
import sys
import time
from datetime import date, datetime
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from dotenv import load_dotenv
load_dotenv(os.path.join(os.path.dirname(__file__), "../.env"))

from app.backtest_db import bt_conn, init_bt_db
from app.db import get_index_daily
from app.services.index_history import sync_taiex_history
from app.services.stock_data import fetch_twse_institutional, fetch_tpex_institutional

START, END = "2018-01-02", "2026-06-30"
TZ = ZoneInfo("Asia/Taipei")
GAP = 4


def _busy(now: datetime) -> bool:
    hm = (now.hour, now.minute)
    return now.weekday() < 5 and ((8, 30) <= hm < (14, 0) or (15, 0) <= hm < (17, 30))


def main():
    init_bt_db()
    days = [r["date"] for r in get_index_daily(START) if r["date"] <= END]
    if len(days) < 2000:
        print("[法人回補] 先同步加權指數日 K 當交易日曆", flush=True)
        sync_taiex_history("2016-01")
        days = [r["date"] for r in get_index_daily(START) if r["date"] <= END]
    with bt_conn() as conn:
        done = {(r["date"], r["market"]) for r in conn.execute("SELECT date, market FROM inst_backfill")}
    todo = [(d, m) for d in days for m in ("TW", "TWO") if (d, m) not in done]
    print(f"[法人回補] 交易日 {len(days)} 天，待抓 {len(todo)} 次（已完成 {len(done)}）", flush=True)

    saved = fails = streak = 0
    for i, (d, mkt) in enumerate(todo, 1):
        while _busy(datetime.now(TZ)):
            time.sleep(600)
        fetcher = fetch_twse_institutional if mkt == "TW" else fetch_tpex_institutional
        try:
            recs = fetcher(date.fromisoformat(d), retries=2)
        except Exception as e:   # 舊日期格式不符等解析錯誤：記為抓過（n=-1），不要每輪重試
            print(f"[法人回補] {d} {mkt} 解析失敗: {e}", flush=True)
            recs = "parse_error"
        if recs is None:
            fails += 1
            streak += 1
            if streak >= 5:
                print("[法人回補] 連續失敗 5 次，可能被官方暫擋，休息 30 分鐘", flush=True)
                time.sleep(1800)
                streak = 0
            time.sleep(GAP)
            continue
        streak = 0
        rows = [] if recs == "parse_error" else recs
        with bt_conn() as conn:
            conn.executemany(
                "INSERT OR REPLACE INTO inst_hist(ticker, date, foreign_net, trust_net) VALUES (?,?,?,?)",
                [(r["ticker"], r["date"], r["foreign_net"], r["trust_net"]) for r in rows],
            )
            conn.execute("INSERT OR REPLACE INTO inst_backfill VALUES (?,?,?)",
                         (d, mkt, -1 if recs == "parse_error" else len(rows)))
        saved += len(rows)
        if i % 100 == 0 or i == len(todo):
            print(f"[法人回補] {i}/{len(todo)} 到 {d} {mkt}，累計 {saved} 筆，失敗 {fails} 次", flush=True)
        time.sleep(GAP)
    print(f"JOB_RESULT rows={saved} failed={fails}", flush=True)


if __name__ == "__main__":
    main()
