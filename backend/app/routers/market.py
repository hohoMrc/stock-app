from concurrent.futures import ThreadPoolExecutor
from fastapi import APIRouter, HTTPException, Query
from fastapi.concurrency import run_in_threadpool

from app.services.stock_data import (
    get_taiex_quote, get_otc_quote, get_market_breadth, get_institutional_summary, get_market_institutional_history,
    get_industry_performance, get_movers_ranking, get_weekly_calendar,
    scan_ma_squeeze,
)
from app.services.futures_data import get_futures_quote, get_institutional_positions
from app.services.market_calendar import trading_day_info
from app.services.news_feed import get_premarket_news, get_today_focus, get_today_focus_summary

router = APIRouter(prefix="/api/market", tags=["market"])


def _build_overview(force: bool = False) -> dict:
    """大盤狀態首頁彙總資料。各項來源獨立，平行抓取（多數已有各自的5分鐘快取），
    單一項目失敗不影響其他區塊，回傳 None 讓前端顯示「暫無資料」。
    force=True 給預熱排程用：命中快取不會延長效期，不強制重算的話快取照樣會過期，
    使用者就會撞到 10~20 秒的冷啟動。
    """
    tasks = {
        "taiex":                get_taiex_quote,
        "otc":                  get_otc_quote,
        "breadth":              lambda: get_market_breadth(force),
        "institutional":        get_institutional_summary,
        "industry":             lambda: get_industry_performance(force),
        "movers_up":            lambda: get_movers_ranking("up", 5, force),
        "movers_down":          lambda: get_movers_ranking("down", 5, force),
        "ma_squeeze":           lambda: scan_ma_squeeze(500, force),
        "futures_quote":        get_futures_quote,
        "futures_positions":    get_institutional_positions,
    }
    results: dict = {}
    with ThreadPoolExecutor(max_workers=len(tasks)) as pool:
        future_to_key = {pool.submit(fn): key for key, fn in tasks.items()}
        for fut in future_to_key:
            key = future_to_key[fut]
            try:
                results[key] = fut.result()
            except Exception as e:
                print(f"[market overview] {key} 失敗: {e}")
                results[key] = None

    industry = results.get("industry") or []
    positions = results.get("futures_positions") or []

    # B1：開休市資訊放進 taiex（只新增欄位）；複製一份，不改到報價快取裡的 dict
    taiex = dict(results.get("taiex") or {})
    try:
        taiex.update(trading_day_info())
    except Exception as e:
        print(f"[market overview] 開休市判斷失敗: {e}")
        taiex.update({"is_trading_day": None, "last_trading_day": None})

    return {
        "taiex":         taiex,
        "otc":           results.get("otc"),   # 櫃買指數；失敗為 None，只影響櫃買格
        "breadth":       results.get("breadth"),
        "institutional": results.get("institutional"),
        "futures": {
            "quote":            results.get("futures_quote"),
            "positions_latest": positions[-1] if positions else None,
        },
        "scan_counts": {
            "ma_squeeze":           len(results.get("ma_squeeze") or []),
        },
        "industry_top5":    industry[:5],
        "industry_bottom5": industry[-5:][::-1] if len(industry) > 5 else [],
        "movers_up_top5":   results.get("movers_up") or [],
        "movers_down_top5": results.get("movers_down") or [],
    }


@router.get("/overview")
async def market_overview(force: bool = Query(default=False)):
    return await run_in_threadpool(_build_overview, force)


@router.get("/calendar/weekly")
async def market_weekly_calendar(days: int = Query(default=8, le=30), force: bool = Query(default=False)):
    days_list = await run_in_threadpool(get_weekly_calendar, days, force)
    return {"days": days_list}


@router.get("/news/premarket")
async def market_premarket_news(limit: int = Query(default=15, le=50), force: bool = Query(default=False)):
    items = await run_in_threadpool(get_premarket_news, limit, force)
    return {"count": len(items), "items": items}


@router.get("/news/today-focus")
async def market_today_focus(limit: int = Query(default=10, le=50), force: bool = Query(default=False)):
    items = await run_in_threadpool(get_today_focus, limit, force)
    return {"count": len(items), "items": items}


@router.get("/news/today-summary")
async def market_today_focus_summary(force: bool = Query(default=False)):
    result = await run_in_threadpool(get_today_focus_summary, force)
    return {"summary": result["text"] if result else None,
            "generated_at": result["generated_at"] if result else None,
            "phase": result["phase"] if result else None,     # A3：只新增欄位
            "stale": result["stale"] if result else False,
            # 與新聞頁共用的降級標記：前端顯示「核對未過，HH:MM 自動重試」
            "is_fallback": result.get("is_fallback", False) if result else False,
            "retry_at": result.get("retry_at") if result else None}


@router.get("/highlights")
async def market_highlights():
    """A4／M4：今日掃描亮點，只含策略成績單判定有效／普通的股票策略。"""
    from app.services.signal_tracking import get_market_highlights
    return await run_in_threadpool(get_market_highlights)


@router.get("/breadth")
async def market_breadth():
    """漲跌家數（給大盤狀態盤中每分鐘自動更新用，不用重抓整包 overview）。"""
    return await run_in_threadpool(get_market_breadth)


@router.get("/institutional-history")
async def institutional_history(days: int = Query(default=20, ge=1, le=120)):
    """全市場三大法人買賣超歷史（億元），新到舊。"""
    return {"records": await run_in_threadpool(get_market_institutional_history, days)}
