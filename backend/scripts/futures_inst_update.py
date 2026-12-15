"""
A1／B5：期交所三大法人台指期未沖銷淨部位存 DB（每個交易日盤後排程）
- 期交所 OpenAPI 只給最新一天，歷史只能靠每天存；漏抓就要靠 CSV 區間下載補，所以每次抓近 7 天。
- 檢查最近一個「應該已公布」的交易日有沒有進 DB，沒有就 exit 1 → job_runner 記 failed、發 Telegram。
用法：
  python3 scripts/futures_inst_update.py            # 近 7 天
  python3 scripts/futures_inst_update.py --days 45  # 回填
"""
import sys
import os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from dotenv import load_dotenv
load_dotenv(os.path.join(os.path.dirname(__file__), "../.env"))

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from app import db
from app.services.futures_data import sync_institutional_positions
from app.services.market_calendar import is_trading_day, last_trading_day

if __name__ == "__main__":
    days = int(sys.argv[sys.argv.index("--days") + 1]) if "--days" in sys.argv else 7
    db.init_db()
    n = sync_institutional_positions(days)

    now = datetime.now(ZoneInfo("Asia/Taipei"))
    # 期交所約 15:00 公布；15:30 前以「前一個交易日」為應有的最新資料
    ref = now.date() if now.hour * 60 + now.minute >= 15 * 60 + 30 else now.date() - timedelta(days=1)
    expected = last_trading_day(ref)
    have = {r["date"] for r in db.get_futures_inst_positions(400)}
    print(f"法人期貨部位：存入 {n} 天；應有最新 {expected}；DB 共 {len(have)} 天")
    if expected and expected.isoformat() not in have:
        print(f"漏抓：{expected} 尚未存入")
        sys.exit(1)
    print(f"JOB_RESULT rows={n} failed=0")
