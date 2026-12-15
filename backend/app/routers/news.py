from fastapi import APIRouter, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from app.services.news_data import get_hot_news
from app.services.news_feed import get_news_page_summary

router = APIRouter(prefix="/api/news", tags=["news"])


@router.get("/hot")
async def hot_news(limit: int = Query(default=20, le=100)):
    news = await run_in_threadpool(get_hot_news, limit)
    return {"count": len(news), "news": news}


@router.get("/summary")
async def news_summary():
    # T3：盤勢階段變了（例如收盤後）會重產，回傳多 phase、stale
    result = await run_in_threadpool(get_news_page_summary)
    return result or {}
