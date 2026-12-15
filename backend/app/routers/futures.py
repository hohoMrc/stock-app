from fastapi import APIRouter, Query, HTTPException
from fastapi.concurrency import run_in_threadpool
from app.services.futures_data import get_futures_quote, get_futures_candles, get_institutional_positions, _current_symbol
from app.services.futures_signals import get_ut_bot_tracking, get_supertrend_tracking

router = APIRouter(prefix="/api/futures", tags=["futures"])

VALID_TIMEFRAMES = {"1", "2", "5", "15", "30", "60", "D"}
VALID_PRODUCTS   = {"TXF", "TMF"}


@router.get("/quote")
async def futures_quote(product: str = Query(default="TXF")):
    if product not in VALID_PRODUCTS:
        raise HTTPException(status_code=400, detail="product 需為 TXF 或 TMF")
    return await run_in_threadpool(get_futures_quote, _current_symbol(product))


@router.get("/candles")
async def futures_candles(
    product:   str = Query(default="TXF"),
    timeframe: str = Query(default="60"),
):
    if timeframe not in VALID_TIMEFRAMES:
        raise HTTPException(status_code=400, detail=f"timeframe 需為 {VALID_TIMEFRAMES}")
    if product not in VALID_PRODUCTS:
        raise HTTPException(status_code=400, detail="product 需為 TXF 或 TMF")
    symbol = _current_symbol(product)
    data   = await run_in_threadpool(get_futures_candles, symbol, timeframe)
    return {"timeframe": timeframe, "data": data}


@router.get("/institutional")
async def institutional_positions():
    data = await run_in_threadpool(get_institutional_positions)
    return {"data": data}


@router.get("/ut-bot-signals")
async def ut_bot_signals():
    data = await run_in_threadpool(get_ut_bot_tracking)
    return {"data": data}


@router.get("/supertrend-signals")
async def supertrend_signals():
    data = await run_in_threadpool(get_supertrend_tracking)
    return {"data": data}
