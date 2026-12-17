import { useState, useEffect, useMemo } from "react";
import { getHotNews, getNewsSummary } from "../api";
import { Card, PillGroup } from "./ui";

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
  const [sourceFilter, setSourceFilter] = useState("all");
  const [summary, setSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(true);   // X9：載入中先放佔位卡，避免摘要晚到把列表往下推

  useEffect(() => {
    getNewsSummary()
      .then((res) => { if (res.data?.summary) setSummary(res.data); })
      .catch(() => {})
      .finally(() => setSummaryLoading(false));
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
  // U3：同一篇（同連結或同標題）只留一則，依發布時間新到舊
  const deduped = useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const n of news) {
      const k1 = n.link, k2 = (n.title || "").replace(/\s+/g, "");
      if (seen.has(k1) || seen.has(k2)) continue;
      seen.add(k1); seen.add(k2);
      out.push(n);
    }
    const t = (n) => { const v = new Date(n.pub_date).getTime(); return isNaN(v) ? 0 : v; };
    return out.sort((a, b) => t(b) - t(a));
  }, [news]);
  const sources = useMemo(() => [...new Set(deduped.map((n) => n.source || "鉅亨網"))], [deduped]);
  const filtered = deduped.filter((n) => (tagFilter === "all" || (n.tag || OTHER_TAG) === tagFilter)
    && (sourceFilter === "all" || (n.source || "鉅亨網") === sourceFilter));

  // 個股 chips 是獨立按鈕（不包在連結裡），點了跳個股頁
  const StockChips = ({ stocks }) => (stocks?.length > 0 ? (
    <span className="news-item-stocks">
      {stocks.map((st) => (
        <button key={st.code} type="button" className="news-item-stock" onClick={() => onSelectStock?.(st.code)}>
          {st.name}（{st.code}）
        </button>
      ))}
    </span>
  ) : null);

  return (
    <div className="page ds-page news-page">
      <h2>台股新聞</h2>

      {summaryLoading && !summary && (
        <Card className="news-ai-card" title="新聞重點" stamp="AI 摘要" state="loading" skeletonHeight={120}
          loadingText="AI 新聞重點產生中…" />
      )}
      {summary && (
        <Card className="news-ai-card"
          title={{ pre: "盤前新聞重點", intraday: "盤中新聞重點", post: "盤後新聞重點", closed: "休市日新聞重點" }[summary.phase] || "新聞重點"}
          stamp={`AI 摘要 · ${summary.created_at ? `產生於 ${fmtCreated(summary.created_at)}` : summary.date}`}>
          {/* T3：標題跟著產生時的盤勢階段；盤勢變了後端會重產，重產失敗才會是 stale */}
          {/* V4：核對沒過改用降級模板時明講，並告知下次自動重試時間 */}
          {summary.is_fallback && (
            <p className="news-stale">AI 摘要這次沒通過數字核對，暫時只列官方數字；{summary.retry_at ? `${summary.retry_at} 起` : "稍後"}重新整理頁面會自動重產。</p>
          )}
          {summary.stale && (
            <p className="news-stale">新聞重點暫時無法更新，以下為 {summary.created_at ? fmtCreated(summary.created_at) : summary.date} 產生的內容，可能與目前盤勢不同。</p>
          )}
          <div className="analysis-content">
            {summary.summary.split("\n").map((line, i) => (
              <p key={i}>{line}</p>
            ))}
          </div>
          <p className="ui-footnote">由語言模型整理新聞標題產生；三大法人金額等數字會先跟官方資料核對，不符就改用範本。仍可能有誤，請以原文為準。</p>
        </Card>
      )}

      {watchArticles.length > 0 && (
        <Card className="news-watch-card" title="台股觀察" stamp={`${watchArticles.length} 則`}>
          <ul className="news-list">
            {watchArticles.map((a) => (
              <li key={a.link} className="news-item">
                <a className="news-item-title" href={a.link} target="_blank" rel="noopener noreferrer">{a.headline}</a>
                <span className="news-item-date">{a.source}{a.pub_date ? ` · ${formatPubDate(a.pub_date)}` : ""}</span>
                <StockChips stocks={a.stocks} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="news-list-card" title="新聞列表"
        stamp={updatedAt ? `${filtered.length} 則 · 更新 ${updatedAt}` : null}
        actions={<button className="tl-refresh" onClick={load} title="重新整理" aria-label="重新整理新聞">↻</button>}
        state={loading && news.length === 0 ? "loading" : error && news.length === 0 ? "error" : filtered.length === 0 ? "empty" : "ok"}
        onRetry={load} errorText={`載入失敗：${error}`} emptyText="暫無新聞" skeletonHeight={360}>
        <div className="news-filters">
          {tags.length > 1 && (
            <PillGroup label="新聞分類" value={tagFilter} onChange={setTagFilter}
              options={[{ value: "all", label: "全部" }, ...tags.map((t) => ({ value: t, label: t }))]} />
          )}
          {sources.length > 1 && (
            <PillGroup label="新聞來源" value={sourceFilter} onChange={setSourceFilter}
              options={[{ value: "all", label: "全部來源" }, ...sources.map((t) => ({ value: t, label: t }))]} />
          )}
        </div>
        <ul className="news-list">
          {filtered.map((n) => (
            <li key={n.link} className="news-item">
              <a className="news-item-title" href={n.link} target="_blank" rel="noopener noreferrer">
                {n.tag && <span className="news-item-source">{n.tag}</span>}
                {n.title}
              </a>
              <span className="news-item-date">{n.source || "鉅亨網"} · {formatPubDate(n.pub_date)}</span>
              <StockChips stocks={n.stocks} />
            </li>
          ))}
        </ul>
        <p className="ui-footnote">只列標題與原文連結，內容版權屬各新聞來源。</p>
      </Card>
    </div>
  );
}
