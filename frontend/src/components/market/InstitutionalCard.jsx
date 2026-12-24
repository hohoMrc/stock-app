import { useEffect, useState } from "react";
import { getMarketInstitutionalHistory, getFuturesInstitutional } from "../../api";
import { dirClass, fmtSigned } from "../../priceDir";
import { md, twToday, inPublishWindow } from "./marketStatus";
import InstitutionalHistory from "../InstitutionalHistory";
import { Card, EmptyState, ErrorState, Skeleton } from "../ui";

// M3 主欄卡 2：三大法人買賣超（億）＋近 5 日小長條＋台指期法人未平倉。
// 今天還沒公布（約 15:00）時，明講並顯示最近一個已公布日的數字與日期，不顯示 0 或空白。
const ROWS = [
  { key: "foreign", label: "外資" },
  { key: "trust", label: "投信" },
  { key: "dealer", label: "自營商" },
  { key: "total", label: "合計" },
];

const val = (r, key) => (key === "total" ? r.total_net_yi : r[`${key}_net_yi`]);
// T1：上市、上櫃拆分（新聞標題常只寫上市，例如 12/15「投信大砍 213 億」，和卡片合計不同屬正常）
const part = (r, key, mkt) => {
  if (key !== "total") return r[`${key}_net_yi_${mkt}`];
  const xs = ["foreign", "trust", "dealer"].map((k) => r[`${k}_net_yi_${mkt}`]);
  return xs.some((x) => x == null) ? null : Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
};
const fmtPart = (v) => (v == null ? "—" : fmtSigned(v, { digits: 2 }));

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

export default function InstitutionalCard({ isTradingDay }) {
  const [records, setRecords] = useState(null);   // 新到舊
  const [fut, setFut] = useState(null);
  const [futPending, setFutPending] = useState(null);   // 最近交易日但期交所尚未公布的日期
  const [error, setError] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const load = () => {
    setError(false);
    getMarketInstitutionalHistory(5)
      .then((res) => setRecords(res.data.records || []))
      .catch(() => setError(true));
    getFuturesInstitutional()
      .then((res) => { setFut(res.data.data || []); setFutPending(res.data.pending_date || null); })
      .catch(() => setFut([]));
  };
  useEffect(load, []);

  // 盤後公布空窗：交易日 15:00 前後今天的法人（現貨或期貨）還沒到，每 2 分鐘重抓，不用重新整理頁面
  const waitingToday = (isTradingDay && records?.length > 0 && records[0].date !== twToday()) || futPending === twToday();
  useEffect(() => {
    if (!waitingToday) return;
    const t = setInterval(() => { if (inPublishWindow()) load(); }, 120_000);
    return () => clearInterval(t);
  }, [waitingToday]);

  const latest = records?.[0];
  const publishedToday = latest?.date === twToday();
  const series = records ? [...records].reverse() : [];
  const futLast = fut?.length ? fut[fut.length - 1] : null;
  const futPrev = fut?.length > 1 ? fut[fut.length - 2] : null;

  return (
    <Card title="三大法人買賣超" className="mo-inst-card"
      // 層級改版：日期口徑放標題列（今日已公布 → 當日；未公布 → 寫明以哪天為準）
      stamp={latest ? (publishedToday ? `${md(latest.date)} 盤後` : `今日盤後約 15:00 公布，以下為 ${md(latest.date)}`) : null}
      actions={<button type="button" className="mo-link" onClick={() => setShowHistory(true)}>法人買賣超歷史 →</button>}>
      {error ? (
        <ErrorState onRetry={load}>法人資料暫時無法載入</ErrorState>
      ) : records == null ? (
        <Skeleton height={140} />
      ) : !latest ? (
        <EmptyState>尚無法人資料</EmptyState>
      ) : (
        <>
          <div className="mo-inst-list">
            {ROWS.map(({ key, label }) => {
              const v = val(latest, key);
              return (
                <div key={key} className={`mo-inst-row${key === "total" ? " is-total" : ""}`}>
                  <span className="mo-inst-label">{label}
                    <span className="mo-inst-split num">上市 {fmtPart(part(latest, key, "twse"))}・上櫃 {fmtPart(part(latest, key, "tpex"))}</span>
                  </span>
                  <span className={`mo-inst-val num ${dirClass(v)}`}>{fmtSigned(v, { digits: 2 })} 億</span>
                  <MiniBars values={series.map((r) => val(r, key))} />
                </div>
              );
            })}
          </div>
          <p className="ui-stamp mo-inst-note">{md(latest.date)} · 上市＋上櫃合計 · 官方盤後定案（非媒體初報）· 來源 證交所 BFI82U／櫃買中心</p>
          <p className="ui-footnote">小長條為近 {series.length} 個交易日（{md(series[0]?.date)}～{md(series[series.length - 1]?.date)}），紅買超、綠賣超。外資含外資自營商、自營商含自行買賣與避險；交易所盤後可能更正，每 5 分鐘重新核對。</p>
        </>
      )}

      <div className="mo-subcard">
        <div className="mo-subcard-head">
          <span>台指期法人未平倉（口）</span>
          {/* V1：最近交易日還沒公布時明講「待公布」，下面沿用最近已公布日，不顯示 0 */}
          <span className="ui-stamp">{futPending
            ? `${md(futPending)} 待公布（期交所約 15:00 後）${futLast ? `，以下為 ${md(futLast.date)}` : ""}`
            : futLast ? `${md(futLast.date)} · 來源 期交所` : "期交所盤後公布"}</span>
        </div>
        {fut == null ? (
          <Skeleton className="mo-skel-line" />
        ) : !futLast ? (
          <EmptyState>暫無期貨法人資料</EmptyState>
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
        {/* V1 決定：保留增減，但寫清楚是哪兩天比較，避免誤讀成今日變化 */}
        {futLast && futPrev && <p className="ui-footnote mo-fut-note">增減＝{md(futLast.date)} 對 {md(futPrev.date)}</p>}
      </div>
      {showHistory && <InstitutionalHistory onClose={() => setShowHistory(false)} />}
    </Card>
  );
}
