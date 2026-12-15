// U1 Pill：市場、時段、事件類型等標籤；可點的版本（onClick）有選中態：琥珀底深字
export default function Pill({ active = false, tone, onClick, className = "", children, ...rest }) {
  const cls = `ui-pill${active ? " is-active" : ""}${tone ? ` tone-${tone}` : ""}${onClick ? " is-button" : ""} ${className}`;
  return onClick
    ? <button type="button" className={cls} aria-pressed={active} onClick={onClick} {...rest}>{children}</button>
    : <span className={cls} {...rest}>{children}</span>;
}

// 一組互斥選項（期間、排行類型等）
export function PillGroup({ options, value, onChange, className = "", label }) {
  return (
    <div className={`ui-pill-group ${className}`} role="group" aria-label={label}>
      {options.map((o) => (
        <Pill key={o.value} active={o.value === value} onClick={() => onChange(o.value)}>{o.label}</Pill>
      ))}
    </div>
  );
}
