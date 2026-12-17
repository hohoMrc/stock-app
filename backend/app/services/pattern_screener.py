"""選股三型態（Y1 趨勢突破／Y2 拉回買點／Y3 法人＋營收）的判斷規則，每日掃描與歷史回測共用同一份。

規則式篩選、非預測；參數依 stock-holin-screener-strategies-spec.md 定版，不要自行調整。
價格指標（均線、RSI、量比、綜合評分）一律用還原權息日 K；股價 ≥10 元、20 日均成交值用原始價。
"""
from app.services.stock_score import _rsi_wilder, compute_score

PATTERNS = {
    "pattern_y1": {"label": "趨勢突破", "short": "Y1", "min_score": 58},
    "pattern_y2": {"label": "拉回買點", "short": "Y2", "min_score": 50},
    "pattern_y3": {"label": "法人＋營收", "short": "Y3", "min_score": 55},
}

# Y0 共用股票池
MIN_AVG_VALUE = 5e7     # 近 20 日平均成交值 ≥ NT$5,000 萬
MIN_PRICE = 10          # 最近收盤 ≥ 10 元（原始價）
MIN_BARS = 120          # 掛牌後日 K ≥ 120 根
SCORE_WINDOW = 150      # 綜合評分用最後 150 根（與個股頁 get_stock_score 一致）

# Y5 參考風險
STOP_PCT, TARGET_PCT = 0.92, 1.20


def is_common_stock(ticker: str) -> bool:
    """排除 ETF／ETN／受益證券（00、01、02 開頭或 6 碼），只留 4 碼個股（含 91 開頭 TDR）。"""
    return len(ticker) == 4 and ticker.isdigit() and not ticker.startswith("0")


def universe_check(raw_closes: list[float], raw_vols: list[float], n_listed_bars: int) -> tuple[bool, dict]:
    """Y0。raw_* 以訊號日為最後一筆，至少 20 筆。回傳 (是否通過, 數值)。"""
    vals = [c * v for c, v in zip(raw_closes[-20:], raw_vols[-20:]) if c and v is not None]
    avg_value = sum(vals) / 20 if len(raw_closes) >= 20 else 0
    price = raw_closes[-1] if raw_closes else None
    info = {"avg_value": avg_value, "price": price, "bars": n_listed_bars}
    ok = bool(price and price >= MIN_PRICE and avg_value >= MIN_AVG_VALUE and n_listed_bars >= MIN_BARS)
    return ok, info


def _mean(xs):
    return sum(xs) / len(xs)


def tech(closes: list[float], vols: list[float]) -> dict | None:
    """訊號日（最後一筆）的價量特徵；closes/vols 是還原日 K，至少 70 根（MA60 十日前要 70 根）。"""
    n = len(closes)
    if n < 70:
        return None
    base_vol = _mean(vols[-21:-1])
    return {
        "close": closes[-1],
        "prev_close": closes[-2],
        "high59": max(closes[-60:-1]),
        "ma20": _mean(closes[-20:]), "ma20_5": _mean(closes[-25:-5]),
        "ma60": _mean(closes[-60:]), "ma60_10": _mean(closes[-70:-10]),
        "vol_ratio": vols[-1] / base_vol if base_vol > 0 else None,
    }


def _score(window_bars: list[dict]) -> int:
    return compute_score(window_bars[-SCORE_WINDOW:])["score"]["total"]


def _rsi(window_bars: list[dict]) -> float | None:
    # 跟綜合評分同一個視窗算 Wilder RSI，入選理由的 RSI 才會跟個股頁一致
    return _rsi_wilder([float(b["close"]) for b in window_bars[-SCORE_WINDOW:]])


def _f(v, d=2):
    return f"{v:,.{d}f}"


def check_y1(t: dict, window_bars: list[dict]) -> tuple[bool, list[str], dict]:
    vr = t["vol_ratio"]
    if not (t["close"] > t["high59"] and t["ma20"] > t["ma60"] and t["ma20"] > t["ma20_5"] and vr and vr >= 1.5):
        return False, [], {}
    score = _score(window_bars)
    if score < PATTERNS["pattern_y1"]["min_score"]:
        return False, [], {}
    return True, [
        f"60 日新高（收盤 {_f(t['close'])} > 前 59 日最高 {_f(t['high59'])}）",
        f"MA20 {_f(t['ma20'])} > MA60 {_f(t['ma60'])}",
        f"MA20 上彎（5 日前 {_f(t['ma20_5'])}）",
        f"量比 {vr:.2f}",
        f"評分 {score}",
    ], {"score": score, "vol_ratio": vr}


def check_y2(t: dict, window_bars: list[dict]) -> tuple[bool, list[str], dict]:
    vr = t["vol_ratio"]
    dev = (t["close"] - t["ma20"]) / t["ma20"]
    if not (t["ma60"] > t["ma60_10"] and abs(dev) <= 0.03 and vr is not None and vr <= 0.8):
        return False, [], {}
    rsi = _rsi(window_bars)
    if rsi is None or not (40 <= rsi <= 55):
        return False, [], {}
    score = _score(window_bars)
    if score < PATTERNS["pattern_y2"]["min_score"]:
        return False, [], {}
    return True, [
        f"MA60 上彎（{_f(t['ma60'])} > 10 日前 {_f(t['ma60_10'])}）",
        f"距 MA20 {dev * 100:+.2f}%（MA20 {_f(t['ma20'])}）",
        f"RSI14 {rsi:.1f}",
        f"量比 {vr:.2f}（量縮）",
        f"評分 {score}",
    ], {"score": score, "vol_ratio": vr, "rsi": rsi}


def inst_streak(rows: list[tuple]) -> tuple[int, int]:
    """rows：依日期遞增的 (foreign_net, trust_net)，最後一筆是訊號日。回傳 (外資連買天數, 投信連買天數)。"""
    def streak(idx):
        n = 0
        for r in reversed(rows):
            if r[idx] is not None and r[idx] > 0:
                n += 1
            else:
                break
        return n
    return streak(0), streak(1)


def check_y3(t: dict, window_bars: list[dict], foreign_days: int, trust_days: int,
             rev_ym: str | None, rev_yoy: float | None) -> tuple[bool, list[str], dict]:
    if not (max(foreign_days, trust_days) >= 3 and rev_yoy is not None and rev_yoy >= 20 and t["close"] > t["ma20"]):
        return False, [], {}
    score = _score(window_bars)
    if score < PATTERNS["pattern_y3"]["min_score"]:
        return False, [], {}
    who = []
    if foreign_days >= 3:
        who.append(f"外資連買 {foreign_days} 日")
    if trust_days >= 3:
        who.append(f"投信連買 {trust_days} 日")
    return True, [
        "・".join(who),
        f"{rev_ym[:4]}/{rev_ym[5:]} 營收年增 {rev_yoy:+.1f}%",
        f"收盤 {_f(t['close'])} > MA20 {_f(t['ma20'])}",
        f"評分 {score}",
    ], {"score": score, "vol_ratio": t["vol_ratio"], "foreign_days": foreign_days, "trust_days": trust_days}


def risk_levels(t: dict) -> dict:
    """Y5：參考停損＝收盤×0.92 與 MA60 取較高者；MA60 在收盤之上時（股價已跌破季線）停損價會高於現價
    沒有意義，這時只用 -8%。參考停利＝+20%。"""
    c, ma60 = t["close"], t["ma60"]
    stop = max(c * STOP_PCT, ma60) if ma60 < c else c * STOP_PCT
    return {"stop": round(stop, 2), "stop_basis": "MA60" if stop == ma60 else "-8%", "target": round(c * TARGET_PCT, 2)}


def index_below_ma60(index_closes: list[float]) -> bool | None:
    """Y4：訊號日加權指數收盤 < MA60。資料不足回 None。"""
    if len(index_closes) < 60:
        return None
    return index_closes[-1] < _mean(index_closes[-60:])


def revenue_available_ym(day: str) -> str:
    """D：回測時某天能用的最新營收月份。M 月營收自 M+1 月 11 日起可用（法定 10 日前公告，保守多留一天）。"""
    y, m, d = int(day[:4]), int(day[5:7]), int(day[8:10])
    back = 1 if d >= 11 else 2
    m -= back
    while m <= 0:
        y, m = y - 1, m + 12
    return f"{y}-{m:02d}"
