import threading
from datetime import datetime
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends

from app.db import get_system_status, get_latest_candle_date
from app.routers.admin import _require_admin

router = APIRouter(prefix="/api/system", tags=["system"])

TZ = ZoneInfo("Asia/Taipei")
# daily_update 15:30 開始、約 50 分鐘跑完；留緩衝，18:00 之後 K 線還不是今天才算斷更
FRESHNESS_DUE_HOUR = 18

_open_cache: dict[str, bool] = {}
_open_lock = threading.Lock()


def _market_open(today: str) -> bool:
    """今天有沒有開盤，一天只問一次 Fugle（Worker 每 5 分鐘會打這支 API）。"""
    with _open_lock:
        if today not in _open_cache:
            from app.services.stock_data import is_market_open_today
            _open_cache.clear()
            _open_cache[today] = is_market_open_today()
        return _open_cache[today]


@router.get("/status")
def status(_: int = Depends(_require_admin)):
    return get_system_status()


@router.get("/health")
def health():
    """1.4：給外部監控（Cloudflare Worker）判斷「資料有沒有斷更」用，不需登入，只回日期與布林值。
    stale=True 代表：今天是交易日、已過 18:00，但 candles 最新日期還不是今天。"""
    now = datetime.now(TZ)
    today = now.strftime("%Y-%m-%d")
    latest = get_latest_candle_date()
    due = now.weekday() < 5 and now.hour >= FRESHNESS_DUE_HOUR
    stale = bool(due and latest != today and _market_open(today))
    return {"candles_latest": latest, "checked_at": now.strftime("%Y-%m-%dT%H:%M:%S"), "due": due, "stale": stale}
