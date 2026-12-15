"""
B1：抓證交所開休市日存 DB（每日排程）
抓取失敗 exit 1 → job_runner 記 failed 並發 Telegram；DB 舊資料照用。
用法：
  python3 scripts/holiday_update.py
"""
import sys
import os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from dotenv import load_dotenv
load_dotenv(os.path.join(os.path.dirname(__file__), "../.env"))

from app import db
from app.services.market_calendar import fetch_holidays, trading_day_info

if __name__ == "__main__":
    db.init_db()
    n = fetch_holidays()
    print(f"開休市日：存入 {n} 筆；今日 {trading_day_info()}")
    print(f"JOB_RESULT rows={n} failed=0")
