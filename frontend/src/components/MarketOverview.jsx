import { useState, useEffect } from "react";
import { getMarketOverview, getMarketBreadth, getIndustryTopMovers, getWeeklyCalendar, getPremarketNews, getTodayFocusSummary } from "../api";
import { hasTodayCloseData, isTradingHours } from "../marketHours";
import InstitutionalHistory from "./InstitutionalHistory";
import { fmtSigned as fmtSignedShared, dirClass, roundTo } from "../priceDir";
import DataStamp from "./DataStamp";

const WS_BASE = (import.meta.env.VITE_API_BASE_URL || "http://localhost:8000")
  .replace(/^http/, "ws");

const SCAN_LABELS = {
  ma_squeeze:            "⚡ 鳥嘴與分歧",
};

const upDown = (v) => (v == null ? "" : dirClass(roundTo(v, 3)));   // R3：用顯示的值上色，畫面 0 不會變綠

// R3：改用共用版本，避免四捨五入後出現「-0」
const fmtSigned = (v, suffix = "") => fmtSignedShared(v, { digits: 3, suffix });

function TaiexCard({ taiex }) {
  if (!taiex || taiex.price == null) {
    return (
      <div className="futures-quote">
        <div className="futures-quote-loading">大盤指數暫無資料</div>
      </div>
    );
  }
  const up = taiex.change > 0;
  const down = taiex.change < 0;
  return (
    <div className="futures-quote">
      <div className="futures-quote-main">
        <span className="futures-symbol">加權指數</span>
        <span className={`futures-price ${up ? "up" : down ? "down" : ""}`}>
          {taiex.price.toLocaleString()}
        </span>
        {taiex.change != null && (
          <span className={`futures-change ${up ? "up" : down ? "down" : ""}`}>
            {up ? "▲" : down ? "▼" : ""} {Math.abs(taiex.change)} ({fmtSigned(taiex.change_pct, "%")})
          </span>
        )}
      </div>
      <div className="futures-quote-detail">
        <span>昨收 <b>{taiex.prev_close?.toLocaleString() ?? "—"}</b></span>
        {taiex.live_time && <span className="taiex-live">● 即時 {taiex.live_time}</span>}
      </div>
    </div>
  );
}

function BreadthAndInstitutional({ breadth, institutional }) {
  const b = breadth || {};
  const i = institutional || {};
  // 三大法人金額是證交所／櫃買中心盤後公布（約 15:00），盤中整排是空的要寫明原因，不能只顯示「—」
  const instPublished = ["foreign", "trust", "dealer"].some((k) => i[`${k}_net_yi`] != null);
  return (
    <>
    <div className="data-stamp-row">
      <DataStamp note={`漲跌家數：${isTradingHours() ? "盤中每分鐘更新" : "最後一筆報價快照"} · 來源 富邦 Fugle`} />
      <DataStamp
        date={instPublished ? i.date : null}
        source={instPublished ? "證交所／櫃買中心" : null}
        note={instPublished ? null : `三大法人：盤後公布（約 15:00），${i.date ? i.date.slice(5).replace("-", "/") + " " : "今日"}尚未公布`}
      />
    </div>
    <div className="info-grid">
      <div className="info-item">
        <span className="info-label">漲跌家數</span>
        <span className="info-value">
          <span className="up"><span className="breadth-tag">漲</span>{b.up ?? "—"}</span>
          {" / "}
          <span className="down"><span className="breadth-tag">跌</span>{b.down ?? "—"}</span>
        </span>
        <span className="info-label">平盤 {b.flat ?? "—"}</span>
        <span className="info-label">
          漲停 <span className="up">{b.limit_up ?? "—"}</span>／跌停 <span className="down">{b.limit_down ?? "—"}</span>
        </span>
      </div>
      {[
        { key: "foreign", label: "外資" },
        { key: "trust",   label: "投信" },
        { key: "dealer",  label: "自營商" },
      ].map(({ key, label }) => {
        const v = i[`${key}_net_yi`];
        const tw = i[`${key}_net_yi_twse`];
        const tp = i[`${key}_net_yi_tpex`];
        return (
          <div className="info-item" key={key}>
            <span className="info-label">{label}買賣超(億)</span>
            <span className={`info-value ${v > 0 ? "up" : v < 0 ? "down" : ""}`}>{fmtSigned(v)}</span>
            <span className="info-label">
              上市 <span className={upDown(tw)}>{fmtSigned(tw)}</span>／上櫃 <span className={upDown(tp)}>{fmtSigned(tp)}</span>
            </span>
          </div>
        );
      })}
    </div>
    </>
  );
}

function ScanCountsCard({ scanCounts, onNavigate }) {
  return (
    <div className="stock-card market-panel">
      <h3 className="paper-section-title">📋 {hasTodayCloseData() ? "今日訊號" : "昨日訊號"}</h3>
      <div className="market-link-list">
        {Object.entries(SCAN_LABELS).map(([key, label]) => (
          <div key={key} className="market-link-row" onClick={() => onNavigate("screener", key)}>
            <span>{label}</span>
            <span className="market-link-count">{scanCounts?.[key] ?? "—"} 支 →</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function FuturesCard({ futures, onNavigate }) {
  const q = futures?.quote;
  const pos = futures?.positions_latest;
  const up = q?.change > 0;
  const down = q?.change < 0;
  return (
    <div className="stock-card market-panel" onClick={() => onNavigate("futures")} style={{ cursor: "pointer" }}>
      <h3 className="paper-section-title">📈 台指期／法人期貨部位</h3>
      <DataStamp
        date={pos?.date}
        source="期交所"
        note={pos ? null : "法人期貨部位：期交所盤後公布（約 15:00）"}
      />
      {q?.price != null ? (
        <div className="market-link-row">
          <span>{q.symbol}</span>
          <span className={up ? "up" : down ? "down" : ""}>
            {q.price.toLocaleString()} {up ? "▲" : down ? "▼" : ""} {fmtSigned(q.change_pct, "%")}
          </span>
        </div>
      ) : (
        <p className="no-data">台指期報價暫無資料</p>
      )}
      {pos ? (
        <>
          <div className="market-link-row"><span>外資淨部位(口)</span><span className={pos.foreign > 0 ? "up" : pos.foreign < 0 ? "down" : ""}>{fmtSigned(pos.foreign)}</span></div>
          <div className="market-link-row"><span>投信淨部位(口)</span><span className={pos.trust > 0 ? "up" : pos.trust < 0 ? "down" : ""}>{fmtSigned(pos.trust)}</span></div>
          <div className="market-link-row"><span>自營商淨部位(口)</span><span className={pos.dealer > 0 ? "up" : pos.dealer < 0 ? "down" : ""}>{fmtSigned(pos.dealer)}</span></div>
        </>
      ) : (
        <p className="no-data">法人期貨部位尚無資料（盤後公布）</p>
      )}
    </div>
  );
}

function IndustryList({ title, industries, onSelectIndustry, onSelect, direction = "up" }) {
  const [expanded, setExpanded] = useState(null);
  const [moversMap, setMoversMap] = useState({});
  const [loadingKey, setLoadingKey] = useState(null);

  const toggle = (industry) => {
    if (expanded === industry) {
      setExpanded(null);
      return;
    }
    setExpanded(industry);
    if (!moversMap[industry]) {
      setLoadingKey(industry);
      getIndustryTopMovers(industry, 5, direction)
        .then((res) => setMoversMap((m) => ({ ...m, [industry]: res.data.stocks })))
        .catch(() => setMoversMap((m) => ({ ...m, [industry]: [] })))
        .finally(() => setLoadingKey(null));
    }
  };

  return (
    <div className="stock-card market-panel">
      <h3 className="paper-section-title">{title}</h3>
      {!industries?.length ? (
        <p className="no-data">暫無資料</p>
      ) : (
        industries.map((ind) => {
          const isOpen = expanded === ind.industry;
          const movers = moversMap[ind.industry];
          return (
            <div key={ind.industry} className="market-industry-group">
              <div
                className="market-link-row market-link-clickable"
                onClick={() => toggle(ind.industry)}
              >
                <span>{ind.industry}</span>
                <span className="market-link-value">
                  <span className={ind.avg_change_pct > 0 ? "up" : ind.avg_change_pct < 0 ? "down" : ""}>
                    {fmtSigned(ind.avg_change_pct, "%")}
                  </span>
                  <span className={`market-caret ${isOpen ? "open" : ""}`}>▾</span>
                </span>
              </div>
              {isOpen && (
                <div className="market-industry-movers">
                  {loadingKey === ind.industry ? (
                    <p className="no-data">載入中...</p>
                  ) : !movers?.length ? (
                    <p className="no-data">暫無個股資料</p>
                  ) : (
                    <>
                      {movers.map((s) => (
                        <div
                          key={s.ticker}
                          className="market-link-row market-link-clickable"
                          onClick={(e) => { e.stopPropagation(); onSelect(s.ticker); }}
                        >
                          <span>{s.ticker} {s.name}</span>
                          <span className={s.change_pct > 0 ? "up" : s.change_pct < 0 ? "down" : ""}>
                            {fmtSigned(s.change_pct, "%")}
                          </span>
                        </div>
                      ))}
                      <div
                        className="market-industry-more"
                        onClick={(e) => { e.stopPropagation(); onSelectIndustry(ind.industry); }}
                      >
                        看該產業全部個股 →
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}

function MoversList({ title, stocks, onSelect }) {
  return (
    <div className="stock-card market-panel">
      <h3 className="paper-section-title">{title}</h3>
      {!stocks?.length ? (
        <p className="no-data">暫無資料</p>
      ) : (
        stocks.map((s) => (
          <div
            key={s.ticker}
            className="market-link-row market-link-clickable"
            onClick={() => onSelect(s.ticker)}
          >
            <span>{s.ticker} {s.name}</span>
            <span className={s.change_pct > 0 ? "up" : s.change_pct < 0 ? "down" : ""}>
              {fmtSigned(s.change_pct, "%")}
            </span>
          </div>
        ))
      )}
    </div>
  );
}

// ETF 代號都是 00 開頭（例：台新永續高息中小(00936) 除息）
const isEtfEvent = (item) => /\((00\w+)\)/.test(item.title);

function CalendarDay({ day }) {
  const [showEtf, setShowEtf] = useState(false);
  const stocks = day.items.filter((it) => !isEtfEvent(it));
  const etfs = day.items.filter(isEtfEvent);
  return (
    <div className="calendar-day">
      <div className="calendar-day-header">
        {day.date.slice(5).replace("-", "/")}（週{day.weekday}{day.is_today ? "．今天" : ""}）
      </div>
      {stocks.map((item, i) => (
        <div key={i} className="calendar-item">
          <span className="calendar-tag">{item.category}</span>
          <span>{item.title}</span>
        </div>
      ))}
      {etfs.length > 0 && (
        <>
          <button type="button" className="calendar-etf-toggle" onClick={() => setShowEtf((v) => !v)}>
            ETF 除息 {etfs.length} 檔 {showEtf ? "▾" : "▸"}
          </button>
          {showEtf && etfs.map((item, i) => (
            <div key={`etf-${i}`} className="calendar-item calendar-item-etf">
              <span className="calendar-tag">ETF</span>
              <span>{item.title}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

// M5：預設只顯示今天＋明天（下一個有事件的日子），其餘可展開；ETF 事件每天收合，不淹沒個股事件
function WeeklyCalendar() {
  const [days, setDays] = useState(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    getWeeklyCalendar(8)
      .then((res) => setDays(res.data.days))
      .catch(() => setDays([]));
  }, []);

  const visible = days ? (showAll ? days : days.slice(0, 2)) : [];
  return (
    <div className="stock-card market-panel">
      <h3 className="paper-section-title">📅 本週行事曆</h3>
      {days == null ? (
        <p className="no-data">載入中...</p>
      ) : !days.length ? (
        <p className="no-data">近期無除權息事件</p>
      ) : (
        <>
          {visible.map((day) => <CalendarDay key={day.date} day={day} />)}
          {days.length > 2 && (
            <button type="button" className="calendar-etf-toggle calendar-more" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "收合，只看今明兩天 ▴" : `顯示之後 ${days.length - 2} 天 ▾`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function NewsList({ title, icon, fetcher, emptyText, summaryFetcher }) {
  const [items, setItems] = useState(null);
  const [summary, setSummary] = useState(null);

  useEffect(() => {
    fetcher()
      .then((res) => setItems(res.data.items))
      .catch(() => setItems([]));
  }, [fetcher]);

  useEffect(() => {
    if (!summaryFetcher) return;
    summaryFetcher()
      .then((res) => setSummary(res.data.summary ? { text: res.data.summary, at: res.data.generated_at } : null))
      .catch(() => setSummary(null));
  }, [summaryFetcher]);

  return (
    <div className="stock-card market-panel">
      <h3 className="paper-section-title">{icon} {title}</h3>
      {summaryFetcher && summary && (
        <div className="news-ai-summary">
          {/* S5：標示產生時間，讓人知道摘要是盤中還是盤後產的 */}
          <div className="news-ai-summary-label">
            🤖 AI 摘要{summary.at && <span className="news-ai-summary-time">・產生於 {summary.at.slice(5).replace("-", "/")}</span>}
          </div>
          {summary.text.split("\n").filter(Boolean).map((line, i) => (
            <div key={i} className="news-ai-summary-line">{line}</div>
          ))}
        </div>
      )}
      {items == null ? (
        <p className="no-data">載入中...</p>
      ) : !items.length ? (
        <p className="no-data">{emptyText}</p>
      ) : (
        items.map((it, i) => (
          <a
            key={i}
            href={it.link}
            target="_blank"
            rel="noopener noreferrer"
            className="market-link-row market-link-clickable news-row"
          >
            <span className="news-title">
              <span className="calendar-tag">{it.category}</span>
              {it.title}
            </span>
            <span className="news-time">
              {it.published_at.slice(0, 10) === new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" })
                ? it.published_at.slice(11, 16)
                : `${it.published_at.slice(5, 10).replace("-", "/")} ${it.published_at.slice(11, 16)}`}
            </span>
          </a>
        ))
      )}
    </div>
  );
}

export default function MarketOverview({ onSelect, onSelectIndustry, onNavigate }) {
  const [data, setData]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(null);
  const [showInstHistory, setShowInstHistory] = useState(false);

  const load = () => {
    setLoading(true);
    setError(null);
    getMarketOverview()
      .then((res) => setData(res.data))
      .catch((e) => setError(e?.response?.data?.detail || e.message || "載入失敗"))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  // 盤中每分鐘自動更新漲跌家數（只換 breadth，不重抓整包）；交易時段在 callback 裡每次判斷
  useEffect(() => {
    const timer = setInterval(() => {
      if (!isTradingHours()) return;
      getMarketBreadth()
        .then((res) => setData((d) => (d ? { ...d, breadth: res.data } : d)))
        .catch(() => {});
    }, 60_000);
    return () => clearInterval(timer);
  }, []);

  // 加權指數 WebSocket 即時推播（富邦 indices，約 5 秒一筆）；只帶點位，漲跌用 REST 回來的昨收算
  const [liveTaiex, setLiveTaiex] = useState(null);
  const [wsKey, setWsKey] = useState(0);
  useEffect(() => {
    const ws = new WebSocket(`${WS_BASE}/ws/index?symbol=IX0001`);
    ws.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.channel !== "indices" || d.index == null) return;
        const time = d.time
          ? new Date(d.time / 1000).toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" })
          : null;
        setLiveTaiex({ price: d.index, time });
      } catch (_) {}
    };
    ws.onclose = () => setTimeout(() => setWsKey((k) => k + 1), 3000);   // 斷線 3 秒後重連
    return () => { ws.onclose = null; ws.close(); };
  }, [wsKey]);

  const taiex = (() => {
    const base = data?.taiex;
    if (!liveTaiex || !base?.prev_close) return base;
    const change = Math.round((liveTaiex.price - base.prev_close) * 100) / 100;
    return {
      ...base,
      price: liveTaiex.price,
      change,
      change_pct: Math.round(change / base.prev_close * 10000) / 100,
      live_time: liveTaiex.time,
    };
  })();

  return (
    <div className="page ds-page market-overview-page">
      <div className="ranking-header">
        <h2>大盤狀態</h2>
        <button className="refresh-btn" onClick={load} disabled={loading}>
          {loading ? "更新中..." : "↻ 重新整理"}
        </button>
      </div>

      {error && <p className="error">❌ {error}</p>}
      {loading && !data && <p className="loading-hint">載入中...</p>}

      {data && (
        <>
          <TaiexCard taiex={taiex} />
          <BreadthAndInstitutional breadth={data.breadth} institutional={data.institutional} />
          <div className="inst-history-toggle-row">
            <button className="inst-history-toggle" onClick={() => setShowInstHistory(true)}>
              📊 法人買賣超歷史
            </button>
          </div>
          {showInstHistory && <InstitutionalHistory onClose={() => setShowInstHistory(false)} />}

          <div className="market-overview-cols">
            <ScanCountsCard scanCounts={data.scan_counts} onNavigate={onNavigate} />
            <FuturesCard futures={data.futures} onNavigate={onNavigate} />
          </div>

          <div className="market-overview-cols">
            <IndustryList title="🔥 今日強勢產業 Top5" industries={data.industry_top5} onSelectIndustry={onSelectIndustry} onSelect={onSelect} direction="up" />
            <IndustryList title="❄️ 今日弱勢產業 Top5" industries={data.industry_bottom5} onSelectIndustry={onSelectIndustry} onSelect={onSelect} direction="down" />
          </div>

          <div className="market-overview-cols">
            <MoversList title="📈 漲幅王 Top5" stocks={data.movers_up_top5} onSelect={onSelect} />
            <MoversList title="📉 跌幅王 Top5" stocks={data.movers_down_top5} onSelect={onSelect} />
          </div>

          <WeeklyCalendar />

          {/* M5：原本「盤前快訊」「今日焦點」是同一批新聞重複列兩次，合併成一區；
              用最新新聞清單（盤前還沒有今天新聞時也不會空白），非今天的新聞會標日期 */}
          <NewsList title="新聞焦點" icon="📰" fetcher={getPremarketNews} emptyText="暫無最新新聞" summaryFetcher={getTodayFocusSummary} />
        </>
      )}
    </div>
  );
}
