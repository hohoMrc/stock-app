import { useState, useEffect } from "react";
import { getUpcomingDividends } from "../api";
import { Card } from "./ui";

const TYPE_LABEL = { "息": "除息", "權": "除權", "權息": "除權息" };

const WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"];
// 除權息日期補年份（跨年時「1/5」看不出是哪一年）＋星期
function formatDate(d) {
  const [y, m, day] = d.split("-");
  const wd = WEEKDAY[new Date(`${d}T00:00:00+08:00`).getDay()];
  return `${y}/${parseInt(m)}/${parseInt(day)}（${wd}）`;
}

// 0、null 一律視為無資料，統一顯示「—」（不再混用 0.00 與 —）
const fmtDiv = (v) => (v ? v.toFixed(2) : "—");
const isEtf = (t) => /^00/.test(t);
const ETF_FOLD_MIN = 4;   // 同一天 ETF 超過 3 檔就摺疊

function DividendRow({ r, onSelect }) {
  return (
    <li className="div-row" role="button" tabIndex={0} onClick={() => onSelect(r.ticker)}
      onKeyDown={(e) => { if (e.key === "Enter") onSelect(r.ticker); }}>
      <span className="div-stock"><b>{r.name}</b><span className="num">{r.ticker}</span></span>
      <span className="div-type">{TYPE_LABEL[r.dividend_type] ?? r.dividend_type ?? "—"}</span>
      <span className="div-num num"><span className="div-lbl">現金</span>{fmtDiv(r.cash_dividend)}</span>
      <span className="div-num num"><span className="div-lbl">股票（股）</span>{fmtDiv(r.stock_dividend_shares)}</span>
    </li>
  );
}

function DayGroup({ date, items, onSelect }) {
  const [openEtf, setOpenEtf] = useState(false);
  const stocks = items.filter((r) => !isEtf(r.ticker));
  const etfs = items.filter((r) => isEtf(r.ticker));
  const fold = etfs.length >= ETF_FOLD_MIN;
  return (
    <Card className="div-day" title={formatDate(date)} stamp={`${items.length} 檔`}>
      <ul className="div-list">
        {(fold ? stocks : items).map((r, i) => <DividendRow key={`${r.ticker}-${i}`} r={r} onSelect={onSelect} />)}
      </ul>
      {fold && (
        <>
          <button type="button" className="div-etf-toggle" aria-expanded={openEtf} onClick={() => setOpenEtf((v) => !v)}>
            {openEtf ? "▾" : "▸"} ETF {etfs.length} 檔
          </button>
          {openEtf && (
            <ul className="div-list">
              {etfs.map((r, i) => <DividendRow key={`${r.ticker}-${i}`} r={r} onSelect={onSelect} />)}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

export default function DividendCalendar({ onSelect }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);

  const load = (force = false) => {
    setLoading(true);
    setError(null);
    getUpcomingDividends(60, force)
      .then((res) => {
        setRows(res.data.dividends || []);
        setUpdatedAt(new Date().toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" }));
      })
      .catch((e) => setError(e?.response?.data?.detail || e.message))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  // 依日期分組（後端已按日期、代號排序）
  const groups = [];
  for (const r of rows) {
    const last = groups[groups.length - 1];
    if (last && last[0] === r.date) last[1].push(r); else groups.push([r.date, [r]]);
  }

  return (
    <div className="page ds-page dividend-page">
      <div className="ranking-header">
        <h2>除權息行事曆</h2>
        <div className="ranking-meta">
          {updatedAt && <span className="ranking-time">更新：{updatedAt}</span>}
          <button className="refresh-btn" onClick={() => load(true)} disabled={loading}>
            {loading ? "載入中..." : "↻ 重新整理"}
          </button>
        </div>
      </div>

      {error && rows.length === 0 ? (
        <Card state="error" errorText={`載入失敗：${error}`} onRetry={() => load(true)} />
      ) : loading && rows.length === 0 ? (
        <Card state="loading" skeletonHeight={300} />
      ) : rows.length === 0 ? (
        <Card state="empty" emptyText="近 60 天沒有除權息資料" />
      ) : (
        <div className="div-days">
          {groups.map(([date, items]) => <DayGroup key={date} date={date} items={items} onSelect={onSelect} />)}
        </div>
      )}
      <p className="ui-footnote">近 60 天全市場即將除權息股票，依日期由近到遠。來源：富邦 Fugle 股利資料，快取 5 分鐘。「—」表示無此項股利。殖利率目前資料來源未提供。</p>
    </div>
  );
}
