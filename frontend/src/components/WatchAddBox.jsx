import { useState, useRef } from "react";
import { searchStocks } from "../api";

// L8：自選清單頁內直接搜尋加入，不用跑去個股查詢頁按 ★
export default function WatchAddBox({ watchlist, onAdd }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState([]);
  const timer = useRef(null);
  const composing = useRef(false);

  const search = (val) => {
    clearTimeout(timer.current);
    if (!val.trim()) { setResults([]); return; }
    timer.current = setTimeout(() => {
      searchStocks(val.trim())
        .then((res) => setResults(res.data.results.slice(0, 8)))
        .catch(() => setResults([]));
    }, 150);
  };

  const pick = (ticker) => {
    setQ("");
    setResults([]);
    onAdd(ticker);
  };

  return (
    <div className="watch-add" style={{ position: "relative" }}>
      <input
        type="text"
        value={q}
        placeholder="＋ 輸入代號或股名加入自選"
        aria-label="搜尋股票加入自選"
        onChange={(e) => { setQ(e.target.value); if (!composing.current) search(e.target.value); }}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={(e) => { composing.current = false; search(e.currentTarget.value); }}
        onBlur={() => setTimeout(() => setResults([]), 150)}
        autoComplete="off"
      />
      {results.length > 0 && (
        <ul className="search-suggestions">
          {results.map((r) => {
            const added = watchlist.includes(r.ticker);
            return (
              <li key={r.ticker} onMouseDown={() => !added && pick(r.ticker)} className={added ? "watch-add-done" : ""}>
                <span className="sug-ticker">{r.ticker}</span>
                <span className="sug-name">{r.name}</span>
                {added && <span className="watch-add-tag">已在自選</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
