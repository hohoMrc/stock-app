// U1 StatGrid／StatCell：小數據格（標籤 dim 小字＋數值粗體等寬），欄數依寬度自動
export function StatGrid({ min = 110, className = "", children }) {
  return <div className={`ui-stat-grid ${className}`} style={{ "--stat-min": `${min}px` }}>{children}</div>;
}

export function StatCell({ label, value, className = "", valueClass = "", title }) {
  return (
    <div className={`ui-stat ${className}`} title={title}>
      <span className="ui-stat-label">{label}</span>
      <span className={`ui-stat-value num ${valueClass}`}>{value ?? "—"}</span>
    </div>
  );
}
