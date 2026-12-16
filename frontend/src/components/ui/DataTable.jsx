import { useMemo, useState } from "react";

// U1 DataTable：表頭 dim 小字、數字右對齊等寬、列 hover 微亮、窄版橫向捲動＋首欄固定、可排序欄有箭頭。
// columns：[{ key, label, align: "left"|"right"|"center", num, sortable, render(row), sortValue(row), width }]
export default function DataTable({
  columns, rows, rowKey, onRowClick, defaultSort, stickyFirst = true, empty = "沒有資料", className = "", rowClassName,
  sort: sortProp, onSortChange,
}) {
  // 受控模式（給了 onSortChange）：排序由父層對「全部資料」做，這裡只畫箭頭，不再排切片後的 rows
  const controlled = !!onSortChange;
  const [sortState, setSortState] = useState(defaultSort || null);   // { key, dir: "asc"|"desc" }
  const sort = controlled ? sortProp : sortState;
  const setSort = controlled ? (fn) => onSortChange(fn(sortProp)) : setSortState;
  const sorted = useMemo(() => {
    if (!sort || controlled) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const val = col.sortValue || ((r) => r[col.key]);
    return [...rows].sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;          // 缺值永遠排最後
      if (vb == null) return -1;
      const d = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), "zh-TW");
      return sort.dir === "asc" ? d : -d;
    });
  }, [rows, sort, columns, controlled]);

  const toggle = (c) => {
    if (!c.sortable) return;
    setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === "desc" ? "asc" : "desc" } : { key: c.key, dir: "desc" }));
  };

  return (
    <div className={`ui-table-wrap ${className}`}>
      <table className={`ui-table${stickyFirst ? " sticky-first" : ""}${onRowClick ? " clickable" : ""}`}>
        <thead>
          <tr>
            {columns.map((c) => {
              const active = sort?.key === c.key;
              return (
                <th key={c.key} className={`align-${c.align || (c.num ? "right" : "left")}${c.sortable ? " sortable" : ""}`}
                  style={c.width ? { width: c.width } : undefined}
                  aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
                  {c.sortable ? (
                    <button type="button" onClick={() => toggle(c)}>
                      {c.label}<span className="ui-sort-arrow" aria-hidden="true">{active ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}</span>
                    </button>
                  ) : c.label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 ? (
            <tr><td colSpan={columns.length} className="ui-table-empty">{empty}</td></tr>
          ) : sorted.map((r, i) => (
            <tr key={rowKey ? rowKey(r) : i} className={rowClassName ? rowClassName(r) : undefined}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              onKeyDown={onRowClick ? (e) => { if (e.key === "Enter") onRowClick(r); } : undefined}>
              {columns.map((c) => (
                <td key={c.key} className={`align-${c.align || (c.num ? "right" : "left")}${c.num ? " num" : ""}`}>
                  {c.render ? c.render(r) : (r[c.key] ?? "—")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
