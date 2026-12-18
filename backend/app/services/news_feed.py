"""大盤狀態頁「盤前快訊」「今日焦點」的新聞來源。

合併兩個來源：
- 中央社（CNA）官方公開 RSS，只用財經分類——中央社沒有獨立的「證券」細分類
  RSS（官方 RSS 清單裡最接近的就是財經），政策/國際這兩類跟台股關聯度低，
  已經拿掉
- 鉅亨網（cnyes）新聞 API（`app.services.news_data.get_hot_news`，跟每天早上
  07:30 TG 熱門新聞用的是同一支，自帶分類標籤如〈熱門股〉〈台股盤前要聞〉、
  品質比純 RSS 標題好）
"""
import threading
import time
import xml.etree.ElementTree as ET
from datetime import datetime
from email.utils import parsedate_to_datetime
from zoneinfo import ZoneInfo

import requests

from app.services.news_data import get_hot_news
from app.services.news_summary import summarize_news

TW_TZ = ZoneInfo("Asia/Taipei")

CNA_FEEDS = [
    ("財經", "https://feeds.feedburner.com/rsscna/finance"),
]

NEWS_TTL = 600  # 10分鐘快取，避免每次開頁都打外部新聞來源

_news_cache: dict = {}


def _cache_get(key, ttl):
    entry = _news_cache.get(key)
    if entry and time.time() - entry[0] < ttl:
        return entry[1]
    return None


def _cache_set(key, value):
    _news_cache[key] = (time.time(), value)


def _fetch_feed_items(category: str, url: str) -> list:
    items = []
    try:
        resp = requests.get(url, timeout=8)
        resp.raise_for_status()
        root = ET.fromstring(resp.content)
        for item in root.findall(".//item"):
            title = (item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip()
            pub = (item.findtext("pubDate") or "").strip()
            if not title or not link or not pub:
                continue
            try:
                dt = parsedate_to_datetime(pub)
            except Exception:
                continue
            items.append({
                "category": category,
                "title": title,
                "link": link,
                "source": "中央社",
                "stocks": [],   # 中央社 RSS 沒有個股標籤；鉅亨已有編輯標註，暫不自建標題比對
                "published_at": dt.astimezone(TW_TZ).isoformat(),
                "_dt": dt,
            })
    except Exception as e:
        print(f"[CNA RSS] {category} 抓取失敗: {e}")
    return items


def _fetch_cnyes_items() -> list:
    items = []
    try:
        for n in get_hot_news(30):
            pub_date = n.get("pub_date")
            title = n.get("title")
            link = n.get("link")
            if not pub_date or not title or not link:
                continue
            try:
                dt = datetime.fromisoformat(pub_date)
            except Exception:
                continue
            items.append({
                "category": n.get("tag") or "鉅亨網",
                "title": title,
                "link": link,
                "source": "鉅亨網",
                "stocks": n.get("tw_stocks") or [],   # B4：只新增欄位
                "published_at": dt.astimezone(TW_TZ).isoformat(),
                "_dt": dt,
            })
    except Exception as e:
        print(f"[news] 鉅亨網抓取失敗: {e}")
    return items


def _get_all_news_items(force: bool = False) -> list:
    if not force:
        cached = _cache_get("all_news", NEWS_TTL)
        if cached is not None:
            return cached

    all_items = []
    for category, url in CNA_FEEDS:
        all_items.extend(_fetch_feed_items(category, url))
    all_items.extend(_fetch_cnyes_items())

    # 同一篇報導可能同時出現在中央社多個分類 feed、或兩邊來源剛好都報導同一則，
    # 依 link 去重（兩個來源的 link 網域本來就不同，只會擋到同來源內部的重複）
    seen_links: set = set()
    deduped = []
    for it in all_items:
        if it["link"] in seen_links:
            continue
        seen_links.add(it["link"])
        deduped.append(it)

    deduped.sort(key=lambda x: x["_dt"], reverse=True)
    _cache_set("all_news", deduped)
    return deduped


def get_premarket_news(limit: int = 15, force: bool = False) -> list:
    """最新財經/政策/國際新聞，供大盤狀態頁「盤前快訊」使用。"""
    items = _get_all_news_items(force)
    return [{k: v for k, v in it.items() if k != "_dt"} for it in items[:limit]]


def get_today_focus(limit: int = 10, force: bool = False) -> list:
    """台北時間今天發布的新聞，依時間新到舊，供「今日焦點」使用。"""
    items = _get_all_news_items(force)
    today_tw = datetime.now(TW_TZ).date()
    todays = [it for it in items if it["_dt"].astimezone(TW_TZ).date() == today_tw]
    return [{k: v for k, v in it.items() if k != "_dt"} for it in todays[:limit]]


_PHASE_CODE = {"盤前": "pre", "盤中": "intraday", "盤後": "post", "休市": "closed"}


def _fallback_meta(is_fallback, created_ts: float) -> dict:
    """大盤頁與新聞頁共用：降級模板產生後每 NEWS_TTL 自動重試，回傳 is_fallback 與下次重試時間 retry_at（HH:MM）。"""
    if not is_fallback:
        return {"is_fallback": False}
    return {"is_fallback": True,
            "retry_at": datetime.fromtimestamp(created_ts + NEWS_TTL, TW_TZ).strftime("%H:%M")}


def get_today_focus_summary(force: bool = False) -> dict | None:
    """用 Groq（跟每天早上 TG 熱門新聞同一套 summarize_news()）把今天的新聞
    標題整理成幾點重點，顯示在「今日焦點」最上面。跟新聞清單用同一個10分鐘
    快取週期；AI 摘要本身另外多留一層快取，避免 Groq 掛掉/無額度時每次都要
    重打一次才知道失敗（直接沿用上一次成功的摘要，過期也沒差，就是給個大概）。

    S5：回傳 {"text", "generated_at"}；盤勢階段變了（例如 13:30 收盤）快取立即作廢，
    盤後第一次請求就用收盤數字重產，不會沿用盤中那份。
    """
    from app.services.news_summary import _market_phase
    cache_key = "today_summary"
    now = datetime.now(TW_TZ)
    phase = _market_phase(now)

    # A3：只新增 phase（pre/intraday/post/closed，該份摘要產生時的盤勢階段）與 stale（產生失敗回舊摘要）
    def _out(entry: dict, stale: bool) -> dict:
        return {"text": entry["text"], "generated_at": entry["generated_at"],
                "phase": _PHASE_CODE.get(entry.get("phase"), None), "stale": stale,
                **_fallback_meta(entry.get("is_fallback"), entry.get("ts", 0))}

    if not force:
        cached = _cache_get(cache_key, NEWS_TTL)
        if cached is not None and cached.get("phase") == phase:
            return _out(cached, False)
    prev = _news_cache.get(cache_key)
    prev = prev[1] if prev else None

    items = get_today_focus(limit=30, force=force)
    if not items:
        return None

    try:
        summary, is_fb = summarize_news(items, with_meta=True)
    except Exception as e:
        print(f"[news] AI 摘要失敗: {e}")
        return _out(prev, True) if prev else None

    # 跟新聞頁同一套：同一盤勢階段已有正常摘要時，重產降級不拿模板蓋掉它（10 分鐘後再試）
    if is_fb and prev and prev.get("phase") == phase and not prev.get("is_fallback"):
        _cache_set(cache_key, prev)
        return _out(prev, True)
    entry = {"text": summary, "generated_at": now.strftime("%Y-%m-%d %H:%M"), "phase": phase,
             "is_fallback": is_fb, "ts": time.time()}
    _cache_set(cache_key, entry)
    if is_fb:
        print(f"[news] 大盤頁摘要為降級模板，{NEWS_TTL // 60} 分鐘後自動重試")
    return _out(entry, False)


_page_lock = threading.Lock()
_page_last_fail = {"t": 0.0}


def get_news_page_summary() -> dict | None:
    """T3：新聞頁「今日新聞重點」。原本只有 07:30 排程產生一次，盤後還掛著盤前內容（12/15 晚上仍寫「外資買回、指數上漲逾千點」）。
    改成跟大盤頁摘要同一套：存檔那份的日期或盤勢階段跟現在不同就用最新鉅亨新聞重產（含 T2 數字核對），
    回傳 phase、stale；重產失敗回舊摘要並標 stale，10 分鐘內不重試。舊欄位（date/summary/stock_watch/created_at）不變。"""
    from app.db import get_latest_news_summary, save_news_summary
    from app.services.news_summary import _market_phase, build_stock_watch

    now = datetime.now(TW_TZ)
    phase = _market_phase(now)
    today = now.date().isoformat()
    latest = get_latest_news_summary()

    def _out(row: dict, stale: bool) -> dict:
        return {**row, "phase": _PHASE_CODE.get(row.get("phase")), "stale": stale,
                **_fallback_meta(row.get("is_fallback"), row["created_at"])}

    age = time.time() - latest["created_at"] if latest else None
    fresh = (latest and latest["date"] == today and latest.get("phase") == phase
             # 跟大盤頁同一套時機：每個盤勢階段都是 NEWS_TTL 到期就重產（盤前也要納入新進的隔夜／國際新聞；
             # 原本盤前只在 07:30 產一次，12/18 08:45 新聞頁還是前一日內容、大盤頁已含隔夜訊息）
             and age < NEWS_TTL)
    if fresh:
        return _out(latest, False)
    # 其他請求正在重產、或剛失敗過：先回舊的並標 stale
    if time.time() - _page_last_fail["t"] < NEWS_TTL or not _page_lock.acquire(blocking=False):
        return _out(latest, True) if latest else None
    try:
        # 摘要內容直接用大盤頁那份（同一批今日新聞，含中央社國際／財經的隔夜訊息、同一套數字核對），
        # 兩頁不會再各說各話；觀察個股清單仍用鉅亨網新聞自帶的關聯個股
        focus = get_today_focus_summary()
        if not focus or not focus.get("text"):
            raise RuntimeError("大盤頁摘要不可用")
        text, is_fb = focus["text"], bool(focus.get("is_fallback"))
        news = get_hot_news(30)
        if is_fb and latest and latest["date"] == today and latest.get("phase") == phase and not latest.get("is_fallback"):
            # 同一階段已有正常摘要時，重產失敗不拿模板蓋掉它
            return _out(latest, True)
        save_news_summary(today, text, build_stock_watch(news), phase, is_fallback=is_fb)
        if is_fb:
            print(f"[news] 新聞頁摘要仍為降級模板，{NEWS_TTL // 60} 分鐘後自動重試")
        return _out(get_latest_news_summary(), False)
    except Exception as e:
        print(f"[news] 新聞頁摘要重產失敗: {e}")
        _page_last_fail["t"] = time.time()
        return _out(latest, True) if latest else None
    finally:
        _page_lock.release()
