import { useState, useEffect } from "react";
import { getMarketOverview, getMarketBreadth } from "../api";
import { isTradingHours } from "../marketHours";
import HeroStrip from "./market/HeroStrip";
import AiSummaryCard from "./market/AiSummaryCard";
import IndexIntradayCard from "./market/IndexIntradayCard";
import InstitutionalCard from "./market/InstitutionalCard";
import IndustryCard from "./market/IndustryCard";
import HighlightsCard from "./market/HighlightsCard";
import MoversCard from "./market/MoversCard";
import CalendarCard from "./market/CalendarCard";
import NewsCard from "./market/NewsCard";
import { marketStatus, DEV_FOLD_OPEN } from "./market/marketStatus";
import "../styles/market-overview.css";
import { Card, CardBoundary, ErrorState } from "./ui";

// 第二層時段排序（數字越小越前面；桌機左欄 AI／走勢之間也依此排）
const L2_ORDER = {
  pre:      { ai: 1, inst: 2, chart: 3 },
  intraday: { chart: 1, ai: 2, inst: 3 },
  post:     { inst: 1, ai: 2, chart: 3 },
  closed:   { ai: 1, inst: 2, chart: 3 },
};

// 桌機（≥1024px）判斷：決定第三層哪些卡直接展開
function useIsDesktop() {
  const q = "(min-width: 1024px)";
  const [v, setV] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setV(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return v;
}

// 第三層摺疊列：標題＋一行摘要＋箭頭；卡片一直掛載（摘要要靠它載資料），收合時只是不顯示。
// desktopOpen：桌機直接顯示整張卡、不出現摺疊列。摺疊狀態不記憶，重新整理回預設。
function FoldRow({ title, summary, desktopOpen = false, children }) {
  const isDesktop = useIsDesktop();
  // 本機驗收用：開發模式 ?fold=open 預設全部展開（正式 build 不含）
  const [open, setOpen] = useState(DEV_FOLD_OPEN);
  if (isDesktop && desktopOpen) return <div className="mo-fold is-static">{children}</div>;
  return (
    <div className={`mo-fold${open ? " is-open" : ""}`}>
      <button type="button" className="mo-fold-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="mo-fold-title">{title}</span>
        <span className="mo-fold-sum">{summary || ""}</span>
        <span className="mo-fold-arrow" aria-hidden="true">{open ? "▴" : "▾"}</span>
      </button>
      <div className="mo-fold-body" hidden={!open}>{children}</div>
    </div>
  );
}

const WS_BASE = (import.meta.env.VITE_API_BASE_URL || "http://localhost:8000")
  .replace(/^http/, "ws");

function useLiveIndex(symbol) {
  const [live, setLive] = useState(null);
  const [wsKey, setWsKey] = useState(0);
  useEffect(() => {
    const ws = new WebSocket(`${WS_BASE}/ws/index?symbol=${symbol}`);
    ws.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.channel !== "indices" || d.index == null) return;
        const time = d.time
          ? new Date(d.time / 1000).toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" })
          : null;
        setLive({ price: d.index, time });
      } catch (_) {}
    };
    ws.onclose = () => setTimeout(() => setWsKey((k) => k + 1), 3000);   // 斷線 3 秒後重連
    return () => { ws.onclose = null; ws.close(); };
  }, [symbol, wsKey]);
  return live;
}

// 把即時點位套到 REST 報價上（漲跌以昨收重算）；缺昨收或沒推播就用原報價
function withLive(base, live) {
  if (!live || !base?.prev_close) return base;
  const change = Math.round((live.price - base.prev_close) * 100) / 100;
  return { ...base, price: live.price, change, change_pct: Math.round(change / base.prev_close * 10000) / 100, live_time: live.time };
}

export default function MarketOverview({ onSelect, onSelectIndustry, onNavigate }) {
  const [data, setData]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(null);

  const [updatedAt, setUpdatedAt] = useState(null);   // X0：盤前指數格標更新時間
  const load = () => {
    setLoading(true);
    setError(null);
    getMarketOverview()
      .then((res) => {
        setData(res.data);
        setUpdatedAt(new Date().toLocaleTimeString("zh-TW", { hour12: false, hour: "2-digit", minute: "2-digit", timeZone: "Asia/Taipei" }));
      })
      .catch((e) => setError(e?.response?.data?.detail || e.message || "載入失敗"))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  // 盤中每分鐘自動更新漲跌家數（只換 breadth，不重抓整包）；交易時段在 callback 裡每次判斷
  useEffect(() => {
    const timer = setInterval(() => {
      if (!isTradingHours()) return;
      getMarketBreadth()
        .then((res) => setData((d) => (d ? { ...d, breadth: res.data } : d)))
        .catch(() => {});
    }, 60_000);
    return () => clearInterval(timer);
  }, []);

  // 加權（IX0001）、櫃買（IX0043）WebSocket 即時推播（富邦 indices，約 5 秒一筆）；只帶點位，漲跌用 REST 回來的昨收算
  const liveTaiex = useLiveIndex("IX0001");
  const liveOtc = useLiveIndex("IX0043");

  const status = marketStatus(data?.taiex?.is_trading_day);
  const [sums, setSums] = useState({});
  const setSum = (k, t) => setSums((x) => (x[k] === t ? x : { ...x, [k]: t }));
  const fmtPctS = (v) => (v == null ? "" : `${v > 0 ? "+" : ""}${Number(v).toFixed(2)}%`);
  const topInd = data?.industry_top5?.[0], botInd = data?.industry_bottom5?.[0];
  const industrySummary = !data ? (error ? "暫時無法載入" : "載入中…")
    : topInd ? `強 ${topInd.industry} ${fmtPctS(topInd.avg_change_pct)}${botInd ? `・弱 ${botInd.industry} ${fmtPctS(botInd.avg_change_pct)}` : ""}` : "暫無資料";
  const topUp = data?.movers_up_top5?.[0];
  const moverSummary = !data ? (error ? "暫時無法載入" : "載入中…")
    : topUp ? `漲幅王 ${topUp.name || topUp.ticker} ${fmtPctS(topUp.change_pct)}` : "暫無資料";
  const overviewState = data ? "ok" : error ? "error" : "loading";
  const liveStamp = status === "intraday" ? "盤中即時 · 富邦 Fugle" : "最後報價快照 · 富邦 Fugle";
  // 只有盤中才套 WebSocket 即時點位；盤前／盤後／休市顯示 REST 的收盤資料，不顯示假的跳動
  const taiex = status === "intraday" ? withLive(data?.taiex, liveTaiex) : data?.taiex;
  const otc = status === "intraday" ? withLive(data?.otc, liveOtc) : data?.otc;

  return (
    <div className="page ds-page market-overview-page">
      <div className="ranking-header">
        <h2>大盤狀態</h2>
        <button className="refresh-btn" onClick={load} disabled={loading}>
          {loading ? "更新中..." : "↻ 重新整理"}
        </button>
      </div>

      {/* M6：只有 overview 這一包失敗時，依賴它的卡（狀態列、產業、漲跌幅王）顯示失敗＋重試；
          AI 摘要、走勢、法人、亮點、行事曆、新聞各自抓資料，互不影響 */}
      {error && (
        <Card><ErrorState onRetry={load}>大盤統計暫時無法載入，狀態列、產業與漲跌幅排行暫無資料</ErrorState></Card>
      )}
      {/* 第一層：狀態列（永遠最上方） */}
      <CardBoundary title="大盤狀態"><HeroStrip loading={!data && !error} taiex={taiex} otc={otc} breadth={data?.breadth} futuresQuote={data?.futures?.quote}
        status={status} liveTime={status === "intraday" ? taiex?.live_time : null} onNavigate={onNavigate} updatedAt={updatedAt} /></CardBoundary>

      {/* 第二層：為什麼。桌機左欄 AI＋走勢、右欄法人；手機單欄，順序依時段（CSS order） */}
      <div className={`mo-l2 is-${status}`}>
        <div className="mo-l2-main">
          <div className="mo-l2-item" style={{ order: L2_ORDER[status].ai }}>
            <CardBoundary title="AI 摘要"><AiSummaryCard /></CardBoundary>
          </div>
          <div className="mo-l2-item" style={{ order: L2_ORDER[status].chart }}>
            <CardBoundary title="指數當日走勢"><IndexIntradayCard taiex={data?.taiex} otc={data?.otc} status={status} /></CardBoundary>
          </div>
        </div>
        <div className="mo-l2-side">
          <div className="mo-l2-item" style={{ order: L2_ORDER[status].inst }}>
            <CardBoundary title="三大法人買賣超"><InstitutionalCard isTradingDay={!!data?.taiex?.is_trading_day} /></CardBoundary>
          </div>
        </div>
      </div>

      {/* 第三層：接下來看什麼。桌機三小卡（行事曆、新聞預設摺疊）；手機全部摺疊列 */}
      <h3 className="mo-l3-title">接下來看什麼</h3>
      <div className="mo-l3">
        <div className="mo-l3-col">
          <FoldRow title="產業強弱" summary={industrySummary} desktopOpen>
            <CardBoundary title="產業強弱"><IndustryCard top={data?.industry_top5} bottom={data?.industry_bottom5}
              onSelectIndustry={onSelectIndustry} stamp={liveStamp} loadState={overviewState} onRetry={load} /></CardBoundary>
          </FoldRow>
          <FoldRow title="漲跌幅排行" summary={moverSummary} desktopOpen>
            <CardBoundary title="漲跌幅排行"><MoversCard up={data?.movers_up_top5} down={data?.movers_down_top5} onSelect={onSelect}
              stamp={liveStamp} loadState={overviewState} onRetry={load} /></CardBoundary>
          </FoldRow>
        </div>
        <div className="mo-l3-col">
          <FoldRow title="掃描亮點" summary={sums.highlights} desktopOpen>
            <CardBoundary title="掃描亮點"><HighlightsCard onSelect={onSelect} onOpenScorecard={() => onNavigate("signal-overview")}
              onSummary={(t) => setSum("highlights", t)} /></CardBoundary>
          </FoldRow>
        </div>
        <div className="mo-l3-col">
          <FoldRow title="行事曆" summary={sums.calendar}>
            <CardBoundary title="行事曆"><CalendarCard onSelect={onSelect} onSummary={(t) => setSum("calendar", t)} /></CardBoundary>
          </FoldRow>
          <FoldRow title="新聞" summary={sums.news}>
            <CardBoundary title="新聞"><NewsCard onSelect={onSelect} onMore={() => onNavigate("news")} onSummary={(t) => setSum("news", t)} /></CardBoundary>
          </FoldRow>
        </div>
      </div>
    </div>
  );
}
