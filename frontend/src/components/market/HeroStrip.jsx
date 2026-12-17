import { dirClass, fmtSigned } from "../../priceDir";
import { STATUS_LABEL, md, fmtNum, twToday } from "./marketStatus";
import { Card, ChangeText, Pill } from "../ui";

// M1 頂部狀態列：加權指數｜市場寬度｜台指期迷你格。數字一律等寬（.num），盤中跳動不位移。
function IndexBlock({ taiex, status, liveTime, updatedAt }) {
  if (!taiex || taiex.price == null) {
    // X0：盤前／資料源中斷拿不到點位時，有昨收就以昨收為基準顯示，不留空白
    return (
      <div className="mo-hero-block mo-hero-index-block">
        <div className="mo-hero-phase"><Pill tone="accent">{status === "closed" ? "休市" : STATUS_LABEL[status]}{status === "pre" ? "・未開盤" : ""}</Pill></div>
        <div className="mo-hero-label">加權指數</div>
        <div className="mo-hero-index num mo-dim">{taiex?.prev_close != null ? fmtNum(taiex.prev_close) : "—"}</div>
        <div className="mo-dim mo-hero-sub">
          {taiex?.prev_close != null ? "昨收基準・即時指數暫無資料" : "指數資料暫時無法取得"}{updatedAt ? `・更新 ${updatedAt}` : ""}
        </div>
      </div>
    );
  }
  const dir = dirClass(taiex.change);
  const isToday = taiex.data_date === twToday();
  // 盤前／休市：報價是前一個交易日的收盤，標日期，不顯示即時跳動
  const caption =
    status === "closed" ? `今日休市・最近交易日 ${md(taiex.last_trading_day || taiex.data_date)}`
    : status === "pre" ? `盤前・未開盤・以 ${md(taiex.data_date)} 收盤為基準${updatedAt ? `・更新 ${updatedAt}` : ""}`
    : status === "intraday" ? `${md(taiex.data_date)} 盤中・更新 ${liveTime || taiex.time || "—"}`
    : `${md(taiex.data_date)} 收盤`;   // V3：指數格本身帶資料日期
  const official = taiex.trade_value_official_yi;
  const tv = official ?? taiex.trade_value_yi;
  return (
    <div className="mo-hero-block mo-hero-index-block">
      {/* 層級改版：時段 pill 琥珀底深字、置於指數上方 */}
      <div className="mo-hero-phase"><Pill tone="accent">{status === "closed" ? "今日休市" : STATUS_LABEL[status]}</Pill></div>
      <div className="mo-hero-label">加權指數</div>
      <div className={`mo-hero-index num ${dir}`}>{fmtNum(taiex.price)}</div>
      <ChangeText as="div" className="mo-hero-change" change={taiex.change} pct={taiex.change_pct} />
      <div className="mo-hero-ohlc num">
        <span>昨收 <b>{fmtNum(taiex.prev_close)}</b></span>
        <span>開 <b>{fmtNum(taiex.open)}</b></span>
        <span>高 <b>{fmtNum(taiex.high)}</b></span>
        <span>低 <b>{fmtNum(taiex.low)}</b></span>
      </div>
      <div className="mo-hero-meta">
        <span>成交金額 <b className="num">{tv != null ? `${fmtNum(tv, 0)} 億` : "—"}</b>
          {/* V3：來源照實標。盤後證交所 FMTQIK 還沒公布前，顯示的是 Fugle 全日累計（比官方少約 3%） */}
          {tv != null && <span className="mo-dim">（{official != null ? "證交所"
            : status === "intraday" ? "盤中累計・Fugle"
            : isToday ? "Fugle 全日累計，證交所數字待公布" : "Fugle"}）</span>}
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

function FuturesBlock({ quote, taiex, onNavigate, baseTime }) {
  const q = quote;
  const night = q?.session === "night";
  const spread = q?.price != null && taiex?.price != null ? Math.round((q.price - taiex.price) * 100) / 100 : null;
  return (
    <button type="button" className="mo-hero-block mo-hero-futures" onClick={() => onNavigate("futures")}>
      <div className="mo-fut-main">
      <div className="mo-hero-label">
        台指期{q?.symbol ? ` ${q.symbol}` : ""}
        {night && <Pill>夜盤</Pill>}
        <span className="mo-hero-go">→</span>
      </div>
      {q?.price != null ? (
        <>
          <div className={`mo-hero-fut num ${dirClass(q.change)}`}>{q.price.toLocaleString()}</div>
          <ChangeText as="div" className="mo-hero-change" change={q.change} pct={q.change_pct} />
          </>
      ) : <div className="mo-hero-fut num mo-dim">—</div>}
      </div>
      {q?.price != null && (
        <>
          {spread != null && (
            <div className="mo-hero-meta">
              {/* A8：夜盤時價差是「夜盤價 − 日盤加權收盤」，不是即時價差 */}
              <span>{night ? "價差（夜盤 vs 日盤收盤）" : "期現貨價差"}
                <b className={`num ${dirClass(spread)}`}> {fmtSigned(spread, { digits: 2 })}</b>
                <span className="mo-dim"> {spread > 0 ? "正價差" : spread < 0 ? "逆價差" : ""}</span>
              </span>
            </div>
          )}
          <div className="mo-hero-meta mo-fut-time mo-dim">{night ? "夜盤" : "日盤"}{baseTime ? `・基準 ${String(baseTime).slice(0, 5)}` : ""}</div>
        </>
      )}
    </button>
  );
}

export default function HeroStrip({ taiex, breadth, futuresQuote, status, liveTime, onNavigate, updatedAt }) {
  const upd = status === "intraday" ? (liveTime || taiex?.time || updatedAt) : updatedAt;
  return (
    <Card className="mo-hero">
      {upd && <span className="mo-hero-updated num">更新 {String(upd).slice(0, 5)}</span>}
      <IndexBlock taiex={taiex} status={status} liveTime={liveTime} updatedAt={updatedAt} />
      <BreadthBlock breadth={breadth} />
      <FuturesBlock quote={futuresQuote} taiex={taiex} onNavigate={onNavigate} baseTime={updatedAt} />
    </Card>
  );
}
