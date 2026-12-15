import { dirClass, fmtSigned } from "../../priceDir";

// M4 側欄卡 1：強弱勢產業。橫條選擇：以中線為 0，漲往右（紅）、跌往左（綠），長度依漲跌幅比例
// （強弱勢兩組共用同一個比例尺，才比得出大小）。點產業跳該產業成分股列表（既有功能）。
function Row({ ind, max, onSelectIndustry }) {
  const v = ind.avg_change_pct ?? 0;
  const w = `${(Math.abs(v) / max) * 50}%`;
  return (
    <button type="button" className="mo-ind-row" onClick={() => onSelectIndustry(ind.industry)}>
      <span className="mo-ind-name">{ind.industry}</span>
      <span className="mo-ind-bar">
        <span className="mo-ind-axis" />
        <span className={`mo-ind-fill ${v >= 0 ? "up-bg" : "down-bg"}`}
          style={v >= 0 ? { left: "50%", width: w } : { right: "50%", width: w }} />
      </span>
      <span className={`mo-ind-pct num ${dirClass(v)}`}>{fmtSigned(v, { digits: 2, suffix: "%" })}</span>
    </button>
  );
}

export default function IndustryCard({ top, bottom, onSelectIndustry, stamp, loadState, onRetry }) {
  const all = [...(top || []), ...(bottom || [])];
  const max = Math.max(...all.map((i) => Math.abs(i.avg_change_pct ?? 0)), 0.01);
  return (
    <section className="mo-card">
      <header className="mo-card-head">
        <h3 className="mo-card-title">產業強弱</h3>
        <span className="mo-stamp">{stamp}</span>
      </header>
      {loadState === "loading" ? <div className="mo-skeleton mo-chart-skel short" />
        : loadState === "error" ? <p className="mo-empty">暫時無法載入。<button type="button" className="mo-retry" onClick={onRetry}>重試</button></p>
        : !all.length ? <p className="mo-empty">暫無產業資料</p> : (
        <>
          <div className="mo-sub-title">強勢前 5</div>
          {(top || []).map((ind) => <Row key={ind.industry} ind={ind} max={max} onSelectIndustry={onSelectIndustry} />)}
          <div className="mo-sub-title">弱勢前 5</div>
          {(bottom || []).map((ind) => <Row key={ind.industry} ind={ind} max={max} onSelectIndustry={onSelectIndustry} />)}
          <p className="mo-footnote">產業內個股平均漲跌幅；點產業看成分股。</p>
        </>
      )}
    </section>
  );
}
