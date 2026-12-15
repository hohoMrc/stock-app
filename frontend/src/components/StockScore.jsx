// D3：個股綜合評分卡、技術指標格、評分說明。
// 評分是後端規則式計算（backend/app/services/stock_score.py），不是 AI；這裡只負責顯示。
// 說明裡的分段門檻要跟後端一致，後端改門檻時這裡一起改。
import { useEffect, useState } from "react";
import { getStockScore } from "../api";
import { dirClass } from "../priceDir";

// 切換股票時立刻清掉上一檔的評分（H3：舊資料不能看起來像新這一檔的）
export function useStockScore(ticker) {
  const [state, setState] = useState({ loading: true, data: null, error: false });
  useEffect(() => {
    let alive = true;
    setState({ loading: true, data: null, error: false });
    getStockScore(ticker)
      .then((res) => { if (alive) setState({ loading: false, data: res.data, error: false }); })
      .catch(() => { if (alive) setState({ loading: false, data: null, error: true }); });
    return () => { alive = false; };
  }, [ticker]);
  return state;
}

function ScoreRing({ value }) {
  const r = 34, stroke = 9, size = (r + stroke) * 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, value)) / 100;
  return (
    <svg className="score-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`綜合評分 ${value} 分`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface2)" strokeWidth={stroke} />
      <circle
        cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--gold)" strokeWidth={stroke}
        strokeLinecap="round" strokeDasharray={`${c * pct} ${c}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" className="score-ring-value num">{value}</text>
    </svg>
  );
}

export function ScoreCard({ state }) {
  const { loading, data, error } = state;
  const score = data?.score;
  return (
    <section className="ds-card score-card" aria-label="綜合評分">
      <div className="score-card-head">
        <h3 className="ds-title">綜合評分</h3>
        {score && <span className="ds-pill">評分基準：{score.basisDate} 收盤</span>}
      </div>

      {loading && <p className="score-card-hint">計算中…</p>}
      {!loading && (error || !score) && <p className="score-card-hint">評分暫時無法計算</p>}

      {score && (
        <>
          <div className="score-card-top">
            <ScoreRing value={score.total} />
            <div>
              <div className="score-label">{score.label}</div>
              <div className="score-card-sub">規則式計算，非 AI、非投資建議</div>
            </div>
          </div>
          <div className="score-parts">
            {score.parts.map((p) => (
              <div key={p.key} className="score-part">
                <div className="score-part-head">
                  <span>{p.label}<span className="score-part-weight">（{Math.round(p.weight * 100)}%）</span></span>
                  <b className="num">{p.score}</b>
                </div>
                <div className="ds-progress"><span style={{ width: `${p.score}%` }} /></div>
                {p.key === "risk" && <div className="score-part-note">分數越高越平穩</div>}
                <ul className="score-reasons">
                  {p.reasons.map((r, i) => <li key={i}>{r}</li>)}
                </ul>
              </div>
            ))}
          </div>
          {score.notes?.length > 0 && (
            <ul className="score-notes">{score.notes.map((n, i) => <li key={i}>⚠ {n}</li>)}</ul>
          )}
        </>
      )}
    </section>
  );
}

const fmt = (v, d = 2, suffix = "") => (v == null ? "—" : `${v.toFixed(d)}${suffix}`);
const fmtSignedPct = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);

// 技術指標格：手機 2 欄、平板 3 欄、桌機 5 欄（CSS）
export function IndicatorGrid({ state }) {
  const ind = state.data?.indicators;
  const basis = state.data?.score?.basisDate;
  const items = ind ? [
    ["MA5", fmt(ind.ma5)],
    ["MA20", fmt(ind.ma20)],
    ["MA60", fmt(ind.ma60)],
    ["RSI(14)", fmt(ind.rsi14, 1)],
    ["MACD 柱", fmt(ind.macdHist), dirClass(ind.macdHist)],
    ["DIF／DEA", ind.macdDif == null ? "—" : `${ind.macdDif.toFixed(2)}／${ind.macdDea.toFixed(2)}`],
    ["量比（20 日）", fmt(ind.volRatio)],
    ["近 20 日漲跌", fmtSignedPct(ind.ret20Pct), dirClass(ind.ret20Pct)],
    ["近 60 日漲跌", fmtSignedPct(ind.ret60Pct), dirClass(ind.ret60Pct)],
    ["與 MA20 乖離", fmtSignedPct(ind.distMa20Pct), dirClass(ind.distMa20Pct)],
    ["60 日位階", fmt(ind.pos60Pct, 1, "%")],
    ["年化波動率", fmt(ind.volatility20Pct, 1, "%")],
  ] : [];
  return (
    <section className="ds-card sd-section">
      <div className="sd-section-head">
        <h3 className="ds-title">技術指標</h3>
        {basis && <span className="ds-pill">還原權息價・{basis} 收盤</span>}
      </div>
      {state.loading && <p className="score-card-hint">計算中…</p>}
      {!state.loading && !ind && <p className="score-card-hint">指標暫時無法計算</p>}
      {ind && (
        <div className="indicator-grid">
          {items.map(([label, value, cls]) => (
            <div key={label} className="ds-stat">
              <span className="ds-stat-label">{label}</span>
              <span className={`ds-stat-value num ${cls || ""}`}>{value}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// 「評分怎麼算？資料從哪來？」：門檻跟 stock_score.py 一致
export function ScoreMethod() {
  return (
    <details className="ds-card score-method">
      <summary>評分怎麼算？資料從哪來？</summary>
      <div className="score-method-body">
        <p><b>綜合分</b> = 趨勢 × 35% + 動能 × 25% + 量能 × 20% + 風險 × 20%，四捨五入。
          ≥70 偏多、≥58 中性偏多、≥45 中性、≥32 中性偏弱、其餘偏弱。純規則計算，同一天同一檔結果固定，不使用 AI。</p>
        <p><b>趨勢</b>：站上 MA20、MA60 各 25 分（跌破時依乖離線性扣，MA20 乖離 −10%、MA60 乖離 −15% 扣到 0）；
          MA5 &gt; MA20 得 20；MA20 &gt; MA60 得 20；MA5 較 5 日前上揚得 10。</p>
        <p><b>動能</b>：RSI(14)（Wilder）50–65 得 40、65–75 或 40–50 得 28、30–40 得 15、&gt;75 得 15、&lt;30 得 10；
          MACD 柱為正 25／為負 5；柱較前一日擴大 20／收斂 5；DIF 在零軸上 15／下 0。</p>
        <p><b>量能</b>：量比 = 基準日量 ÷ 前 20 日均量。&lt;0.5 得 30、0.5–0.8 得 40、0.8–1.2 得 55、1.2–2 得 70、2–3 得 55、≥3 得 40；
          基準日上漲 +15、下跌 −20，限制在 5–100。</p>
        <p><b>風險</b>（由 100 扣分，越高越平穩）：年化波動率 20/30/40/50/70% 以上分別扣 5/10/18/28/40；
          與 MA20 乖離 3/5/8/12% 以上扣 5/10/18/25；RSI &gt;75 扣 15、&gt;80 扣 20、&lt;25 扣 10、&lt;20 扣 15；
          位於 60 日區間 ≥90% 扣 10；單日漲跌超過 7% 扣 10。</p>
        <p><b>警示</b>：RSI &gt; 75、跌破 MA60、爆量下跌（量比 &gt; 2.5 且下跌）、與 MA20 乖離超過 10%、年化波動率 &gt; 50%。</p>
        <p><b>資料</b>：日 K 來自富邦 Fugle，<b>評分與指標用還原權息價</b>（避免除權息造成假跌破），
          畫面上的報價與 K 線維持原始價，所以 K 線圖上的均線數字可能和這裡略有差異。
          評分一律以最近一個已收盤交易日（14:30 後才納入當日）計算，盤中不隨即時價跳動。
          上市未滿 60 個交易日的股票，不足以計算的指標顯示「—」並以中性計分。</p>
      </div>
    </details>
  );
}
