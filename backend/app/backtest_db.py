"""選股三型態回測專用 DB（backtest_data.db）：還原權息日 K 與回補進度。
跟主 DB 分開：數百萬筆還原日 K 的批次寫入不會鎖住網站用的 stock_cache.db。"""
import sqlite3
from contextlib import contextmanager
from pathlib import Path

BT_DB_PATH = Path(__file__).resolve().parent.parent / "backtest_data.db"

_DDL = """
-- 還原權息日 K（Fugle historical candles adjusted=true）；fetched_at 記錄抓取時間，
-- 之後除權息會讓整段歷史重新縮放，同一檔要用同一次抓取的資料才一致
CREATE TABLE IF NOT EXISTS candles_adj (
    ticker TEXT NOT NULL, date TEXT NOT NULL,
    open REAL, high REAL, low REAL, close REAL, volume INTEGER,
    close_raw REAL, volume_raw INTEGER,   -- 原始價／原始量：股價 ≥10 元、20 日均成交值這兩個流動性門檻要用原始值
    PRIMARY KEY (ticker, date)
);
-- 回補進度（checkpoint）：每檔抓到哪個日期、是否已抓到上市前（沒有更早資料）
CREATE TABLE IF NOT EXISTS adj_backfill (
    ticker TEXT PRIMARY KEY,
    oldest_fetched TEXT,      -- 已抓到的最早區段起日
    done INTEGER DEFAULT 0,   -- 1＝已到 2016-01-01 或更早沒資料
    fetched_at TEXT
);
-- 上市（櫃）日期（證交所／櫃買中心公司基本資料）：Fugle 日 K 會連興櫃交易一起給，回測要切掉
CREATE TABLE IF NOT EXISTS listing (
    ticker TEXT PRIMARY KEY, listed_date TEXT, market TEXT
);
-- 個股三大法人歷史（2026-07-01 以前，官方 T86／櫃買 dailyTrade 回補）；之後的資料在主 DB institutional_trades
CREATE TABLE IF NOT EXISTS inst_hist (
    ticker TEXT NOT NULL, date TEXT NOT NULL,
    foreign_net INTEGER, trust_net INTEGER,
    PRIMARY KEY (ticker, date)
);
-- 法人歷史回補進度：哪些交易日、哪個市場已抓過（含官方回空的日子，避免重抓）
CREATE TABLE IF NOT EXISTS inst_backfill (
    date TEXT NOT NULL, market TEXT NOT NULL, n INTEGER,
    PRIMARY KEY (date, market)
);
"""


@contextmanager
def bt_conn():
    conn = sqlite3.connect(BT_DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_bt_db():
    with bt_conn() as conn:
        conn.executescript(_DDL)
