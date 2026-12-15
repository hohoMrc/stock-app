// U1 StrategyBadge：策略有效性徽章，顏色語意全站固定（樣式在 App.css .verdict-badge）
// 有效＝琥珀、普通＝灰、無效＝dim 加刪除線感、樣本不足／累積中＝虛線框
const CLASS = { "有效": "good", "普通": "fair", "無效": "bad" };

export default function StrategyBadge({ verdict, children, title, className = "" }) {
  const cls = CLASS[verdict] || "pending";
  return (
    <span className={`exchange-badge verdict-badge ${cls} ${className}`} title={title}>
      {children ?? verdict ?? "樣本不足"}
    </span>
  );
}
