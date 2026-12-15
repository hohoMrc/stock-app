import { useEffect, useId, useRef, useState } from "react";
import { searchStocks } from "../api";

// U1 SearchBox／U2 全站搜尋：代號或股名 → 自動完成下拉，選定即跳個股頁。
// 鍵盤：↑↓ 移動、Enter 選定（沒選時取第一筆；輸入純代號直接跳）、Esc 關閉；選字中的注音不送搜尋。
export default function GlobalSearch({ onSelect, autoFocus = false, placeholder = "搜尋代號或股名" }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(-1);
  const seqRef = useRef(0);
  const timerRef = useRef(null);
  const composingRef = useRef(false);
  const wrapRef = useRef(null);
  const listId = useId();

  useEffect(() => {
    const close = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const suggest = (val) => {
    clearTimeout(timerRef.current);
    const text = val.trim();
    if (!text) { setItems([]); setOpen(false); return; }
    const seq = ++seqRef.current;
    timerRef.current = setTimeout(async () => {
      try {
        const res = await searchStocks(text);
        if (seq !== seqRef.current) return;      // 晚到的舊回應丟掉
        const list = (res.data.results || []).slice(0, 8);
        setItems(list);
        setCursor(-1);
        setOpen(list.length > 0);
      } catch {
        if (seq === seqRef.current) { setItems([]); setOpen(false); }
      }
    }, 120);
  };

  const pick = (ticker) => {
    if (!ticker) return;
    ++seqRef.current;              // 選定後不讓晚到的建議再把下拉打開
    clearTimeout(timerRef.current);
    setQ(""); setItems([]); setOpen(false); setCursor(-1);
    onSelect(ticker);
  };

  const onKeyDown = (e) => {
    if (e.nativeEvent.isComposing || composingRef.current) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(items.length > 0); setCursor((c) => Math.min(c + 1, items.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    else if (e.key === "Escape") { setOpen(false); e.currentTarget.blur(); }
    else if (e.key === "Enter") {
      e.preventDefault();
      const text = q.trim();
      if (cursor >= 0 && items[cursor]) pick(items[cursor].ticker);
      else if (items.find((s) => s.ticker === text)) pick(text);
      else if (items[0]) pick(items[0].ticker);
      else if (/^[0-9A-Z]{4,6}$/i.test(text)) pick(text.toUpperCase());
    }
  };

  return (
    <div className="global-search" ref={wrapRef}>
      <input
        type="search" value={q} placeholder={placeholder} autoFocus={autoFocus}
        aria-label="搜尋股票代號或名稱" role="combobox" aria-expanded={open} aria-controls={listId}
        aria-activedescendant={cursor >= 0 ? `${listId}-${cursor}` : undefined} autoComplete="off"
        onChange={(e) => { setQ(e.target.value); if (!composingRef.current && !e.nativeEvent.isComposing) suggest(e.target.value); }}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={(e) => { composingRef.current = false; suggest(e.currentTarget.value); }}
        onFocus={() => setOpen(items.length > 0)}
        onKeyDown={onKeyDown}
      />
      {open && (
        <ul className="global-search-list" id={listId} role="listbox">
          {items.map((s, i) => (
            <li key={s.ticker} id={`${listId}-${i}`} role="option" aria-selected={i === cursor}
              className={i === cursor ? "is-cursor" : ""}
              onMouseDown={(e) => { e.preventDefault(); pick(s.ticker); }}
              onMouseEnter={() => setCursor(i)}>
              <span className="num">{s.ticker}</span>
              <span>{s.name}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
