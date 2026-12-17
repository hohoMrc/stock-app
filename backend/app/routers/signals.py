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


@router.get("/patterns")
async def pattern_backtests():
    """選股三型態回測成績單（scripts/pattern_backtest.py 寫入）。"""
    from app.db import get_pattern_backtests, get_pattern_scan_last_run
    from app.services.pattern_screener import PATTERNS
    data = await run_in_threadpool(get_pattern_backtests)
    last = await run_in_threadpool(get_pattern_scan_last_run)
    return {"patterns": [{"pattern": p, **meta, **(data.get(p) or {})} for p, meta in PATTERNS.items()],
            "last_scan_date": last["scan_date"] if last else None}
