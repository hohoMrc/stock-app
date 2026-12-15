import { useEffect, useState } from "react";
import { getMarketHighlights } from "../../api";
import { dirClass, fmtSigned } from "../../priceDir";

// M4 側欄卡 2：今日掃描亮點。只放策略成績單判定「有效」「普通」的策略（後端 /market/highlights 已過濾），
// 空狀態是正常狀態（A 決定 2），不拿無效策略補位。徽章沿用選股頁定義。
const VERDICT_CLASS = { "有效": "good", "普通": "fair" };

export default function HighlightsCard({ onSelect, onOpenScorecard }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const load = () => {
    setError(false);
    getMarketHighlights().then((res) => setData(res.data)).catch(() => setError(true));
  };
  useEffect(load, []);

  const items = data?.items || [];
  const strategies = data?.strategies || [];
  const scanDate = items[0]?.scan_date || strategies.map((s) => s.scan_date).filter(Boolean).sort().pop();

  return (
    <section className="mo-card">
      <header className="mo-card-head">
        <h3 className="mo-card-title">今日掃描亮點</h3>
        {scanDate && <span className="mo-stamp">掃描基準：{scanDate} 收盤</span>}
      </header>
      {error ? (
        <p className="mo-empty">亮點暫時無法載入。<button type="button" className="mo-retry" onClick={load}>重試</button></p>
      ) : data == null ? (
        <div className="mo-skeleton mo-chart-skel short" />
      ) : (
        <>
          {!items.length ? (
            <p className="mo-empty">今日無符合有效策略的訊號</p>
          ) : items.map((it) => (
            <button type="button" key={`${it.scan_type}-${it.ticker}`} className="mo-hl-row" onClick={() => onSelect(it.ticker)}>
              <span className="mo-hl-name"><b className="num">{it.ticker}</b> {it.name}</span>
              <span className={`num ${dirClass(it.change_pct)}`}>{fmtSigned(it.change_pct, { digits: 2, suffix: "%" })}</span>
              <span className="mo-hl-reason">
                {it.reason}
                <span className={`exchange-badge verdict-badge ${VERDICT_CLASS[it.verdict] || "pending"}`}>{it.verdict}</span>
              </span>
            </button>
          ))}
          <p className="mo-footnote">
            {strategies.length
              ? `納入策略：${strategies.map((s) => `${s.label}（${s.verdict}）`).join("、")}；其餘策略在成績單判定無效或樣本不足，不列入。`
              : "目前沒有判定有效或普通的策略。"}
            {onOpenScorecard && <button type="button" className="mo-link" onClick={onOpenScorecard}> 看策略成績單 →</button>}
          </p>
        </>
      )}
    </section>
  );
}
