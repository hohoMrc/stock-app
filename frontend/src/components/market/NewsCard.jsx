import { useEffect, useState } from "react";
import { getPremarketNews } from "../../api";
import { md, twToday } from "./marketStatus";
import { Card } from "../ui";

// M5 新聞：最近 10 則，標題、來源、時間＋提及個股 chips（鉅亨編輯標註，B4）。後端已依連結去重。
export default function NewsCard({ onSelect, onMore, onSummary }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState(false);
  const load = () => {
    setError(false);
    getPremarketNews(10).then((res) => setItems(res.data.items || [])).catch(() => setError(true));
  };
  useEffect(load, []);

  const summary = error ? "暫時無法載入" : items == null ? "載入中…"
    : `${items.length} 則${items[0]?.published_at ? `・最新 ${items[0].published_at.slice(11, 16)}` : ""}`;
  useEffect(() => { onSummary?.(summary); }, [summary, onSummary]);

  const when = (iso) => (iso.slice(0, 10) === twToday() ? iso.slice(11, 16) : `${md(iso.slice(0, 10))} ${iso.slice(11, 16)}`);
  return (
    <Card title="新聞" actions={<button type="button" className="mo-link" onClick={onMore}>看更多 →</button>}
      state={error ? "error" : items == null ? "loading" : !items.length ? "empty" : "ok"} onRetry={load}
      errorText="新聞暫時無法載入" emptyText="暫無最新新聞">
      {(items || []).map((it) => {
        const stocks = it.stocks || [];
        return (
          <div key={it.link} className="mo-news-row">
            <a href={it.link} target="_blank" rel="noopener noreferrer" className="mo-news-title">{it.title}</a>
            <div className="mo-news-meta">
              <span className="mo-dim">{it.source} · <span className="num">{when(it.published_at)}</span></span>
              {stocks.slice(0, 3).map((s) => (
                <button type="button" key={s.ticker} className="mo-chip" onClick={() => onSelect(s.ticker)}>
                  <span className="num">{s.ticker}</span> {s.name}
                </button>
              ))}
              {stocks.length > 3 && <span className="mo-dim mo-chip-more">+{stocks.length - 3}</span>}
            </div>
          </div>
        );
      })}
    </Card>
  );
}
