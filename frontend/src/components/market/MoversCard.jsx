import { useState } from "react";
import { dirClass, fmtSigned } from "../../priceDir";

// A7：漲幅王／跌幅王保留在側欄，合併成一卡兩個分頁籤；點個股跳個股頁。
export default function MoversCard({ up, down, onSelect, stamp, loadState, onRetry }) {
  const [tab, setTab] = useState("up");
  const list = (tab === "up" ? up : down) || [];
  return (
    <section className="mo-card">
      <header className="mo-card-head">
        <div className="mo-tabs" role="tablist">
          <button type="button" role="tab" className={tab === "up" ? "active" : ""} onClick={() => setTab("up")}>漲幅王 Top5</button>
          <button type="button" role="tab" className={tab === "down" ? "active" : ""} onClick={() => setTab("down")}>跌幅王 Top5</button>
        </div>
        <span className="mo-stamp">{stamp}</span>
      </header>
      {loadState === "loading" ? <div className="mo-skeleton mo-chart-skel short" />
        : loadState === "error" ? <p className="mo-empty">暫時無法載入。<button type="button" className="mo-retry" onClick={onRetry}>重試</button></p>
        : !list.length ? <p className="mo-empty">暫無資料</p> : list.map((s) => (
        <button type="button" key={s.ticker} className="mo-hl-row mo-mover-row" onClick={() => onSelect(s.ticker)}>
          <span className="mo-hl-name"><b className="num">{s.ticker}</b> {s.name}</span>
          <span className="num">{s.close ?? ""}</span>
          <span className={`num ${dirClass(s.change_pct)}`}>{fmtSigned(s.change_pct, { digits: 2, suffix: "%" })}</span>
        </button>
      ))}
    </section>
  );
}
