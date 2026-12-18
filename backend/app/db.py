import json
import re
import sqlite3
import threading
import time
from pathlib import Path
from datetime import datetime, timedelta

DB_PATH = Path(__file__).parent.parent / "stock_cache.db"

_local = threading.local()


def _conn() -> sqlite3.Connection:
    """每個 thread 重用同一個 SQLite 連線，避免 fd 耗盡。"""
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        # 1.1：WAL 讓「多讀一寫」可並行，排程寫入時線上 API 讀取不會互卡（以前 rollback journal
        # 模式下 daily_update 曾因預熱讀取鎖住而大量 database is locked）。
        # journal_mode 會寫進 DB 檔、設一次就永久生效；busy_timeout／synchronous 是每條連線各自的設定，所以每次都要設。
        # WAL 下 synchronous=NORMAL 不會損壞資料庫，最壞只是斷電時遺失最後幾筆已提交的交易。
        conn.execute("PRAGMA busy_timeout=10000")
        conn.execute("PRAGMA synchronous=NORMAL")
        try:
            conn.execute("PRAGMA journal_mode=WAL")
        except sqlite3.OperationalError:
            pass  # 切換需要獨占；已經是 WAL 或別的連線正在用時略過，不影響後續查詢
        _local.conn = conn
    return conn


def init_db():
    with _conn() as conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            username      TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            created_at    REAL
        );

        CREATE TABLE IF NOT EXISTS watchlists (
            user_id     INTEGER NOT NULL,
            ticker      TEXT NOT NULL,
            note        TEXT DEFAULT '',
            added_at    REAL,
            group_id    INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY (user_id, ticker),
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS watchlist_groups (
            user_id     INTEGER NOT NULL,
            group_id    INTEGER NOT NULL,
            name        TEXT NOT NULL,
            PRIMARY KEY (user_id, group_id),
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS stock_meta (
            ticker          TEXT PRIMARY KEY,
            name            TEXT,
            industry        TEXT,
            parent_industry TEXT,
            exchange        TEXT,
            updated_at      REAL
        );

        CREATE TABLE IF NOT EXISTS candles (
            ticker  TEXT NOT NULL,
            date    TEXT NOT NULL,
            open    REAL,
            high    REAL,
            low     REAL,
            close   REAL,
            volume  INTEGER,
            PRIMARY KEY (ticker, date)
        );

        CREATE INDEX IF NOT EXISTS idx_candles_ticker
            ON candles(ticker, date DESC);

        -- 全市場三大法人買賣超金額（元），大盤狀態「法人買賣超歷史」用
        CREATE TABLE IF NOT EXISTS market_institutional (
            date          TEXT PRIMARY KEY,
            foreign_twse  REAL, trust_twse REAL, dealer_twse REAL,
            foreign_tpex  REAL, trust_tpex REAL, dealer_tpex REAL
        );

        -- 期交所三大法人台指期未沖銷淨口數。新版 openapi 只給最新一天，每天存下來才有歷史可畫
        CREATE TABLE IF NOT EXISTS futures_inst_positions (
            date         TEXT PRIMARY KEY,   -- "2026-12-14"
            foreign_net  INTEGER, trust_net INTEGER, dealer_net INTEGER
        );

        -- B1：證交所開休市日（含「開始交易日」等開市日註記），is_trading_day 由此判斷
        CREATE TABLE IF NOT EXISTS market_holidays (
            date        TEXT PRIMARY KEY,   -- "2026-12-25"
            name        TEXT,
            description TEXT,
            is_closed   INTEGER NOT NULL,   -- 1=休市（含僅辦理結算交割日）、0=開市日註記
            fetched_at  TEXT
        );

        CREATE TABLE IF NOT EXISTS institutional_trades (
            ticker      TEXT NOT NULL,
            date        TEXT NOT NULL,
            foreign_net INTEGER,
            trust_net   INTEGER,
            dealer_net  INTEGER,
            total_net   INTEGER,
            PRIMARY KEY (ticker, date)
        );

        CREATE INDEX IF NOT EXISTS idx_institutional_ticker
            ON institutional_trades(ticker, date DESC);

        CREATE TABLE IF NOT EXISTS fundamentals (
            ticker         TEXT NOT NULL,
            date           TEXT NOT NULL,
            pe_ratio       REAL,
            dividend_yield REAL,
            pb_ratio       REAL,
            PRIMARY KEY (ticker, date)
        );

        CREATE INDEX IF NOT EXISTS idx_fundamentals_ticker
            ON fundamentals(ticker, date DESC);

        CREATE TABLE IF NOT EXISTS margin_trading (
            ticker         TEXT NOT NULL,
            date           TEXT NOT NULL,
            margin_balance INTEGER,
            margin_quota   INTEGER,
            short_balance  INTEGER,
            short_quota    INTEGER,
            PRIMARY KEY (ticker, date)
        );

        CREATE INDEX IF NOT EXISTS idx_margin_trading_ticker
            ON margin_trading(ticker, date DESC);

        CREATE TABLE IF NOT EXISTS scan_signals (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            ticker        TEXT NOT NULL,
            name          TEXT,
            scan_type     TEXT NOT NULL,
            signal_date   TEXT NOT NULL,
            signal_price  REAL,
            return_5d     REAL,
            return_10d    REAL,
            return_20d    REAL,
            UNIQUE(ticker, scan_type, signal_date)
        );

        CREATE INDEX IF NOT EXISTS idx_scan_signals_pending
            ON scan_signals(return_20d, signal_date);
        CREATE INDEX IF NOT EXISTS idx_scan_signals_type
            ON scan_signals(scan_type, signal_date);

        CREATE TABLE IF NOT EXISTS ema60_watchlist (
            ticker          TEXT PRIMARY KEY,
            name            TEXT,
            first_seen_date TEXT NOT NULL,
            last_seen_date  TEXT NOT NULL,
            entry_price     REAL
        );

        CREATE TABLE IF NOT EXISTS ema60_watch_events (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            ticker      TEXT NOT NULL,
            name        TEXT,
            event_type  TEXT NOT NULL,
            reason      TEXT,
            source      TEXT NOT NULL DEFAULT 'watchlist',
            event_date  TEXT NOT NULL,
            created_at  REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ema60_breakout_invalidated (
            ticker      TEXT NOT NULL,
            signal_date TEXT NOT NULL,
            PRIMARY KEY (ticker, signal_date)
        );

        CREATE INDEX IF NOT EXISTS idx_ema60_watch_events_date
            ON ema60_watch_events(event_date);

        CREATE TABLE IF NOT EXISTS futures_candles (
            symbol    TEXT NOT NULL,
            timeframe TEXT NOT NULL,
            time      INTEGER NOT NULL,
            open      REAL,
            high      REAL,
            low       REAL,
            close     REAL,
            volume    INTEGER,
            PRIMARY KEY (symbol, timeframe, time)
        );

        CREATE INDEX IF NOT EXISTS idx_futures_candles
            ON futures_candles(symbol, timeframe, time DESC);

        CREATE TABLE IF NOT EXISTS paper_accounts (
            user_id    INTEGER PRIMARY KEY,
            cash       REAL NOT NULL,
            created_at REAL,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS paper_positions (
            user_id  INTEGER NOT NULL,
            ticker   TEXT NOT NULL,
            qty      INTEGER NOT NULL,
            avg_cost REAL NOT NULL,
            PRIMARY KEY (user_id, ticker),
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS paper_orders (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id     INTEGER NOT NULL,
            ticker      TEXT NOT NULL,
            name        TEXT,
            side        TEXT NOT NULL,
            qty         INTEGER NOT NULL,
            price       REAL NOT NULL,
            fee         REAL NOT NULL,
            tax         REAL NOT NULL,
            net_amount  REAL NOT NULL,
            realized_pl REAL,
            created_at  REAL,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE INDEX IF NOT EXISTS idx_paper_orders_user
            ON paper_orders(user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS paper_daytrade_accounts (
            user_id    INTEGER PRIMARY KEY,
            cash       REAL NOT NULL,
            created_at REAL,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS paper_daytrade_positions (
            user_id  INTEGER NOT NULL,
            ticker   TEXT NOT NULL,
            qty      INTEGER NOT NULL,
            avg_cost REAL NOT NULL,
            PRIMARY KEY (user_id, ticker),
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS paper_daytrade_orders (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id     INTEGER NOT NULL,
            ticker      TEXT NOT NULL,
            name        TEXT,
            side        TEXT NOT NULL,
            qty         INTEGER NOT NULL,
            price       REAL NOT NULL,
            fee         REAL NOT NULL,
            tax         REAL NOT NULL,
            net_amount  REAL NOT NULL,
            realized_pl REAL,
            created_at  REAL,
            reason      TEXT,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE INDEX IF NOT EXISTS idx_paper_daytrade_orders_user
            ON paper_daytrade_orders(user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS paper_futures_accounts (
            user_id    INTEGER PRIMARY KEY,
            cash       REAL NOT NULL,
            created_at REAL,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS paper_futures_positions (
            user_id        INTEGER NOT NULL,
            product        TEXT NOT NULL,
            side           TEXT NOT NULL,
            qty            INTEGER NOT NULL,
            avg_price      REAL NOT NULL,
            open_fee_total REAL NOT NULL DEFAULT 0,
            PRIMARY KEY (user_id, product),
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS paper_futures_orders (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id     INTEGER NOT NULL,
            product     TEXT NOT NULL,
            side        TEXT NOT NULL,
            action      TEXT NOT NULL,
            qty         INTEGER NOT NULL,
            price       REAL NOT NULL,
            open_price  REAL,
            fee         REAL NOT NULL,
            tax         REAL NOT NULL,
            net_amount  REAL NOT NULL,
            realized_pl REAL,
            created_at  REAL,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE INDEX IF NOT EXISTS idx_paper_futures_orders_user
            ON paper_futures_orders(user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS price_alerts (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id      INTEGER NOT NULL,
            ticker       TEXT NOT NULL,
            alert_type   TEXT NOT NULL,
            target_price REAL,
            scan_type    TEXT,
            active       INTEGER NOT NULL DEFAULT 1,
            triggered_at REAL,
            created_at   REAL NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE INDEX IF NOT EXISTS idx_price_alerts_user
            ON price_alerts(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_price_alerts_ticker
            ON price_alerts(ticker);

        CREATE TABLE IF NOT EXISTS paper_futures_conditional_orders (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id       INTEGER NOT NULL,
            product       TEXT NOT NULL,
            side          TEXT NOT NULL,
            action        TEXT NOT NULL,
            qty           INTEGER NOT NULL,
            trigger_price REAL NOT NULL,
            direction     TEXT NOT NULL,
            order_type    TEXT NOT NULL DEFAULT 'stop',
            status        TEXT NOT NULL DEFAULT 'pending',
            fail_reason   TEXT,
            created_at    REAL,
            triggered_at  REAL,
            user_note     TEXT DEFAULT '',
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE INDEX IF NOT EXISTS idx_pfco_pending
            ON paper_futures_conditional_orders(status, product);

        CREATE TABLE IF NOT EXISTS paper_conditional_orders (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id       INTEGER NOT NULL,
            ticker        TEXT NOT NULL,
            side          TEXT NOT NULL,
            lots          INTEGER NOT NULL,
            trigger_price REAL NOT NULL,
            direction     TEXT NOT NULL,
            order_type    TEXT NOT NULL DEFAULT 'stop',
            status        TEXT NOT NULL DEFAULT 'pending',
            fail_reason   TEXT,
            created_at    REAL,
            triggered_at  REAL,
            user_note     TEXT DEFAULT '',
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE INDEX IF NOT EXISTS idx_pco_pending
            ON paper_conditional_orders(status);

        CREATE TABLE IF NOT EXISTS news_summaries (
            date             TEXT PRIMARY KEY,
            summary          TEXT NOT NULL,
            stock_watch_json TEXT NOT NULL DEFAULT '[]',
            created_at       REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS claude_strategy_config (
            id         INTEGER PRIMARY KEY CHECK (id = 1),
            config_json TEXT NOT NULL,
            updated_at  REAL NOT NULL
        );

        -- 選股三型態（E）：證交所官方加權指數日 K，供大盤濾網 MA60 與對指數超額報酬（2016 年起）
        CREATE TABLE IF NOT EXISTS index_daily (
            date   TEXT PRIMARY KEY,
            open   REAL, high REAL, low REAL, close REAL
        );

        -- 指數當日分時走勢（收盤後存，盤前／休市顯示最近交易日走勢用；只留近 30 天）
        CREATE TABLE IF NOT EXISTS index_intraday (
            symbol     TEXT NOT NULL,   -- IX0001 加權、IX0043 櫃買
            date       TEXT NOT NULL,
            prev_close REAL,            -- 該日的昨收（走勢圖虛線基準）
            high REAL, low REAL,
            points     TEXT NOT NULL,   -- JSON：[{time, price, average, volume}]
            PRIMARY KEY (symbol, date)
        );

        -- 選股三型態：每日盤後掃描結果（API 只讀這張表，不在盤中即時全市場掃描）
        CREATE TABLE IF NOT EXISTS pattern_scan_results (
            scan_date   TEXT NOT NULL,   -- 掃描基準日（最近收盤日）
            pattern     TEXT NOT NULL,   -- pattern_y1 / pattern_y2 / pattern_y3
            ticker      TEXT NOT NULL,
            name        TEXT, exchange TEXT,
            close       REAL, change_pct REAL,
            score       INTEGER, vol_ratio REAL,
            reasons     TEXT,            -- JSON：入選理由逐條
            stop        REAL, stop_basis TEXT, target REAL,
            market_below_ma60 INTEGER,   -- Y4：訊號日指數收盤 < MA60
            PRIMARY KEY (scan_date, pattern, ticker)
        );
        -- 每次掃描一列（含 0 檔的日子），監控頁看「最後掃描日」靠這張表，跟有沒有訊號分開
        CREATE TABLE IF NOT EXISTS pattern_scan_runs (
            scan_date   TEXT PRIMARY KEY,
            finished_at TEXT,
            counts      TEXT,            -- JSON {pattern: 檔數}
            index_close REAL, index_ma60 REAL
        );
        -- 選股三型態回測結果（scripts/pattern_backtest.py 寫入，成績單與選股頁徽章讀這張表）
        CREATE TABLE IF NOT EXISTS pattern_backtest (
            pattern     TEXT PRIMARY KEY,
            result      TEXT NOT NULL,   -- JSON
            computed_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS monthly_revenue (
            ticker      TEXT NOT NULL,      -- 公司代號
            ym          TEXT NOT NULL,      -- 資料年月，西元 "2026-08"
            name        TEXT,
            industry    TEXT,               -- 產業別
            market      TEXT,               -- 'L' 上市 / 'O' 上櫃
            rev         INTEGER,            -- 當月營收（千元）
            rev_prev    INTEGER,            -- 上月營收
            rev_ly      INTEGER,            -- 去年當月營收
            mom_pct     REAL,               -- 月增率（官方已算好）
            yoy_pct     REAL,               -- 年增率（官方已算好）
            cum         INTEGER,            -- 今年累計營收
            cum_ly      INTEGER,            -- 去年累計營收
            cum_yoy_pct REAL,               -- 累計年增率
            memo        TEXT,
            PRIMARY KEY (ticker, ym)
        );

        CREATE INDEX IF NOT EXISTS idx_revenue_ym ON monthly_revenue(ym);
        CREATE INDEX IF NOT EXISTS idx_revenue_ticker ON monthly_revenue(ticker, ym DESC);
        """)
        # Migration: 舊版 DB 沒有 parent_industry 欄位
        try:
            conn.execute("ALTER TABLE stock_meta ADD COLUMN parent_industry TEXT")
        except Exception:
            pass
        # Migration: 舊版 watchlists 沒有 note 欄位
        try:
            conn.execute("ALTER TABLE watchlists ADD COLUMN note TEXT DEFAULT ''")
        except Exception:
            pass
        # Migration: 自選清單加分組欄位（固定10組，預設分組1）
        try:
            conn.execute("ALTER TABLE watchlists ADD COLUMN group_id INTEGER NOT NULL DEFAULT 1")
        except Exception:
            pass
        # Migration: 智慧單新增訂單類型（stop=觸價後市價成交／原本的行為，limit=用設定價格成交）
        try:
            conn.execute("ALTER TABLE paper_futures_conditional_orders ADD COLUMN order_type TEXT NOT NULL DEFAULT 'stop'")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE paper_conditional_orders ADD COLUMN order_type TEXT NOT NULL DEFAULT 'stop'")
        except Exception:
            pass
        # Migration: 股票模擬下單成交紀錄加「理由」欄位（Claude自動交易用，記錄為什麼下這筆單）
        try:
            conn.execute("ALTER TABLE paper_orders ADD COLUMN reason TEXT")
        except Exception:
            pass
        # Migration: 智慧單加使用者可自行輸入的備註欄位（跟系統的 fail_reason 分開）
        try:
            conn.execute("ALTER TABLE paper_futures_conditional_orders ADD COLUMN user_note TEXT DEFAULT ''")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE paper_conditional_orders ADD COLUMN user_note TEXT DEFAULT ''")
        except Exception:
            pass
        # Migration: 期貨部位加「累積未結算開倉手續費」欄位（建倉先不記一筆成交紀錄，
        # 等平倉時才把開倉+平倉手續費合併記一筆，減少歷史成交紀錄的筆數）
        try:
            conn.execute("ALTER TABLE paper_futures_positions ADD COLUMN open_fee_total REAL NOT NULL DEFAULT 0")
        except Exception:
            pass
        # Migration: 新聞摘要加「台股觀察個股清單」欄位（改用鉅亨網後直接用新聞自帶關聯個股，不用AI猜）
        try:
            conn.execute("ALTER TABLE news_summaries ADD COLUMN stock_watch_json TEXT NOT NULL DEFAULT '[]'")
        except Exception:
            pass
        # Migration: T3 新聞頁摘要記錄產生時的盤勢階段（盤前／盤中／盤後／休市），階段變了要重產
        try:
            conn.execute("ALTER TABLE news_summaries ADD COLUMN phase TEXT")
        except Exception:
            pass
        # Migration: V4 降級模板標記（核對沒過改用模板時為 1，之後每 10 分鐘自動重產，成功才換掉）
        try:
            conn.execute("ALTER TABLE news_summaries ADD COLUMN is_fallback INTEGER NOT NULL DEFAULT 0")
        except Exception:
            pass
        # Migration: 期貨成交紀錄加「成本價」欄位（平倉那筆紀錄順便存當初的建倉均價，
        # 不然只看得到平倉價跟已實現損益，看不出這趟交易的成本是多少）
        try:
            conn.execute("ALTER TABLE paper_futures_orders ADD COLUMN open_price REAL")
        except Exception:
            pass
        # Migration: 觀察名單異動事件加「來源」欄位（區分是「貼線觀察名單」還是
        # 「貼線噴出追蹤」的異動，週報才能分開兩個段落顯示）
        try:
            conn.execute("ALTER TABLE ema60_watch_events ADD COLUMN source TEXT NOT NULL DEFAULT 'watchlist'")
        except Exception:
            pass
        # Migration: candles 加預先算好的 EMA60 欄位，讓 scan_near_ema60 可以直接查表，
        # 不用每次掃描都重新用 400 天收盤價現場算一次（CPU 很貴，見 update_ema60）
        try:
            conn.execute("ALTER TABLE candles ADD COLUMN ema60 REAL")
        except Exception:
            pass


# ── stock_meta ──────────────────────────────────────────

def get_stock_meta(ticker: str, max_age_hours: float = 168) -> dict | None:
    """回傳快取的股票基本資料，預設 7 天內有效。"""
    with _conn() as conn:
        row = conn.execute(
            "SELECT name, industry, exchange, updated_at FROM stock_meta WHERE ticker=?",
            (ticker,)
        ).fetchone()
    if not row:
        return None
    if time.time() - row["updated_at"] > max_age_hours * 3600:
        return None
    return {"name": row["name"], "industry": row["industry"], "exchange": row["exchange"]}


def save_stock_meta(ticker: str, name: str | None, industry: str | None, exchange: str | None,
                    parent_industry: str | None = None):
    with _conn() as conn:
        conn.execute(
            "INSERT INTO stock_meta(ticker, name, industry, parent_industry, exchange, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(ticker) DO UPDATE SET "
            "name=excluded.name, industry=excluded.industry, exchange=excluded.exchange, "
            "updated_at=excluded.updated_at, "
            "parent_industry=COALESCE(excluded.parent_industry, stock_meta.parent_industry)",
            (ticker, name, industry, parent_industry, exchange, time.time())
        )


def bulk_save_stock_meta(records: list[tuple]):
    """批次寫入 (ticker, name, industry, parent_industry, exchange)，強制更新。"""
    now = time.time()
    with _conn() as conn:
        conn.executemany(
            "INSERT OR REPLACE INTO stock_meta"
            "(ticker, name, industry, parent_industry, exchange, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [(t, n, i, p, e, now) for t, n, i, p, e in records]
        )


# ── monthly_revenue 月營收 ──────────────────────────────

_REVENUE_COLS = ("ticker", "ym", "name", "industry", "market", "rev", "rev_prev",
                 "rev_ly", "mom_pct", "yoy_pct", "cum", "cum_ly", "cum_yoy_pct", "memo")


def bulk_save_monthly_revenue(records: list[dict]) -> int:
    """批次 upsert 月營收。records 為 dict，key 需含 _REVENUE_COLS。回傳寫入筆數。"""
    rows = [tuple(r.get(c) for c in _REVENUE_COLS) for r in records]
    with _conn() as conn:
        conn.executemany(
            f"INSERT OR REPLACE INTO monthly_revenue({','.join(_REVENUE_COLS)}) "
            f"VALUES ({','.join('?' * len(_REVENUE_COLS))})",
            rows,
        )
    return len(rows)


def get_revenue_months() -> list[str]:
    """回傳 DB 裡有資料的年月清單（新到舊）。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT DISTINCT ym FROM monthly_revenue ORDER BY ym DESC"
        ).fetchall()
    return [r["ym"] for r in rows]


def get_revenue_by_month(ym: str) -> list[dict]:
    """回傳某年月全部股票的月營收列。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT * FROM monthly_revenue WHERE ym=?", (ym,)
        ).fetchall()
    return [dict(r) for r in rows]


def get_ticker_revenue_history(ticker: str, limit: int = 12) -> list[dict]:
    """回傳單一 ticker 最近 limit 個月的營收（新到舊），給「近 12 月新高」判斷用。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ym, rev FROM monthly_revenue WHERE ticker=? ORDER BY ym DESC LIMIT ?",
            (ticker, limit),
        ).fetchall()
    return [dict(r) for r in rows]


def get_ticker_revenue_series(ticker: str, since_ym: str) -> list[dict]:
    """單一 ticker 從 since_ym 起的月營收（舊到新），給個股頁「月營收 vs 股價」圖用。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ym, rev, mom_pct, yoy_pct, cum_yoy_pct FROM monthly_revenue "
            "WHERE ticker=? AND ym>=? ORDER BY ym",
            (ticker, since_ym),
        ).fetchall()
    return [dict(r) for r in rows]


def get_parent_industry(ticker: str) -> str | None:
    """回傳 ticker 在 stock_meta 裡的 parent_industry（TWSE 大分類）。"""
    with _conn() as conn:
        row = conn.execute(
            "SELECT parent_industry FROM stock_meta WHERE ticker=?", (ticker,)
        ).fetchone()
    return row["parent_industry"] if row else None


def _get_parent_from_industry(industry: str) -> str | None:
    """從同一 industry 的任一筆取得 parent_industry（不需要 ticker）。"""
    with _conn() as conn:
        row = conn.execute(
            "SELECT parent_industry FROM stock_meta WHERE industry=? AND parent_industry IS NOT NULL LIMIT 1",
            (industry,)
        ).fetchone()
    return row["parent_industry"] if row else None


def get_all_db_tickers() -> list[str]:
    """回傳 stock_meta 中所有有 K 線資料的 ticker。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT DISTINCT ticker FROM candles ORDER BY ticker"
        ).fetchall()
    return [r["ticker"] for r in rows]


def get_all_db_tickers_with_meta() -> list[dict]:
    """回傳所有有 K 線的 ticker 及其 name、exchange、parent_industry。"""
    with _conn() as conn:
        rows = conn.execute("""
            SELECT c.ticker, m.name, m.exchange, m.parent_industry
            FROM (SELECT DISTINCT ticker FROM candles) c
            LEFT JOIN stock_meta m ON c.ticker = m.ticker
            ORDER BY c.ticker
        """).fetchall()
    return [dict(r) for r in rows]


def get_tickers_by_industry(industry: str, exclude_ticker: str | None = None) -> list[str]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker FROM stock_meta WHERE industry=? AND ticker!=? ORDER BY ticker",
            (industry, exclude_ticker or "")
        ).fetchall()
    return [r["ticker"] for r in rows]


def get_industry_stocks_with_price(industry: str, exclude_ticker: str | None = None,
                                   limit: int = 40, use_parent: bool = False) -> list[dict]:
    """從 DB 直接回傳同產業股票 + 最新收盤價，不打外部 API。
    use_parent=True 時改查 parent_industry 欄位（大分類）。
    """
    col = "parent_industry" if use_parent else "industry"
    with _conn() as conn:
        rows = conn.execute(f"""
            SELECT m.ticker, m.name, m.exchange, m.industry,
                   c.close AS price, c.date AS price_date
            FROM stock_meta m
            LEFT JOIN (
                SELECT ticker, close, date
                FROM candles
                WHERE (ticker, date) IN (
                    SELECT ticker, MAX(date) FROM candles GROUP BY ticker
                )
            ) c ON m.ticker = c.ticker
            WHERE m.{col} = ? AND m.ticker != ?
            ORDER BY c.close DESC
            LIMIT ?
        """, (industry, exclude_ticker or "", limit)).fetchall()
    return [dict(r) for r in rows]


# ── candles ─────────────────────────────────────────────

def get_all_candles_in_range(from_date: str, to_date: str) -> dict[str, list[dict]]:
    """一次取出所有 ticker 在日期範圍內的 K 線，回傳 {ticker: [candle,...]}。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, date, close, volume FROM candles "
            "WHERE date>=? AND date<=? ORDER BY ticker, date",
            (from_date, to_date)
        ).fetchall()
    result: dict[str, list] = {}
    for r in rows:
        d = dict(r)
        result.setdefault(d["ticker"], []).append(d)
    return result


def get_candles(ticker: str, from_date: str, to_date: str) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT date, open, high, low, close, volume, ema60 FROM candles "
            "WHERE ticker=? AND date>=? AND date<=? ORDER BY date",
            (ticker, from_date, to_date)
        ).fetchall()
    return [dict(r) for r in rows]


def save_ema60(ticker: str, date_ema_pairs: list[tuple]) -> None:
    """寫入預先算好的 EMA60（見 stock_data.update_ema60）。date_ema_pairs 是
    [(date, ema60_value), ...]，只更新已存在的 (ticker, date) 列，不新增列。
    """
    if not date_ema_pairs:
        return
    with _conn() as conn:
        conn.executemany(
            "UPDATE candles SET ema60=? WHERE ticker=? AND date=?",
            [(ema, ticker, d) for d, ema in date_ema_pairs],
        )


def save_candles(ticker: str, records: list[dict]):
    if not records:
        return
    with _conn() as conn:
        conn.executemany(
            "INSERT OR REPLACE INTO candles(ticker, date, open, high, low, close, volume) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                (ticker, r["date"], r.get("open"), r.get("high"),
                 r.get("low"), r.get("close"), r.get("volume"))
                for r in records if r.get("date")
            ]
        )


def is_candles_fresh(ticker: str, from_date: str, to_date: str) -> bool:
    """判斷 DB 裡的 K 線是否夠新（最新一筆在 3 個自然日內）。"""
    with _conn() as conn:
        row = conn.execute(
            "SELECT MAX(date) as latest FROM candles WHERE ticker=? AND date>=? AND date<=?",
            (ticker, from_date, to_date)
        ).fetchone()
    if not row or not row["latest"]:
        return False
    latest = datetime.strptime(row["latest"], "%Y-%m-%d").date()
    return (datetime.now().date() - latest).days <= 3


def get_first_candle_date(ticker: str) -> str | None:
    """該檔在 DB 的第一根日 K（= 掛牌日，興櫃期間不存）。走 (ticker, date) 主鍵。"""
    with _conn() as conn:
        return conn.execute("SELECT MIN(date) AS d FROM candles WHERE ticker=?", (ticker,)).fetchone()["d"]


def get_latest_candle_date() -> str | None:
    """用台積電的最新日期代表全市場：走 (ticker, date) 主鍵，毫秒級；
    全表 MAX(date) 沒有 date 索引會掃幾百萬列，不適合給每 5 分鐘一次的健康檢查用。"""
    with _conn() as conn:
        return conn.execute("SELECT MAX(date) AS d FROM candles WHERE ticker='2330'").fetchone()["d"]


# ── institutional_trades（三大法人買賣超）─────────────────

def save_institutional_trades(records: list[dict]):
    if not records:
        return
    with _conn() as conn:
        conn.executemany(
            "INSERT OR REPLACE INTO institutional_trades"
            "(ticker, date, foreign_net, trust_net, dealer_net, total_net) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [
                (r["ticker"], r["date"], r.get("foreign_net"),
                 r.get("trust_net"), r.get("dealer_net"), r.get("total_net"))
                for r in records if r.get("ticker") and r.get("date")
            ]
        )


def save_market_institutional(day: str, twse: dict, tpex: dict):
    """存一天的全市場三大法人買賣超金額（元）；上市、上櫃都要有才存，避免存到只有一半的資料。"""
    with _conn() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO market_institutional VALUES (?, ?, ?, ?, ?, ?, ?)",
            (day, twse["foreign"], twse["trust"], twse["dealer"], tpex["foreign"], tpex["trust"], tpex["dealer"]),
        )


def get_market_institutional_rows(since: str) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT * FROM market_institutional WHERE date>=? ORDER BY date", (since,)
        ).fetchall()
    return [dict(r) for r in rows]


def save_futures_inst_positions(day: str, foreign: int, trust: int, dealer: int):
    with _conn() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO futures_inst_positions VALUES (?, ?, ?, ?)",
            (day, foreign, trust, dealer),
        )


def get_futures_inst_positions(limit: int = 30) -> list[dict]:
    """最近 limit 天，日期由舊到新。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT * FROM futures_inst_positions ORDER BY date DESC LIMIT ?", (limit,)
        ).fetchall()
    return [
        {"date": r["date"], "foreign": r["foreign_net"], "trust": r["trust_net"], "dealer": r["dealer_net"]}
        for r in reversed(rows)
    ]


def save_market_holidays(rows: list[tuple]):
    """rows: (date, name, description, is_closed, fetched_at)"""
    with _conn() as conn:
        conn.executemany("INSERT OR REPLACE INTO market_holidays VALUES (?, ?, ?, ?, ?)", rows)


def get_market_holidays(year: int) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT * FROM market_holidays WHERE date LIKE ? ORDER BY date", (f"{year}-%",)
        ).fetchall()
    return [dict(r) for r in rows]


def get_latest_candle_date() -> str | None:
    """DB 日 K 最新日期＝從 DB 掃描的結果所依據的收盤日（A4 scan_date）。"""
    with _conn() as conn:
        row = conn.execute("SELECT MAX(date) AS d FROM candles WHERE ticker='2330'").fetchone()
    return row["d"] if row else None


def get_day_change_pct(ticker: str, day: str) -> float | None:
    """某檔在 day（含）以前最後一根日 K 的漲跌幅（%），用 DB 原始收盤價。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT close FROM candles WHERE ticker=? AND date<=? ORDER BY date DESC LIMIT 2", (ticker, day)
        ).fetchall()
    if len(rows) < 2 or not rows[1]["close"]:
        return None
    return round((rows[0]["close"] - rows[1]["close"]) / rows[1]["close"] * 100, 2)


def get_institutional_market_counts(since: str) -> dict[str, tuple[int, int]]:
    """回傳 since（含）之後每個日期的（上市筆數, 上櫃筆數），用來判斷哪個市場哪天缺資料。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT i.date, "
            "SUM(CASE WHEN m.exchange='TW' THEN 1 ELSE 0 END), "
            "SUM(CASE WHEN m.exchange='TWO' THEN 1 ELSE 0 END) "
            "FROM institutional_trades i LEFT JOIN stock_meta m ON m.ticker=i.ticker "
            "WHERE i.date>=? GROUP BY i.date",
            (since,)
        ).fetchall()
    return {r[0]: (r[1] or 0, r[2] or 0) for r in rows}


def get_all_institutional_trades_in_range(from_date: str, to_date: str) -> dict[str, list[dict]]:
    """一次取出所有 ticker 在日期範圍內的三大法人買賣超，回傳 {ticker: [record,...]}（依日期由舊到新）。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, date, foreign_net, trust_net, dealer_net, total_net "
            "FROM institutional_trades WHERE date>=? AND date<=? ORDER BY ticker, date",
            (from_date, to_date)
        ).fetchall()
    result: dict[str, list] = {}
    for r in rows:
        result.setdefault(r["ticker"], []).append(dict(r))
    return result


def get_institutional_trades_for_ticker(ticker: str, from_date: str, to_date: str) -> list[dict]:
    """取單一股票在日期範圍內的三大法人買賣超（依日期由舊到新）。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT date, foreign_net, trust_net, dealer_net, total_net "
            "FROM institutional_trades WHERE ticker=? AND date>=? AND date<=? ORDER BY date",
            (ticker, from_date, to_date)
        ).fetchall()
    return [dict(r) for r in rows]


# ── fundamentals（本益比/殖利率/股價淨值比）────────────────

def save_fundamentals(records: list[dict]):
    if not records:
        return
    with _conn() as conn:
        conn.executemany(
            "INSERT OR REPLACE INTO fundamentals"
            "(ticker, date, pe_ratio, dividend_yield, pb_ratio) "
            "VALUES (?, ?, ?, ?, ?)",
            [
                (r["ticker"], r["date"], r.get("pe_ratio"), r.get("dividend_yield"), r.get("pb_ratio"))
                for r in records if r.get("ticker") and r.get("date")
            ]
        )


def get_all_latest_fundamentals() -> dict[str, dict]:
    """一次取出全市場各 ticker 最新一筆基本面資料，供 screen_stocks 全市場掃描用。"""
    with _conn() as conn:
        rows = conn.execute("""
            SELECT f.ticker, f.pe_ratio, f.dividend_yield, f.pb_ratio
            FROM fundamentals f
            INNER JOIN (
                SELECT ticker, MAX(date) AS max_date FROM fundamentals GROUP BY ticker
            ) latest ON f.ticker = latest.ticker AND f.date = latest.max_date
        """).fetchall()
    return {r["ticker"]: dict(r) for r in rows}


def get_latest_fundamentals(ticker: str) -> dict | None:
    """取單一股票最新一筆基本面資料，供個股頁用。"""
    with _conn() as conn:
        row = conn.execute(
            "SELECT date, pe_ratio, dividend_yield, pb_ratio FROM fundamentals "
            "WHERE ticker=? ORDER BY date DESC LIMIT 1",
            (ticker,)
        ).fetchone()
    return dict(row) if row else None


# ── margin_trading（融資融券）───────────────────────────────

def save_margin_trading(records: list[dict]):
    if not records:
        return
    with _conn() as conn:
        conn.executemany(
            "INSERT OR REPLACE INTO margin_trading"
            "(ticker, date, margin_balance, margin_quota, short_balance, short_quota) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [
                (r["ticker"], r["date"], r.get("margin_balance"), r.get("margin_quota"),
                 r.get("short_balance"), r.get("short_quota"))
                for r in records if r.get("ticker") and r.get("date")
            ]
        )


def get_latest_margin_trading(ticker: str) -> dict | None:
    """取單一股票最新一筆融資融券資料，供個股頁用。"""
    with _conn() as conn:
        row = conn.execute(
            "SELECT date, margin_balance, margin_quota, short_balance, short_quota FROM margin_trading "
            "WHERE ticker=? ORDER BY date DESC LIMIT 1",
            (ticker,)
        ).fetchone()
    return dict(row) if row else None


# ── scan_signals（快速篩選訊號成效追蹤）───────────────────

def save_scan_signals(records: list[dict]):
    """記錄快篩命中的股票快照。INSERT OR IGNORE：同股票同篩選同天已存在就不重複寫入。"""
    if not records:
        return
    with _conn() as conn:
        conn.executemany(
            "INSERT OR IGNORE INTO scan_signals"
            "(ticker, name, scan_type, signal_date, signal_price) "
            "VALUES (?, ?, ?, ?, ?)",
            [
                (r["ticker"], r.get("name", ""), r["scan_type"], r["signal_date"], r.get("signal_price"))
                for r in records if r.get("ticker") and r.get("scan_type") and r.get("signal_date")
            ]
        )


def get_signals_pending_evaluation() -> list[dict]:
    """撈還沒算出 20 日報酬率的訊號（不論訊號日多久以前，實際夠不夠交易日由呼叫端用K棒數判斷）。
    不能加筆數上限：每天新增上百筆、每筆要滿 20 個交易日才離開名單，曾經 LIMIT 500 被最舊
    幾天的訊號佔滿，較新的訊號連 5 日報酬都輪不到算。
    """
    with _conn() as conn:
        rows = conn.execute(
            "SELECT id, ticker, scan_type, signal_date, signal_price FROM scan_signals "
            "WHERE return_20d IS NULL ORDER BY signal_date"
        ).fetchall()
    return [dict(r) for r in rows]


def update_signal_returns(signal_id: int, return_5d: float | None, return_10d: float | None, return_20d: float | None):
    """只更新算得出來的欄位（傳 None 的欄位維持原值），因為 5/10/20 日往往不是同時到達。"""
    with _conn() as conn:
        conn.execute(
            "UPDATE scan_signals SET "
            "return_5d=COALESCE(?, return_5d), "
            "return_10d=COALESCE(?, return_10d), "
            "return_20d=COALESCE(?, return_20d) "
            "WHERE id=?",
            (return_5d, return_10d, return_20d, signal_id)
        )


def get_scan_signal_stats(scan_type: str, since_date: str) -> list[dict]:
    """撈某篩選類型、20日報酬率已算出（代表可完整評估）的訊號，供統計勝率/平均報酬用。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, name, signal_date, signal_price, return_5d, return_10d, return_20d "
            "FROM scan_signals WHERE scan_type=? AND signal_date>=? AND return_20d IS NOT NULL "
            "ORDER BY signal_date",
            (scan_type, since_date)
        ).fetchall()
    return [dict(r) for r in rows]


def get_recent_scan_signals(scan_type: str, since_date: str, limit: int = 100) -> list[dict]:
    """撈某篩選類型近期的訊號快照，不論5/10/20日報酬率算出來沒（供「噴出後繼續追蹤」這類
    畫面用，跟 get_scan_signal_stats 不同——那個只看已經滿20個交易日、可完整評估的）。
    """
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, name, signal_date, signal_price, return_5d, return_10d, return_20d "
            "FROM scan_signals WHERE scan_type=? AND signal_date>=? "
            "ORDER BY signal_date DESC LIMIT ?",
            (scan_type, since_date, limit)
        ).fetchall()
    return [dict(r) for r in rows]


def get_market_forward_returns(since_date: str) -> dict[str, dict]:
    """全市場等權平均的「之後第5/10/20個交易日」報酬率（%），依日期回傳，當訊號成效的大盤基準。
    LEAD 位移跟 signal_tracking.evaluate_pending_signals 取樣一致（第N個交易日收盤）。
    檔數太少的日期（資料還沒補齊）不算，避免基準被少數股票帶偏。
    """
    with _conn() as conn:
        rows = conn.execute(
            """
            SELECT date, COUNT(f20) AS n,
                   AVG(f5) * 100 AS m5, AVG(f10) * 100 AS m10, AVG(f20) * 100 AS m20
            FROM (
                SELECT date,
                       LEAD(close, 5)  OVER w / close - 1 AS f5,
                       LEAD(close, 10) OVER w / close - 1 AS f10,
                       LEAD(close, 20) OVER w / close - 1 AS f20
                FROM candles
                WHERE date >= ? AND close > 0
                WINDOW w AS (PARTITION BY ticker ORDER BY date)
            )
            GROUP BY date
            HAVING COUNT(f5) >= 500
            """,
            (since_date,)
        ).fetchall()
    return {r["date"]: {"m5": r["m5"], "m10": r["m10"], "m20": r["m20"] if r["n"] >= 500 else None}
            for r in rows}


def get_scan_signal_daily_counts(days: int = 14) -> list[dict]:
    """近N天每日 MA黏合/週漲幅急漲 訊號筆數，缺的日期補0，方便畫圖時看出斷更。"""
    scan_types = ["bird_beak", "weekly_surge"]
    since = (datetime.now() - timedelta(days=days - 1)).strftime("%Y-%m-%d")
    with _conn() as conn:
        rows = conn.execute(
            "SELECT signal_date, scan_type, COUNT(*) AS cnt FROM scan_signals "
            "WHERE signal_date >= ? AND scan_type IN ({}) "
            "GROUP BY signal_date, scan_type".format(",".join("?" * len(scan_types))),
            (since, *scan_types)
        ).fetchall()
    by_date = {}
    for r in rows:
        by_date.setdefault(r["signal_date"], {})[r["scan_type"]] = r["cnt"]
    result = []
    for i in range(days):
        d = (datetime.now() - timedelta(days=days - 1 - i)).strftime("%Y-%m-%d")
        row = {"date": d}
        for st in scan_types:
            row[st] = by_date.get(d, {}).get(st, 0)
        result.append(row)
    return result


_TABLE_SIZES_CACHE: dict = {"at": 0.0, "data": None}
_TABLE_SIZES_TTL = 3600   # dbstat 掃全庫要 5 秒以上，空間佔比變化慢，快取 1 小時


def get_db_table_sizes(top_n: int = 6) -> list[dict]:
    """DB 各資料表實際佔用空間（用 dbstat 虛擬表算頁面大小，索引併入所屬資料表，不單獨列出），供圓餅圖用。"""
    c = _TABLE_SIZES_CACHE
    if c["data"] is not None and time.time() - c["at"] < _TABLE_SIZES_TTL:
        return c["data"]
    c["data"], c["at"] = _compute_db_table_sizes(top_n), time.time()
    return c["data"]


def _compute_db_table_sizes(top_n: int) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT COALESCE(m.tbl_name, d.name) AS name, SUM(d.pgsize) AS bytes "
            "FROM dbstat d LEFT JOIN sqlite_master m ON m.name = d.name "
            "WHERE d.name NOT LIKE 'sqlite_%' "
            "GROUP BY COALESCE(m.tbl_name, d.name) ORDER BY bytes DESC"
        ).fetchall()
    rows = [dict(r) for r in rows]
    top, rest = rows[:top_n], rows[top_n:]
    result = [{"name": r["name"], "mb": round(r["bytes"] / 1024 / 1024, 2)} for r in top]
    if rest:
        result.append({"name": "其他", "mb": round(sum(r["bytes"] for r in rest) / 1024 / 1024, 2)})
    return result


# X2：各訊號由哪支排程產生（沒列的都是 daily_update）
_SCAN_JOB = {
    "weekly_surge": "weekly_scan",
    "tmf_ema126_touch": "futures_ema_alert_check",
    "tmf_15m_below_ema60": "futures_ema_alert_check",
}


def get_system_status() -> dict:
    """系統監控用：各資料表最新日期 + 掃描訊號最新狀態 + 近期趨勢 + DB 空間佔比。"""
    with _conn() as conn:
        candles_latest = conn.execute("SELECT MAX(date) AS d FROM candles").fetchone()["d"]
        inst_latest = conn.execute("SELECT MAX(date) AS d FROM institutional_trades").fetchone()["d"]
        news_latest = conn.execute("SELECT MAX(date) AS d FROM news_summaries").fetchone()["d"]
        scan_rows = conn.execute(
            "SELECT scan_type, MAX(signal_date) AS latest_date, "
            "COUNT(CASE WHEN signal_date = (SELECT MAX(s2.signal_date) FROM scan_signals s2 "
            "WHERE s2.scan_type = scan_signals.scan_type) THEN 1 END) AS latest_count "
            "FROM scan_signals GROUP BY scan_type"
        ).fetchall()
    jobs = get_job_runs_summary()
    job_map = {j["job"]: j for j in jobs}
    scans = []
    for r in scan_rows:
        d = dict(r)
        # X2：「最近訊號日」舊不代表沒掃描——對照負責的排程：失敗就標失敗，成功就是「無新訊號」
        job = _SCAN_JOB.get(d["scan_type"], "daily_update")
        j = job_map.get(job) or {}
        d["job"] = job
        d["job_last_run"] = j.get("last_started_at")
        if j.get("last_status") == "failed":
            d["status"] = "failed"
            d["status_text"] = f"排程失敗（{job}）"
        elif d["latest_date"] and candles_latest and d["latest_date"] >= candles_latest:
            d["status"] = "fresh"
            d["status_text"] = "最新"
        else:
            run = (j.get("last_started_at") or "")[5:10].replace("-", "/")
            d["status"] = "no_signal"
            d["status_text"] = f"無新訊號（{job} 正常執行{('，最後 ' + run) if run else ''}）"
        scans.append(d)
    hol = job_map.get("holiday_update") or {}
    # 選股三型態盤後掃描：最後掃描基準日落後 DB 最新收盤日幾個交易日（≥2 或排程失敗 → 監控頁標警示）
    pscan = get_pattern_scan_last_run()
    pscan_date = pscan["scan_date"] if pscan else None
    lag = None   # 從沒掃過不算「落後」，前端顯示「尚未執行」
    if pscan_date and candles_latest:
        with _conn() as conn:
            lag = conn.execute("SELECT COUNT(*) AS n FROM candles WHERE ticker='2330' AND date > ?",
                               (pscan_date,)).fetchone()["n"]
    pj = job_map.get("pattern_scan") or {}
    return {
        "data_freshness": {
            "candles": candles_latest,
            "institutional_trades": inst_latest,
            "news_summaries": news_latest,
            # X2：休市日曆抓取失敗時沿用上一份，這裡標最後成功日與目前狀態
            "holiday_calendar": (hol.get("last_success_at") or "")[:10] or None,
            "holiday_calendar_stale": hol.get("last_status") == "failed",
            "pattern_scan": pscan_date,
            "pattern_scan_lag": lag,
            "pattern_scan_stale": bool(pj.get("last_status") == "failed" or (lag is not None and lag >= 2)),
        },
        "scan_base_date": candles_latest,
        "scans": scans,
        "jobs": jobs,
        "daily_scan_counts": get_scan_signal_daily_counts(),
        "table_sizes": get_db_table_sizes(),
        "db_size_mb": round(DB_PATH.stat().st_size / 1024 / 1024, 1),
    }


# ── job_runs（排程執行紀錄，1.4）────────────────────────────
# 由 ops/job_runner.py 在每支排程開始／結束時寫入；排程本身不必改。
# 高頻排程（每 2 分鐘）一天約一千多筆，成功紀錄保留 30 天、失敗保留 90 天，量很小。

JOB_RUNS_DDL = """
CREATE TABLE IF NOT EXISTS job_runs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    job          TEXT NOT NULL,
    started_at   TEXT NOT NULL,          -- 台灣時間 ISO 字串
    finished_at  TEXT,
    status       TEXT NOT NULL,          -- running / success / warning / failed
    exit_code    INTEGER,
    duration_s   REAL,
    rows         INTEGER,                -- 腳本用 JOB_RESULT rows=N 回報；沒回報就是 NULL
    message      TEXT                    -- 失敗時的輸出尾段、warning 原因
);
CREATE INDEX IF NOT EXISTS idx_job_runs_job_started ON job_runs(job, started_at);
"""


def _ensure_job_runs_cols(conn):
    """X2：舊表補 steps 欄（各步驟耗時 JSON）。"""
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(job_runs)").fetchall()}
    if "steps" not in cols:
        conn.execute("ALTER TABLE job_runs ADD COLUMN steps TEXT")


def ensure_job_runs_table():
    with _conn() as conn:
        conn.executescript(JOB_RUNS_DDL)
        _ensure_job_runs_cols(conn)


def record_job_start(job: str, started_at: str) -> int:
    with _conn() as conn:
        cur = conn.execute(
            "INSERT INTO job_runs(job, started_at, status) VALUES (?, ?, 'running')", (job, started_at)
        )
        return cur.lastrowid


def record_job_finish(run_id: int, finished_at: str, status: str, exit_code: int,
                      duration_s: float, rows: int | None, message: str | None, steps: str | None = None):
    with _conn() as conn:
        _ensure_job_runs_cols(conn)
        conn.execute(
            "UPDATE job_runs SET finished_at=?, status=?, exit_code=?, duration_s=?, rows=?, message=?, steps=? WHERE id=?",
            (finished_at, status, exit_code, round(duration_s, 1), rows, message, steps, run_id),
        )


def get_previous_job_status(job: str, before_id: int) -> str | None:
    with _conn() as conn:
        row = conn.execute(
            "SELECT status FROM job_runs WHERE job=? AND id<? AND status!='running' ORDER BY id DESC LIMIT 1",
            (job, before_id),
        ).fetchone()
    return row["status"] if row else None


def prune_job_runs(now_iso_minus_30d: str, now_iso_minus_90d: str):
    with _conn() as conn:
        conn.execute("DELETE FROM job_runs WHERE status IN ('success','warning') AND started_at < ?", (now_iso_minus_30d,))
        conn.execute("DELETE FROM job_runs WHERE started_at < ?", (now_iso_minus_90d,))


def get_job_runs_summary() -> list[dict]:
    """每支排程：最後一次執行、最後一次成功、近 24 小時失敗次數。給監控頁與 /api/system/health 用。"""
    with _conn() as conn:
        conn.executescript(JOB_RUNS_DDL)
        _ensure_job_runs_cols(conn)
        rows = conn.execute("""
            SELECT j.job,
                   last.steps       AS last_steps,
                   last.exit_code   AS last_exit_code,
                   last.started_at  AS last_started_at,
                   last.finished_at AS last_finished_at,
                   last.status      AS last_status,
                   last.duration_s  AS last_duration_s,
                   last.rows        AS last_rows,
                   last.message     AS last_message,
                   (SELECT MAX(started_at) FROM job_runs s WHERE s.job=j.job AND s.status IN ('success','warning')) AS last_success_at,
                   (SELECT COUNT(*) FROM job_runs f WHERE f.job=j.job AND f.status='failed'
                       AND f.started_at >= strftime('%Y-%m-%dT%H:%M:%S', 'now', '+8 hours', '-1 day')) AS failed_24h
            FROM (SELECT job, MAX(id) AS last_id FROM job_runs GROUP BY job) j
            JOIN job_runs last ON last.id = j.last_id
            ORDER BY j.job
        """).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        # X2：錯誤原文可能含 traceback 與伺服器路徑；回傳一句話摘要＋遮掉路徑的原文（前端預設收合）
        d["error_summary"] = _job_error_summary(d) if d["last_status"] in ("failed", "warning") else None
        d["last_message"] = _mask_paths(d["last_message"])
        try:
            d["last_steps"] = json.loads(d["last_steps"]) if d["last_steps"] else None
        except ValueError:
            d["last_steps"] = None
        out.append(d)
    return out


_PATH_RE = re.compile(r"(/home|/Users|/root|/opt|/usr|/var|/tmp)/[^\s\"'<>]*")


def _mask_paths(text: str | None) -> str | None:
    """把絕對路徑換成檔名，例如 /home/x/stock-app/backend/app/db.py → …/db.py"""
    if not text:
        return text
    return _PATH_RE.sub(lambda m: "…/" + m.group(0).rstrip("/").rsplit("/", 1)[-1], text)


def _job_error_summary(row: dict) -> str:
    """排程失敗原因歸類成一句話（哪個排程、何時、原因類別）。"""
    msg = row.get("last_message") or ""
    if re.search(r"NameResolution|name resolution|Name or service not known|getaddrinfo|Network is unreachable|No route to host", msg):
        cause = "網路／DNS 無法連線（主機當時可能斷網）"
    elif re.search(r"timed? ?out|Timeout|ReadTimeout|ConnectTimeout", msg, re.I):
        cause = "連線逾時（資料來源回應太慢）"
    elif re.search(r"\b(4\d\d|5\d\d)\b.*(Error|error|錯誤)|HTTPError|status code", msg):
        cause = "資料來源回傳錯誤（HTTP 錯誤碼）"
    elif row.get("last_status") == "warning":
        cause = msg or "部分步驟失敗"
    else:
        lines = [l.strip() for l in msg.splitlines() if l.strip() and not l.startswith(("Traceback", "  "))]
        last = _mask_paths(lines[-1]) if lines else ""
        cause = f"執行錯誤（exit={row.get('last_exit_code')}）{('：' + last[:80]) if last else ''}"
    when = (row.get("last_started_at") or "")[5:16].replace("T", " ").replace("-", "/")
    return f"{row['job']} {when} {'失敗' if row.get('last_status') == 'failed' else '部分失敗'}：{cause}"


# ── ema60_watchlist（EMA60近線候選觀察名單→等噴出訊號）──────

def upsert_ema60_watch(ticker: str, name: str, date_str: str, price: float | None) -> bool:
    """新股票：first_seen/last_seen 都設今天，回傳 True（這次是新加入）。
    已存在：只更新 last_seen（first_seen/entry_price 不變），回傳 False。
    """
    with _conn() as conn:
        existing = conn.execute("SELECT 1 FROM ema60_watchlist WHERE ticker=?", (ticker,)).fetchone()
        conn.execute(
            "INSERT INTO ema60_watchlist(ticker, name, first_seen_date, last_seen_date, entry_price) "
            "VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(ticker) DO UPDATE SET last_seen_date=excluded.last_seen_date",
            (ticker, name, date_str, date_str, price)
        )
    return existing is None


def get_ema60_watchlist() -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, name, first_seen_date, last_seen_date, entry_price FROM ema60_watchlist"
        ).fetchall()
    return [dict(r) for r in rows]


def remove_ema60_watch(tickers: list[str]):
    """噴出訊號已觸發，從觀察名單移除（任務結束，不重複通知）。"""
    if not tickers:
        return
    with _conn() as conn:
        conn.executemany("DELETE FROM ema60_watchlist WHERE ticker=?", [(t,) for t in tickers])


def prune_stale_ema60_watch(cutoff_date: str) -> list[dict]:
    """清掉太久沒再出現在EMA60近線名單裡、也一直沒噴出的股票（型態已失效）。回傳被清掉的 {ticker, name} 清單。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, name FROM ema60_watchlist WHERE last_seen_date < ?", (cutoff_date,)
        ).fetchall()
        removed = [dict(r) for r in rows]
        if removed:
            conn.executemany("DELETE FROM ema60_watchlist WHERE ticker=?", [(r["ticker"],) for r in removed])
    return removed


def log_ema60_watch_events(events: list[dict]):
    """記錄觀察名單／噴出追蹤清單的加入/移除事件，供週報彙整用。
    events: [{"ticker","name","event_type":"added"/"removed","reason":str|None,
              "source":"watchlist"/"breakout_tracking"（預設watchlist）,"event_date"}]
    """
    if not events:
        return
    with _conn() as conn:
        conn.executemany(
            "INSERT INTO ema60_watch_events(ticker, name, event_type, reason, source, event_date, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            [(e["ticker"], e.get("name", ""), e["event_type"], e.get("reason"),
              e.get("source", "watchlist"), e["event_date"], time.time())
             for e in events]
        )


def get_ema60_watch_events(since_date: str) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, name, event_type, reason, source, event_date FROM ema60_watch_events "
            "WHERE event_date>=? ORDER BY event_date, ticker",
            (since_date,)
        ).fetchall()
    return [dict(r) for r in rows]


def mark_ema60_breakout_invalidated(pairs: list[tuple[str, str]]):
    """標記「貼線噴出追蹤」清單裡某筆訊號已失效（EMA10跌破EMA60），
    之後追蹤清單不再顯示它，但不動 scan_signals 本身——5/10/20日報酬率統計要用
    全部訊號（含失效的）才不會有存活者偏誤，讓勝率看起來比實際更好。
    """
    if not pairs:
        return
    with _conn() as conn:
        conn.executemany(
            "INSERT OR IGNORE INTO ema60_breakout_invalidated(ticker, signal_date) VALUES (?, ?)",
            pairs
        )


def get_ema60_breakout_invalidated(since_date: str) -> set:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, signal_date FROM ema60_breakout_invalidated WHERE signal_date>=?",
            (since_date,)
        ).fetchall()
    return {(r["ticker"], r["signal_date"]) for r in rows}


# ── futures_candles ─────────────────────────────────────

def save_futures_candles(symbol: str, timeframe: str, candles: list[dict]):
    """存入期貨盤中 K 棒（INSERT OR REPLACE）。"""
    if not candles:
        return
    with _conn() as conn:
        conn.executemany(
            "INSERT OR REPLACE INTO futures_candles"
            "(symbol, timeframe, time, open, high, low, close, volume) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (symbol, timeframe, c["time"],
                 c.get("open"), c.get("high"), c.get("low"), c.get("close"), c.get("volume", 0))
                for c in candles
            ]
        )


def get_futures_candles_db(symbol: str, timeframe: str, limit: int = 3000) -> list[dict]:
    """從 DB 取期貨歷史 K 棒，由舊到新排序。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT time, open, high, low, close, volume FROM futures_candles "
            "WHERE symbol=? AND timeframe=? ORDER BY time DESC LIMIT ?",
            (symbol, timeframe, limit)
        ).fetchall()
    return [dict(r) for r in reversed(rows)]


# ── users ────────────────────────────────────────────────

def create_user(username: str, password_hash: str) -> int:
    with _conn() as conn:
        cur = conn.execute(
            "INSERT INTO users(username, password_hash, created_at) VALUES (?, ?, ?)",
            (username, password_hash, time.time())
        )
        return cur.lastrowid


def get_user_by_username(username: str) -> dict | None:
    with _conn() as conn:
        row = conn.execute(
            "SELECT id, username, password_hash, created_at FROM users WHERE username=?", (username,)
        ).fetchone()
    return dict(row) if row else None


def get_user_by_id(user_id: int) -> dict | None:
    with _conn() as conn:
        row = conn.execute(
            "SELECT id, username FROM users WHERE id=?", (user_id,)
        ).fetchone()
    return dict(row) if row else None


def get_all_users() -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT id, username, created_at FROM users ORDER BY created_at"
        ).fetchall()
    return [dict(r) for r in rows]


def update_user_password(user_id: int, password_hash: str):
    with _conn() as conn:
        conn.execute(
            "UPDATE users SET password_hash=? WHERE id=?",
            (password_hash, user_id)
        )


def delete_user(user_id: int):
    with _conn() as conn:
        conn.execute("DELETE FROM watchlists WHERE user_id=?", (user_id,))
        conn.execute("DELETE FROM users WHERE id=?", (user_id,))


# ── watchlists ───────────────────────────────────────────

def get_watchlist(user_id: int) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, note, added_at, group_id FROM watchlists WHERE user_id=? ORDER BY added_at DESC",
            (user_id,)
        ).fetchall()
    return [
        {"ticker": r["ticker"], "note": r["note"] or "", "added_at": r["added_at"], "group_id": r["group_id"] or 1}
        for r in rows
    ]


def update_watchlist_note(user_id: int, ticker: str, note: str):
    with _conn() as conn:
        conn.execute(
            "UPDATE watchlists SET note=? WHERE user_id=? AND ticker=?",
            (note, user_id, ticker)
        )


def add_to_watchlist(user_id: int, ticker: str, group_id: int = 1):
    with _conn() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO watchlists(user_id, ticker, added_at, group_id) VALUES (?, ?, ?, ?)",
            (user_id, ticker, time.time(), group_id)
        )


def remove_from_watchlist(user_id: int, ticker: str):
    with _conn() as conn:
        conn.execute(
            "DELETE FROM watchlists WHERE user_id=? AND ticker=?", (user_id, ticker)
        )


def update_watchlist_group(user_id: int, ticker: str, group_id: int):
    with _conn() as conn:
        conn.execute(
            "UPDATE watchlists SET group_id=? WHERE user_id=? AND ticker=?",
            (group_id, user_id, ticker)
        )


# ── watchlist_groups（固定10組，名稱可自訂，第一次使用時用預設名稱建立）──

WATCHLIST_GROUP_COUNT = 10


def ensure_watchlist_groups(user_id: int):
    with _conn() as conn:
        existing = {
            r["group_id"] for r in
            conn.execute("SELECT group_id FROM watchlist_groups WHERE user_id=?", (user_id,)).fetchall()
        }
        missing = [
            (user_id, i, f"分組{i}")
            for i in range(1, WATCHLIST_GROUP_COUNT + 1) if i not in existing
        ]
        if missing:
            conn.executemany(
                "INSERT INTO watchlist_groups(user_id, group_id, name) VALUES (?, ?, ?)", missing
            )


def get_watchlist_groups(user_id: int) -> list[dict]:
    ensure_watchlist_groups(user_id)
    with _conn() as conn:
        rows = conn.execute(
            "SELECT group_id, name FROM watchlist_groups WHERE user_id=? ORDER BY group_id",
            (user_id,)
        ).fetchall()
    return [dict(r) for r in rows]


def rename_watchlist_group(user_id: int, group_id: int, name: str):
    ensure_watchlist_groups(user_id)
    with _conn() as conn:
        conn.execute(
            "UPDATE watchlist_groups SET name=? WHERE user_id=? AND group_id=?",
            (name, user_id, group_id)
        )


# ── paper trading（模擬下單）──────────────────────────────

PAPER_INITIAL_CASH = 100_000


def get_or_create_paper_account(user_id: int) -> dict:
    with _conn() as conn:
        row = conn.execute(
            "SELECT user_id, cash FROM paper_accounts WHERE user_id=?", (user_id,)
        ).fetchone()
        if row:
            return dict(row)
        conn.execute(
            "INSERT INTO paper_accounts(user_id, cash, created_at) VALUES (?, ?, ?)",
            (user_id, PAPER_INITIAL_CASH, time.time())
        )
        return {"user_id": user_id, "cash": PAPER_INITIAL_CASH}


def update_paper_cash(user_id: int, cash: float):
    with _conn() as conn:
        conn.execute(
            "UPDATE paper_accounts SET cash=? WHERE user_id=?", (cash, user_id)
        )


def get_paper_position(user_id: int, ticker: str) -> dict | None:
    with _conn() as conn:
        row = conn.execute(
            "SELECT ticker, qty, avg_cost FROM paper_positions WHERE user_id=? AND ticker=?",
            (user_id, ticker)
        ).fetchone()
    return dict(row) if row else None


def upsert_paper_position(user_id: int, ticker: str, qty: int, avg_cost: float):
    with _conn() as conn:
        if qty <= 0:
            conn.execute(
                "DELETE FROM paper_positions WHERE user_id=? AND ticker=?", (user_id, ticker)
            )
        else:
            conn.execute(
                "INSERT INTO paper_positions(user_id, ticker, qty, avg_cost) VALUES (?, ?, ?, ?) "
                "ON CONFLICT(user_id, ticker) DO UPDATE SET qty=excluded.qty, avg_cost=excluded.avg_cost",
                (user_id, ticker, qty, avg_cost)
            )


def get_paper_positions(user_id: int) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, qty, avg_cost FROM paper_positions WHERE user_id=? ORDER BY ticker",
            (user_id,)
        ).fetchall()
    return [dict(r) for r in rows]


def insert_paper_order(user_id: int, ticker: str, name: str | None, side: str, qty: int,
                        price: float, fee: float, tax: float, net_amount: float,
                        realized_pl: float | None, reason: str | None = None):
    with _conn() as conn:
        conn.execute(
            "INSERT INTO paper_orders"
            "(user_id, ticker, name, side, qty, price, fee, tax, net_amount, realized_pl, created_at, reason) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (user_id, ticker, name, side, qty, price, fee, tax, net_amount, realized_pl, time.time(), reason)
        )


def get_paper_orders(user_id: int, limit: int = 50) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, name, side, qty, price, fee, tax, net_amount, realized_pl, created_at, reason "
            "FROM paper_orders WHERE user_id=? ORDER BY created_at DESC LIMIT ?",
            (user_id, limit)
        ).fetchall()
    return [dict(r) for r in rows]


# ── claude_strategy_config（Claude自動交易的自適應參數，單一列JSON） ──────

def get_claude_strategy_config() -> dict | None:
    with _conn() as conn:
        row = conn.execute("SELECT config_json FROM claude_strategy_config WHERE id=1").fetchone()
    if not row:
        return None
    import json
    return json.loads(row["config_json"])


def save_claude_strategy_config(config: dict):
    import json
    with _conn() as conn:
        conn.execute(
            "INSERT INTO claude_strategy_config(id, config_json, updated_at) VALUES (1, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET config_json=excluded.config_json, updated_at=excluded.updated_at",
            (json.dumps(config), time.time())
        )


def get_paper_realized_pl_total(user_id: int) -> float:
    with _conn() as conn:
        row = conn.execute(
            "SELECT COALESCE(SUM(realized_pl), 0) AS total FROM paper_orders WHERE user_id=?",
            (user_id,)
        ).fetchone()
    return row["total"]


def get_paper_closed_trades(user_id: int) -> list[dict]:
    """取全部已平倉交易（賣出且有 realized_pl 的紀錄），依時間由舊到新，供績效分析用。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, name, qty, price, realized_pl, created_at FROM paper_orders "
            "WHERE user_id=? AND side='sell' AND realized_pl IS NOT NULL ORDER BY created_at ASC",
            (user_id,)
        ).fetchall()
    return [dict(r) for r in rows]


def get_paper_bought_qty_since(user_id: int, ticker: str, since_ts: float) -> int:
    """回傳某股票自 since_ts（通常是今日 00:00）以來累計買進的股數，供禁止當沖判斷用。"""
    with _conn() as conn:
        row = conn.execute(
            "SELECT COALESCE(SUM(qty), 0) AS total FROM paper_orders "
            "WHERE user_id=? AND ticker=? AND side='buy' AND created_at>=?",
            (user_id, ticker, since_ts)
        ).fetchone()
    return row["total"]


# ── paper daytrade trading（當沖練習模擬下單，跟一般模擬下單分開一個帳戶，
#    不受本金限制，practice用）─────────────────────────────

PAPER_DAYTRADE_INITIAL_CASH = 100_000


def get_or_create_paper_daytrade_account(user_id: int) -> dict:
    with _conn() as conn:
        row = conn.execute(
            "SELECT user_id, cash FROM paper_daytrade_accounts WHERE user_id=?", (user_id,)
        ).fetchone()
        if row:
            return dict(row)
        conn.execute(
            "INSERT INTO paper_daytrade_accounts(user_id, cash, created_at) VALUES (?, ?, ?)",
            (user_id, PAPER_DAYTRADE_INITIAL_CASH, time.time())
        )
        return {"user_id": user_id, "cash": PAPER_DAYTRADE_INITIAL_CASH}


def update_paper_daytrade_cash(user_id: int, cash: float):
    with _conn() as conn:
        conn.execute(
            "UPDATE paper_daytrade_accounts SET cash=? WHERE user_id=?", (cash, user_id)
        )


def get_paper_daytrade_position(user_id: int, ticker: str) -> dict | None:
    with _conn() as conn:
        row = conn.execute(
            "SELECT ticker, qty, avg_cost FROM paper_daytrade_positions WHERE user_id=? AND ticker=?",
            (user_id, ticker)
        ).fetchone()
    return dict(row) if row else None


def upsert_paper_daytrade_position(user_id: int, ticker: str, qty: int, avg_cost: float):
    with _conn() as conn:
        if qty <= 0:
            conn.execute(
                "DELETE FROM paper_daytrade_positions WHERE user_id=? AND ticker=?", (user_id, ticker)
            )
        else:
            conn.execute(
                "INSERT INTO paper_daytrade_positions(user_id, ticker, qty, avg_cost) VALUES (?, ?, ?, ?) "
                "ON CONFLICT(user_id, ticker) DO UPDATE SET qty=excluded.qty, avg_cost=excluded.avg_cost",
                (user_id, ticker, qty, avg_cost)
            )


def get_paper_daytrade_positions(user_id: int) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, qty, avg_cost FROM paper_daytrade_positions WHERE user_id=? ORDER BY ticker",
            (user_id,)
        ).fetchall()
    return [dict(r) for r in rows]


def insert_paper_daytrade_order(user_id: int, ticker: str, name: str | None, side: str, qty: int,
                                 price: float, fee: float, tax: float, net_amount: float,
                                 realized_pl: float | None, reason: str | None = None):
    with _conn() as conn:
        conn.execute(
            "INSERT INTO paper_daytrade_orders"
            "(user_id, ticker, name, side, qty, price, fee, tax, net_amount, realized_pl, created_at, reason) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (user_id, ticker, name, side, qty, price, fee, tax, net_amount, realized_pl, time.time(), reason)
        )


def get_paper_daytrade_orders(user_id: int, limit: int = 50) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, name, side, qty, price, fee, tax, net_amount, realized_pl, created_at, reason "
            "FROM paper_daytrade_orders WHERE user_id=? ORDER BY created_at DESC LIMIT ?",
            (user_id, limit)
        ).fetchall()
    return [dict(r) for r in rows]


def get_paper_daytrade_realized_pl_total(user_id: int) -> float:
    with _conn() as conn:
        row = conn.execute(
            "SELECT COALESCE(SUM(realized_pl), 0) AS total FROM paper_daytrade_orders WHERE user_id=?",
            (user_id,)
        ).fetchone()
    return row["total"]


def get_paper_daytrade_closed_trades(user_id: int) -> list[dict]:
    """取全部已平倉交易（賣出且有 realized_pl 的紀錄），依時間由舊到新，供績效分析用。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT ticker, name, qty, price, realized_pl, created_at FROM paper_daytrade_orders "
            "WHERE user_id=? AND side='sell' AND realized_pl IS NOT NULL ORDER BY created_at ASC",
            (user_id,)
        ).fetchall()
    return [dict(r) for r in rows]


# ── paper futures trading（期貨模擬下單，跟股票模擬下單分開一個本金）───

PAPER_FUTURES_INITIAL_CASH = 1_500_000  # 大台原始保證金636,000，起始本金要夠開至少1口還有餘裕


def get_or_create_paper_futures_account(user_id: int) -> dict:
    with _conn() as conn:
        row = conn.execute(
            "SELECT user_id, cash FROM paper_futures_accounts WHERE user_id=?", (user_id,)
        ).fetchone()
        if row:
            return dict(row)
        conn.execute(
            "INSERT INTO paper_futures_accounts(user_id, cash, created_at) VALUES (?, ?, ?)",
            (user_id, PAPER_FUTURES_INITIAL_CASH, time.time())
        )
        return {"user_id": user_id, "cash": PAPER_FUTURES_INITIAL_CASH}


def update_paper_futures_cash(user_id: int, cash: float):
    with _conn() as conn:
        conn.execute(
            "UPDATE paper_futures_accounts SET cash=? WHERE user_id=?", (cash, user_id)
        )


def get_paper_futures_position(user_id: int, product: str) -> dict | None:
    with _conn() as conn:
        row = conn.execute(
            "SELECT product, side, qty, avg_price, open_fee_total FROM paper_futures_positions "
            "WHERE user_id=? AND product=?",
            (user_id, product)
        ).fetchone()
    return dict(row) if row else None


def upsert_paper_futures_position(user_id: int, product: str, side: str, qty: int, avg_price: float,
                                   open_fee_total: float = 0):
    with _conn() as conn:
        if qty <= 0:
            conn.execute(
                "DELETE FROM paper_futures_positions WHERE user_id=? AND product=?", (user_id, product)
            )
        else:
            conn.execute(
                "INSERT INTO paper_futures_positions(user_id, product, side, qty, avg_price, open_fee_total) "
                "VALUES (?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(user_id, product) DO UPDATE SET "
                "side=excluded.side, qty=excluded.qty, avg_price=excluded.avg_price, "
                "open_fee_total=excluded.open_fee_total",
                (user_id, product, side, qty, avg_price, open_fee_total)
            )


def get_paper_futures_positions(user_id: int) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT product, side, qty, avg_price FROM paper_futures_positions WHERE user_id=? ORDER BY product",
            (user_id,)
        ).fetchall()
    return [dict(r) for r in rows]


def insert_paper_futures_order(user_id: int, product: str, side: str, action: str, qty: int,
                                price: float, fee: float, tax: float, net_amount: float,
                                realized_pl: float | None, open_price: float | None = None):
    with _conn() as conn:
        conn.execute(
            "INSERT INTO paper_futures_orders"
            "(user_id, product, side, action, qty, price, open_price, fee, tax, net_amount, realized_pl, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (user_id, product, side, action, qty, price, open_price, fee, tax, net_amount, realized_pl, time.time())
        )


def get_paper_futures_orders(user_id: int, limit: int = 50) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT product, side, action, qty, price, open_price, fee, tax, net_amount, realized_pl, created_at "
            "FROM paper_futures_orders WHERE user_id=? ORDER BY created_at DESC LIMIT ?",
            (user_id, limit)
        ).fetchall()
    return [dict(r) for r in rows]


def get_paper_futures_closed_trades(user_id: int) -> list[dict]:
    """取全部已平倉交易（action='close' 且有 realized_pl 的紀錄），依時間由舊到新，供績效分析用。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT product, side, qty, price, realized_pl, created_at FROM paper_futures_orders "
            "WHERE user_id=? AND action='close' AND realized_pl IS NOT NULL ORDER BY created_at ASC",
            (user_id,)
        ).fetchall()
    return [dict(r) for r in rows]


# ── price_alerts（個人化提醒：到價 / 掃描訊號）────────────

def create_price_alert(user_id: int, ticker: str, alert_type: str,
                        target_price: float | None = None, scan_type: str | None = None) -> int:
    with _conn() as conn:
        cur = conn.execute(
            "INSERT INTO price_alerts(user_id, ticker, alert_type, target_price, scan_type, active, created_at) "
            "VALUES (?, ?, ?, ?, ?, 1, ?)",
            (user_id, ticker, alert_type, target_price, scan_type, time.time())
        )
        return cur.lastrowid


def get_alerts_for_user(user_id: int) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT id, ticker, alert_type, target_price, scan_type, active, triggered_at, created_at "
            "FROM price_alerts WHERE user_id=? ORDER BY created_at DESC",
            (user_id,)
        ).fetchall()
    return [dict(r) for r in rows]


def get_active_price_alerts() -> list[dict]:
    """供 alert_price_check.py 用：全部啟用中的到價提醒（跨使用者）。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT id, user_id, ticker, alert_type, target_price FROM price_alerts "
            "WHERE active=1 AND alert_type IN ('price_above', 'price_below')"
        ).fetchall()
    return [dict(r) for r in rows]


def get_active_scan_alerts(scan_type: str) -> list[dict]:
    """供 daily_update.py 用：某個掃描類型下全部啟用中的訊號提醒（跨使用者）。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT id, user_id, ticker FROM price_alerts "
            "WHERE active=1 AND alert_type='scan_signal' AND scan_type=?",
            (scan_type,)
        ).fetchall()
    return [dict(r) for r in rows]


def mark_alert_triggered(alert_id: int):
    with _conn() as conn:
        conn.execute(
            "UPDATE price_alerts SET active=0, triggered_at=? WHERE id=?",
            (time.time(), alert_id)
        )


def delete_alert(alert_id: int, user_id: int) -> bool:
    """刪除提醒，需驗證擁有者。回傳是否有刪除成功。"""
    with _conn() as conn:
        cur = conn.execute(
            "DELETE FROM price_alerts WHERE id=? AND user_id=?",
            (alert_id, user_id)
        )
        return cur.rowcount > 0


def update_alert(alert_id: int, user_id: int, target_price: float | None = None,
                  scan_type: str | None = None) -> bool:
    """編輯提醒的目標價/訊號類型，並重新啟用（active=1, triggered_at=NULL），
    等同「改完繼續監控」。需驗證擁有者。回傳是否有更新成功。"""
    with _conn() as conn:
        cur = conn.execute(
            "UPDATE price_alerts SET "
            "target_price=COALESCE(?, target_price), "
            "scan_type=COALESCE(?, scan_type), "
            "active=1, triggered_at=NULL "
            "WHERE id=? AND user_id=?",
            (target_price, scan_type, alert_id, user_id)
        )
        return cur.rowcount > 0


# ── paper_futures_conditional_orders（期貨模擬下單智慧單：到價自動下單）──

def create_conditional_order(user_id: int, product: str, side: str, qty: int,
                              trigger_price: float, direction: str, order_type: str = "stop") -> int:
    """side 存 "buy"/"sell"（淨部位下單模式，開倉/平倉在觸發當下依實際持有部位判斷，
    不用使用者預先選，所以 action 欄位對新資料已不再使用，固定存空字串）。"""
    with _conn() as conn:
        cur = conn.execute(
            "INSERT INTO paper_futures_conditional_orders"
            "(user_id, product, side, action, qty, trigger_price, direction, order_type, status, created_at) "
            "VALUES (?, ?, ?, '', ?, ?, ?, ?, 'pending', ?)",
            (user_id, product, side, qty, trigger_price, direction, order_type, time.time())
        )
        return cur.lastrowid


def get_conditional_orders(user_id: int) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT id, product, side, action, qty, trigger_price, direction, order_type, status, "
            "fail_reason, created_at, triggered_at, user_note FROM paper_futures_conditional_orders "
            "WHERE user_id=? ORDER BY created_at DESC",
            (user_id,)
        ).fetchall()
    return [dict(r) for r in rows]


def update_conditional_order_note(user_id: int, order_id: int, note: str) -> bool:
    """更新使用者自行輸入的智慧單備註，需驗證擁有者。回傳是否有更新成功。"""
    with _conn() as conn:
        cur = conn.execute(
            "UPDATE paper_futures_conditional_orders SET user_note=? WHERE id=? AND user_id=?",
            (note, order_id, user_id)
        )
        return cur.rowcount > 0


def get_pending_conditional_orders() -> list[dict]:
    """供 futures_conditional_check.py 用：全部待觸發的智慧單（跨使用者）。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT id, user_id, product, side, action, qty, trigger_price, direction, order_type "
            "FROM paper_futures_conditional_orders WHERE status='pending'"
        ).fetchall()
    return [dict(r) for r in rows]


def mark_conditional_order_triggered(order_id: int):
    with _conn() as conn:
        conn.execute(
            "UPDATE paper_futures_conditional_orders SET status='triggered', triggered_at=? WHERE id=?",
            (time.time(), order_id)
        )


def mark_conditional_order_failed(order_id: int, reason: str):
    with _conn() as conn:
        conn.execute(
            "UPDATE paper_futures_conditional_orders SET status='failed', fail_reason=?, triggered_at=? WHERE id=?",
            (reason, time.time(), order_id)
        )


def cancel_conditional_order(user_id: int, order_id: int) -> bool:
    """取消智慧單，需驗證擁有者、且必須還是 pending 狀態。回傳是否有取消成功。"""
    with _conn() as conn:
        cur = conn.execute(
            "UPDATE paper_futures_conditional_orders SET status='cancelled' "
            "WHERE id=? AND user_id=? AND status='pending'",
            (order_id, user_id)
        )
        return cur.rowcount > 0


# ── paper_conditional_orders（股票模擬下單智慧單：到價自動買賣）───

def create_stock_conditional_order(user_id: int, ticker: str, side: str, lots: int,
                                    trigger_price: float, direction: str, order_type: str = "stop") -> int:
    with _conn() as conn:
        cur = conn.execute(
            "INSERT INTO paper_conditional_orders"
            "(user_id, ticker, side, lots, trigger_price, direction, order_type, status, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)",
            (user_id, ticker, side, lots, trigger_price, direction, order_type, time.time())
        )
        return cur.lastrowid


def get_stock_conditional_orders(user_id: int) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT id, ticker, side, lots, trigger_price, direction, order_type, status, "
            "fail_reason, created_at, triggered_at, user_note FROM paper_conditional_orders "
            "WHERE user_id=? ORDER BY created_at DESC",
            (user_id,)
        ).fetchall()
    return [dict(r) for r in rows]


def update_stock_conditional_order_note(user_id: int, order_id: int, note: str) -> bool:
    """更新使用者自行輸入的智慧單備註，需驗證擁有者。回傳是否有更新成功。"""
    with _conn() as conn:
        cur = conn.execute(
            "UPDATE paper_conditional_orders SET user_note=? WHERE id=? AND user_id=?",
            (note, order_id, user_id)
        )
        return cur.rowcount > 0


def get_pending_stock_conditional_orders() -> list[dict]:
    """供 stock_conditional_check.py 用：全部待觸發的股票智慧單（跨使用者）。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT id, user_id, ticker, side, lots, trigger_price, direction, order_type "
            "FROM paper_conditional_orders WHERE status='pending'"
        ).fetchall()
    return [dict(r) for r in rows]


def mark_stock_conditional_order_triggered(order_id: int):
    with _conn() as conn:
        conn.execute(
            "UPDATE paper_conditional_orders SET status='triggered', triggered_at=? WHERE id=?",
            (time.time(), order_id)
        )


def mark_stock_conditional_order_failed(order_id: int, reason: str):
    with _conn() as conn:
        conn.execute(
            "UPDATE paper_conditional_orders SET status='failed', fail_reason=?, triggered_at=? WHERE id=?",
            (reason, time.time(), order_id)
        )


def cancel_stock_conditional_order(user_id: int, order_id: int) -> bool:
    """取消智慧單，需驗證擁有者、且必須還是 pending 狀態。回傳是否有取消成功。"""
    with _conn() as conn:
        cur = conn.execute(
            "UPDATE paper_conditional_orders SET status='cancelled' "
            "WHERE id=? AND user_id=? AND status='pending'",
            (order_id, user_id)
        )
        return cur.rowcount > 0


def save_news_summary(date: str, summary: str, stock_watch: list | None = None, phase: str | None = None,
                      is_fallback: bool = False):
    """存每日新聞重點摘要（AI整理）+ 台股觀察個股清單（直接從新聞關聯個股產生），一天一筆（盤後重產會覆寫）。"""
    with _conn() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO news_summaries(date, summary, stock_watch_json, created_at, phase, is_fallback) VALUES (?, ?, ?, ?, ?, ?)",
            (date, summary, json.dumps(stock_watch or [], ensure_ascii=False), time.time(), phase, 1 if is_fallback else 0)
        )


def get_latest_news_summary() -> dict | None:
    with _conn() as conn:
        row = conn.execute(
            "SELECT date, summary, stock_watch_json, created_at, phase, is_fallback FROM news_summaries ORDER BY date DESC LIMIT 1"
        ).fetchone()
    if not row:
        return None
    result = dict(row)
    result["stock_watch"] = json.loads(result.pop("stock_watch_json") or "[]")
    # 加欄位前存的降級模板旗標是 0，用模板固定句子辨識（news_summary.fallback_summary）
    result["is_fallback"] = bool(result.get("is_fallback")) or "新聞重點暫時無法通過數字核對" in (result.get("summary") or "")
    return result


# ── index_daily（加權指數日 K，選股三型態用）──────────────────

def save_index_daily(rows: list[dict]):
    with _conn() as conn:
        conn.executemany(
            "INSERT OR REPLACE INTO index_daily(date, open, high, low, close) VALUES (:date, :open, :high, :low, :close)",
            rows,
        )


def get_index_daily(since: str | None = None) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT date, open, high, low, close FROM index_daily WHERE date >= ? ORDER BY date",
            (since or "0000",),
        ).fetchall()
    return [dict(r) for r in rows]


def save_index_intraday(symbol: str, day: str, prev_close, high, low, points: list[dict]):
    import json
    from datetime import date, timedelta
    with _conn() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO index_intraday(symbol, date, prev_close, high, low, points) VALUES (?,?,?,?,?,?)",
            (symbol, day, prev_close, high, low, json.dumps(points, ensure_ascii=False)),
        )
        conn.execute("DELETE FROM index_intraday WHERE date < ?", ((date.fromisoformat(day) - timedelta(days=30)).isoformat(),))


def get_index_intraday_before(symbol: str, before: str) -> dict | None:
    """before（不含）之前最近一天存下來的分時走勢。"""
    import json
    with _conn() as conn:
        r = conn.execute(
            "SELECT date, prev_close, high, low, points FROM index_intraday WHERE symbol=? AND date < ? ORDER BY date DESC LIMIT 1",
            (symbol, before),
        ).fetchone()
    if not r:
        return None
    d = dict(r)
    d["points"] = json.loads(d["points"])
    return d


# ── 選股三型態：掃描結果與回測結果 ──────────────────────────

def save_pattern_scan(scan_date: str, rows: list[dict], counts: dict, index_close, index_ma60):
    import json
    from datetime import datetime
    with _conn() as conn:
        conn.execute("DELETE FROM pattern_scan_results WHERE scan_date=?", (scan_date,))
        conn.executemany(
            "INSERT INTO pattern_scan_results(scan_date, pattern, ticker, name, exchange, close, change_pct, score,"
            " vol_ratio, reasons, stop, stop_basis, target, market_below_ma60)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [(scan_date, r["pattern"], r["ticker"], r.get("name"), r.get("exchange"), r["close"], r.get("change_pct"),
              r.get("score"), r.get("vol_ratio"), json.dumps(r["reasons"], ensure_ascii=False),
              r["stop"], r["stop_basis"], r["target"], int(bool(r.get("market_below_ma60")))) for r in rows],
        )
        conn.execute("INSERT OR REPLACE INTO pattern_scan_runs VALUES (?,?,?,?,?)",
                     (scan_date, datetime.now().isoformat(timespec="seconds"),
                      json.dumps(counts), index_close, index_ma60))


def get_pattern_scan(pattern: str) -> dict:
    """最近一次掃描的某型態結果；scan_date 取最近一次「有跑」的掃描日（0 檔也算）。"""
    import json
    with _conn() as conn:
        run = conn.execute("SELECT * FROM pattern_scan_runs ORDER BY scan_date DESC LIMIT 1").fetchone()
        if not run:
            return {"scan_date": None, "stocks": []}
        rows = conn.execute(
            "SELECT * FROM pattern_scan_results WHERE scan_date=? AND pattern=? ORDER BY score DESC",
            (run["scan_date"], pattern)).fetchall()
    stocks = []
    for r in rows:
        d = dict(r)
        d["reasons"] = json.loads(d["reasons"] or "[]")
        d["market_below_ma60"] = bool(d["market_below_ma60"])
        stocks.append(d)
    return {"scan_date": run["scan_date"], "finished_at": run["finished_at"],
            "index_close": run["index_close"], "index_ma60": run["index_ma60"], "stocks": stocks}


def get_pattern_scan_last_run() -> dict | None:
    with _conn() as conn:
        r = conn.execute("SELECT scan_date, finished_at, counts FROM pattern_scan_runs ORDER BY scan_date DESC LIMIT 1").fetchone()
    return dict(r) if r else None


def save_pattern_backtest(pattern: str, result: dict):
    import json
    from datetime import datetime
    with _conn() as conn:
        conn.execute("INSERT OR REPLACE INTO pattern_backtest VALUES (?,?,?)",
                     (pattern, json.dumps(result, ensure_ascii=False), datetime.now().isoformat(timespec="seconds")))


def get_pattern_backtests() -> dict:
    import json
    with _conn() as conn:
        rows = conn.execute("SELECT * FROM pattern_backtest").fetchall()
    return {r["pattern"]: {**json.loads(r["result"]), "computed_at": r["computed_at"]} for r in rows}
