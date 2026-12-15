import { useEffect, useState } from "react";
import { getWeeklyCalendar } from "../../api";
import { md } from "./marketStatus";

// M5 行事曆：目前資料只有除權息＋財報申報截止（B3；法說會沒有可用官方來源），標題照實寫（A5）。
// 預設今日＋下一個有事件的日子；ETF 除權息每天收合成一列。
const isEtf = (it) => it.category === "除權息" && /^00/.test(it.ticker || (it.title.match(/\((\w+)\)/) || [])[1] || "");

function Item({ it, onSelect }) {
  const ticker = it.ticker || (it.title.match(/\((\w+)\)/) || [])[1];
  const action = it.category === "除權息" ? it.title.replace(/^.*\)\s*/, "") : null;   // 「除息」「除權息」
  return (
    <div className="mo-cal-item">
      <span className={`mo-pill mo-cal-pill cat-${it.category === "財報" ? "report" : "div"}`}>{it.category === "財報" ? "財報截止" : "除權息"}</span>
      {it.category === "除權息" && ticker ? (
        <button type="button" className="mo-cal-stock" onClick={() => onSelect(ticker)}>
          <b className="num">{ticker}</b> {it.name || it.title.replace(/\(.*$/, "")}
          {action && <span className="mo-dim"> {action}</span>}
        </button>
      ) : <span>{it.title}</span>}
    </div>
  );
}

function Day({ day, onSelect }) {
  const [open, setOpen] = useState(false);
  const etfs = day.items.filter(isEtf);
  const others = day.items.filter((it) => !isEtf(it));
  return (
    <div className="mo-cal-day">
      <div className="mo-cal-date num">{md(day.date)}（{day.weekday}）{day.is_today && <span className="mo-pill mo-pill-intraday">今天</span>}</div>
      {others.map((it, i) => <Item key={i} it={it} onSelect={onSelect} />)}
      {etfs.length > 0 && (
        <>
          <button type="button" className="mo-link mo-cal-etf" onClick={() => setOpen((v) => !v)}>
            {open ? "收合 ETF ▴" : `其餘 ${etfs.length} 檔 ETF 除權息，點開看 ▾`}
          </button>
          {open && etfs.map((it, i) => <Item key={`e${i}`} it={it} onSelect={onSelect} />)}
        </>
      )}
    </div>
  );
}

export default function CalendarCard({ onSelect }) {
  const [days, setDays] = useState(null);
  const [error, setError] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const load = () => {
    setError(false);
    getWeeklyCalendar(8).then((res) => setDays(res.data.days || [])).catch(() => setError(true));
  };
  useEffect(load, []);

  const visible = days ? (showAll ? days : days.slice(0, 2)) : [];
  const range = days?.length ? `${days[0].date.slice(0, 4)}/${md(days[0].date)}～${md(days[days.length - 1].date)}` : "";
  return (
    <section className="mo-card">
      <header className="mo-card-head">
        <h3 className="mo-card-title">除權息・財報截止行事曆</h3>
        <span className="mo-stamp">{range ? `${range} · ` : ""}來源 富邦／證交所</span>
      </header>
      {error ? (
        <p className="mo-empty">行事曆暫時無法載入。<button type="button" className="mo-retry" onClick={load}>重試</button></p>
      ) : days == null ? (
        <div className="mo-skeleton mo-chart-skel short" />
      ) : !days.length ? (
        <p className="mo-empty">近 8 天沒有除權息或財報截止事件</p>
      ) : (
        <>
          {visible.map((d) => <Day key={d.date} day={d} onSelect={onSelect} />)}
          {days.length > 2 && (
            <button type="button" className="mo-link" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "只看最近兩天 ▴" : `顯示之後 ${days.length - 2} 天 ▾`}
            </button>
          )}
          <p className="mo-footnote">法說會目前沒有可用的官方資料來源，暫不列入。</p>
        </>
      )}
    </section>
  );
}
