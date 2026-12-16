"""個股綜合評分（D4）：規則式、確定性計算，不使用任何 AI。

綜合分 = 趨勢×35% + 動能×25% + 量能×20% + 風險×20%（四捨五入）。
- 價格一律用「還原權息」日 K（使用者規則：顯示用原始價，指標／評分／回測用還原價），
  Fugle 取不到時退回 DB 原始價，並在理由中註明。
- 只用「最近一個已收盤交易日」的日 K；盤中不把未完成的當日 K 代入（量比會失真、分數盤中跳動）。
- 所有分段門檻寫死在這個檔案，跟前端「評分怎麼算」說明對應；改門檻時兩邊要一起改。
- compute_score() 是純函式：同一組 K 線輸入，結果完全相同。
"""
from __future__ import annotations

import math
import threading
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Asia/Taipei")
WEIGHTS = {"trend": 0.35, "momentum": 0.25, "volume": 0.20, "risk": 0.20}
LABELS = {"trend": "趨勢", "momentum": "動能", "volume": "量能", "risk": "風險"}
# 收盤後多久才把「今天」的日 K 當成已收盤（13:30 收盤，Fugle 日 K 定案需要一點時間，保守取 14:30）
CLOSE_FINAL_HOUR, CLOSE_FINAL_MINUTE = 14, 30


# ── 指標 ─────────────────────────────────────────────

def _sma(values: list[float], n: int, end: int | None = None) -> float | None:
    """values[:end] 最後 n 筆的平均；不足 n 筆回 None。"""
    end = len(values) if end is None else end
    if end < n:
        return None
    return sum(values[end - n:end]) / n


def _ema_series(values: list[float], span: int) -> list[float]:
    """EMA，以第一筆為起點（等同 pandas ewm(span, adjust=False)）。"""
    k = 2 / (span + 1)
    out, prev = [], None
    for v in values:
        prev = v if prev is None else prev + k * (v - prev)
        out.append(prev)
    return out


def _rsi_wilder(closes: list[float], n: int = 14) -> float | None:
    if len(closes) < n + 1:
        return None
    gains, losses = [], []
    for i in range(1, len(closes)):
        d = closes[i] - closes[i - 1]
        gains.append(max(d, 0.0))
        losses.append(max(-d, 0.0))
    avg_g = sum(gains[:n]) / n
    avg_l = sum(losses[:n]) / n
    for g, l in zip(gains[n:], losses[n:]):
        avg_g = (avg_g * (n - 1) + g) / n
        avg_l = (avg_l * (n - 1) + l) / n
    if avg_l == 0:
        return 100.0 if avg_g > 0 else 50.0
    return 100 - 100 / (1 + avg_g / avg_l)


def compute_indicators(bars: list[dict]) -> dict:
    """bars：依日期遞增的日 K（date/open/high/low/close/volume），最後一根是基準日。"""
    closes = [float(b["close"]) for b in bars]
    vols = [float(b.get("volume") or 0) for b in bars]
    n = len(closes)
    close = closes[-1] if n else None

    ma5, ma20, ma60 = _sma(closes, 5), _sma(closes, 20), _sma(closes, 60)
    ma5_prev5 = _sma(closes, 5, end=n - 5) if n >= 10 else None

    dif = dea = hist = hist_prev = None
    if n >= 35:  # EMA26 + 訊號線 9 日，至少要有 35 根才有意義
        ema12, ema26 = _ema_series(closes, 12), _ema_series(closes, 26)
        difs = [a - b for a, b in zip(ema12, ema26)]
        deas = _ema_series(difs, 9)
        dif, dea = difs[-1], deas[-1]
        hist, hist_prev = difs[-1] - deas[-1], difs[-2] - deas[-2]

    vol_ratio = None
    if n >= 21:
        base = sum(vols[-21:-1]) / 20   # 前 20 日均量，不含基準日
        vol_ratio = vols[-1] / base if base > 0 else None

    def ret(k):
        return (close / closes[-1 - k] - 1) * 100 if n > k and closes[-1 - k] else None

    volatility = None
    if n >= 21:
        rets = [math.log(closes[i] / closes[i - 1]) for i in range(n - 20, n) if closes[i - 1] > 0]
        if len(rets) >= 2:
            mean = sum(rets) / len(rets)
            sd = math.sqrt(sum((r - mean) ** 2 for r in rets) / (len(rets) - 1))
            volatility = sd * math.sqrt(252) * 100

    pos60 = None
    if n >= 60:
        hi = max(float(b["high"]) for b in bars[-60:])
        lo = min(float(b["low"]) for b in bars[-60:])
        pos60 = (close - lo) / (hi - lo) * 100 if hi > lo else 50.0

    day_chg = (close / closes[-2] - 1) * 100 if n >= 2 and closes[-2] else None

    return {
        "close": close, "ma5": ma5, "ma20": ma20, "ma60": ma60, "ma5Prev5": ma5_prev5,
        "rsi14": _rsi_wilder(closes), "macdDif": dif, "macdDea": dea, "macdHist": hist, "macdHistPrev": hist_prev,
        "volRatio": vol_ratio, "ret20Pct": ret(20), "ret60Pct": ret(60), "volatility20Pct": volatility,
        "distMa20Pct": (close / ma20 - 1) * 100 if ma20 else None,
        "distMa60Pct": (close / ma60 - 1) * 100 if ma60 else None,
        "pos60Pct": pos60, "dayChangePct": day_chg, "bars": n,
    }


# ── 四面向評分（分段門檻固定，前端說明同步）────────────────────

def _f(v, d=2):
    return f"{v:.{d}f}"


def _trend(ind: dict) -> tuple[float, list[str]]:
    s, r = 0.0, []
    # 站上均線給滿分；跌破時依乖離線性扣，MA20 乖離 -10%、MA60 乖離 -15% 扣到 0
    for key, dist_key, full, floor in (("ma20", "distMa20Pct", 25, 10), ("ma60", "distMa60Pct", 25, 15)):
        name = key.upper()
        if ind[key] is None:
            s += full / 2
            r.append(f"資料不足，{name} 以中性計分（{full / 2:g} 分）")
        elif ind[dist_key] >= 0:
            s += full
            r.append(f"股價在 {name} 之上（乖離 +{_f(ind[dist_key], 1)}%）")
        else:
            pts = full * max(0.0, 1 - abs(ind[dist_key]) / floor)
            s += pts
            r.append(f"股價在 {name} 之下（乖離 {_f(ind[dist_key], 1)}%，得 {_f(pts, 1)}/{full}）")
    for a, b in (("ma5", "ma20"), ("ma20", "ma60")):
        if ind[a] is None or ind[b] is None:
            s += 10
            r.append(f"資料不足，{a.upper()}／{b.upper()} 排列以中性計分")
        elif ind[a] > ind[b]:
            s += 20
            r.append(f"{a.upper()} {_f(ind[a])} 在 {b.upper()} {_f(ind[b])} 之上")
        else:
            r.append(f"{a.upper()} {_f(ind[a])} 在 {b.upper()} {_f(ind[b])} 之下")
    if ind["ma5"] is None or ind["ma5Prev5"] is None:
        s += 5
        r.append("資料不足，MA5 方向以中性計分")
    elif ind["ma5"] > ind["ma5Prev5"]:
        s += 10
        r.append(f"MA5 較 5 日前上揚（{_f(ind['ma5Prev5'])} → {_f(ind['ma5'])}）")
    else:
        r.append(f"MA5 較 5 日前下彎（{_f(ind['ma5Prev5'])} → {_f(ind['ma5'])}）")
    return s, r


def rsi_points(rsi: float) -> int:
    """RSI 分段（滿分 40）：50–65 最健康；越往過熱或弱勢遞減。"""
    if rsi > 75: return 15
    if rsi > 65: return 28
    if rsi >= 50: return 40
    if rsi >= 40: return 28
    if rsi >= 30: return 15
    return 10


def _momentum(ind: dict) -> tuple[float, list[str]]:
    s, r = 0.0, []
    if ind["rsi14"] is None:
        s += 20
        r.append("資料不足，RSI 以中性計分（20/40）")
    else:
        pts = rsi_points(ind["rsi14"])
        s += pts
        r.append(f"RSI(14) {_f(ind['rsi14'], 1)}（得 {pts}/40）")
    if ind["macdHist"] is None:
        s += 30
        r.append("資料不足，MACD 以中性計分")
    else:
        h, hp = ind["macdHist"], ind["macdHistPrev"]
        s += 25 if h > 0 else 5
        r.append(f"MACD 柱 {'為正' if h > 0 else '為負'}（{_f(h)}）")
        improving = h > hp
        s += 20 if improving else 5
        r.append(f"MACD 柱較前一日{'改善' if improving else '惡化'}（{_f(hp)} → {_f(h)}）")
        s += 15 if ind["macdDif"] > 0 else 0
        r.append(f"DIF {_f(ind['macdDif'])} 在零軸{'之上' if ind['macdDif'] > 0 else '之下'}")
    return s, r


def volume_base_points(vr: float) -> int:
    """量比分段：接近 1 中性，溫和放量最高，爆量或量縮偏低。"""
    if vr < 0.5: return 30
    if vr < 0.8: return 40
    if vr < 1.2: return 55
    if vr < 2.0: return 70
    if vr < 3.0: return 55
    return 40


def _volume(ind: dict) -> tuple[float, list[str]]:
    r = []
    if ind["volRatio"] is None:
        s = 50.0
        r.append("資料不足 21 日，量比以中性計分（50）")
    else:
        s = float(volume_base_points(ind["volRatio"]))
        r.append(f"量比 {_f(ind['volRatio'])}（基準日量 ÷ 前 20 日均量，基礎分 {s:g}）")
    chg = ind["dayChangePct"]
    if chg is not None and chg > 0:
        s += 15
        r.append(f"基準日上漲 {_f(chg)}%（+15）")
    elif chg is not None and chg < 0:
        s -= 20
        r.append(f"基準日下跌 {_f(chg)}%（−20）")
    else:
        r.append("基準日平盤（±0）")
    return max(5.0, min(100.0, s)), r


def volatility_penalty(v: float) -> int:
    if v < 20: return 0
    if v < 30: return 5
    if v < 40: return 10
    if v < 50: return 18
    if v < 70: return 28
    return 40


def dist_penalty(d: float) -> int:
    d = abs(d)
    if d < 3: return 0
    if d < 5: return 5
    if d < 8: return 10
    if d < 12: return 18
    return 25


def rsi_penalty(rsi: float) -> int:
    if rsi > 80: return 20
    if rsi > 75: return 15
    if rsi < 20: return 15
    if rsi < 25: return 10
    return 0


def _risk(ind: dict) -> tuple[float, list[str]]:
    s, r = 100.0, []
    v = ind["volatility20Pct"]
    if v is None:
        r.append("資料不足，波動率不扣分")
    else:
        p = volatility_penalty(v); s -= p
        r.append(f"年化波動率 {_f(v, 1)}%（扣 {p}）")
    d = ind["distMa20Pct"]
    if d is not None:
        p = dist_penalty(d); s -= p
        r.append(f"與 MA20 乖離 {'+' if d >= 0 else ''}{_f(d, 1)}%（扣 {p}）")
    if ind["rsi14"] is not None:
        p = rsi_penalty(ind["rsi14"]); s -= p
        if p:
            r.append(f"RSI {_f(ind['rsi14'], 1)} {'過熱' if ind['rsi14'] > 50 else '過冷'}（扣 {p}）")
    if ind["pos60Pct"] is not None:
        if ind["pos60Pct"] >= 90:
            s -= 10
            r.append(f"位於 60 日區間 {_f(ind['pos60Pct'], 1)}%，貼近高點（扣 10）")
        else:
            r.append(f"位於 60 日區間 {_f(ind['pos60Pct'], 1)}%（≥90% 才扣分）")
    chg = ind["dayChangePct"]
    if chg is not None and abs(chg) > 7:
        s -= 10
        r.append(f"基準日漲跌 {_f(chg)}%，單日波動過大（扣 10）")
    return max(0.0, s), r


def _label(total: int) -> str:
    if total >= 70: return "偏多"
    if total >= 58: return "中性偏多"
    if total >= 45: return "中性"
    if total >= 32: return "中性偏弱"
    return "偏弱"


def _warnings(ind: dict) -> list[str]:
    w = []
    if ind["rsi14"] is not None and ind["rsi14"] > 75:
        w.append(f"RSI {_f(ind['rsi14'], 1)} 過熱")
    if ind["ma60"] is not None and ind["close"] < ind["ma60"]:
        w.append("跌破 MA60")
    if ind["volRatio"] is not None and ind["volRatio"] > 2.5 and (ind["dayChangePct"] or 0) < 0:
        w.append(f"爆量下跌（量比 {_f(ind['volRatio'])}）")
    if ind["distMa20Pct"] is not None and abs(ind["distMa20Pct"]) > 10:
        w.append(f"與 MA20 乖離 {_f(ind['distMa20Pct'], 1)}%")
    if ind["volatility20Pct"] is not None and ind["volatility20Pct"] > 50:
        w.append(f"年化波動率 {_f(ind['volatility20Pct'], 1)}%")
    return w


def _summary(parts: dict[str, int], warnings: list[str]) -> str:
    def lvl(v): return "偏強" if v >= 65 else "中性" if v >= 45 else "偏弱"
    def risk_lvl(v): return "平穩" if v >= 65 else "中等" if v >= 45 else "偏高"
    s = (f"趨勢{lvl(parts['trend'])}、動能{lvl(parts['momentum'])}、"
         f"量能{lvl(parts['volume'])}、風險{risk_lvl(parts['risk'])}")
    if warnings:
        s += f"；留意{'、'.join(warnings[:2])}"
    return s


def _round_half_up(x: float) -> int:
    """Python 的 round() 是銀行家捨入（18.5→18），分數要用一般人習慣的四捨五入。"""
    return int(math.floor(x + 0.5))


def _r(v, d=2):
    return None if v is None else round(v, d)


def compute_score(bars: list[dict], adjusted: bool = True) -> dict:
    """純函式：同一組 bars 永遠得到相同結果。bars 至少要 2 根。"""
    ind = compute_indicators(bars)
    raw = {"trend": _trend(ind), "momentum": _momentum(ind), "volume": _volume(ind), "risk": _risk(ind)}
    scores = {k: _round_half_up(v[0]) for k, v in raw.items()}
    total = _round_half_up(sum(raw[k][0] * WEIGHTS[k] for k in WEIGHTS))
    warnings = _warnings(ind)
    notes = []
    if not adjusted:
        notes.append("還原權息價暫時取不到，本次以原始價計算，除權息前後可能失真")
    if ind["bars"] < 60:
        notes.append(f"上市交易日僅 {ind['bars']} 天，部分指標不足以計算")
    return {
        "score": {
            "total": total,
            "label": _label(total),
            "basisDate": bars[-1]["date"],
            "adjusted": adjusted,
            "parts": [
                {"key": k, "label": LABELS[k], "weight": WEIGHTS[k], "score": scores[k], "reasons": raw[k][1]}
                for k in WEIGHTS
            ],
            "notes": notes,
        },
        "indicators": {
            "ma5": _r(ind["ma5"]), "ma20": _r(ind["ma20"]), "ma60": _r(ind["ma60"]),
            "rsi14": _r(ind["rsi14"], 1), "macdDif": _r(ind["macdDif"]), "macdDea": _r(ind["macdDea"]),
            "macdHist": _r(ind["macdHist"]), "volRatio": _r(ind["volRatio"]),
            "ret20Pct": _r(ind["ret20Pct"]), "ret60Pct": _r(ind["ret60Pct"]),
            "volatility20Pct": _r(ind["volatility20Pct"], 1), "distMa20Pct": _r(ind["distMa20Pct"]),
            "pos60Pct": _r(ind["pos60Pct"], 1),
        },
        "summary": _summary(scores, warnings),
        "warnings": warnings,
    }


# ── 取資料（還原價優先）＋快取 ─────────────────────────────

_cache: dict[tuple, tuple] = {}   # key → (存入時間, 基準日是否落後 cutoff, 結果)
_STALE_BASIS_TTL = 900
_cache_lock = threading.Lock()


def _basis_cutoff(now: datetime) -> str:
    """可以當作「已收盤」的最後日期：14:30 前今天的日 K 還沒定案，只取到昨天以前。"""
    if (now.hour, now.minute) >= (CLOSE_FINAL_HOUR, CLOSE_FINAL_MINUTE):
        return now.strftime("%Y-%m-%d")
    return (now - timedelta(days=1)).strftime("%Y-%m-%d")


def _adjusted_bars(ticker: str, from_d: str, to_d: str) -> list[dict]:
    from app.services.stock_data import _call_fugle
    resp = _call_fugle(lambda c: c.stock.historical.candles(**{
        "symbol": ticker, "from": from_d, "to": to_d,
        "fields": "open,high,low,close,volume", "adjusted": "true",
    }))
    raw = resp.get("data", []) if isinstance(resp, dict) else []
    bars = []
    for c in raw:
        d = str(c.get("date", ""))[:10]
        if not c.get("close") or not d or date.fromisoformat(d).weekday() >= 5:
            continue  # 同 _fugle_candles：濾掉 Fugle 偶發標錯到週末的假 K 棒
        bars.append({"date": d, "open": c["open"], "high": c["high"], "low": c["low"],
                     "close": c["close"], "volume": c.get("volume") or 0})
    return sorted(bars, key=lambda b: b["date"])


_adj_hist_cache: dict[tuple, tuple[float, list]] = {}
_ADJ_HIST_TTL = 600  # 秒；還原日 K 一天只會因除權息變一次，盤中最後一根交給前端即時價合併


def get_adjusted_daily_history(ticker: str, period: str) -> list[dict]:
    """S4：K 線圖「還原權息」用的日 K，跟評分同一來源、同樣排除掛牌前的興櫃交易。
    Fugle 一次最多一年，期間超過一年也只給一年（K 線圖日線本來就抓 1y）。"""
    import time
    from app.db import get_first_candle_date
    now = datetime.now(TZ)
    key = (ticker, period)
    with _cache_lock:
        hit = _adj_hist_cache.get(key)
        if hit and time.time() - hit[0] < _ADJ_HIST_TTL:
            return hit[1]
    # Fugle 規定區間要「少於一年」，365 天（含頭尾）會被拒絕
    days = min({"5d": 5, "1mo": 30, "3mo": 90, "6mo": 180}.get(period, 364), 364)
    bars = _adjusted_bars(ticker, (now - timedelta(days=days)).strftime("%Y-%m-%d"), now.strftime("%Y-%m-%d"))
    listed_from = get_first_candle_date(ticker)
    if listed_from:
        bars = [b for b in bars if b["date"] >= listed_from]
    with _cache_lock:
        _adj_hist_cache[key] = (time.time(), bars)
    return bars


def get_stock_score(ticker: str) -> dict | None:
    """回傳 D5 契約的 dict；完全沒有 K 線（代號不存在）回 None。"""
    now = datetime.now(TZ)
    cutoff = _basis_cutoff(now)
    key = (ticker, cutoff)
    import time
    with _cache_lock:
        hit = _cache.get(key)
        # V8：還原日 K 還沒有今天那根時（Fugle 盤後一段時間才補），結果只快取 15 分鐘，補上後自動重算；
        # 舊版用 (ticker, cutoff) 快取一整天，14:30 後算到的 12/15 會一路掛到隔天
        if hit and (not hit[1] or time.time() - hit[0] < _STALE_BASIS_TTL):
            return hit[2]

    from_d = (now - timedelta(days=240)).strftime("%Y-%m-%d")
    adjusted = True
    try:
        bars = _adjusted_bars(ticker, from_d, cutoff)
    except Exception as e:
        print(f"[score] {ticker} 取還原價失敗，改用 DB 原始價: {e}")
        bars = []
    from app.db import get_candles, get_first_candle_date
    if not bars:
        bars = get_candles(ticker, from_d, cutoff)
        adjusted = False
    # 興櫃轉上市（櫃）的股票，Fugle 日 K 會連上市前的興櫃交易一起給；興櫃無漲跌幅限制、量小，
    # 混進來會扭曲波動率與均線。DB 的 candles 從掛牌日才開始存，用它的第一天當掛牌日切掉之前的資料。
    listed_from = get_first_candle_date(ticker)
    pre_listing = bool(listed_from and bars and bars[0]["date"] < listed_from)
    bars = [b for b in bars if b["date"] <= cutoff and (not listed_from or b["date"] >= listed_from)][-150:]
    if len(bars) < 2:
        return None

    result = compute_score(bars, adjusted=adjusted)
    if pre_listing:
        result["score"]["notes"].append(f"掛牌日 {listed_from} 前的興櫃交易不納入計算")
    if adjusted:  # 退回原始價的結果不快取，下次再試還原價
        with _cache_lock:
            if len(_cache) > 2000:
                _cache.clear()
            _cache[key] = (time.time(), result["score"]["basisDate"] < cutoff, result)
    return result
