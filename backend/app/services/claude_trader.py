"""Claude 自動選股交易：長期投資／短期交易／當沖三個獨立模擬帳戶，規則全自動、公開透明，
每筆單都記錄「為什麼」，讓使用者可以直接觀察學習。規則會依實際績效定期調整（短期訊號
來源勝率調整下單權重、長期門檻季度回顧），但不會有即時 LLM 判斷成本——全部是排程跑
固定規則，只是規則的參數會隨時間根據追蹤到的真實績效自我調整。
"""
import secrets
from datetime import date, datetime, timedelta

from app.db import (
    get_user_by_username, create_user, get_or_create_paper_account, update_paper_cash,
    get_all_db_tickers_with_meta, get_all_latest_fundamentals, get_candles,
    get_claude_strategy_config, save_claude_strategy_config,
)
from app.services.paper_trading import (
    place_market_order, get_positions_with_price, get_order_history,
    get_account_summary, get_performance_stats,
)
from app.services.signal_tracking import get_scan_verdict

LONGTERM_USERNAME  = "claude_longterm"
SHORTTERM_USERNAME = "claude_shortterm"
DAYTRADE_USERNAME  = "claude_daytrade"
INITIAL_CASH = 1_000_000

LT_MIN_VOLUME_ZHANG = 500   # 長期投資流動性門檻：最近一天成交量至少500張

SCAN_SOURCE_LABEL = {
    "volume_breakout_loose": "量價突破(寬鬆)",
    "bird_beak":             "鳥嘴與分歧",
    "ema60_breakout":        "EMA60貼線噴出",
    "rs_momentum":           "RS動能",
}

DEFAULT_CONFIG = {
    "lt_max_pe":          15.0,
    "lt_min_div_yield":   4.0,
    "lt_target_holdings": 10,
    "lt_stop_loss_pct":   -20.0,  # 保底停損：不管條件是否還符合，單筆虧損超過這個幅度就立刻出場，不用等到月度審視
    "st_position_pct":    0.07,
    "st_stop_loss_pct":   -6.0,
    "st_take_profit_trigger_pct": 10.0,  # 曾經漲到這個報酬率以上，才開始追蹤移動停利
    "st_trailing_stop_pct":       5.0,   # 觸發後，從最高報酬回落超過這個百分點就出場
    "st_max_hold_days":   20,
    "st_max_positions":   12,
    "st_scan_weights":    {
        # 法人連買在策略成績單判定無效（20日超額報酬≈0）已移除，換成超額報酬最高的鳥嘴與分歧
        "volume_breakout_loose": 1.0, "bird_beak": 1.0,
        "ema60_breakout": 1.0, "rs_momentum": 1.0,
    },
    "dt_candidate_pool":          30,     # 從成交值排行前N檔挑候選
    "dt_min_change_pct":          3.0,    # 進場門檻下限：今日累計漲幅至少要有這麼多，確認有動能
    "dt_max_change_pct":          9.0,    # 進場門檻上限：太接近漲停風險是買不到/隨時鎖死，避免追在最頂
    "dt_position_pct":            0.15,
    "dt_max_positions":           5,
    "dt_stop_loss_pct":          -3.0,
    "dt_take_profit_trigger_pct": 3.0,
    "dt_trailing_stop_pct":       1.5,
    "dt_entry_cutoff_time":       "12:30",  # 這之後不再新進場，留時間讓部位在收盤前能正常出場
    "dt_force_close_time":       "13:25",   # 收盤前強制平倉，當沖不留倉過夜
    "last_shortterm_review_month":    None,
    "last_longterm_rebalance_month":  None,
    "last_longterm_quarterly_review": None,
}


def _get_config() -> dict:
    cfg = get_claude_strategy_config() or {}
    merged = {**DEFAULT_CONFIG, **cfg}
    # st_scan_weights 只保留目前還在用的訊號來源：換掉/淘汰某個來源後（例如量價突破改用
    # 寬鬆版）舊版存檔裡殘留的權重欄位不會自動消失，用「已存的值覆蓋預設值，但只保留
    # 現役來源」的方式做欄位淘汰，不然舊key會一直留在設定裡卡著。
    saved_weights = cfg.get("st_scan_weights", {})
    merged["st_scan_weights"] = {
        k: saved_weights.get(k, v) for k, v in DEFAULT_CONFIG["st_scan_weights"].items()
    }
    return merged


def _ensure_user(username: str) -> tuple[int, bool]:
    """回傳 (user_id, 是否剛建立)。系統帳號用隨機密碼，不給登入用。"""
    user = get_user_by_username(username)
    if user:
        return user["id"], False
    from app.routers.auth import _hash_password
    user_id = create_user(username, _hash_password(secrets.token_hex(32)))
    return user_id, True


def ensure_claude_accounts() -> tuple[int, int, int]:
    """確保長期/短期/當沖三個帳戶都存在，剛建立的話給預設本金。回傳 (長期user_id, 短期user_id, 當沖user_id)。"""
    lt_id, lt_new = _ensure_user(LONGTERM_USERNAME)
    st_id, st_new = _ensure_user(SHORTTERM_USERNAME)
    dt_id, dt_new = _ensure_user(DAYTRADE_USERNAME)
    get_or_create_paper_account(lt_id)
    get_or_create_paper_account(st_id)
    get_or_create_paper_account(dt_id)
    if lt_new:
        update_paper_cash(lt_id, INITIAL_CASH)
    if st_new:
        update_paper_cash(st_id, INITIAL_CASH)
    if dt_new:
        update_paper_cash(dt_id, INITIAL_CASH)
    return lt_id, st_id, dt_id


# ── 短期交易：每日進場／出場 ──────────────────────────────────

def _shortterm_reason(scan_type: str, hit: dict) -> str:
    label = SCAN_SOURCE_LABEL.get(scan_type, scan_type)
    if scan_type == "volume_breakout_loose":
        return f"{label}：今日量為近5日均量 {hit.get('vol_ratio')} 倍，收盤創20日新高"
    if scan_type == "bird_beak":
        return f"{label}：日K 5MA／20MA 黏合後發散，MA5 站上 MA20 且收盤在 MA5 之上"
    if scan_type == "ema60_breakout":
        return f"{label}：{'、'.join(hit.get('reasons', []))}"
    if scan_type == "rs_momentum":
        return f"{label}：近20個交易日漲幅 {hit.get('ret20_pct')}%，站上5日均線且量能放大"
    return label


def run_shortterm_daily(scan_hits: dict[str, list]) -> list[dict]:
    """每天排程呼叫：scan_hits 是當天已經跑過的掃描結果
    {"volume_breakout_loose": [...], "bird_beak": [...], "ema60_breakout": [...],
    "rs_momentum": [...]}，不用重新掃一次。依訊號來源目前的權重決定要不要進場
    （權重0＝該來源暫停使用），已持有的不重複買，短期倉位數達上限就不再開新倉。

    量價突破用的是2倍量增的寬鬆版，不是選股篩選頁/排程通知用的3倍版——回測13個月
    真實資料後發現3倍門檻太嚴格，勝率(43.6%)、損益比(1.37)都比2倍版(46.7%/1.72)差，
    所以Claude短期交易帳號改用寬鬆版；公開的選股篩選頁維持3倍不變。RS動能是新增的
    相對強度動量選股（近20日漲幅≥25%+站上5日均線+量增），回測起來是表現最好的一個
    （勝率48%、損益比1.76）。這些數字都只反映回測當時的市場狀況，之後會依實際追蹤
    到的績效（run_shortterm_monthly_review）持續調整權重，不會固定不變。
    """
    cfg = _get_config()
    user_id = ensure_claude_accounts()[1]
    account = get_account_summary(user_id)
    positions = get_positions_with_price(user_id)
    held_tickers = {p["ticker"] for p in positions}

    entries = []
    if len(held_tickers) >= cfg["st_max_positions"]:
        return entries

    weights = cfg["st_scan_weights"]
    for scan_type in sorted(scan_hits.keys(), key=lambda t: weights.get(t, 1.0), reverse=True):
        weight = weights.get(scan_type, 1.0)
        if weight <= 0:
            continue
        for hit in scan_hits.get(scan_type) or []:
            if len(held_tickers) >= cfg["st_max_positions"]:
                break
            ticker = hit.get("ticker")
            if not ticker or ticker in held_tickers:
                continue
            price = hit.get("close") or hit.get("entry_price")
            if not price:
                continue
            budget = account["equity"] * cfg["st_position_pct"] * min(weight, 1.5)
            lots = int(budget // (price * 1000))
            if lots <= 0:
                continue
            reason = _shortterm_reason(scan_type, hit)
            try:
                order = place_market_order(user_id, ticker, "buy", lots, reason=reason)
                held_tickers.add(ticker)
                entries.append({"ticker": ticker, "name": hit.get("name"), "lots": lots,
                                 "price": order["price"], "reason": reason})
            except Exception as e:
                print(f"[Claude短期] 買進 {ticker} 失敗: {e}")
    return entries


def run_shortterm_exits() -> list[dict]:
    """每天排程呼叫：檢查短期帳戶持股，觸及停損、觸發移動停利或滿最大持有天數就出場。"""
    cfg = _get_config()
    user_id = ensure_claude_accounts()[1]
    positions = get_positions_with_price(user_id)
    if not positions:
        return []

    orders = get_order_history(user_id, limit=500)
    first_buy_ts = {}
    for o in reversed(orders):  # orders 新到舊，反過來變舊到新，取第一次出現的買進時間＝進場時間
        if o["side"] == "buy" and o["ticker"] not in first_buy_ts:
            first_buy_ts[o["ticker"]] = o["created_at"]

    today_str = date.today().strftime("%Y-%m-%d")
    exits = []
    for p in positions:
        ticker = p["ticker"]
        reason = None
        if p.get("return_pct") is not None and p["return_pct"] <= cfg["st_stop_loss_pct"]:
            reason = f"觸發停損（報酬率 {p['return_pct']}%）"
        else:
            entry_ts = first_buy_ts.get(ticker)
            if entry_ts is None:
                continue
            entry_date = date.fromtimestamp(entry_ts).strftime("%Y-%m-%d")
            candles = get_candles(ticker, entry_date, today_str)
            trading_days_held = max(0, len(candles) - 1)

            # 移動停利：曾經漲到「觸發門檻」以上，之後從最高報酬回落超過「回落幅度」才出場，
            # 不用一漲到門檻就急著賣、讓真正噴出的飆股可以繼續抱，但拉回一定幅度要先落袋
            if candles and p.get("avg_cost"):
                peak_return_pct = (max(c["close"] for c in candles) - p["avg_cost"]) / p["avg_cost"] * 100
                if peak_return_pct >= cfg["st_take_profit_trigger_pct"]:
                    current_return = p.get("return_pct", peak_return_pct)
                    if peak_return_pct - current_return >= cfg["st_trailing_stop_pct"]:
                        reason = f"移動停利（最高報酬 {round(peak_return_pct, 2)}%，回落到 {current_return}% 出場）"

            if not reason and trading_days_held >= cfg["st_max_hold_days"]:
                reason = f"持有滿 {trading_days_held} 個交易日，依規則出場"
        if not reason:
            continue
        try:
            order = place_market_order(user_id, ticker, "sell", p["lots"], reason=reason)
            exits.append({"ticker": ticker, "name": p.get("name"), "lots": p["lots"],
                          "price": order["price"], "reason": reason, "realized_pl": order.get("realized_pl")})
        except Exception as e:
            print(f"[Claude短期] 賣出 {ticker} 失敗: {e}")
    return exits


# 策略成績單判定 → 下單權重。0＝暫停該來源，0.5＝縮小倉位，1.5＝加碼
REVIEW_WEIGHT_BY_VERDICT = {"有效": 1.5, "普通": 0.5, "無效": 0.0}


def run_shortterm_monthly_review() -> dict | None:
    """每月第一次執行 daily_update 時跑一次：用近90天各訊號來源、已滿20個交易日可評估的
    訊號，依「策略成績單」同一套標準（20日超額報酬 vs 全市場平均）判定，調整下個月的下單權重。
    不看原始勝率：大盤一起漲的時候隨便買都容易「贏」，勝率高不代表訊號本身有優勢。
    樣本不足就維持原權重，避免用太少資料亂調。
    """
    this_month = date.today().strftime("%Y-%m")
    cfg = _get_config()
    if cfg.get("last_shortterm_review_month") == this_month:
        return None

    since = (date.today() - timedelta(days=90)).strftime("%Y-%m-%d")
    new_weights = {}
    summary = {}
    for scan_type in SCAN_SOURCE_LABEL:
        stats = get_scan_verdict(scan_type, since)
        weight = REVIEW_WEIGHT_BY_VERDICT.get(stats["verdict"])
        if weight is None:
            new_weights[scan_type] = cfg["st_scan_weights"].get(scan_type, 1.0)
            continue
        new_weights[scan_type] = weight
        summary[scan_type] = {**stats, "weight": weight}

    cfg["st_scan_weights"] = new_weights
    cfg["last_shortterm_review_month"] = this_month
    save_claude_strategy_config(cfg)
    return summary


# ── 長期投資：月度換股、季度門檻回顧 ──────────────────────────

def _stock_trend_and_liquidity(ticker: str) -> tuple[float, float] | None:
    """回傳 (收盤價, EMA60) 前提是流動性足夠、資料夠、且站上EMA60；不符合就回傳 None。"""
    from app.services.stock_data import ema_series
    from_date = (date.today() - timedelta(days=400)).strftime("%Y-%m-%d")
    to_date   = date.today().strftime("%Y-%m-%d")
    records = get_candles(ticker, from_date, to_date)
    if not records or len(records) < 62:
        return None
    last_vol_zhang = (records[-1].get("volume") or 0) / 1000
    if last_vol_zhang < LT_MIN_VOLUME_ZHANG:
        return None
    closes = [r["close"] for r in records if r["close"] is not None]
    ema = ema_series(closes, 60)[-1]
    close = closes[-1]
    if not close or not ema or close <= ema:
        return None
    return close, round(ema, 2)


def _screen_longterm_candidates(cfg: dict) -> list[dict]:
    """本益比 < 門檻、殖利率 > 門檻、站上EMA60、流動性足夠，三個條件都符合才入選。"""
    fundamentals = get_all_latest_fundamentals()
    candidates = []
    for row in get_all_db_tickers_with_meta():
        ticker = row["ticker"]
        if row.get("parent_industry") == "金融保險":
            continue
        fund = fundamentals.get(ticker)
        if not fund or not fund.get("pe_ratio") or not fund.get("dividend_yield"):
            continue
        if fund["pe_ratio"] <= 0 or fund["pe_ratio"] > cfg["lt_max_pe"]:
            continue
        if fund["dividend_yield"] < cfg["lt_min_div_yield"]:
            continue
        trend = _stock_trend_and_liquidity(ticker)
        if not trend:
            continue
        close, ema60 = trend
        score = fund["dividend_yield"] - fund["pe_ratio"] / 5
        candidates.append({
            "ticker": ticker, "name": row.get("name") or "",
            "pe_ratio": fund["pe_ratio"], "dividend_yield": fund["dividend_yield"],
            "close": close, "ema60": ema60, "score": score,
        })
    candidates.sort(key=lambda c: c["score"], reverse=True)
    return candidates


def run_longterm_stop_loss() -> list[dict]:
    """每天排程呼叫（跟月度換股不同，不用等到月初）：單筆虧損跌破保底停損就立刻出場。
    月度換股只在乎「本益比/殖利率/EMA60這三個條件是否還符合」，符合就算大跌也不會賣，
    這支專門補這個空隙——避免財報/消息面突發利空在月中重挫，卻要等到下個月審視才出場。
    """
    cfg = _get_config()
    user_id = ensure_claude_accounts()[0]
    positions = get_positions_with_price(user_id)
    if not positions:
        return []

    exits = []
    for p in positions:
        if p.get("return_pct") is None or p["return_pct"] > cfg["lt_stop_loss_pct"]:
            continue
        reason = f"觸發保底停損（報酬率 {p['return_pct']}%，跌破 {cfg['lt_stop_loss_pct']}%）"
        try:
            order = place_market_order(user_id, p["ticker"], "sell", p["lots"], reason=reason)
            exits.append({"ticker": p["ticker"], "name": p.get("name"), "lots": p["lots"],
                          "price": order["price"], "reason": reason, "realized_pl": order.get("realized_pl")})
        except Exception as e:
            print(f"[Claude長期] 停損賣出 {p['ticker']} 失敗: {e}")
    return exits


def run_longterm_rebalance() -> dict | None:
    """每月第一次執行 daily_update 時跑一次：不再符合條件的持股賣出，新入選的等權重買進。"""
    this_month = date.today().strftime("%Y-%m")
    cfg = _get_config()
    if cfg.get("last_longterm_rebalance_month") == this_month:
        return None

    user_id = ensure_claude_accounts()[0]
    candidates = _screen_longterm_candidates(cfg)
    target = candidates[:cfg["lt_target_holdings"]]
    target_map = {c["ticker"]: c for c in target}
    target_tickers = set(target_map.keys())

    positions = get_positions_with_price(user_id)
    held_tickers = {p["ticker"] for p in positions}

    sold, bought = [], []
    for p in positions:
        if p["ticker"] in target_tickers:
            continue
        try:
            reason = "月度重新篩選：不再符合長期投資條件（本益比／殖利率／站上EMA60其中一項不符）"
            order = place_market_order(user_id, p["ticker"], "sell", p["lots"], reason=reason)
            sold.append({"ticker": p["ticker"], "name": p.get("name"), "realized_pl": order.get("realized_pl")})
        except Exception as e:
            print(f"[Claude長期] 賣出 {p['ticker']} 失敗: {e}")

    new_tickers = [t for t in target_tickers if t not in held_tickers]
    if new_tickers:
        account = get_account_summary(user_id)
        budget_each = account["equity"] / cfg["lt_target_holdings"]
        for ticker in new_tickers:
            c = target_map[ticker]
            lots = int(budget_each // (c["close"] * 1000))
            if lots <= 0:
                continue
            try:
                reason = (f"長期投資選股：本益比 {c['pe_ratio']}、殖利率 {c['dividend_yield']}%、"
                          f"站上EMA60（現價 {c['close']} > EMA60 {c['ema60']}）")
                order = place_market_order(user_id, ticker, "buy", lots, reason=reason)
                bought.append({"ticker": ticker, "name": c["name"], "lots": lots, "price": order["price"]})
            except Exception as e:
                print(f"[Claude長期] 買進 {ticker} 失敗: {e}")

    cfg["last_longterm_rebalance_month"] = this_month
    save_claude_strategy_config(cfg)
    return {"sold": sold, "bought": bought, "candidates_found": len(candidates)}


def run_longterm_quarterly_review() -> dict | None:
    """每季第一次執行時跑一次：檢視近期已平倉交易的整體勝率，數據顯示門檻太鬆（勝率低）
    就收緊，太嚴（勝率極高，可能篩選過頭、候選池太小）就適度放寬，在合理範圍內微調。
    """
    q = (date.today().month - 1) // 3 + 1
    this_quarter = f"{date.today().year}-Q{q}"
    cfg = _get_config()
    if cfg.get("last_longterm_quarterly_review") == this_quarter:
        return None

    user_id = ensure_claude_accounts()[0]
    stats = get_performance_stats(user_id)
    adjustment = None
    if stats["total_trades"] >= 5 and stats["win_rate"] is not None:
        if stats["win_rate"] < 40:
            cfg["lt_max_pe"] = max(8.0, round(cfg["lt_max_pe"] - 1, 1))
            cfg["lt_min_div_yield"] = min(8.0, round(cfg["lt_min_div_yield"] + 0.5, 1))
            adjustment = "門檻收緊（近期勝率偏低）"
        elif stats["win_rate"] > 70:
            cfg["lt_max_pe"] = min(25.0, round(cfg["lt_max_pe"] + 1, 1))
            cfg["lt_min_div_yield"] = max(2.0, round(cfg["lt_min_div_yield"] - 0.5, 1))
            adjustment = "門檻放寬（近期勝率很高，適度擴大候選池）"

    cfg["last_longterm_quarterly_review"] = this_quarter
    save_claude_strategy_config(cfg)
    return {
        "stats": stats, "adjustment": adjustment,
        "new_max_pe": cfg["lt_max_pe"], "new_min_div_yield": cfg["lt_min_div_yield"],
    }


# ── 當沖：盤中每2分鐘檢查出場/進場 ──────────────────────────────

def run_day_trading_check() -> dict:
    """盤中排程每 2 分鐘呼叫一次：先檢查目前持倉要不要出場（含收盤前強制平倉），
    再篩選新進場標的。跟長期/短期不同，這裡當天買的一定要當天賣掉（place_market_order
    傳 allow_day_trade=True 跳過現股不可當沖的限制），不留倉過夜。

    價格來源特別注意：get_positions_with_price() 背後的 get_stock_info() 有5分鐘快取
    （這個快取之前害看盤K線卡住過），當沖判斷停損/停利需要盤中即時價，所以這裡改用
    不快取的 get_watchlist_quotes() 自己抓即時價、算報酬率，get_positions_with_price()
    只拿來取張數/成本這些不會變的靜態欄位。
    """
    from app.services.stock_data import (
        get_watchlist_quotes, get_trade_value_ranking, _enrich_with_intraday,
        get_stock_info, get_intraday_candles, is_market_open_today,
    )

    # 排程週一到週五都會跑，國定假日／颱風假要自己擋：曾經在 9/25、9/28 休市日用舊報價買賣
    if not is_market_open_today():
        print("[Claude當沖] 今天休市（報價日期不是今天），不交易")
        return {"exits": [], "entries": []}

    cfg = _get_config()
    user_id = ensure_claude_accounts()[2]
    now_str = datetime.now().strftime("%H:%M")
    today_str = date.today().strftime("%Y-%m-%d")
    force_close = now_str >= cfg["dt_force_close_time"]

    # 今天已經交易過的股票（買或賣都算）：同一檔當天只做一次進出，避免2分鐘一次的雜訊反覆進出
    orders = get_order_history(user_id, limit=200)
    todays_traded: set[str] = set()
    todays_buy_ts: dict[str, float] = {}
    for o in reversed(orders):  # 新到舊反過來變舊到新，取第一次買進時間＝進場時間
        if datetime.fromtimestamp(o["created_at"]).strftime("%Y-%m-%d") != today_str:
            continue
        todays_traded.add(o["ticker"])
        if o["side"] == "buy" and o["ticker"] not in todays_buy_ts:
            todays_buy_ts[o["ticker"]] = o["created_at"]

    positions = get_positions_with_price(user_id)
    fresh_quotes = {q["ticker"]: q for q in get_watchlist_quotes([p["ticker"] for p in positions])} if positions else {}

    exits = []
    held_tickers = {p["ticker"] for p in positions}
    for p in positions:
        ticker = p["ticker"]
        fresh_q = fresh_quotes.get(ticker, {})
        fresh_price = fresh_q.get("close")
        return_pct = (round((fresh_price - p["avg_cost"]) / p["avg_cost"] * 100, 2)
                      if fresh_price and p.get("avg_cost") else None)

        reason = None
        if force_close:
            reason = "當沖強制收盤平倉"
        elif fresh_q.get("is_limit_up"):
            # 當沖規則：當天買當天賣，鎖漲停代表今天已經到頂，不會再更高，直接出場鎖利
            reason = f"已鎖漲停（報酬率 {return_pct}%），今天不會再更高，直接出場"
        elif return_pct is not None and return_pct <= cfg["dt_stop_loss_pct"]:
            reason = f"當沖停損（報酬率 {return_pct}%）"
        else:
            entry_ts = todays_buy_ts.get(ticker)
            if entry_ts and p.get("avg_cost"):
                candles = get_intraday_candles(ticker, "5")
                since_entry = [c for c in candles if c.get("date") and c["date"] >= entry_ts and c.get("high")]
                if since_entry:
                    peak_return_pct = (max(c["high"] for c in since_entry) - p["avg_cost"]) / p["avg_cost"] * 100
                    if peak_return_pct >= cfg["dt_take_profit_trigger_pct"]:
                        current_return = return_pct if return_pct is not None else peak_return_pct
                        if peak_return_pct - current_return >= cfg["dt_trailing_stop_pct"]:
                            reason = f"當沖移動停利（最高報酬 {round(peak_return_pct, 2)}%，回落到 {current_return}% 出場）"
        if not reason:
            continue
        try:
            order = place_market_order(user_id, ticker, "sell", p["lots"], price=fresh_price,
                                        reason=reason, allow_day_trade=True)
            exits.append({"ticker": ticker, "name": p.get("name"), "lots": p["lots"],
                          "price": order["price"], "reason": reason, "realized_pl": order.get("realized_pl")})
            held_tickers.discard(ticker)
            todays_traded.add(ticker)
        except Exception as e:
            print(f"[Claude當沖] 賣出 {ticker} 失敗: {e}")

    entries = []
    if not force_close and now_str < cfg["dt_entry_cutoff_time"] and len(held_tickers) < cfg["dt_max_positions"]:
        candidates = get_trade_value_ranking(limit=cfg["dt_candidate_pool"], force=True)
        candidates = _enrich_with_intraday(candidates)
        account = get_account_summary(user_id)
        budget = account["equity"] * cfg["dt_position_pct"]

        for c in candidates:
            if len(held_tickers) >= cfg["dt_max_positions"]:
                break
            ticker = c["ticker"]
            if ticker in held_tickers or ticker in todays_traded:
                continue
            chg = c.get("change_pct")
            if chg is None or not (cfg["dt_min_change_pct"] <= chg <= cfg["dt_max_change_pct"]):
                continue
            if c.get("is_limit_up") or c.get("is_limit_down"):
                continue
            price = c.get("close")
            if not price:
                continue
            info = get_stock_info(ticker)
            if info.get("is_attention") or info.get("is_disposition"):
                continue
            lots = int(budget // (price * 1000))
            if lots <= 0:
                continue
            try:
                reason = f"當沖動能：成交值排行前{cfg['dt_candidate_pool']}名，今日漲幅 {chg}%"
                order = place_market_order(user_id, ticker, "buy", lots, price=price, reason=reason)
                held_tickers.add(ticker)
                todays_traded.add(ticker)
                entries.append({"ticker": ticker, "name": c.get("name"), "lots": lots,
                                "price": order["price"], "reason": reason})
            except Exception as e:
                print(f"[Claude當沖] 買進 {ticker} 失敗: {e}")

    return {"exits": exits, "entries": entries}


# ── 顯示用 ──────────────────────────────────────────────────

USERNAME_BY_STRATEGY = {
    "longterm":  LONGTERM_USERNAME,
    "shortterm": SHORTTERM_USERNAME,
    "daytrade":  DAYTRADE_USERNAME,
}


def get_claude_portfolio(strategy: str) -> dict:
    """strategy: "longterm"／"shortterm"／"daytrade"。回傳帳戶摘要、持股(含最近一次買進理由)、成交紀錄。"""
    username = USERNAME_BY_STRATEGY.get(strategy, SHORTTERM_USERNAME)
    user = get_user_by_username(username)
    if not user:
        return {"account": None, "positions": [], "orders": []}

    user_id = user["id"]
    account = get_account_summary(user_id)
    positions = get_positions_with_price(user_id)
    orders = get_order_history(user_id, limit=200)

    latest_buy_reason = {}
    latest_buy_date = {}
    for o in orders:  # 新到舊，第一次遇到某ticker的買進單就是目前持股的理由/買入日期
        if o["side"] == "buy" and o["ticker"] not in latest_buy_reason:
            latest_buy_reason[o["ticker"]] = o.get("reason")
            latest_buy_date[o["ticker"]] = o.get("created_at")
    for p in positions:
        p["reason"] = latest_buy_reason.get(p["ticker"])
        p["buy_date"] = latest_buy_date.get(p["ticker"])

    return {"account": account, "positions": positions, "orders": orders[:50],
            "summary": _performance_summary(user, account)}


# 加權指數某日收盤只會抓一次（起始日固定，不會變）
_taiex_close_cache: dict[str, float] = {}


def _taiex_close_on_or_after(d: str) -> tuple[str, float] | None:
    """起始日（含）之後第一個交易日的加權指數收盤。沿用 futures_data 的 yfinance ^TWII 做法。"""
    if d in _taiex_close_cache:
        return _taiex_close_cache[d]
    import yfinance as yf
    start = datetime.strptime(d, "%Y-%m-%d")
    hist = yf.Ticker("^TWII").history(start=start.strftime("%Y-%m-%d"),
                                      end=(start + timedelta(days=10)).strftime("%Y-%m-%d"), interval="1d")
    if hist.empty:
        return None
    first = hist.iloc[0]
    result = (hist.index[0].strftime("%Y-%m-%d"), round(float(first["Close"]), 2))
    _taiex_close_cache[d] = result
    return result


def _performance_summary(user: dict, account: dict | None) -> dict | None:
    """L7：起始資金、累計報酬、同期加權指數報酬，讓使用者判斷策略是否贏過大盤。
    起始日＝帳戶建立日；目前各帳戶都只在建立時給一次本金、沒有後續入金，所以本金固定是 INITIAL_CASH。"""
    if not account:
        return None
    start_date = datetime.fromtimestamp(user["created_at"]).strftime("%Y-%m-%d")
    summary = {
        "initial_cash": INITIAL_CASH,
        "start_date": start_date,
        "total_return_pct": round((account["equity"] / INITIAL_CASH - 1) * 100, 2),
        "taiex_start_date": None, "taiex_start": None, "taiex_now": None, "taiex_return_pct": None,
    }
    try:
        from app.services.stock_data import get_taiex_quote
        base = _taiex_close_on_or_after(start_date)
        now = get_taiex_quote().get("price")
        if base and now:
            summary.update({
                "taiex_start_date": base[0], "taiex_start": base[1], "taiex_now": now,
                "taiex_return_pct": round((now / base[1] - 1) * 100, 2),
            })
    except Exception as e:
        print(f"[Claude交易] 加權指數對照失敗: {e}")
    return summary


def get_claude_strategy_summary() -> dict:
    """回傳目前生效的策略參數，供前端顯示透明度用。"""
    return _get_config()


def get_claude_performance(strategy: str) -> dict:
    """strategy: "longterm"／"shortterm"／"daytrade"。回傳該帳戶已平倉交易的勝率/損益比等統計，
    供「訊號績效總覽」頁比較各帳戶實際交易成效用。"""
    username = USERNAME_BY_STRATEGY.get(strategy, SHORTTERM_USERNAME)
    user = get_user_by_username(username)
    if not user:
        return {"total_trades": 0}
    return get_performance_stats(user["id"])
