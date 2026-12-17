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
import { marketStatus } from "./market/marketStatus";
import "../styles/market-overview.css";
import { Card, CardBoundary, ErrorState } from "./ui";

const WS_BASE = (import.meta.env.VITE_API_BASE_URL || "http://localhost:8000")
  .replace(/^http/, "ws");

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

  // 加權指數 WebSocket 即時推播（富邦 indices，約 5 秒一筆）；只帶點位，漲跌用 REST 回來的昨收算
  const [liveTaiex, setLiveTaiex] = useState(null);
  const [wsKey, setWsKey] = useState(0);
  useEffect(() => {
    const ws = new WebSocket(`${WS_BASE}/ws/index?symbol=IX0001`);
    ws.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.channel !== "indices" || d.index == null) return;
        const time = d.time
          ? new Date(d.time / 1000).toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" })
          : null;
        setLiveTaiex({ price: d.index, time });
      } catch (_) {}
    };
    ws.onclose = () => setTimeout(() => setWsKey((k) => k + 1), 3000);   // 斷線 3 秒後重連
    return () => { ws.onclose = null; ws.close(); };
  }, [wsKey]);

  const status = marketStatus(data?.taiex?.is_trading_day);
  const overviewState = data ? "ok" : error ? "error" : "loading";
  const liveStamp = status === "intraday" ? "盤中即時 · 富邦 Fugle" : "最後報價快照 · 富邦 Fugle";
  const taiex = (() => {
    const base = data?.taiex;
    // 只有盤中才套 WebSocket 即時點位；盤前／盤後／休市顯示 REST 的收盤資料，不顯示假的跳動
    if (status !== "intraday" || !liveTaiex || !base?.prev_close) return base;
    const change = Math.round((liveTaiex.price - base.prev_close) * 100) / 100;
    return {
      ...base,
      price: liveTaiex.price,
      change,
      change_pct: Math.round(change / base.prev_close * 10000) / 100,
      live_time: liveTaiex.time,
    };
  })();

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
      <CardBoundary title="大盤狀態"><HeroStrip taiex={taiex} breadth={data?.breadth} futuresQuote={data?.futures?.quote}
        status={status} liveTime={status === "intraday" ? taiex?.live_time : null} onNavigate={onNavigate} updatedAt={updatedAt} /></CardBoundary>
      <CardBoundary title="AI 摘要"><AiSummaryCard /></CardBoundary>

      <div className="mo-grid">
        <div className="mo-main">
          <CardBoundary title="加權指數當日走勢"><IndexIntradayCard prevClose={data?.taiex?.prev_close} status={status} dataDate={data?.taiex?.data_date}
            dayHigh={data?.taiex?.high} dayLow={data?.taiex?.low} /></CardBoundary>
          <CardBoundary title="三大法人買賣超"><InstitutionalCard isTradingDay={!!data?.taiex?.is_trading_day} /></CardBoundary>
          <div className="mo-tail"><CardBoundary title="新聞"><NewsCard onSelect={onSelect} onMore={() => onNavigate("news")} /></CardBoundary></div>
        </div>
        <aside className="mo-side">
          <CardBoundary title="產業強弱"><IndustryCard top={data?.industry_top5} bottom={data?.industry_bottom5}
            onSelectIndustry={onSelectIndustry} stamp={liveStamp} loadState={overviewState} onRetry={load} /></CardBoundary>
          <CardBoundary title="掃描亮點"><HighlightsCard onSelect={onSelect} onOpenScorecard={() => onNavigate("signal-overview")} /></CardBoundary>
          <CardBoundary title="漲跌幅排行"><MoversCard up={data?.movers_up_top5} down={data?.movers_down_top5} onSelect={onSelect}
            stamp={liveStamp} loadState={overviewState} onRetry={load} /></CardBoundary>
          <div className="mo-tail"><CardBoundary title="行事曆"><CalendarCard onSelect={onSelect} /></CardBoundary></div>
        </aside>
      </div>
    </div>
  );
}
