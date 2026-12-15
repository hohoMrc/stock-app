"""
盤後每日 K 線更新腳本
執行時機：台灣時間 15:30（UTC 07:30）
用法：
  python3 scripts/daily_update.py          # 更新最近 7 天
  python3 scripts/daily_update.py --full   # 首次回填 3 個月（較慢，約 10 分鐘）
"""
import sys
import os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from dotenv import load_dotenv
load_dotenv(os.path.join(os.path.dirname(__file__), "../.env"))

import urllib.request, urllib.parse, json as _json

SITE_URL = "https://stock.holin.cc"

def _tg_chat_ids() -> list:
    """通知目標：個人 + 群組（TELEGRAM_GROUP_CHAT_ID 未設定時只發個人）。"""
    ids = []
    personal = os.environ.get("TELEGRAM_CHAT_ID")
    group    = os.environ.get("TELEGRAM_GROUP_CHAT_ID")
    if personal:
        ids.append(personal)
    if group:
        ids.append(group)
    return ids

def _tg_notify(text: str, html: bool = False):
    token = os.environ.get("TELEGRAM_BOT_TOKEN")
    if not token:
        return
    for chat_id in _tg_chat_ids():
        try:
            params = {"chat_id": chat_id, "text": text}
            if html:
                params["parse_mode"] = "HTML"
            payload = urllib.parse.urlencode(params).encode()
            urllib.request.urlopen(
                f"https://api.telegram.org/bot{token}/sendMessage", payload, timeout=10
            )
        except Exception as e:
            print(f"[TG] 通知失敗 (chat_id={chat_id}): {e}")

def _stock_link(ticker: str, name: str, extra: str = "", scan: str = "") -> str:
    url = f"{SITE_URL}/?symbol={ticker}"
    if scan:
        url += f"&scan={scan}"
    return f'<a href="{url}">{ticker} {name}</a>{extra}'

TG_MAX_LEN = 3900  # Telegram 單則訊息上限 4096 字元，留點安全邊界

def _tg_notify_lines(title: str, lines: list[str], empty_text: str):
    """依 Telegram 4096 字元上限自動分段發送，避免股票數太多導致單則訊息過長被拒（HTTP 400）。"""
    if not lines:
        print(empty_text)
        _tg_notify(empty_text, html=True)
        return

    chunks, cur, cur_len = [], [], 0
    for line in lines:
        if cur and cur_len + len(line) + 1 > TG_MAX_LEN:
            chunks.append(cur)
            cur, cur_len = [], 0
        cur.append(line)
        cur_len += len(line) + 1
    if cur:
        chunks.append(cur)

    for i, chunk in enumerate(chunks):
        header = title if i == 0 else f"{title}（續 {i + 1}/{len(chunks)}）"
        msg = header + "\n" + "\n".join(chunk)
        print(msg)
        _tg_notify(msg, html=True)

SCAN_LABEL = {
    "bird_beak": "鳥嘴與分歧",
}

def _check_scan_alerts(scan_type: str, hits: list):
    """個人化訊號提醒：使用者為某股票+掃描類型設定的提醒，若該股票今日出現在掃描結果中就單獨通知。"""
    from app.db import get_active_scan_alerts, mark_alert_triggered
    hit_map = {h["ticker"]: h for h in hits}
    for alert in get_active_scan_alerts(scan_type):
        hit = hit_map.get(alert["ticker"])
        if not hit:
            continue
        msg = (
            f'🔔 [訊號提醒] {_stock_link(hit["ticker"], hit.get("name", ""))}　'
            f'出現 {SCAN_LABEL[scan_type]} 訊號'
        )
        print(msg)
        _tg_notify(msg, html=True)
        mark_alert_triggered(alert["id"])

from app.db import init_db, save_candles, bulk_save_stock_meta, _conn
from app.services.stock_data import (
    _fugle_candles, _load_tw_stock_names,
    _tw_stock_names, _tw_stock_industry, _tw_stock_exchange,
    TICKER_INDUSTRY_OVERRIDE,
)
from datetime import date, timedelta
import time

init_db()
_load_tw_stock_names()

# 批次寫入所有股票的 meta（名稱、細分產業、大分類、交易所）
# industry = TICKER_INDUSTRY_OVERRIDE 細分類（優先），否則用 TWSE 大分類
# parent_industry = 永遠是 TWSE 大分類（供退路查詢用）
_meta_records = [
    (
        t,
        _tw_stock_names.get(t),
        TICKER_INDUSTRY_OVERRIDE.get(t) or _tw_stock_industry.get(t),
        _tw_stock_industry.get(t),   # parent_industry
        _tw_stock_exchange.get(t, "TW"),
    )
    for t in _tw_stock_names
]
bulk_save_stock_meta(_meta_records)
print(f"[daily_update] 已更新 {len(_meta_records)} 筆股票 meta")

FULL_MODE = "--full" in sys.argv


def get_all_tickers() -> list[str]:
    """回傳所有要更新的代號：TWSE 完整清單 + 上櫃常見股。"""
    tickers = list(_tw_stock_names.keys())
    # 補上不在 TWSE 清單的 ETF / 上櫃股
    extras = ["0056", "00878", "006208", "00881", "00713", "00900", "4904", "3045"]
    # 證交所/櫃買的名單只有「公司」，ETF、特別股不在裡面：DB 裡已經有 K 線的 ETF（00 開頭）
    # 和特別股（如 2002A，4碼+英文字母）也要每天更新，不然只有剛好有人點開頁面時才補，K 線斷斷續續
    with _conn() as conn:
        extras += [r[0] for r in conn.execute(
            "SELECT DISTINCT ticker FROM candles "
            "WHERE ticker LIKE '00%' OR ticker GLOB '[0-9][0-9][0-9][0-9][A-Z]'"
        )]
    for t in extras:
        if t not in tickers:
            tickers.append(t)
    return tickers


def update_ticker(ticker: str, days: int = 7, retries: int = 3) -> int:
    today   = date.today()
    from_dt = (today - timedelta(days=days)).strftime("%Y-%m-%d")
    to_dt   = today.strftime("%Y-%m-%d")
    for attempt in range(retries):
        try:
            records = _fugle_candles(ticker, from_dt, to_dt)
            if records:
                save_candles(ticker, records)
                from app.services.stock_data import update_ema60
                update_ema60(ticker)
                return len(records)
            return 0
        except Exception as e:
            if "429" in str(e) or "Rate limit" in str(e):
                wait = 30 * (attempt + 1)
                print(f"  [rate limit] {ticker}，等待 {wait}s...")
                time.sleep(wait)
            else:
                raise
    return 0


if __name__ == "__main__":
    # crontab 週一到週五都會跑，國定假日／颱風假要自己擋：休市日沒有新 K 線，照跑的話會用前一個
    # 交易日的資料重掃一次，訊號被重複記錄（灌水策略成績單），Claude 短期交易也會用舊價格下單。
    # 全量回填（--full）不受影響，假日手動補資料也要能跑。
    from app.services.stock_data import is_market_open_today
    if not FULL_MODE and not is_market_open_today():
        msg = "[股票更新] 今天休市，略過每日更新、掃描與 Claude 交易"
        print(msg)
        _tg_notify(msg)
        sys.exit(0)

    # 1.4：子步驟的例外原本只印出來、腳本照樣以 0 結束，排程紀錄會誤判成功；最後彙整給 ops/job_runner.py
    STEP_ERRORS: list[str] = []

    tickers = get_all_tickers()
    days    = 90 if FULL_MODE else 7
    mode    = "回填 3 個月" if FULL_MODE else "更新 7 天"
    delay   = 1.5 if FULL_MODE else 1.5   # 至少 1.5s 避免 Fugle rate limit (100 req/min)

    print(f"[daily_update] {mode}，共 {len(tickers)} 支股票（間隔 {delay}s）...")
    ok = fail = skip = 0

    for i, t in enumerate(tickers, 1):
        try:
            n = update_ticker(t, days)
            if n:
                ok += 1
            else:
                skip += 1
        except Exception as e:
            print(f"  ✗ {t}: {e}")
            fail += 1
        if i % 100 == 0:
            print(f"  進度 {i}/{len(tickers)}，成功 {ok}，無資料 {skip}，失敗 {fail}")
        time.sleep(delay)

    msg = f"[股票更新] {'全量回填' if FULL_MODE else '每日更新'} 完成\n✅ 成功 {ok} 支 / ⏭ 無資料 {skip} / ❌ 失敗 {fail}"
    print(msg)
    _tg_notify(msg)

    # 全量模式不跑 MA 黏合（資料剛回填，不具參考性）
    if not FULL_MODE:
        # 先初始化好，避免對應的掃描失敗時，後面 Claude 自動交易那段拿不到變數
        bird_beak_hits, breakout_hits = [], []

        print("[鳥嘴與分歧] 開始掃描（日K 5MA/20MA）...")
        try:
            from app.services.stock_data import scan_ma_squeeze
            from app.services.signal_tracking import record_signals
            bird_beak_hits = scan_ma_squeeze(500, force=True)
            _check_scan_alerts("bird_beak", bird_beak_hits)
            record_signals("bird_beak", bird_beak_hits)
            lines = [
                _stock_link(s["ticker"], s.get("name", ""), scan="bird_beak")
                for s in bird_beak_hits
            ]
            _tg_notify_lines(
                f"[鳥嘴與分歧] 日K 5MA/20MA，今日找到 {len(bird_beak_hits)} 支",
                lines,
                "[鳥嘴與分歧] 日K 5MA/20MA，今日無符合條件的股票",
            )
        except Exception as e:
            print(f"[鳥嘴與分歧] 掃描失敗: {e}")
            STEP_ERRORS.append("鳥嘴與分歧")

        print("[EMA60近線] 開始掃描...")
        try:
            from app.services.stock_data import scan_near_ema60
            from app.services.signal_tracking import record_signals, update_ema60_watchlist, check_ema60_breakouts
            ema_hits = scan_near_ema60(500, force=True)
            # 策略成績單判定無效（20日超額報酬≈0），不再發 TG／訊號提醒；
            # 仍要掃描：貼線觀察名單（→ 貼線噴出）靠它，也繼續記錄成效追蹤
            record_signals("near_ema60", ema_hits)
            # 精選版只記錄訊號跟原版比較成效，不發 TG、不進觀察名單
            from app.services.stock_data import filter_near_ema60_refined
            record_signals("near_ema60_refined", filter_near_ema60_refined(ema_hits))
            print(f"[EMA60近線] 記錄 {len(ema_hits)} 支")

            # 貼線觀察名單：今天掃到的加進去（已存在的只刷新最後出現日），
            # 再檢查名單裡的股票今天有沒有噴出（爆量或站回EMA10），有的話發通知並從名單移除。
            update_ema60_watchlist(ema_hits)
            breakout_hits = check_ema60_breakouts()
            breakout_lines = []
            for b in breakout_hits:
                entry = b.get("entry_price")
                pct = round((b["close"] - entry) / entry * 100, 2) if entry else None
                extra = f"　貼線價 {entry} → 現在 {b['close']}（{'+' if pct and pct > 0 else ''}{pct}%）" if pct is not None else ""
                breakout_lines.append(
                    f'{_stock_link(b["ticker"], b.get("name", ""))}　{"、".join(b["reasons"])}{extra}'
                )
            if breakout_lines:
                _tg_notify_lines(f"[EMA60貼線噴出] 今日觸發 {len(breakout_hits)} 支", breakout_lines, "")

            # 貼線噴出追蹤：已經噴出的股票如果 EMA10 又跌破 EMA60（動能失效），從追蹤清單移除
            from app.services.signal_tracking import check_ema60_breakout_invalidations
            check_ema60_breakout_invalidations()
        except Exception as e:
            print(f"[EMA60近線] 掃描失敗: {e}")
            STEP_ERRORS.append("EMA60近線")

        print("[量價突破] 開始掃描...")
        try:
            from app.services.stock_data import scan_volume_breakout
            from app.services.signal_tracking import record_signals
            vb_hits = scan_volume_breakout(200, force=True)
            # 策略成績單判定無效，只記錄訊號繼續追蹤成效，不發 TG
            record_signals("volume_breakout", vb_hits)
            print(f"[量價突破] 記錄 {len(vb_hits)} 支")
        except Exception as e:
            print(f"[量價突破] 掃描失敗: {e}")
            STEP_ERRORS.append("量價突破")

        print("[週K拉回54MA] 開始掃描...")
        try:
            from app.services.stock_data import scan_weekly_pullback_ma54
            from app.services.signal_tracking import record_signals
            # 只記錄訊號供「訊號績效總覽」追蹤成效，不發 TG
            pb_hits = scan_weekly_pullback_ma54(500, force=True)
            record_signals("weekly_pullback_ma54", pb_hits)
            print(f"[週K拉回54MA] 記錄 {len(pb_hits)} 支")
        except Exception as e:
            print(f"[週K拉回54MA] 掃描失敗: {e}")
            STEP_ERRORS.append("週K拉回54MA")

        print("[三大法人] 抓取今日買賣超資料...")
        try:
            from app.services.stock_data import fetch_institutional_trades_today, scan_institutional_buying
            from app.db import save_institutional_trades
            inst_records = fetch_institutional_trades_today()
            save_institutional_trades(inst_records)
            print(f"[三大法人] 存入 {len(inst_records)} 筆")
            from app.services.stock_data import backfill_institutional
            backfill_institutional()
            # 全市場三大法人金額（大盤狀態歷史用），順便補最近漏掉的日子
            from app.services.stock_data import backfill_market_institutional
            backfill_market_institutional((date.today() - timedelta(days=14)).isoformat())

            print("[法人連買] 開始掃描...")
            buy_hits = scan_institutional_buying(min_days=3, limit=200, min_total_net_zhang=5000)
            # 策略成績單判定無效，不發 TG，只記錄訊號繼續追蹤成效
            from app.services.signal_tracking import record_signals
            record_signals("institutional_buying", buy_hits)
            print(f"[法人連買] 記錄 {len(buy_hits)} 支")
        except Exception as e:
            print(f"[三大法人/法人連買] 失敗: {e}")
            STEP_ERRORS.append("三大法人/法人連買")

        print("[篩選成效] 回頭計算已滿5/10/20交易日的訊號報酬率...")
        try:
            from app.services.signal_tracking import evaluate_pending_signals
            evaluate_pending_signals()
        except Exception as e:
            print(f"[篩選成效] 失敗: {e}")
            STEP_ERRORS.append("篩選成效")

        print("[基本面] 抓取本益比/殖利率/淨值比...")
        try:
            from app.services.stock_data import fetch_fundamentals_today
            from app.db import save_fundamentals
            fund_records = fetch_fundamentals_today()
            save_fundamentals(fund_records)
            print(f"[基本面] 存入 {len(fund_records)} 筆")
        except Exception as e:
            print(f"[基本面] 失敗: {e}")
            STEP_ERRORS.append("基本面")

        print("[Claude短期交易] 掃描專用訊號來源（量價突破寬鬆版、RS動能）...")
        vb_loose_hits, rs_momentum_hits = [], []
        try:
            from app.services.stock_data import scan_volume_breakout as _svb, scan_rs_momentum as _srm
            from app.services.signal_tracking import record_signals
            # 用2倍量增的寬鬆版，不是公開選股篩選頁/上面用的3倍版——回測13個月資料後
            # 發現3倍門檻太嚴格，勝率/損益比都比2倍版差，只有 Claude 自己的帳號改用寬鬆版
            vb_loose_hits = _svb(200, vol_mult=2.0, force=True)
            rs_momentum_hits = _srm(200)
            record_signals("volume_breakout_loose", vb_loose_hits)
            record_signals("rs_momentum", rs_momentum_hits)
            print(f"[Claude短期交易] 量價突破(寬鬆) {len(vb_loose_hits)} 支、RS動能 {len(rs_momentum_hits)} 支")
        except Exception as e:
            print(f"[Claude短期交易] 掃描專用訊號失敗: {e}")
            STEP_ERRORS.append("Claude短期交易")

        print("[Claude短期交易] 檢查出場、依訊號進場...")
        try:
            from app.services.claude_trader import run_shortterm_exits, run_shortterm_daily
            st_exits = run_shortterm_exits()
            for x in st_exits:
                pl_note = f'　已實現損益 {x["realized_pl"]:,.0f}' if x.get("realized_pl") is not None else ""
                _tg_notify(f'🤖 [Claude短期出場] {x["ticker"]} {x.get("name","")}　{x["reason"]}{pl_note}')
            st_entries = run_shortterm_daily({
                "volume_breakout_loose": vb_loose_hits, "bird_beak": bird_beak_hits,
                "ema60_breakout": breakout_hits, "rs_momentum": rs_momentum_hits,
            })
            for e_ in st_entries:
                _tg_notify(f'🤖 [Claude短期進場] {e_["ticker"]} {e_.get("name","")}　{e_["lots"]}張 @ {e_["price"]}　{e_["reason"]}')
            print(f"[Claude短期交易] 出場 {len(st_exits)} 筆、進場 {len(st_entries)} 筆")
        except Exception as e:
            print(f"[Claude短期交易] 失敗: {e}")
            STEP_ERRORS.append("Claude短期交易")

        print("[Claude長期投資] 檢查保底停損...")
        try:
            from app.services.claude_trader import run_longterm_stop_loss
            lt_stop_exits = run_longterm_stop_loss()
            for x in lt_stop_exits:
                pl_note = f'　已實現損益 {x["realized_pl"]:,.0f}' if x.get("realized_pl") is not None else ""
                _tg_notify(f'🤖 [Claude長期停損] {x["ticker"]} {x.get("name","")}　{x["reason"]}{pl_note}')
            print(f"[Claude長期投資] 保底停損出場 {len(lt_stop_exits)} 筆")
        except Exception as e:
            print(f"[Claude長期投資] 保底停損檢查失敗: {e}")
            STEP_ERRORS.append("Claude長期投資")

        print("[Claude長期投資] 檢查是否需要月度換股...")
        try:
            from app.services.claude_trader import run_longterm_rebalance
            lt_result = run_longterm_rebalance()
            if lt_result:
                lines = [f'賣出：{s["ticker"]} {s.get("name","")}' for s in lt_result["sold"]] + \
                        [f'買進：{b["ticker"]} {b.get("name","")} {b["lots"]}張 @ {b["price"]}' for b in lt_result["bought"]]
                _tg_notify_lines(
                    f'🤖 [Claude長期換股] 候選 {lt_result["candidates_found"]} 檔，'
                    f'賣出 {len(lt_result["sold"])} 檔、買進 {len(lt_result["bought"])} 檔',
                    lines, "",
                )
            else:
                print("[Claude長期投資] 這個月已經跑過，跳過")
        except Exception as e:
            print(f"[Claude長期投資] 失敗: {e}")
            STEP_ERRORS.append("Claude長期投資")

        print("[Claude策略回顧] 檢查是否需要月度/季度調整參數...")
        try:
            from app.services.claude_trader import (
                run_shortterm_monthly_review, run_longterm_quarterly_review, SCAN_SOURCE_LABEL,
            )
            review = run_shortterm_monthly_review()
            if review:
                lines = [f'{SCAN_SOURCE_LABEL.get(k, k)}：{v["count"]}筆、20日超額報酬{v["excess_20d"]:+}%（{v["verdict"]}）、權重調整為{v["weight"]}'
                         for k, v in review.items()]
                _tg_notify_lines("🤖 [Claude短期策略回顧] 依近90天訊號績效調整下單權重", lines, "")
            q_review = run_longterm_quarterly_review()
            if q_review and q_review.get("adjustment"):
                _tg_notify(
                    f'🤖 [Claude長期策略回顧] {q_review["adjustment"]}　'
                    f'新門檻：本益比<{q_review["new_max_pe"]}、殖利率>{q_review["new_min_div_yield"]}%'
                )
        except Exception as e:
            print(f"[Claude策略回顧] 失敗: {e}")
            STEP_ERRORS.append("Claude策略回顧")

        print("[融資融券] 抓取資料...")
        try:
            from app.services.stock_data import fetch_margin_trading_today
            from app.db import save_margin_trading
            margin_records = fetch_margin_trading_today()
            save_margin_trading(margin_records)
            print(f"[融資融券] 存入 {len(margin_records)} 筆")
        except Exception as e:
            print(f"[融資融券] 失敗: {e}")
            STEP_ERRORS.append("融資融券")

    # 儲存台指期/微型台指當日各 timeframe 日盤 K 棒到 DB（夜盤由另一支排程 night_update.py 在隔天 05:30 存）
    print("[期貨K線] 儲存當日各 timeframe K 棒...")
    try:
        from app.services.futures_data import _current_symbol, _get_client, TZ_TAIPEI
        from app.db import save_futures_candles
        import datetime as _dt
        for product in ["TXF", "TMF"]:
            symbol = _current_symbol(product)
            for tf in ["1", "5", "15", "30", "60"]:
                try:
                    data    = _get_client().futopt.intraday.candles(symbol=symbol, timeframe=tf)
                    candles = []
                    for c in data.get("data", []):
                        raw_dt = _dt.datetime.fromisoformat(c["date"])
                        if raw_dt.tzinfo is None:
                            raw_dt = raw_dt.replace(tzinfo=TZ_TAIPEI)
                        candles.append({
                            "time":   int(raw_dt.timestamp()),
                            "open":   c["open"],
                            "high":   c["high"],
                            "low":    c["low"],
                            "close":  c["close"],
                            "volume": c.get("volume", 0),
                        })
                    if candles:
                        save_futures_candles(product, tf, candles)
                        print(f"[期貨K線] {product} {tf}min: 存入 {len(candles)} 根")
                except Exception as e:
                    print(f"[期貨K線] {product} {tf}min 失敗: {e}")
                    STEP_ERRORS.append("期貨K線")
    except Exception as e:
        print(f"[期貨K線] 整體失敗: {e}")
        STEP_ERRORS.append("期貨K線")

    print("[UT Bot] 檢查大台指/微台指今日訊號...")
    try:
        from app.services.futures_signals import check_ut_bot_signals
        ut_hits = check_ut_bot_signals()
        for h in ut_hits:
            side_label = "買進" if h["side"] == "buy" else "賣出"
            _tg_notify(f'🤖 [UT Bot] {h["name"]} 觸發{side_label}訊號，收盤價 {h["close"]}')
        if not ut_hits:
            print("[UT Bot] 今日無觸發")
    except Exception as e:
        print(f"[UT Bot] 失敗: {e}")
        STEP_ERRORS.append("UT Bot")

    print("[SuperTrend] 檢查大台指/微台指今日訊號...")
    try:
        from app.services.futures_signals import check_supertrend_signals
        st_hits = check_supertrend_signals()
        for h in st_hits:
            side_label = "買進" if h["side"] == "buy" else "賣出"
            _tg_notify(f'🤖 [SuperTrend] {h["name"]} 觸發{side_label}訊號，收盤價 {h["close"]}')
        if not st_hits:
            print("[SuperTrend] 今日無觸發")
    except Exception as e:
        print(f"[SuperTrend] 失敗: {e}")
        STEP_ERRORS.append("SuperTrend")

    # SDK 的 init_realtime() 會啟動背景連線元件，短命腳本結束前要主動收尾，
    # 不然直譯器關閉時背景執行緒還活著會噴 Fatal Python error（gilstate_tss_set）。
    try:
        from app.services.futures_data import shutdown_sdk
        shutdown_sdk()
    except Exception as e:
        print(f"[futures] shutdown_sdk 失敗: {e}")

    # T4：日 K 沒更新到今天（Fugle 異常等），掃描其實是用舊資料跑的；標成子步驟失敗（監控頁顯示 warning）並發 TG
    try:
        from app.db import get_latest_candle_date
        latest = get_latest_candle_date()
        if latest != date.today().isoformat():
            STEP_ERRORS.append("日K未更新到今日")
            _tg_notify(f"⚠️ [股票更新] 日 K 最新只到 {latest}，今日掃描依據的不是今天收盤")
    except Exception as e:
        print(f"[日K檢查] 失敗: {e}")

    # 給 ops/job_runner.py 解析的結果行：rows＝成功更新的股票數；個股失敗或子步驟失敗會被標成 warning
    print(f"JOB_RESULT rows={ok} failed={fail} steps_failed={','.join(STEP_ERRORS) or '-'}")
