import { useState, useEffect, useMemo } from "react";
import { getHotNews, getNewsSummary } from "../api";

function formatPubDate(pubDate) {
  if (!pubDate) return "";
  const d = new Date(pubDate);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-TW", { timeZone: "Asia/Taipei", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

const OTHER_TAG = "其他";

const fmtCreated = (ts) => new Date(ts * 1000).toLocaleString("zh-TW", {
  timeZone: "Asia/Taipei", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
});

export default function NewsPage({ onSelectStock }) {
  const [news, setNews] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [tagFilter, setTagFilter] = useState("all");
  const [summary, setSummary] = useState(null);

  useEffect(() => {
    getNewsSummary()
      .then((res) => { if (res.data?.summary) setSummary(res.data); })
      .catch(() => {});
  }, []);

  const load = () => {
    setLoading(true);
    setError(null);
    getHotNews(50)
      .then((res) => {
        setNews(res.data.news || []);
        setUpdatedAt(new Date().toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" }));
      })
      .catch((e) => {
        const detail = e?.response?.data?.detail;
        // FastAPI 422 驗證錯誤的 detail 是物件陣列，不能直接當 JSX 顯示，只能用 e.message 代替
        setError(typeof detail === "string" ? detail : e.message);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  const tags = useMemo(() => [...new Set(news.map((n) => n.tag || OTHER_TAG))], [news]);

  // M6：後端 stock_watch 是「一檔股票一列」，同一篇新聞提到 8 檔就會重複 8 次；
  // 前端依文章連結分組，一篇只出現一次，提到的個股改成文末 chips。發布時間從新聞清單對回來。
  const watchArticles = useMemo(() => {
    const byLink = new Map();
    for (const s of summary?.stock_watch || []) {
      const a = byLink.get(s.link) || { link: s.link, headline: s.headline, tag: s.tag, stocks: [] };
      a.stocks.push({ code: s.code, name: s.name });
      byLink.set(s.link, a);
    }
    const pubByLink = new Map(news.map((n) => [n.link, n]));
    return [...byLink.values()].map((a) => ({ ...a, pub_date: pubByLink.get(a.link)?.pub_date, source: pubByLink.get(a.link)?.source || "鉅亨網" }));
  }, [summary, news]);
  const filtered = tagFilter === "all" ? news : news.filter((n) => (n.tag || OTHER_TAG) === tagFilter);

  const goStock = (e, code) => {
    e.preventDefault();
    e.stopPropagation();
    onSelectStock?.(code);
  };

  return (
    <div className="page ds-page news-page">
      <div className="news-header">
        <h2>台股新聞</h2>
        <div className="news-header-right">
          {updatedAt && <span className="news-updated">更新 {updatedAt}</span>}
          <button className="tl-refresh" onClick={load} title="重新整理" aria-label="重新整理新聞">↻</button>
        </div>
      </div>

      {summary && (
        <div className="analysis-section">
          <div className="analysis-header">
            {/* T3：標題跟著產生時的盤勢階段；盤勢變了後端會重產，重產失敗才會是 stale */}
            <h3>{{ pre: "盤前新聞重點", intraday: "盤中新聞重點", post: "盤後新聞重點", closed: "休市日新聞重點" }[summary.phase] || "新聞重點"}</h3>
            <span className="news-updated">
              {summary.created_at ? `產生於 ${fmtCreated(summary.created_at)}` : summary.date}
            </span>
          </div>
          {summary.stale && (
            <p className="news-stale">新聞重點暫時無法更新，以下為 {summary.created_at ? fmtCreated(summary.created_at) : summary.date} 產生的內容，可能與目前盤勢不同。</p>
          )}
          <div className="analysis-content">
            {summary.summary.split("\n").map((line, i) => (
              <p key={i}>{line}</p>
            ))}
          </div>

          {summary.stock_watch?.length > 0 && (
            <>
              <h3 className="paper-section-title">台股觀察</h3>
              <div className="stock-watch-list">
                {watchArticles.map((a) => (
                  <a
                    key={a.link}
                    className="stock-watch-item"
                    href={a.link}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span className="stock-watch-headline">{a.headline}</span>
                    <span className="news-item-meta">{a.source}{a.pub_date ? ` · ${formatPubDate(a.pub_date)}` : ""}</span>
                    <span className="news-item-stocks">
                      {a.stocks.map((st) => (
                        <span key={st.code} className="news-item-stock" onClick={(e) => goStock(e, st.code)}>
                          {st.name}({st.code})
                        </span>
                      ))}
                    </span>
                  </a>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {tags.length > 0 && (
        <div className="news-source-tabs">
          <button
            className={tagFilter === "all" ? "active" : ""}
            onClick={() => setTagFilter("all")}
          >
            全部
          </button>
          {tags.map((t) => (
            <button
              key={t}
              className={tagFilter === t ? "active" : ""}
              onClick={() => setTagFilter(t)}
            >
              {t}
            </button>
          ))}
        </div>
      )}

      {loading && <p className="news-loading">載入中...</p>}
      {error && <p className="error">❌ {error}</p>}

      {!loading && !error && filtered.length === 0 && (
        <p className="news-empty">暫無新聞</p>
      )}

      <div className="news-list">
        {filtered.map((n, i) => (
          <a
            key={i}
            className="news-item"
            href={n.link}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className="news-item-title">
              {n.tag && <span className="news-item-source">{n.tag}</span>}
              {n.title}
              {n.stocks?.length > 0 && (
                <span className="news-item-stocks">
                  {n.stocks.map((s) => (
                    <span key={s.code} className="news-item-stock" onClick={(e) => goStock(e, s.code)}>
                      {s.name}({s.code})
                    </span>
                  ))}
                </span>
              )}
            </span>
            <span className="news-item-date">{n.source || "鉅亨網"} · {formatPubDate(n.pub_date)}</span>
          </a>
        ))}
      </div>
    </div>
  );
}
