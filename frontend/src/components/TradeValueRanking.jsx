import { useState, useEffect, useRef } from "react";
import { getTradeValueRanking, getTurnoverRanking, getMoversRanking, getIndustryPerformance } from "../api";
import { isTradingHours } from "../marketHours";
import { dirClass, fmtSigned } from "../priceDir";
import { Card, PillGroup, DataTable, ChangeText } from "./ui";

const TABS = [
  { key: "value",    label: "成交值" },
  { key: "turnover", label: "週轉率" },
  { key: "up",       label: "漲幅" },
  { key: "down",     label: "跌幅" },
  { key: "industry", label: "產業" },
];

const INIT_STATE = { value: [], turnover: [], up: [], down: [], industry: [] };

export default function TradeValueRanking({ onSelect, onSelectIndustry }) {
  const [activeTab, setActiveTab]   = useState("value");
  const [data, setData]             = useState(INIT_STATE);
  const [loading, setLoading]       = useState({ value: false, turnover: false, up: false, down: false, industry: false });
  const [error, setError]           = useState({ value: null, turnover: null, up: null, down: null, industry: null });
  const [updatedAt, setUpdatedAt]   = useState({ value: null, turnover: null, up: null, down: null, industry: null });
  const loaded = useRef({ value: false, turnover: false, up: false, down: false, industry: false });

  const load = async (tab, force = false) => {
    setLoading((p) => ({ ...p, [tab]: true }));
    setError((p) => ({ ...p, [tab]: null }));
    try {
      const res = tab === "value"    ? await getTradeValueRanking(50, force)
                : tab === "turnover" ? await getTurnoverRanking(50, force)
                : tab === "industry" ? await getIndustryPerformance(force)
                : await getMoversRanking(tab, 50, force); // tab === "up" | "down"
      setData((p) => ({ ...p, [tab]: tab === "industry" ? res.data.industries : res.data.stocks }));
      setUpdatedAt((p) => ({
        ...p,
        [tab]: new Date().toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" }),
      }));
      loaded.current[tab] = true;
    } catch (e) {
      setError((p) => ({ ...p, [tab]: e?.response?.data?.detail || e.message || "載入失敗" }));
    } finally {
      setLoading((p) => ({ ...p, [tab]: false }));
    }
  };

  const pollRef = useRef(null);

  useEffect(() => { load("value"); }, []);

  useEffect(() => {
    if (!loaded.current[activeTab]) load(activeTab);
  }, [activeTab]);

  // 交易時段每 60 秒自動刷新成交值排行
  useEffect(() => {
    clearInterval(pollRef.current);
    pollRef.current = setInterval(() => {
      if (isTradingHours()) load(activeTab, true);
    }, 60_000);
    return () => clearInterval(pollRef.current);
  }, [activeTab]);

  const stocks   = data[activeTab];
  const isLoading = loading[activeTab];
  const err      = error[activeTab];
  const time     = updatedAt[activeTab];

  // X6：盤中前端每 60 秒帶 force 重抓（跳過伺服器快取），非交易時段才走 5 分鐘快取，跟頁首「每分鐘更新」一致
  const CADENCE = "盤中每分鐘重新抓取；非交易時段使用 5 分鐘快取（收盤資料不再變動）。";
  const HINTS = {
    value:    `盤中即時排行（Fugle）；非交易時段自動退回 TWSE／TPEx 收盤資料。${CADENCE}`,
    turnover: `週轉率 = 成交量 ÷ 在外流通股數（以實收資本額 ÷ 面額 10 元估算）。${CADENCE}`,
    up:       `盤中即時漲幅排行（Fugle snapshot/movers），合併上市＋上櫃。${CADENCE}`,
    down:     `盤中即時跌幅排行（Fugle snapshot/movers），合併上市＋上櫃。${CADENCE}`,
    industry: `依 TWSE 產業大分類計算各產業平均漲跌幅（盤中即時），找出當天熱門產業。${CADENCE}`,
  };

  const live = isTradingHours();
  return (
    <div className="page ds-page ranking-page">
      <div className="ranking-header">
        <h2>排行榜</h2>
        <button className="refresh-btn" onClick={() => load(activeTab, true)} disabled={isLoading}>
          {isLoading ? "載入中..." : "↻ 重新整理"}
        </button>
      </div>

      <PillGroup label="排行類型" className="ranking-pills" value={activeTab} onChange={setActiveTab}
        options={TABS.map((t) => ({ value: t.key, label: t.label }))} />

      <Card
        className="ranking-card"
        title={TABS.find((t) => t.key === activeTab)?.label + (activeTab === "industry" ? "表現" : "排行")}
        stamp={time ? `${live ? "盤中 · 每分鐘更新" : "盤後收盤資料"} · 更新 ${time}` : null}
        state={isLoading && stocks.length === 0 ? "loading" : err && stocks.length === 0 ? "error" : stocks.length === 0 ? "empty" : "ok"}
        onRetry={() => load(activeTab, true)}
        errorText={`載入失敗：${err}`}
        emptyText="暫無資料（可能尚未收盤）"
        skeletonHeight={420}
      >
        {activeTab === "industry" ? (
          <IndustryTable industries={stocks} onSelect={onSelectIndustry} />
        ) : (
          <RankTable stocks={stocks} onSelect={onSelect} mode={activeTab} live={live} />
        )}
        <p className="ui-footnote">{HINTS[activeTab]}</p>
      </Card>
    </div>
  );
}

function isLimitUp(s) {
  if (s.is_limit_up != null) return s.is_limit_up;
  return s.change_pct != null && s.change_pct >= 9.5;
}

function isLimitDown(s) {
  if (s.is_limit_down != null) return s.is_limit_down;
  return s.change_pct != null && s.change_pct <= -9.5;
}

const fmtZhang = (v) => (v != null ? v.toLocaleString() : "—");

// U3 排行表：首欄「名次＋股名代號」固定（窄版橫向捲動時不會不見），前三名名次琥珀，整列點擊跳個股頁
function RankTable({ stocks, onSelect, mode, live }) {
  const rows = stocks.map((s, i) => ({ ...s, rank: i + 1 }));
  const columns = [
    { key: "rank", label: "股票", sortable: true, sortValue: (r) => -r.rank, render: (r) => (
      <span className="rank-stock">
        <span className={`rank-num ${r.rank <= 3 ? "is-top" : ""}`}>{r.rank}</span>
        <span className="rank-name">{r.name}</span>
        <span className="rank-code num">{r.ticker}</span>
      </span>
    ) },
    { key: "close", label: live ? "現價" : "收盤", num: true, render: (r) => (
      <span className={`${dirClass(r.change)} ${isLimitUp(r) ? "limit-up-chip" : isLimitDown(r) ? "limit-down-chip" : ""}`}>{r.close ?? "—"}</span>
    ) },
    { key: "change_pct", label: "漲跌幅", num: true, sortable: true, render: (r) => <ChangeText pct={r.change_pct} /> },
    { key: "change", label: "漲跌", num: true, sortable: true, render: (r) => <span className={dirClass(r.change)}>{r.change != null ? fmtSigned(r.change, { digits: 2 }) : "—"}</span> },
    mode === "turnover"
      ? { key: "turnover_pct", label: "週轉率", num: true, sortable: true, render: (r) => (r.turnover_pct != null ? `${r.turnover_pct}%` : "—") }
      : { key: "trade_value_yi", label: "成交值（億）", num: true, sortable: true },
    { key: "trade_volume_zhang", label: "成交量（張）", num: true, sortable: true, render: (r) => fmtZhang(r.trade_volume_zhang) },
    { key: "exchange", label: "市場", align: "center", render: (r) => <span className={`exchange-badge ${r.exchange === "上市" ? "listed" : "otc"}`}>{r.exchange}</span> },
  ];
  return <DataTable className="ranking-table" columns={columns} rows={rows} rowKey={(r) => r.ticker} onRowClick={(r) => onSelect(r.ticker)} />;
}

// 手機版排行榜卡片列表，取代原本很擠的橫向表格（桌面版仍用 <table>，這個只在手機寬度顯示）
// 匯出給 IndustryStocks.jsx 共用，維持排版一致。
export function MobileRankList({ stocks, onSelect, showVolume = false }) {
  return (
    <div className="mobile-rank-list">
      <div className={`mobile-rank-header ${showVolume ? "mobile-rank-header-4col" : ""}`}>
        <span className="mobile-rank-header-spacer"></span>
        <span>成交</span><span>漲跌</span><span>漲跌幅</span>
        {showVolume && <span className="mrc-vol-label">量(張)</span>}
      </div>
      {stocks.map((s) => {
        const dir  = s.change > 0 ? "up" : s.change < 0 ? "down" : "";
        const sign = s.change > 0 ? "+" : "";
        const up   = isLimitUp(s);
        const down = isLimitDown(s);
        return (
          <div key={s.ticker} className="mobile-rank-card" onClick={() => onSelect(s.ticker)}>
            <div className="mrc-left">
              <div className="mrc-name">{s.name}</div>
              <div className="mrc-sub">
                <span className="mrc-exchange-tag">{s.exchange === "上市" ? "市" : "櫃"}</span>
                <span className="mrc-ticker">{s.ticker}</span>
              </div>
            </div>
            <div className={`mrc-right ${showVolume ? "mrc-right-4col" : ""}`}>
              <span className={`mrc-close ${up ? "limit-up" : down ? "limit-down" : ""}`}>{s.close ?? "—"}</span>
              <span className={`mrc-num ${dir}`}>{s.change != null ? `${sign}${s.change}` : "—"}</span>
              <span className={`mrc-num ${dir}`}>{s.change_pct != null ? `${sign}${s.change_pct}%` : "—"}</span>
              {showVolume && (
                <span className="mrc-num mrc-vol">{s.trade_volume_zhang != null ? s.trade_volume_zhang.toLocaleString() : "—"}</span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function IndustryTable({ industries, onSelect }) {
  const rows = industries.map((d, i) => ({ ...d, rank: i + 1 }));
  const columns = [
    { key: "rank", label: "產業", sortable: true, sortValue: (r) => -r.rank, render: (r) => (
      <span className="rank-stock"><span className={`rank-num ${r.rank <= 3 ? "is-top" : ""}`}>{r.rank}</span><span className="rank-name">{r.industry}</span></span>
    ) },
    { key: "avg_change_pct", label: "平均漲跌幅", num: true, sortable: true, render: (r) => <ChangeText pct={r.avg_change_pct} /> },
    { key: "trade_value_yi", label: "成交值（億）", num: true, sortable: true },
    { key: "stock_count", label: "檔數", num: true, sortable: true },
  ];
  return <DataTable className="ranking-table" columns={columns} rows={rows} rowKey={(r) => r.industry} onRowClick={(r) => onSelect(r.industry)} />;
}
