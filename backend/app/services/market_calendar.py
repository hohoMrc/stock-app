"""B1：台股開休市日。

資料來源（證交所官方，免 key）：
- OpenAPI  https://openapi.twse.com.tw/v1/holidaySchedule/holidaySchedule
  實測 2026-12 只回「下一年度」（116 年）的表，當年度已不在裡面。
- 證交所網站年度查詢 https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?date=YYYY0101&response=json
  補當年度與下一年度。
兩者合併存進 market_holidays（scripts/holiday_update.py 每日排程抓）。抓取失敗沿用 DB 舊資料；
DB 沒有該年度資料時 is_trading_day 回 None（不知道），不會退化成「平日都開市」。
"""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import requests

from app import db

TZ = ZoneInfo("Asia/Taipei")
OPENAPI_URL = "https://openapi.twse.com.tw/v1/holidaySchedule/holidaySchedule"
RWD_URL = "https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?date={year}0101&response=json"


def _is_closed(name: str) -> bool:
    # 表裡也列「國曆新年開始交易日」「農曆春節前最後交易日」這類開市日註記，名稱含「交易日」的是開市
    return "交易日" not in (name or "")


def fetch_holidays(today: date | None = None) -> int:
    """抓官方開休市表存 DB，回傳存入筆數；兩個來源都失敗才丟例外（給排程判定失敗、發告警）。"""
    today = today or datetime.now(TZ).date()
    fetched_at = datetime.now(TZ).strftime("%Y-%m-%d %H:%M:%S")
    rows: dict[str, tuple] = {}
    errors = []

    try:
        data = requests.get(OPENAPI_URL, timeout=15).json()
        for r in data:
            raw = str(r.get("Date") or "")          # 民國年 "1161231"
            if len(raw) != 7:
                continue
            d = f"{int(raw[:3]) + 1911}-{raw[3:5]}-{raw[5:]}"
            name = r.get("Name", "")
            rows[d] = (d, name, r.get("Description", ""), int(_is_closed(name)), fetched_at)
    except Exception as e:
        errors.append(f"openapi: {e}")

    for year in (today.year, today.year + 1):
        try:
            data = requests.get(RWD_URL.format(year=year), timeout=15).json()
            if data.get("stat") != "ok":
                continue   # 下一年度還沒公告時會回非 ok，不算錯
            for d, name, desc, *_ in data.get("data", []):
                rows[d] = (d, name, desc, int(_is_closed(name)), fetched_at)
        except Exception as e:
            errors.append(f"rwd {year}: {e}")

    if not rows:
        raise RuntimeError("開休市日兩個來源都抓不到：" + "；".join(errors))
    db.save_market_holidays(list(rows.values()))
    if errors:
        print("[market_calendar] 部分來源失敗：" + "；".join(errors))
    return len(rows)


_year_cache: dict[int, tuple[float, set | None]] = {}


def _closed_dates(year: int) -> set | None:
    """該年度休市日集合；DB 沒有該年度資料回 None。快取 10 分鐘。"""
    import time
    hit = _year_cache.get(year)
    if hit and time.monotonic() - hit[0] < 600:
        return hit[1]
    rows = db.get_market_holidays(year)
    result = {r["date"] for r in rows if r["is_closed"]} if rows else None
    _year_cache[year] = (time.monotonic(), result)
    return result


def is_trading_day(d: date) -> bool | None:
    if d.weekday() >= 5:
        return False
    closed = _closed_dates(d.year)
    if closed is None:
        return None
    return d.isoformat() not in closed


def last_trading_day(d: date) -> date | None:
    """d 當天（含）往前最近的交易日；遇到不知道的年度回 None。"""
    for i in range(0, 30):
        cand = d - timedelta(days=i)
        v = is_trading_day(cand)
        if v is None:
            return None
        if v:
            return cand
    return None


def expected_close_day(ready_minutes: int, now: datetime | None = None) -> date | None:
    """盤後資料「應該已有」的最新交易日：今天是交易日且已過 ready_minutes（台北時間、當日分鐘數）就是今天，
    否則是前一個交易日。休市表沒有該年度時回 None（呼叫端不要據此判斷落後）。"""
    now = now or datetime.now(TZ)
    ref = now.date() if now.hour * 60 + now.minute >= ready_minutes else now.date() - timedelta(days=1)
    return last_trading_day(ref)


def trading_day_info(now: datetime | None = None) -> dict:
    today = (now or datetime.now(TZ)).date()
    ltd = last_trading_day(today)
    return {
        "is_trading_day": is_trading_day(today),
        "last_trading_day": ltd.isoformat() if ltd else None,
    }


# B3：財報申報截止日（證券交易法第 36 條，一般上市櫃公司），規則產生、不需抓取。
# 金融保險業、海外第一上市等另有規定，這裡只列一般公司。
_REPORT_DEADLINES = [
    ("03-31", "年度財報申報截止"),
    ("05-15", "第一季財報申報截止"),
    ("08-14", "第二季財報申報截止"),
    ("11-14", "第三季財報申報截止"),
]


def report_deadlines(year: int) -> list[tuple[str, str]]:
    """回傳 [(日期, 名稱)]。截止日遇休市／假日順延到下一個交易日
    （法規是順延到次一營業日；營業日用交易日近似，休市表沒有該年度時只跳過週末）。"""
    out = []
    for md, title in _REPORT_DEADLINES:
        d = date.fromisoformat(f"{year}-{md}")
        for _ in range(15):
            v = is_trading_day(d)
            if v or (v is None and d.weekday() < 5):
                break
            d += timedelta(days=1)
        out.append((d.isoformat(), title))
    return out
