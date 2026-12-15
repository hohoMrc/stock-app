import { dirClass, fmtSigned } from "../../priceDir";

// U1 ChangeText：全站唯一的漲跌顯示。▲/▼＋數值＋百分比，紅綠自動；顏色不是唯一資訊（U5）
// change／pct 任一可省略；mode="pct" 只顯示百分比
export default function ChangeText({ change, pct, digits = 2, pctDigits = 2, arrow = true, className = "", as: Tag = "span" }) {
  const basis = change ?? pct;
  if (basis == null) return <Tag className={`num ${className}`}>—</Tag>;
  const sym = arrow ? (basis > 0 ? "▲" : basis < 0 ? "▼" : "") : "";
  const abs = change != null ? Math.abs(change).toLocaleString(undefined, { maximumFractionDigits: digits }) : null;
  return (
    <Tag className={`num ui-change ${dirClass(basis)} ${className}`}>
      {sym && <span aria-hidden="true">{sym} </span>}
      {abs != null && (arrow ? abs : fmtSigned(change, { digits }))}
      {pct != null && (abs != null ? `（${fmtSigned(pct, { digits: pctDigits, suffix: "%" })}）` : fmtSigned(pct, { digits: pctDigits, suffix: "%" }))}
    </Tag>
  );
}
