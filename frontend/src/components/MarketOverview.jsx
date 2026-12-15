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

const WS_BASE = (import.meta.env.VITE_API_BASE_URL || "http://localhost:8000")
  .replace(/^http/, "ws");

export default function MarketOverview({ onSelect, onSelectIndustry, onNavigate }) {
  const [data, setData]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(null);

  const load = () => {
    setLoading(true);
    setError(null);
    getMarketOverview()
      .then((res) => setData(res.data))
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
        <p className="mo-card mo-empty">大盤統計暫時無法載入（{error}）。
          <button type="button" className="mo-retry" onClick={load}>重試</button>
        </p>
      )}
      <HeroStrip taiex={taiex} breadth={data?.breadth} futuresQuote={data?.futures?.quote}
        status={status} liveTime={status === "intraday" ? taiex?.live_time : null} onNavigate={onNavigate} />
      <AiSummaryCard />

      <div className="mo-grid">
        <div className="mo-main">
          <IndexIntradayCard prevClose={data?.taiex?.prev_close} status={status} dataDate={data?.taiex?.data_date}
            dayHigh={data?.taiex?.high} dayLow={data?.taiex?.low} />
          <InstitutionalCard />
        </div>
        <aside className="mo-side">
          <IndustryCard top={data?.industry_top5} bottom={data?.industry_bottom5}
            onSelectIndustry={onSelectIndustry} stamp={liveStamp} loadState={overviewState} onRetry={load} />
          <HighlightsCard onSelect={onSelect} onOpenScorecard={() => onNavigate("signal-overview")} />
          <MoversCard up={data?.movers_up_top5} down={data?.movers_down_top5} onSelect={onSelect}
            stamp={liveStamp} loadState={overviewState} onRetry={load} />
        </aside>
      </div>

      <div className="mo-grid">
        <div className="mo-main"><NewsCard onSelect={onSelect} onMore={() => onNavigate("news")} /></div>
        <aside className="mo-side"><CalendarCard onSelect={onSelect} /></aside>
      </div>
    </div>
  );
}
