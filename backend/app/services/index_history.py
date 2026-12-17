"""選股三型態（E）：加權指數日 K 歷史，來源為證交所官方「發行量加權股價指數歷史資料」（每月一包）。
大盤濾網（指數收盤 < MA60）與新三型態的「對加權指數超額報酬」都用這張表。"""
import time
from datetime import date

import requests

from app.db import get_index_daily, save_index_daily

_URL = "https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST"


def _num(s: str) -> float:
    return float(str(s).replace(",", ""))


def fetch_taiex_month(year: int, month: int) -> list[dict]:
    from app.services.stock_data import _TWSE_HEADERS
    resp = requests.get(_URL, params={"response": "json", "date": f"{year}{month:02d}01"},
                        headers=_TWSE_HEADERS, timeout=30)
    data = resp.json()
    if data.get("stat") != "OK":
        return []
    rows = []
    for r in data.get("data", []):
        y, m, d = r[0].split("/")
        rows.append({"date": f"{int(y) + 1911}-{m}-{d}", "open": _num(r[1]), "high": _num(r[2]),
                     "low": _num(r[3]), "close": _num(r[4])})
    return rows


def sync_taiex_history(start: str = "2016-01") -> int:
    """補齊 start 起到本月的指數日 K。已存的完整月份跳過；最近一個月每次都重抓（當月持續新增）。"""
    have = {r["date"][:7] for r in get_index_daily(start + "-01")}
    today = date.today()
    y, m = map(int, start.split("-"))
    saved = 0
    while (y, m) <= (today.year, today.month):
        ym = f"{y}-{m:02d}"
        recent = (y, m) >= ((today.year, today.month - 1) if today.month > 1 else (today.year - 1, 12))
        if ym not in have or recent:
            rows = fetch_taiex_month(y, m)
            if rows:
                save_index_daily(rows)
                saved += len(rows)
            time.sleep(3)   # 證交所對連續請求有頻率限制
        m += 1
        if m > 12:
            y, m = y + 1, 1
    return saved
