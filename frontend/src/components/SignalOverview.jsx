import { useState, useEffect } from "react";
import { getSignalOverview, getClaudePerformance, getPaperPerformance, getFuturesPaperPerformance, getPatternBacktests } from "../api";
import { Card, StatGrid, StatCell, StrategyBadge } from "./ui";

const pctClass = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
const renderPct = (v) => (v != null ? `${v > 0 ? "+" : ""}${v}%` : "—");

const VERDICTS = ["有效", "普通", "無效", "樣本不足"];

// 選股三型態歷史回測：三種出場 × 大盤濾網分組
const PBT_GROUPS = [
  { key: "all", label: "全部訊號" },
  { key: "filter_pass", label: "濾網放行（指數 ≥ MA60）" },
  { key: "filter_hit", label: "濾網觸發（指數 < MA60）" },
];
const PBT_EXITS = [
  { key: "hold5", label: "持有 5 日" }, { key: "hold10", label: "持有 10 日" },
  { key: "hold20", label: "持有 20 日" }, { key: "rule", label: "停損停利規則" },
];
const fmtDate = (d) => (d ? d.replaceAll("-", "/") : "—");

function PatternBacktestCard({ p, focused }) {
  const g = p.groups;
  return (
    <Card id={`signal-row-${p.pattern}`} className={`so-card ${focused ? "signal-row-focus" : ""} verdict-${p.verdict || "樣本不足"}`}
      title={`${p.short} ${p.label}`} actions={<StrategyBadge verdict={p.verdict} />}
      stamp={g ? `${p.source === "raw" ? "初步（原始價）・" : ""}樣本期間 ${fmtDate(p.period?.[0])}～${fmtDate(p.period?.[1])}・股票池 ${p.universe} 檔${p.inst_period_start ? `・法人資料自 ${fmtDate(p.inst_period_start)}` : ""}` : null}
      state={g ? "ok" : "empty"} emptyText="回測尚未產生（回補歷史資料中）">
      {g && (
        <>
          <div className="so-headline">
            <span className="ui-stat-label">20 日超額報酬（vs 同期加權指數，已扣成本）</span>
            <b className={`so-excess num ${pctClass(p.excess_20d)}`}>{renderPct(p.excess_20d)}</b>
          </div>
          <StatGrid min={84}>
            <StatCell label="樣本數（20 日）" value={g.all.hold20.n.toLocaleString()} valueClass={g.all.hold20.n < 100 ? "so-warn" : ""} />
            <StatCell label="20 日勝率" value={g.all.hold20.win_rate != null ? `${g.all.hold20.win_rate}%` : "—"} />
            <StatCell label="20 日平均報酬" value={renderPct(g.all.hold20.avg_ret)} />
          </StatGrid>
          {PBT_GROUPS.map(({ key, label }) => (
            <div key={key}>
              <p className="pbt-group-title">{label}</p>
              <div className="pbt-scroll">
                <table className="pbt-table">
                  <thead><tr><th>出場</th><th>樣本</th><th>勝率</th><th>平均報酬</th><th>超額報酬</th></tr></thead>
                  <tbody>
                    {PBT_EXITS.map(({ key: ek, label: el }) => {
                      const r = g[key]?.[ek] || {};
                      return (
                        <tr key={ek}>
                          <td>{el}{ek === "rule" && r.avg_days != null ? `（平均 ${r.avg_days} 日）` : ""}</td>
                          <td className="num">{r.n?.toLocaleString() ?? "—"}</td>
                          <td className="num">{r.win_rate != null ? `${r.win_rate}%` : "—"}</td>
                          <td className={`num ${pctClass(r.avg_ret)}`}>{renderPct(r.avg_ret)}</td>
                          <td className={`num ${pctClass(r.avg_excess)}`}>{renderPct(r.avg_excess)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
          {p.portfolio && (
            <div>
              <p className="pbt-group-title">組合層級（同時最多 {p.portfolio.hold20?.max_positions ?? 10} 檔、每檔 10% 等權、評分優先）</p>
              <div className="pbt-scroll">
                <table className="pbt-table">
                  <thead><tr><th>出場</th><th>進場筆數</th><th>總報酬</th><th>年化</th><th>最大回撤</th></tr></thead>
                  <tbody>
                    {PBT_EXITS.map(({ key: ek, label: el }) => {
                      const r = p.portfolio[ek] || {};
                      return (
                        <tr key={ek}>
                          <td>{el}</td>
                          <td className="num">{r.trades?.toLocaleString() ?? "—"}</td>
                          <td className={`num ${pctClass(r.total_return)}`}>{renderPct(r.total_return)}</td>
                          <td className={`num ${pctClass(r.cagr)}`}>{renderPct(r.cagr)}</td>
                          <td className="num down">{r.max_drawdown != null ? `-${r.max_drawdown}%` : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {p.by_year?.length > 0 && (
            <details className="pbt-years">
              <summary className="pbt-group-title">逐年 20 日超額（全部訊號）</summary>
              <div className="pbt-scroll">
                <table className="pbt-table">
                  <thead><tr><th>年</th><th>樣本</th><th>勝率</th><th>超額報酬</th></tr></thead>
                  <tbody>{p.by_year.map((y) => (
                    <tr key={y.year}><td>{y.year}</td><td className="num">{y.n}</td>
                      <td className="num">{y.win_rate != null ? `${y.win_rate}%` : "—"}</td>
                      <td className={`num ${pctClass(y.avg_excess)}`}>{renderPct(y.avg_excess)}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}
    </Card>
  );
}

// 各帳戶績效個別抓：自己的模擬帳戶要登入才拿得到，某一個失敗不該讓整頁都空掉
const safe = (p) => p.then((res) => res.data).catch(() => null);

export default function SignalOverview({ focus = null }) {
  const [signals, setSignals] = useState([]);
  const [perfs, setPerfs] = useState({});
  const [loading, setLoading] = useState(true);
  const [asOf, setAsOf] = useState(null);   // V9：報酬計算用到的最新收盤日
  const [patterns, setPatterns] = useState([]);

  useEffect(() => {
    setLoading(true);
    const loggedIn = !!localStorage.getItem("token");
    Promise.all([
      safe(getSignalOverview(180)),
      loggedIn ? safe(getPaperPerformance()) : null,
      loggedIn ? safe(getFuturesPaperPerformance()) : null,
      safe(getClaudePerformance("longterm")),
      safe(getClaudePerformance("shortterm")),
      safe(getClaudePerformance("daytrade")),
      safe(getPatternBacktests()),
    ])
      .then(([sig, myStock, myFutures, lt, st, dt, pbt]) => {
        setPatterns(pbt?.patterns || []);
        setSignals(sig?.data || []);
        setAsOf(sig?.as_of || null);
        setPerfs({ myStock, myFutures, lt, st, dt });
      })
      .finally(() => setLoading(false));
  }, []);

  // 從選股頁點「成績單 ↗」進來：資料到齊後捲到該策略那一列並標亮
  useEffect(() => {
    if (loading || !focus) return;
    document.getElementById(`signal-row-${focus}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [loading, focus]);

  const perfRows = [
    { label: "我的股票模擬帳戶", perf: perfs.myStock, mine: true },
    { label: "我的期貨模擬帳戶", perf: perfs.myFutures, mine: true },
    { label: "Claude 長期投資", perf: perfs.lt },
    { label: "Claude 短期交易", perf: perfs.st },
    { label: "Claude 當沖交易", perf: perfs.dt },
  ];

  // 逐月表只放算得出超額報酬的訊號，欄位是所有訊號出現過的月份聯集
  const monthlySignals = signals.filter((s) => s.monthly_excess?.length);
  const months = [...new Set(monthlySignals.flatMap((s) => s.monthly_excess.map((m) => m.month)))].sort();

  // U3 頂部摘要：各判定幾個＋一句話結論（無效就照實講）
  const counts = Object.fromEntries(VERDICTS.map((v) => [v, signals.filter((x) => (x.verdict || "樣本不足") === v).length]));
  const conclusion = counts["有效"] > 0
    ? `${counts["有效"]} 個策略回測打贏大盤 2% 以上，可以優先參考；其餘不建議單獨使用。`
    : counts["普通"] > 0
      ? "目前沒有判定「有效」的策略；「普通」只小贏大盤，扣掉交易成本後可能就沒有優勢。"
      : "目前沒有任何策略穩定贏過大盤，訊號只能當觀察名單，不建議照著買。";

  const latestSig = signals.map((x) => x.latest_signal_date).filter(Boolean).sort().pop();
  const latestMature = signals.map((x) => x.latest_mature_date).filter(Boolean).sort().pop();

  return (
    <div className="page ds-page signal-overview-page">
      <h2>策略成績單</h2>

      {loading ? (
        <Card state="loading" skeletonHeight={320} />
      ) : (
        <>
          <Card className="so-summary" title="總覽"
            stamp={`近 180 天訊號 · 報酬計算至 ${asOf ? asOf.slice(5).replace("-", "/") + " 收盤" : "—"}${latestSig ? ` · 最近一筆訊號發出日 ${latestSig.slice(5).replace("-", "/")}` : ""}${latestMature ? ` · 20 日報酬已結算到 ${latestMature.slice(5).replace("-", "/")} 發出的訊號` : ""} · 每日收盤後更新`}>
          {/* 兩個日期語意不同：盤中／期貨策略當天就記錄訊號，報酬要等該日收盤日 K 進資料庫（約 15:30）才算得到 */}
          {latestSig && asOf && latestSig > asOf && (
            <p className="ui-footnote">「最近一筆訊號發出日」比「報酬計算至」新：盤中與期貨策略當天就記錄訊號，報酬要等當日收盤資料約 15:30 進資料庫後才開始計算。</p>
          )}
            <StatGrid min={96}>
              <StatCell label="策略總數" value={signals.length} />
              {VERDICTS.map((v) => (
                <StatCell key={v} label={<StrategyBadge verdict={v}>{v}</StrategyBadge>} value={counts[v]} />
              ))}
            </StatGrid>
            <p className="so-conclusion">{conclusion}</p>
          </Card>

          {signals.length === 0 ? (
            <Card state="empty" emptyText="目前還沒有任何訊號資料" />
          ) : (
            <div className="so-grid">
              {signals.map((s) => (
                <Card key={s.scan_type} id={`signal-row-${s.scan_type}`}
                  className={`so-card ${focus === s.scan_type ? "signal-row-focus" : ""} verdict-${s.verdict || "樣本不足"}`}
                  title={s.label} actions={<StrategyBadge verdict={s.verdict} />}>
                  <div className="so-headline">
                    <span className="ui-stat-label">20 日超額報酬（vs 同日全市場平均）</span>
                    <b className={`so-excess num ${pctClass(s.excess_20d)}`}>{renderPct(s.excess_20d)}</b>
                  </div>
                  <StatGrid min={84}>
                    <StatCell label="打贏大盤比例" value={s.beat_market_rate != null ? `${s.beat_market_rate}%` : "—"}
                      valueClass={s.beat_market_rate != null && s.beat_market_rate < 50 ? "so-warn" : ""} />
                    <StatCell label="20 日勝率" value={s.win_rate != null ? `${s.win_rate}%` : "累積中"} />
                    <StatCell label="樣本數" value={`${s.mature_count}／${s.count}`} title="已滿 20 日／全部訊號" />
                  </StatGrid>
                  <table className="so-returns">
                    <thead><tr><th>持有</th><th>5 日</th><th>10 日</th><th>20 日</th><th>20 日中位數</th></tr></thead>
                    <tbody><tr>
                      <th>平均報酬</th>
                      {[s.avg_return_5d, s.avg_return_10d, s.avg_return_20d, s.median_return_20d].map((v, i) => (
                        <td key={i} className={`num ${pctClass(v)}`}>{renderPct(v)}</td>
                      ))}
                    </tr></tbody>
                  </table>
                  {s.beat_market_rate != null && s.beat_market_rate < 50 && s.excess_20d > 0 && (
                    <p className="ui-footnote">打贏大盤不到一半，平均賺錢靠少數大漲股：要分散買、設停損，不能只挑一兩檔。</p>
                  )}
                </Card>
              ))}
            </div>
          )}

          {patterns.length > 0 && (
            <>
              <h3 className="so-section-title">選股三型態（歷史回測）</h3>
              <p className="ui-footnote">
                與上方「訊號追蹤」不同：這三個型態是用 2016 年以來的還原權息日 K 重跑歷史，超額報酬對<b>加權指數</b>（上方策略對全市場平均），已扣交易成本；
                樣本 &lt; 100 筆標「樣本不足」。
              </p>
              <div className="so-grid">
                {patterns.map((p) => <PatternBacktestCard key={p.pattern} p={p} focused={focus === p.pattern} />)}
              </div>
              {patterns.find((p) => p.assumptions) && (
                <details className="so-method ui-card">
                  <summary>選股三型態回測方法與限制</summary>
                  <ul className="pbt-method">
                    {Object.entries({
                      entry: "進場", cost: "成本", exit: "出場", benchmark: "超額報酬", verdict: "判定",
                      bias: "倖存者偏誤", gaps: "資料缺口", overlap: "樣本重疊",
                      portfolio: "組合最大回撤", stop_rule: "參考停損",
                    }).map(([k, label]) => {
                      const text = patterns.find((p) => p.assumptions)?.assumptions?.[k];
                      return text ? <li key={k}><b>{label}</b>：{text}</li> : null;
                    })}
                  </ul>
                </details>
              )}
            </>
          )}

          <details className="so-method ui-card">
            <summary>回測方法與限制（請先看）</summary>
            <ul>
              <li>每個訊號假設「訊號當天收盤買進，抱 N 個交易日」，再跟<b>同一天全市場平均</b>抱一樣久的報酬比較；多出來的部分就是超額報酬。大盤一起漲時隨便買也會賺，所以只看超額報酬。</li>
              <li>判定：已滿 20 日的訊號 ≥ 30 筆才判定；20 日超額 ≥ +2% 為有效、≥ +0.5% 為普通，其餘為無效，不足 30 筆為樣本不足。</li>
              <li><b>未扣交易成本</b>：報酬用收盤價直接算，沒有扣手續費與證交稅（一買一賣約 0.585%）。超額報酬低於這個數字的策略，實際交易很可能是虧的。</li>
              <li><b>樣本偏誤</b>：停牌、下市等算不出後續報酬的訊號不列入統計，可能讓結果偏樂觀；訊號是每天收盤掃描當下記錄，不是事後回頭挑，沒有「用未來資料」的問題。</li>
              <li>只統計近 180 天：行情型態改變時，過去有效的策略可能失效，請搭配下方逐月表看穩定度。</li>
            </ul>
          </details>
          {monthlySignals.length > 0 && (
            <Card className="so-monthly" title="逐月 20 日超額報酬" stamp="依訊號發出月份 · 括號為筆數">
              <p className="ui-footnote">
                看訊號是不是每個月都穩定贏大盤，還是只靠某一個月撐起來。只靠單月的訊號，換了行情很可能就失效。
                括號裡是該月的訊號筆數，筆數太少的月份參考價值低。
              </p>
              <div className="ranking-table-wrap">
                <table className="result-table">
                  <thead>
                    <tr>
                      <th>訊號</th>
                      {months.map((m) => <th key={m}>{m}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {monthlySignals.map((s) => {
                      const byMonth = Object.fromEntries(s.monthly_excess.map((m) => [m.month, m]));
                      return (
                        <tr key={s.scan_type}>
                          <td className="col-ticker">{s.label}</td>
                          {months.map((m) => (
                            <td key={m} className={pctClass(byMonth[m]?.excess_20d)}>
                              {byMonth[m] ? `${renderPct(byMonth[m].excess_20d)}（${byMonth[m].count}）` : "—"}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          <Card className="so-perf" title="模擬帳戶實際績效" stamp="已扣手續費與稅">
          <p className="ui-footnote">
            實際模擬下單、有算手續費和稅的結果。勝率低不一定是壞事，要一起看「損益比」：
            平均獲利遠大於平均虧損，勝率低也能賺錢；損益比接近 1 又頻繁交易，手續費會慢慢把本金吃掉。
          </p>
          <div className="ranking-table-wrap">
            <table className="result-table">
              <thead>
                <tr>
                  <th>帳戶</th><th>已平倉次數</th><th>勝率</th>
                  <th>平均獲利</th><th>平均虧損</th><th>損益比</th><th>累計已實現損益</th>
                </tr>
              </thead>
              <tbody>
                {perfRows.map(({ label, perf, mine }) => (
                  <tr key={label}>
                    <td className="col-ticker">{label}</td>
                    {!perf || perf.total_trades === 0 ? (
                      <td colSpan={6} className="no-data">{perf ? "尚無已平倉交易" : mine ? "登入後才看得到" : "讀取失敗"}</td>
                    ) : (
                      <>
                        <td>{perf.total_trades}（{perf.win_count}勝{perf.loss_count}敗）</td>
                        <td>{perf.win_rate}%</td>
                        <td className="up">{perf.avg_win != null ? perf.avg_win.toLocaleString() : "—"}</td>
                        <td className="down">{perf.avg_loss != null ? perf.avg_loss.toLocaleString() : "—"}</td>
                        <td>{perf.profit_factor ?? "—"}</td>
                        <td className={pctClass(perf.total_realized_pl)}>{perf.total_realized_pl.toLocaleString()}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </Card>
        </>
      )}
    </div>
  );
}
