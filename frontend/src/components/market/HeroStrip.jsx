import { dirClass, fmtSigned } from "../../priceDir";
import { STATUS_LABEL, md, fmtNum, twToday } from "./marketStatus";

// M1 頂部狀態列：加權指數｜市場寬度｜台指期迷你格。數字一律等寬（.num），盤中跳動不位移。
function IndexBlock({ taiex, status, liveTime }) {
  if (!taiex || taiex.price == null) {
    return (
      <div className="mo-hero-block">
        <div className="mo-hero-label">加權指數</div>
        <div className="mo-hero-index num mo-skeleton">—</div>
      </div>
    );
  }
  const dir = dirClass(taiex.change);
  const isToday = taiex.data_date === twToday();
  // 盤前／休市：報價是前一個交易日的收盤，標日期，不顯示即時跳動
  const caption =
    status === "closed" ? `今日休市・最近交易日 ${md(taiex.last_trading_day || taiex.data_date)}`
    : status === "pre" ? `盤前・${md(taiex.data_date)} 收盤`
    : status === "intraday" ? `更新 ${liveTime || taiex.time || "—"}`
    : isToday ? `收盤 ${taiex.time?.slice(0, 5) || "13:30"}` : `${md(taiex.data_date)} 收盤`;
  const official = taiex.trade_value_official_yi;
  const tv = official ?? taiex.trade_value_yi;
  return (
    <div className="mo-hero-block mo-hero-index-block">
      <div className="mo-hero-label">
        加權指數
        <span className={`mo-pill mo-pill-${status}`}>{status === "closed" ? "今日休市" : STATUS_LABEL[status]}</span>
      </div>
      <div className={`mo-hero-index num ${dir}`}>{fmtNum(taiex.price)}</div>
      <div className={`mo-hero-change num ${dir}`}>
        {taiex.change > 0 ? "▲" : taiex.change < 0 ? "▼" : ""} {fmtNum(Math.abs(taiex.change ?? 0))}（{fmtSigned(taiex.change_pct, { suffix: "%" })}）
      </div>
      <div className="mo-hero-ohlc num">
        <span>開 <b>{fmtNum(taiex.open)}</b></span>
        <span>高 <b>{fmtNum(taiex.high)}</b></span>
        <span>低 <b>{fmtNum(taiex.low)}</b></span>
        <span>昨收 <b>{fmtNum(taiex.prev_close)}</b></span>
      </div>
      <div className="mo-hero-meta">
        <span>成交金額 <b className="num">{tv != null ? `${fmtNum(tv, 0)} 億` : "—"}</b>
          {tv != null && <span className="mo-dim">（{official != null ? "證交所" : "盤中累計"}）</span>}
        </span>
        <span className="mo-dim">{caption}</span>
      </div>
    </div>
  );
}

function BreadthBlock({ breadth }) {
  const b = breadth || {};
  const total = (b.up || 0) + (b.flat || 0) + (b.down || 0);
  const pct = (v) => (total ? `${(v / total) * 100}%` : "0%");
  const n = (v) => (v == null ? "—" : v.toLocaleString());
  return (
    <div className="mo-hero-block">
      <div className="mo-hero-label">市場寬度</div>
      <div className="mo-breadth-bar" aria-label="漲跌家數比例">
        {total > 0 ? (
          <>
            <span className="mo-seg up-bg" style={{ width: pct(b.up) }} />
            <span className="mo-seg flat-bg" style={{ width: pct(b.flat) }} />
            <span className="mo-seg down-bg" style={{ width: pct(b.down) }} />
          </>
        ) : <span className="mo-seg mo-skeleton" style={{ width: "100%" }} />}
      </div>
      <div className="mo-breadth-counts num">
        <span className="up">漲 {n(b.up)}</span>
        <span className="mo-dim">平 {n(b.flat)}</span>
        <span className="down">跌 {n(b.down)}</span>
      </div>
      <div className="mo-breadth-limits num">
        <span>漲停 <b className="up">{n(b.limit_up)}</b></span>
        <span>跌停 <b className="down">{n(b.limit_down)}</b></span>
      </div>
    </div>
  );
}

function FuturesBlock({ quote, taiex, onNavigate }) {
  const q = quote;
  const night = q?.session === "night";
  const spread = q?.price != null && taiex?.price != null ? Math.round((q.price - taiex.price) * 100) / 100 : null;
  return (
    <button type="button" className="mo-hero-block mo-hero-futures" onClick={() => onNavigate("futures")}>
      <div className="mo-hero-label">
        台指期{q?.symbol ? ` ${q.symbol}` : ""}
        {night && <span className="mo-pill mo-pill-night">夜盤</span>}
        <span className="mo-hero-go">→</span>
      </div>
      {q?.price != null ? (
        <>
          <div className={`mo-hero-fut num ${dirClass(q.change)}`}>{q.price.toLocaleString()}</div>
          <div className={`mo-hero-change num ${dirClass(q.change)}`}>
            {q.change > 0 ? "▲" : q.change < 0 ? "▼" : ""} {Math.abs(q.change ?? 0)}（{fmtSigned(q.change_pct, { suffix: "%" })}）
          </div>
          {spread != null && (
            <div className="mo-hero-meta">
              {/* A8：夜盤時價差是「夜盤價 − 日盤加權收盤」，不是即時價差 */}
              <span>{night ? "價差（夜盤 vs 日盤收盤）" : "期現貨價差"}
                <b className={`num ${dirClass(spread)}`}> {fmtSigned(spread, { digits: 2 })}</b>
                <span className="mo-dim"> {spread > 0 ? "正價差" : spread < 0 ? "逆價差" : ""}</span>
              </span>
            </div>
          )}
        </>
      ) : <div className="mo-hero-fut num mo-dim">—</div>}
    </button>
  );
}

export default function HeroStrip({ taiex, breadth, futuresQuote, status, liveTime, onNavigate }) {
  return (
    <section className="mo-card mo-hero">
      <IndexBlock taiex={taiex} status={status} liveTime={liveTime} />
      <BreadthBlock breadth={breadth} />
      <FuturesBlock quote={futuresQuote} taiex={taiex} onNavigate={onNavigate} />
    </section>
  );
}
