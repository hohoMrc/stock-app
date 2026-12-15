import os
import re
from datetime import datetime
from zoneinfo import ZoneInfo

from groq import Groq

TW_TZ = ZoneInfo("Asia/Taipei")
_CLOSE_WORDS = re.compile(r"收於|收盤")


def _market_phase(now: datetime) -> str:
    """依台北時間判斷台股現在是盤前／盤中／盤後／休市（摘要用語要跟著變）。"""
    if now.weekday() >= 5:
        return "休市"
    # 國定假日：先看證交所開休市表（B1）；表裡沒有該年度時，退回「台積電報價日期不是今天就當休市」
    from app.services.market_calendar import is_trading_day
    known = None
    try:
        known = is_trading_day(now.date())
    except Exception:
        pass
    if known is False:
        return "休市"
    if known is None:
        try:
            from app.services.stock_data import is_market_open_today
            if not is_market_open_today():
                return "休市"
        except Exception:
            pass
    mins = now.hour * 60 + now.minute
    if mins < 9 * 60:
        return "盤前"
    if mins <= 13 * 60 + 30:
        return "盤中"
    return "盤後"


_PHASE_RULES = {
    "盤前": "今天台股尚未開盤：不可描述今天的漲跌或收盤；提到前一交易日的收盤必須寫出日期（如「12/14 收盤」）。",
    "盤中": "現在是盤中、尚未收盤：描述大盤或個股只能用「目前」「盤中」，絕對禁止使用「收於」「收盤」這兩個詞（包含前一日收盤也不要用，改寫成「前一交易日」）。",
    "盤後": "今天已收盤，可以使用「收盤」「收於」等用語。",
    "休市": "今天台股休市：不可描述今天的盤勢；提到最近交易日的狀況必須寫出日期。",
}


def _pub_dt(n: dict) -> datetime | None:
    raw = n.get("published_at") or n.get("pub_date")
    try:
        return datetime.fromisoformat(raw).astimezone(TW_TZ) if raw else None
    except Exception:
        return None


def build_stock_watch(news_items: list[dict], limit: int = 15) -> list[dict]:
    """直接用鉅亨網新聞自帶的關聯個股（market欄位）彙整台股觀察清單，
    不用AI猜——比較準，也不用花Groq額度。news_items已依時間新到舊排序，
    同一檔股票重複出現時保留最新那則新聞的標題。
    """
    seen = set()
    watch = []
    for n in news_items:
        for s in n.get("stocks") or []:
            code = s["code"]
            if code in seen:
                continue
            seen.add(code)
            watch.append({
                "code": code, "name": s["name"],
                "headline": n["title"], "link": n["link"], "tag": n.get("tag"),
            })
            if len(watch) >= limit:
                return watch
    return watch


def _close_facts() -> dict | None:
    """S5：盤後摘要用的收盤數據（加權指數、台積電），抓不到就回 None（照舊只靠新聞）。"""
    try:
        from app.services.stock_data import get_taiex_quote, get_stock_live_quote
        ix = get_taiex_quote()
        tsmc = get_stock_live_quote("2330")
        if not ix.get("price") or not tsmc.get("price"):
            return None
        return {"taiex": float(ix["price"]), "taiex_change": ix.get("change"),
                "tsmc": float(tsmc["price"]), "tsmc_change": tsmc.get("change")}
    except Exception as e:
        print(f"[news] 取收盤數據失敗: {e}")
        return None


# 「36,071 點」「36071.5點」：萬點以上才當成加權指數點位（漲跌點數都是三四位數，不會誤判）
_INDEX_PTS = re.compile(r"(\d{2},?\d{3}(?:\.\d+)?)\s*點")
# 「台積電…2000 元」：台積電後面 12 個字內出現的價格
_TSMC_PRICE = re.compile(r"台積電[^\n。；]{0,12}?(\d{3,4}(?:\.\d+)?)\s*元")


def _bad_number_lines(text: str, facts: dict) -> list[int]:
    """回傳數字跟收盤數據對不上的行號：指數差超過 0.02%（約 7 點）、台積電差超過 0.5%。"""
    bad = []
    for i, line in enumerate(text.split("\n")):
        for m in _INDEX_PTS.finditer(line):
            v = float(m.group(1).replace(",", ""))
            if v >= 10000 and abs(v - facts["taiex"]) / facts["taiex"] > 0.0002:
                bad.append(i)
                break
        else:
            for m in _TSMC_PRICE.finditer(line):
                if abs(float(m.group(1)) - facts["tsmc"]) / facts["tsmc"] > 0.005:
                    bad.append(i)
                    break
    return bad


def _fmt_change(v) -> str:
    if v is None:
        return ""
    return f"，{'上漲' if v > 0 else '下跌' if v < 0 else '平盤'} {abs(v):g}"


def summarize_news(news_items: list[dict]) -> str:
    """用 Groq (gpt-oss) 整理今日財經新聞重點（純文字摘要）。
    個股清單改用 build_stock_watch() 直接從新聞自帶的關聯個股欄位產生，不用AI猜，
    這裡只需要負責把當天的新聞脈絡整理成幾點重點。
    """
    client = Groq(api_key=os.getenv("GROQ_API_KEY"))
    now = datetime.now(TW_TZ)
    today = now.date()
    phase = _market_phase(now)

    # 每則都帶發布時間，非今天的另外標註，避免 AI 把前一天的新聞寫成「今日」
    lines = []
    for i, n in enumerate(news_items):
        dt = _pub_dt(n)
        stamp = f"[{dt:%m/%d %H:%M}{'，非今日' if dt.date() != today else ''}] " if dt else "[時間不明] "
        lines.append(f"{i + 1}. {stamp}{n['title']}")
    titles = "\n".join(lines)

    # S5：盤後把收盤數字當成權威資料給 AI，新聞標題裡的盤中點位不能寫成收盤
    facts = _close_facts() if phase == "盤後" else None
    facts_block = ""
    if facts:
        facts_block = f"""
## 今日收盤數據（權威來源，優先於新聞標題）
- 加權指數收 {facts['taiex']:g} 點{_fmt_change(facts['taiex_change'])} 點
- 台積電收 {facts['tsmc']:g} 元{_fmt_change(facts['tsmc_change'])} 元
提到加權指數點位或台積電股價時，一律使用上面的收盤數字；新聞標題中的盤中點位、盤中價格不要引用。
"""

    prompt = f"""你是一位台股投資分析師，請根據以下台股新聞標題，整理重點，
讓沒時間細讀每則新聞的人也能快速掌握狀況。

## 現在時間與盤勢狀態
台北時間 {now:%Y/%m/%d %H:%M}（{phase}）。{_PHASE_RULES[phase]}
{facts_block}
## 台股新聞標題（[ ] 內為發布時間）
{titles}

請條列整理最重要的財經/產業/大盤動態在說什麼，合併相似主題、不用每則都列，
只抓真正重要的3-6點，個股層級的細節（例如個別公司營收）不用在這裡重複列，
那些已經有另外的個股清單呈現。

時間用語規則（務必遵守）：
- 只有發布日期是今天（{today:%m/%d}）的新聞才能用「今日」「今天」描述。
- 引用標註「非今日」的新聞，必須在該點寫出日期（如「12/14 宣布…」），不得寫「今日」。

格式要求：純文字條列，每點一行、不超過50字，不要用表格、不要有子項目或總結段落，
這是要塞進Telegram訊息的，越精簡越好。

注意：這只是新聞整理參考，不構成投資建議。"""

    def _ask(extra: str = "") -> str:
        response = client.chat.completions.create(
            model="openai/gpt-oss-120b",
            max_tokens=1024,
            temperature=0.3,
            reasoning_effort="low",
            messages=[{"role": "user", "content": prompt + extra}],
        )
        return response.choices[0].message.content

    text = _ask()
    if phase == "盤中" and _CLOSE_WORDS.search(text):
        # 盤中出現收盤用語：再要求一次；還是有就直接改字，畫面上不能出現
        text = _ask("\n\n再次提醒：現在是盤中，輸出中不可出現「收於」「收盤」。")
        if _CLOSE_WORDS.search(text):
            print("[news] 盤中摘要仍含收盤用語，已自動替換")
            text = text.replace("收於", "目前在").replace("收盤", "盤中")
    if facts and _bad_number_lines(text, facts):
        # 數字跟收盤對不上：再要求一次；還是對不上就拿掉那幾行，不讓錯的數字上線
        text = _ask(f"\n\n再次提醒：加權指數收盤是 {facts['taiex']:g} 點、台積電收盤是 {facts['tsmc']:g} 元，"
                    "其他點位或價格一律不要寫。")
        bad = set(_bad_number_lines(text, facts))
        if bad:
            print(f"[news] 盤後摘要仍有 {len(bad)} 行數字與收盤不符，已移除")
            text = "\n".join(l for i, l in enumerate(text.split("\n")) if i not in bad)
            if not text.strip():
                text = "今日新聞重點整理暫時無法提供，請直接參考下方新聞列表。"
    return _fix_stale_today(text, today)


_LINE_DATE = re.compile(r"(\d{1,2})/(\d{1,2})")


def _fix_stale_today(text: str, today) -> str:
    """AI 偶爾會在標了舊日期的那一點裡又寫「今日」（實測：「12/14 …今日淨流入 249 億」），
    該點第一個日期不是今天，就把「今日／今天」改成「當日」。"""
    out = []
    for line in text.split("\n"):
        m = _LINE_DATE.search(line)
        if m and (int(m.group(1)), int(m.group(2))) != (today.month, today.day):
            line = line.replace("今日", "當日").replace("今天", "當日")
        out.append(line)
    return "\n".join(out)

