from typing import Optional
from app.db import get_latest_candle_date
from fastapi import APIRouter, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel
from app.services.stock_score import get_adjusted_daily_history
from app.services.stock_data import get_stock_info, get_stock_history, screen_stocks, get_stocks_by_industry, scan_all_weekly_surge, scan_ma_squeeze, scan_weekly_pullback_ma54, search_stocks, get_trade_value_ranking, get_turnover_ranking, get_movers_ranking, get_industry_performance, get_industry_top_stocks, get_upcoming_dividends, get_stock_orderbook, get_stock_trades, get_watchlist_quotes, get_institutional_trades_history, get_intraday_chart, get_index_intraday_chart, INDEX_CHART_SYMBOLS, get_intraday_candles, get_stock_live_quote

router = APIRouter(prefix="/api/stocks", tags=["stocks"])

DEFAULT_TICKERS = [
    "2330", "2317", "2454", "2412", "2308",
    "2303", "1301", "1303", "2882", "2881",
    "2891", "2886", "3711", "2357", "2379",
]


class ScreenFilter(BaseModel):
    tickers: list = DEFAULT_TICKERS
    # 基本條件（快速，不需額外 API）
    min_price: Optional[float] = None
    max_price: Optional[float] = None
    min_volume: Optional[float] = None        # 張
    min_market_cap: Optional[float] = None    # 億元
    max_market_cap: Optional[float] = None
    min_capital: Optional[float] = None       # 股本億元
    min_pe: Optional[float] = None
    max_pe: Optional[float] = None
    min_dividend_yield: Optional[float] = None
    # 週漲幅（需 10d 歷史）
    min_weekly_change: Optional[float] = None  # %
    # 線型條件（需額外 API）
    near_ma: Optional[str] = None
    near_ma_pct: float = 3.0
    pattern: Optional[str] = None
    # 技術面條件
    min_prev_day_change: Optional[float] = None  # 前日漲幅 ≥ %
    ma20_rising: bool = False                    # MA20 向上
    price_above_ma5_ma60: bool = False           # 收盤 > MA5 且 MA60


@router.get("/search")
async def search(q: str = Query(..., min_length=1)):
    results = search_stocks(q, limit=10)
    return {"results": results}


@router.get("/scan/base-date")
async def scan_base_date():
    """V5：DB 日 K 掃描的基準日（DB 最新收盤日），讓選股頁在按掃描前就能標示。"""
    return {"scan_date": await run_in_threadpool(get_latest_candle_date)}


@router.get("/scan/patterns/{pattern}")
async def pattern_scan(pattern: str):
    """選股三型態：讀盤後預算好的結果表（scripts/pattern_scan.py 寫入），不在請求裡即時掃全市場。"""
    from app.db import get_pattern_scan
    from app.services.pattern_screener import PATTERNS
    if pattern not in PATTERNS:
        raise HTTPException(status_code=404, detail="未知的型態")
    return await run_in_threadpool(get_pattern_scan, pattern)


@router.get("/scan/weekly-surge")
async def weekly_surge_scan(
    min_weekly_change: float = Query(default=20.0),
    min_volume: float = Query(default=1000.0),
    min_capital: float = Query(default=2.0),
    force: bool = Query(default=False),
):
    results = scan_all_weekly_surge(min_weekly_change, min_volume, min_capital, force=force)
    # A4：只新增 scan_date（從 DB 日 K 掃描，依據的是 DB 最新收盤日）
    return {"count": len(results), "stocks": results, "scan_date": get_latest_candle_date()}


@router.get("/scan/ma-squeeze")
async def ma_squeeze_scan(limit: int = Query(default=200, le=500), force: bool = Query(default=False)):
    results = scan_ma_squeeze(limit, force=force)
    # A4：只新增 scan_date（從 DB 日 K 掃描，依據的是 DB 最新收盤日）
    return {"count": len(results), "stocks": results, "scan_date": get_latest_candle_date()}


@router.get("/scan/weekly-pullback-ma54")
async def weekly_pullback_ma54_scan(limit: int = Query(default=500, le=500), force: bool = Query(default=False)):
    results = await run_in_threadpool(scan_weekly_pullback_ma54, limit, force)
    return {"count": len(results), "stocks": results}


@router.get("/scan/near-ema60/watchlist")
async def near_ema60_watchlist():
    from app.services.signal_tracking import get_ema60_watchlist_view
    results = await run_in_threadpool(get_ema60_watchlist_view)
    return {"count": len(results), "stocks": results}


@router.get("/scan/near-ema60/breakouts")
async def near_ema60_breakouts():
    from app.services.signal_tracking import get_ema60_breakout_tracking
    results = await run_in_threadpool(get_ema60_breakout_tracking)
    return {"count": len(results), "stocks": results}


@router.get("/ranking/trade-value")
async def trade_value_ranking(limit: int = Query(default=50, le=100), force: bool = Query(default=False)):
    stocks = get_trade_value_ranking(limit, force=force)
    return {"count": len(stocks), "stocks": stocks}


@router.get("/ranking/turnover")
async def turnover_ranking(limit: int = Query(default=50, le=100), force: bool = Query(default=False)):
    stocks = get_turnover_ranking(limit, force=force)
    return {"count": len(stocks), "stocks": stocks}


@router.get("/ranking/movers")
async def movers_ranking(
    direction: str = Query(default="up"),
    limit: int = Query(default=50, le=100),
    force: bool = Query(default=False),
):
    if direction not in ("up", "down"):
        raise HTTPException(status_code=400, detail="direction 需為 up 或 down")
    stocks = get_movers_ranking(direction, limit, force=force)
    return {"count": len(stocks), "stocks": stocks}


@router.get("/ranking/industry")
async def industry_performance_ranking(force: bool = Query(default=False)):
    industries = await run_in_threadpool(get_industry_performance, force)
    return {"count": len(industries), "industries": industries}


@router.get("/dividends/upcoming")
async def upcoming_dividends(days: int = Query(default=60, le=180), force: bool = Query(default=False)):
    rows = await run_in_threadpool(get_upcoming_dividends, days, force)
    return {"count": len(rows), "dividends": rows}


@router.get("/watchlist-quotes")
async def watchlist_quotes(tickers: str = Query(..., min_length=1)):
    ticker_list = [t.strip() for t in tickers.split(",") if t.strip()][:100]
    stocks = await run_in_threadpool(get_watchlist_quotes, ticker_list)
    return {"count": len(stocks), "stocks": stocks}


@router.post("/screen")
async def screen(filters: ScreenFilter):
    results = await run_in_threadpool(screen_stocks, filters.tickers, filters.model_dump(exclude={"tickers"}))
    return {"count": len(results), "stocks": results}


@router.get("/industry/{industry}")
async def get_by_industry(industry: str, exclude: str = "", use_parent: bool = Query(default=False)):
    stocks, resolved_industry = get_stocks_by_industry(industry, exclude_ticker=exclude or None, use_parent=use_parent)
    return {
        "industry": industry,
        "resolved_industry": resolved_industry,
        "count": len(stocks),
        "stocks": stocks,
    }


@router.get("/industry/{industry}/top-movers")
async def get_industry_top_movers(
    industry: str,
    limit: int = Query(default=5, le=20),
    direction: str = Query(default="up"),
    force: bool = Query(default=False),
):
    if direction not in ("up", "down"):
        raise HTTPException(status_code=400, detail="direction 需為 up 或 down")
    stocks = await run_in_threadpool(get_industry_top_stocks, industry, limit, direction, force)
    return {"industry": industry, "count": len(stocks), "stocks": stocks}


@router.get("/{ticker}/orderbook")
async def get_orderbook(ticker: str):
    return get_stock_orderbook(ticker)


@router.get("/{ticker}/institutional-trades")
async def get_institutional_trades(ticker: str, days: int = Query(default=30, le=90)):
    records = await run_in_threadpool(get_institutional_trades_history, ticker, days)
    return {"ticker": ticker, "count": len(records), "records": records}


@router.get("/{ticker}/trades")
async def get_trades(ticker: str, limit: int = Query(default=30, le=100)):
    return {"ticker": ticker, "trades": get_stock_trades(ticker, limit)}


@router.get("/{ticker}/intraday-chart")
async def get_intraday_chart_endpoint(ticker: str):
    if ticker in INDEX_CHART_SYMBOLS:
        # 指數多回 date／prev_close；盤前／休市給最近交易日走勢（is_stored）
        return {"ticker": ticker, **await run_in_threadpool(get_index_intraday_chart, ticker)}
    points = await run_in_threadpool(get_intraday_chart, ticker)
    return {"ticker": ticker, "points": points}


@router.get("/{ticker}/intraday-candles")
async def get_intraday_candles_endpoint(ticker: str, timeframe: str = Query(default="15", pattern="^(15|60)$")):
    candles = await run_in_threadpool(get_intraday_candles, ticker, timeframe)
    return {"ticker": ticker, "timeframe": timeframe, "candles": candles}


@router.get("/{ticker}/history")
async def get_history(
    ticker: str,
    period: str = Query(default="3mo", pattern="^(1d|3d|5d|1mo|3mo|6mo|1y|2y|5y)$"),
    interval: str = Query(default="1d", pattern="^(1m|5m|15m|60m|1d|1wk|1mo)$"),
    adjusted: bool = Query(default=False, description="S4：日 K 改用還原權息價（只支援 interval=1d）"),
):
    if adjusted:
        if interval != "1d":
            raise HTTPException(400, "還原權息只支援日 K")
        history = await run_in_threadpool(get_adjusted_daily_history, ticker, period)
        return {"ticker": ticker, "period": period, "interval": interval, "adjusted": True, "data": history}
    history = get_stock_history(ticker, period, interval)
    return {"ticker": ticker, "period": period, "interval": interval, "data": history}


@router.get("/{ticker}")
async def get_stock(ticker: str):
    info = get_stock_info(ticker)
    if not info.get("price"):
        raise HTTPException(status_code=404, detail=f"找不到股票 {ticker}")
    return info


@router.get("/{ticker}/score")
async def get_score(ticker: str):
    """D5：個股綜合評分（規則式，非 AI）。獨立端點：評分失敗不影響即時報價；
    結果以「最近已收盤交易日」為基準、一天算一次並快取。Fugle 為同步呼叫，丟到 threadpool 不阻塞 event loop。"""
    from app.services.stock_score import get_stock_score
    result = await run_in_threadpool(get_stock_score, ticker)
    if result is None:
        raise HTTPException(status_code=404, detail=f"{ticker} 沒有足夠的日 K 資料可以評分")
    return result


@router.get("/{ticker}/live-quote")
async def get_live_quote(ticker: str):
    """輕量版即時報價（不像 /api/stocks/{ticker} 快取5分鐘），
    供看盤/個股查詢頁K線每10秒輪詢校正用。"""
    return await run_in_threadpool(get_stock_live_quote, ticker)
