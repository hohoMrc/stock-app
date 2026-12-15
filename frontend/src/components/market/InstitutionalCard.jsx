import { useEffect, useState } from "react";
import { getMarketInstitutionalHistory, getFuturesInstitutional } from "../../api";
import { dirClass, fmtSigned } from "../../priceDir";
import { md, twToday } from "./marketStatus";
import InstitutionalHistory from "../InstitutionalHistory";

// M3 主欄卡 2：三大法人買賣超（億）＋近 5 日小長條＋台指期法人未平倉。
// 今天還沒公布（約 15:00）時，明講並顯示最近一個已公布日的數字與日期，不顯示 0 或空白。
const ROWS = [
  { key: "foreign", label: "外資" },
  { key: "trust", label: "投信" },
  { key: "dealer", label: "自營商" },
  { key: "total", label: "合計" },
];

const val = (r, key) => (key === "total" ? r.total_net_yi : r[`${key}_net_yi`]);

function MiniBars({ values }) {
  const max = Math.max(...values.map((v) => Math.abs(v ?? 0)), 1);
  return (
    <span className="mo-minibars" aria-label="近 5 日">
      {values.map((v, i) => (
        <span key={i} className="mo-minibar-slot">
          <span className={`mo-minibar ${v > 0 ? "up-bg" : v < 0 ? "down-bg" : ""}`}
            style={{ height: `${Math.max(8, (Math.abs(v ?? 0) / max) * 100)}%`, alignSelf: v >= 0 ? "flex-end" : "flex-start" }} />
        </span>
      ))}
    </span>
  );
}

export default function InstitutionalCard() {
  const [records, setRecords] = useState(null);   // 新到舊
  const [fut, setFut] = useState(null);
  const [error, setError] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const load = () => {
    setError(false);
    getMarketInstitutionalHistory(5)
      .then((res) => setRecords(res.data.records || []))
      .catch(() => setError(true));
    getFuturesInstitutional()
      .then((res) => setFut(res.data.data || []))
      .catch(() => setFut([]));
  };
  useEffect(load, []);

  const latest = records?.[0];
  const publishedToday = latest?.date === twToday();
  const series = records ? [...records].reverse() : [];
  const futLast = fut?.length ? fut[fut.length - 1] : null;
  const futPrev = fut?.length > 1 ? fut[fut.length - 2] : null;

  return (
    <section className="mo-card">
      <header className="mo-card-head">
        <h3 className="mo-card-title">三大法人買賣超</h3>
        <button type="button" className="mo-link" onClick={() => setShowHistory(true)}>法人買賣超歷史 →</button>
      </header>
      {error ? (
        <p className="mo-empty">法人資料暫時無法載入。<button type="button" className="mo-retry" onClick={load}>重試</button></p>
      ) : records == null ? (
        <div className="mo-skeleton mo-chart-skel short" />
      ) : !latest ? (
        <p className="mo-empty">尚無法人資料</p>
      ) : (
        <>
          <p className="mo-stamp mo-inst-note">
            {publishedToday
              ? `${md(latest.date)} 盤後 · 來源 證交所／櫃買中心`
              : `今日盤後約 15:00 公布，以下為 ${md(latest.date)} 數字 · 來源 證交所／櫃買中心`}
          </p>
          <div className="mo-inst-list">
            {ROWS.map(({ key, label }) => {
              const v = val(latest, key);
              return (
                <div key={key} className={`mo-inst-row${key === "total" ? " is-total" : ""}`}>
                  <span className="mo-inst-label">{label}</span>
                  <span className={`mo-inst-val num ${dirClass(v)}`}>{fmtSigned(v, { digits: 2 })} 億</span>
                  <MiniBars values={series.map((r) => val(r, key))} />
                </div>
              );
            })}
          </div>
          <p className="mo-footnote">小長條為近 {series.length} 個交易日（{md(series[0]?.date)}～{md(series[series.length - 1]?.date)}），紅買超、綠賣超。</p>
        </>
      )}

      <div className="mo-subcard">
        <div className="mo-subcard-head">
          <span>台指期法人未平倉（口）</span>
          <span className="mo-stamp">{futLast ? `${md(futLast.date)} · 來源 期交所` : "期交所盤後公布"}</span>
        </div>
        {fut == null ? (
          <div className="mo-skeleton mo-skel-line" />
        ) : !futLast ? (
          <p className="mo-empty">暫無期貨法人資料</p>
        ) : (
          <div className="mo-fut-grid num">
            {["foreign", "trust", "dealer"].map((k) => {
              const delta = futPrev ? futLast[k] - futPrev[k] : null;
              return (
                <div key={k}>
                  <span className="mo-dim">{{ foreign: "外資", trust: "投信", dealer: "自營商" }[k]}</span>
                  <b className={dirClass(futLast[k])}>{fmtSigned(futLast[k], { digits: 0 })}</b>
                  {delta != null && <span className={`mo-delta ${dirClass(delta)}`}>{fmtSigned(delta, { digits: 0 })}</span>}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {showHistory && <InstitutionalHistory onClose={() => setShowHistory(false)} />}
    </section>
  );
}
