import os
import threading
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from dotenv import load_dotenv
from app.routers import stocks
from app.routers.auth import router as auth_router
from app.routers.watchlist import router as watchlist_router
from app.routers.admin import router as admin_router
from app.routers.futures import router as futures_router
from app.routers.futures_ws import router as futures_ws_router
from app.routers.stock_ws import router as stock_ws_router
from app.routers.paper_trading import router as paper_trading_router
from app.routers.paper_futures import router as paper_futures_router
from app.routers.paper_daytrade import router as paper_daytrade_router
from app.routers.news import router as news_router
from app.routers.alerts import router as alerts_router
from app.routers.market import router as market_router
from app.routers.claude_trader import router as claude_trader_router
from app.routers.signals import router as signals_router
from app.routers.system import router as system_router
from app.routers.revenue import router as revenue_router

load_dotenv()


@asynccontextmanager
async def lifespan(app: FastAPI):
    from app.db import init_db
    init_db()
    def _bg_init():
        from app.services.stock_data import _get_fugle
        _get_fugle()
        try:
            from app.services.futures_data import _get_client
            _get_client()
            print("[Fubon] 期貨客戶端初始化完成")
        except Exception as e:
            print(f"[Fubon] 期貨客戶端初始化失敗: {e}")
    threading.Thread(target=_bg_init, daemon=True).start()
    yield


app = FastAPI(title="台股分析工具", version="1.0.0", lifespan=lifespan)

# 1.5：允許來源改由環境變數 CORS_ORIGINS（逗號分隔）設定；正式機不設就只放正式網域，
# 本機開發在 backend/.env 加上 http://localhost:5173
_DEFAULT_ORIGINS = "https://stock.holin.cc,https://stock-app-lilac-nine.vercel.app"
CORS_ORIGINS = [o.strip() for o in os.getenv("CORS_ORIGINS", _DEFAULT_ORIGINS).split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(stocks.router)
app.include_router(auth_router)
app.include_router(watchlist_router)
app.include_router(admin_router)
app.include_router(futures_router)
app.include_router(futures_ws_router)
app.include_router(stock_ws_router)
app.include_router(paper_trading_router)
app.include_router(paper_futures_router)
app.include_router(paper_daytrade_router)
app.include_router(news_router)
app.include_router(alerts_router)
app.include_router(market_router)
app.include_router(claude_trader_router)
app.include_router(signals_router)
app.include_router(system_router)
app.include_router(revenue_router)


@app.get("/")
async def root():
    return {"message": "台股分析 API 正常運作中"}
