// 資料卡右上角統一的小字標示：資料日期／更新時間／來源，或「尚未公布」的原因（M2）。
// 沿用選股、排行榜、月營收頁已有的揭露方式推廣全站，不重寫各頁既有說明。
export default function DataStamp({ date, time, source, note, className = "" }) {
  const parts = note
    ? [note]
    : [date && `資料日期 ${date}`, time && `更新 ${time}`, source && `來源 ${source}`].filter(Boolean);
  if (!parts.length) return null;
  return <span className={`data-stamp ${className}`}>{parts.join(" · ")}</span>;
}
