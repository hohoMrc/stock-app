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
        return {"taiex": float(ix["price"]), "taiex_change": ix.get("change"), "taiex_change_pct": ix.get("change_pct"),
                "tsmc_change_pct": tsmc.get("change_pct"),
                "tsmc": float(tsmc["price"]), "tsmc_change": tsmc.get("change")}
    except Exception as e:
        print(f"[news] 取收盤數據失敗: {e}")
        return None


# 「36,071 點」「36071.5點」：萬點以上才當成加權指數點位（漲跌點數都是三四位數，不會誤判）
_INDEX_PTS = re.compile(r"(\d{2},?\d{3}(?:\.\d+)?)\s*點")
# 「台積電…2000 元」「台積電收 2,020 元」：台積電後面 12 個字內出現的價格（V4：允許千分位逗號，
# 舊版只吃到「020」誤判不符）
_TSMC_PRICE = re.compile(r"台積電[^\n。；]{0,12}?(\d{1,2},\d{3}(?:\.\d+)?|\d{3,4}(?:\.\d+)?)\s*元")
# 目標價、預估價不是收盤價：不跟收盤比，改要求數字在新聞標題原文出現（V4：高盛目標價 3,500 元被誤判）
_TARGET_WORDS = re.compile(r"目標價|目標|預估|上看|喊到|評價")


_FOREIGN_INDEX = re.compile(r"道瓊|那斯達克|那指|費半|標普|S&P|日經|韓股|港股|恆生|陸股|上證|美股|歐股")


def _bad_number_lines(text: str, facts: dict, titles: str = "") -> list[int]:
    """回傳數字跟收盤數據對不上的行號：指數差超過 0.02%（約 7 點）、台積電差超過 0.5%。
    該行提到國際指數時不檢查點位（道瓊等也是萬點以上）。
    台積電價格前面是「目標價」等字眼時不當成收盤價，改查新聞標題原文有沒有這個數字。"""
    bad = []
    for i, line in enumerate(text.split("\n")):
        for m in ([] if _FOREIGN_INDEX.search(line) else _INDEX_PTS.finditer(line)):
            v = float(m.group(1).replace(",", ""))
            # X3：盤後比收盤（容差 0.02%）；盤中比產生當下的即時指數（容差 0.3%，盤中會跳動）
            if v >= 10000 and abs(v - facts["taiex"]) / facts["taiex"] > facts.get("tol", 0.0002):
                bad.append(i)
                break
        else:
            for m in _TSMC_PRICE.finditer(line):
                num = m.group(1).replace(",", "")
                if _TARGET_WORDS.search(m.group(0)):
                    if not _num_in_titles(num, titles):
                        bad.append(i)
                        break
                    continue
                if abs(float(num) - facts["tsmc"]) / facts["tsmc"] > 0.005:
                    bad.append(i)
                    break
    return bad


def _inst_facts() -> dict | None:
    """T2：最近一個已公布交易日的三大法人買賣超（億元）＝上市＋上櫃合計與拆分，和大盤頁法人卡同一個來源。"""
    try:
        from app.services.stock_data import get_market_institutional_history
        rows = get_market_institutional_history(1)
        r = rows[0] if rows else None
        if not r or r.get("foreign_net_yi") is None:
            return None
        out = {"date": r["date"], "total": r["total_net_yi"]}
        for who in ("foreign", "trust", "dealer"):
            out[who] = {"all": r[f"{who}_net_yi"], "twse": r.get(f"{who}_net_yi_twse"), "tpex": r.get(f"{who}_net_yi_tpex")}
        return out
    except Exception as e:
        print(f"[news] 取法人數據失敗: {e}")
        return None


_INST_NAMES = {"foreign": "外資", "trust": "投信", "dealer": "自營商"}
_INST_KEY = re.compile(r"(外資|投信|自營商|三大法人)")
_YI_AMOUNT = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*億")
_NUM_WITH_UNIT = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*(%|％|億|兆|萬張|美元)")


def _num_in_titles(num: str, titles: str) -> bool:
    n = num.replace(",", "")
    return n in titles.replace(",", "")


def _inst_scope(seg: str) -> str:
    """一段文字裡寫的法人金額範圍：twse／tpex／all（上市＋上櫃合計）／none（沒寫）。"""
    if re.search(r"上市\s*[＋+、及與和]\s*上櫃|上市櫃|合計|全市場", seg):
        return "all"
    if "上櫃" in seg:
        return "tpex"
    if "上市" in seg or "集中市場" in seg:
        return "twse"
    return "none"


def check_summary(text: str, inst: dict | None, titles: str, facts: dict | None = None) -> list[str]:
    return [m for msgs in check_summary_lines(text, inst, titles, facts).values() for m in msgs]


def check_summary_lines(text: str, inst: dict | None, titles: str, facts: dict | None = None) -> dict[int, list[str]]:
    """T2：產生後核對，回傳問題清單（空＝通過）。
    - 法人金額：須標範圍；與 DB 最新上市＋上櫃（或標明的上市／上櫃）值差 ≤ 1 億（四捨五入到億）；未標範圍一律以合計比對，
      所以「外資賣超 89 億」（上市值、未標範圍）會被擋下
    - 帶單位的數字（%、億、兆…，含失業率、利率等總經數字）須能在新聞標題原文找到，對不上就不合格
    - 指數點位、台積電價格沿用 S5 檢查（facts 有值時）"""
    problems: dict[int, list[str]] = {}
    add = lambda i, msg: problems.setdefault(i, []).append(msg)
    lines = text.split("\n")
    pcts = [facts.get("taiex_change_pct"), facts.get("tsmc_change_pct")] if facts else []
    yis = ([inst["total"]] + [inst[k][m] for k in ("foreign", "trust", "dealer") for m in ("all", "twse", "tpex")
                             if inst[k][m] is not None]) if inst else []
    bad_idx = set(_bad_number_lines(text, facts, titles)) if facts else set()
    for i in bad_idx:
        # V4：寫出整句和當下核對值，之後才查得到是哪個數字對不上
        add(i, f"指數或台積電數字與{facts.get('label', '收盤')}不符（{facts.get('label', '收盤')}：指數 {facts['taiex']:g}、台積電 {facts['tsmc']:g}）：{lines[i].strip()}")
    for i, line in enumerate(lines):
        if i in bad_idx or not line.strip():
            continue
        checked_spans = []
        for km in _INST_KEY.finditer(line):
            seg = line[km.start(): km.start() + 24]
            am = _YI_AMOUNT.search(seg)
            if not am:
                continue
            checked_spans.append((km.start() + am.start(), km.start() + am.end()))
            v = abs(float(am.group(1).replace(",", "")))
            who = km.group(1)
            scope = _inst_scope(line[max(0, km.start() - 12): km.start() + 24])
            if inst is None:
                add(i, f"法人金額無資料可核對：{line.strip()[:40]}")
                continue
            if who == "三大法人":
                fact = inst["total"] if scope in ("all", "none") else None
            else:
                f = inst[{"外資": "foreign", "投信": "trust", "自營商": "dealer"}[who]]
                fact = f["all"] if scope in ("all", "none") else f.get(scope)
            # 方向：段落裡寫了買／賣，要和官方正負一致（金額對但方向反也不合格）
            dseg = line[km.start(): km.start() + am.end() + 2]
            says_buy = re.search(r"買超|買進|買回|加碼|淨買", dseg)
            says_sell = re.search(r"賣超|賣出|賣壓|砍|調節|減碼|淨賣", dseg)
            if fact is not None and ((says_buy and not says_sell and fact < 0) or (says_sell and not says_buy and fact > 0)):
                add(i, f"{who}買賣方向與官方相反（官方 {fact} 億）：{line.strip()[:40]}")
                continue
            if fact is None or abs(v - abs(fact)) > 1.0:
                label = {"all": "上市＋上櫃合計", "none": "未標範圍（視為合計）", "twse": "上市", "tpex": "上櫃"}[scope]
                add(i, f"{who}金額 {am.group(1)} 億與{label}官方值 {fact} 億不符：{line.strip()[:40]}")
        for nm in _NUM_WITH_UNIT.finditer(line):
            if any(a <= nm.start() < b for a, b in checked_spans):
                continue
            # 權威資料本身的數字（指數／台積電漲跌幅、法人金額）不必在新聞原文出現
            v = float(nm.group(1).replace(",", ""))
            if nm.group(2) in ("%", "％") and any(x is not None and abs(v - abs(x)) <= 0.05 for x in pcts):
                continue
            if nm.group(2) == "億" and any(abs(v - abs(x)) <= 1.0 for x in yis):
                continue
            if not _num_in_titles(nm.group(1), titles):
                add(i, f"數字 {nm.group(0)} 在新聞原文找不到：{line.strip()[:40]}")
                break
    return problems


def _yi(v) -> str:
    return f"{'買超' if v >= 0 else '賣超'} {abs(v):.2f} 億"


def fallback_summary(phase: str, facts: dict | None, inst: dict | None) -> str:
    """核對兩次都不過時的降級模板：只用結構化資料，不引用新聞數字。"""
    out = []
    if facts:
        ch = facts.get("taiex_change")
        out.append(f"- 加權指數收 {facts['taiex']:,.2f} 點{_fmt_change(ch)} 點")
    if inst:
        out.append(_inst_line(inst))
    out.append("- 新聞重點暫時無法通過數字核對，請直接參考下方新聞列表。")
    return "\n".join(out)


def _fmt_change(v) -> str:
    if v is None:
        return ""
    return f"，{'上漲' if v > 0 else '下跌' if v < 0 else '平盤'} {abs(v):g}"


def summarize_news(news_items: list[dict], with_meta: bool = False):
    """用 Groq (gpt-oss) 整理今日財經新聞重點（純文字摘要）。
    個股清單改用 build_stock_watch() 直接從新聞自帶的關聯個股欄位產生，不用AI猜，
    這裡只需要負責把當天的新聞脈絡整理成幾點重點。
    with_meta=True 時回傳 (text, is_fallback)，讓新聞頁知道是降級模板、之後要自動重產（V4）。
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
    # X3：盤中也給產生當下的即時數字（原本盤中不給，AI 只能抄新聞標題 09:13 的 38,008 點，核對也不檢查指數）
    facts = _close_facts() if phase in ("盤後", "盤中") else None
    if facts and phase == "盤中":
        facts.update(tol=0.003, label=f"{now:%H:%M} 即時值")
    inst = _inst_facts()
    facts_block = ""
    if facts and phase == "盤中":
        facts_block = f"""
## 截至 {now:%H:%M} 的即時數據（權威來源，產生摘要當下抓取，優先於新聞標題）
- 加權指數 {facts['taiex']:g} 點{_fmt_change(facts['taiex_change'])} 點（{facts['taiex_change_pct']:+.2f}%）
- 台積電 {facts['tsmc']:g} 元{_fmt_change(facts['tsmc_change'])} 元
提到加權指數點位或台積電股價時，只能用上面的數字，並寫明「截至 {now:%H:%M}」；不要用「目前」這種沒有時間點的說法。
新聞標題裡的點位、股價是新聞發布當時的數字，不能當成現在的數字；若要引用新聞內容的數字，要標出該則新聞的時間。
"""
    elif facts:
        facts_block = f"""
## 今日收盤數據（權威來源，優先於新聞標題）
- 加權指數收 {facts['taiex']:g} 點{_fmt_change(facts['taiex_change'])} 點
- 台積電收 {facts['tsmc']:g} 元{_fmt_change(facts['tsmc_change'])} 元
提到加權指數點位或台積電股價時，一律使用上面的收盤數字；新聞標題中的盤中點位、盤中價格不要引用。
"""
    if inst:
        d = inst["date"][5:].replace("-", "/")
        rows = "\n".join(
            f"- {_INST_NAMES[k]}：上市＋上櫃合計 {_yi(inst[k]['all'])}（上市 {_yi(inst[k]['twse'])}、上櫃 {_yi(inst[k]['tpex'])}）"
            for k in ("foreign", "trust", "dealer"))
        facts_block += f"""
## {d} 三大法人買賣超（證交所／櫃買中心官方，權威來源）
{rows}
- 三大法人合計（上市＋上櫃）{_yi(inst['total'])}
三大法人的買賣超金額由系統另外附上官方數字，你的條列裡不要寫任何法人金額（新聞標題裡的「外資買超 103 億」通常只算上市，也不要引用），
需要時只寫方向或原因（如「外資轉為買超、加碼金融股」）。
"""
        if inst["date"] != today.isoformat() and phase == "盤後":
            # 盤後官方法人剛公布、這裡還沒抓到時，新聞已有今天的金額；核對只能比對上面那天，寫了必定不過而降級
            facts_block += f"""今天（{today.month}/{today.day}）的三大法人官方數字尚未取得：不要寫今天的法人買賣超金額（新聞標題裡的也不要引用），只能寫方向或略過。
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

數字規則（務必遵守，產生後會逐一核對，對不上的那一點會被刪掉）：
- 不要寫三大法人（外資、投信、自營商）的買賣超金額，系統會另外附上官方數字。
- GDP、失業率、利率等總經數字與其他數字，只能照抄新聞標題原文，並在該點寫出來源時間（如「12/15 鉅亨」）；無法確定就只寫方向、不寫數字。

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
    # T2：數字核對（指數／台積電／法人金額與範圍／新聞原文）。
    # 只刪對不上的那幾點；剩下（含系統附的法人行）不足 3 點才帶問題清單重產一次，還是不足就降級模板
    raw_titles = "\n".join(n["title"] for n in news_items)
    text, problems, kept = _drop_bad_lines(text, inst, raw_titles, facts)
    if kept + (1 if inst else 0) < _MIN_POINTS:
        print(f"[news] 摘要數字核對後剩 {kept} 點，重產：{problems}")
        text = _ask("\n\n上一版有以下數字問題，這次務必修正（不確定的數字就不要寫）：\n- " + "\n- ".join(problems[:6]))
        text, problems, kept = _drop_bad_lines(text, inst, raw_titles, facts)
        if kept + (1 if inst else 0) < _MIN_POINTS:
            print(f"[news] 重產後仍只剩 {kept} 點，改用模板：{problems}")
            fb = fallback_summary(phase, facts, inst)
            return (fb, True) if with_meta else fb
    out = _with_inst_line(_fix_stale_today(text, today), inst)
    return (out, False) if with_meta else out


_MIN_POINTS = 3


def _drop_bad_lines(text: str, inst, titles: str, facts) -> tuple[str, list[str], int]:
    """刪掉核對不過的行，回傳（剩下的文字、問題清單、剩下幾點）。"""
    bad = check_summary_lines(text, inst, titles, facts)
    problems = [m for msgs in bad.values() for m in msgs]
    if problems:
        print(f"[news] 摘要數字核對刪除 {len(bad)} 點：{problems}")
    kept_lines = [ln for i, ln in enumerate(text.split("\n")) if i not in bad]
    return "\n".join(kept_lines).strip(), problems, sum(1 for ln in kept_lines if ln.strip())


def _with_inst_line(text: str, inst: dict | None) -> str:
    """附上官方三大法人那一點（和降級模板同一句），放在加權指數那點後面、否則放第一點。"""
    if not inst:
        return text
    lines = text.split("\n")
    at = 1 if lines and "加權指數" in lines[0] else 0
    return "\n".join(lines[:at] + [_inst_line(inst)] + lines[at:])


def _inst_line(inst: dict) -> str:
    d = inst["date"][5:].replace("-", "/")
    return (f"- {d} 三大法人（上市＋上櫃合計）{_yi(inst['total'])}："
            + "、".join(f"{_INST_NAMES[k]} {_yi(inst[k]['all'])}" for k in ("foreign", "trust", "dealer")))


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

