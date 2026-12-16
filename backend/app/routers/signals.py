from fastapi import APIRouter, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from app.services.signal_tracking import get_signal_overview

router = APIRouter(prefix="/api/signals", tags=["signals"])


@router.get("/overview")
async def overview(days: int = Query(default=180, le=365)):
    from app.db import get_latest_candle_date
    # V9：as_of＝報酬計算用到的最新收盤日（DB 日 K），成績單據此標示資料截止
    return {"data": await run_in_threadpool(get_signal_overview, days),
            "as_of": await run_in_threadpool(get_latest_candle_date)}
