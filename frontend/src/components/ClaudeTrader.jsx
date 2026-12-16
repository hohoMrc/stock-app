import { useState, useEffect } from "react";
import { getClaudePortfolio, getClaudeStrategyConfig } from "../api";
import Pagination, { PAGE_SIZE } from "./Pagination";
import { dirClass, fmtSigned } from "../priceDir";
import { Card, Pill, PillGroup, StatGrid, StatCell, DataTable, ChangeText } from "./ui";

const fmtPct = (v, unit = "%") => (v == null ? "—" : `${v > 0 ? "+" : ""}${v}${unit === "%" ? "%" : ` ${unit}`}`);

export default function ClaudeTrader({ onSelect }) {
  const [strategy, setStrategy] = useState("longterm");
  const [portfolio, setPortfolio] = useState(null);
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState(null);   // V9：資料更新時間
  const [ordersPage, setOrdersPage] = useState(1);

  const load = () => {
    setLoading(true);
    Promise.all([getClaudePortfolio(strategy), getClaudeStrategyConfig()])
      .then(([pRes, cRes]) => {
        setPortfolio(pRes.data);
        setConfig(cRes.data);
        setLoadedAt(new Date().toLocaleTimeString("zh-TW", { hour12: false, hour: "2-digit", minute: "2-digit", timeZone: "Asia/Taipei" }));
      })
      .catch(() => { setPortfolio(null); setConfig(null); })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    setOrdersPage(1);
    load();
  }, [strategy]);

  const account   = portfolio?.account;
  const positions = portfolio?.positions ?? [];
  const orders    = portfolio?.orders ?? [];
  const summary   = portfolio?.summary;

  const ordersTotalPages = Math.max(1, Math.ceil(orders.length / PAGE_SIZE));
  const ordersCurPage    = Math.min(ordersPage, ordersTotalPages);
  const pagedOrders      = orders.slice((ordersCurPage - 1) * PAGE_SIZE, ordersCurPage * PAGE_SIZE);

  const STRATEGIES = [
    { value: "longterm", label: "長期投資" },
    { value: "shortterm", label: "短期交易" },
    { value: "daytrade", label: "當沖（已停用）" },
  ];
  // 策略規則（文字沿用原說明，依分頁拆開；目前門檻從設定 API 帶入）
  const RULES = {
    longterm: "本益比／殖利率／站上 EMA60 三個條件選股，每月審視換股一次；每天檢查保底停損，單筆虧損跌破門檻不用等月度審視就立刻出場。",
    shortterm: "用「量價突破（寬鬆）」「鳥嘴與分歧」「EMA60 貼線噴出」「RS 動能」的訊號進場，停損、移動停利或持有滿 20 個交易日出場。",
    daytrade: "成交值排行前段、當日漲幅在區間內的標的進場，盤中停損、尾盤強制平倉。",
  };
  const configText = !config ? null
    : strategy === "longterm"
      ? `目前門檻：本益比 < ${config.lt_max_pe}、殖利率 > ${config.lt_min_div_yield}%、目標持股 ${config.lt_target_holdings} 檔、保底停損 ${config.lt_stop_loss_pct}%`
      : strategy === "shortterm"
        ? `目前設定：單筆倉位約 ${(config.st_position_pct * 100).toFixed(0)}%、停損 ${config.st_stop_loss_pct}%、最長持有 ${config.st_max_hold_days} 個交易日、上限 ${config.st_max_positions} 檔；`
          + `訊號權重：${Object.entries(config.st_scan_weights || {}).map(([k, v]) => `${k}=${v}`).join("、")}`
        : `停用前設定：成交值排行前 ${config.dt_candidate_pool} 名中挑漲幅 ${config.dt_min_change_pct}%~${config.dt_max_change_pct}% 的標的、`
          + `單筆倉位約 ${(config.dt_position_pct * 100).toFixed(0)}%、上限 ${config.dt_max_positions} 檔、停損 ${config.dt_stop_loss_pct}%、`
          + `${config.dt_entry_cutoff_time} 後不再進場、${config.dt_force_close_time} 強制平倉`;

  const fmtWhen = (ts) => (strategy === "daytrade"
    ? new Date(ts * 1000).toLocaleTimeString("zh-TW", { hour12: false })
    : new Date(ts * 1000).toLocaleDateString("zh-TW"));
  const stockCol = { key: "ticker", label: "股票", sortable: true, render: (r) => (
    <span className="rank-stock wl-stock"><span className="rank-name">{r.name}</span><span className="rank-code num">{r.ticker}</span></span>
  ) };
  const plCell = (v) => <span className={dirClass(v)}>{v != null ? fmtSigned(v, { digits: 0 }) : "—"}</span>;
  const excess = summary?.taiex_return_pct != null ? +(summary.total_return_pct - summary.taiex_return_pct).toFixed(2) : null;

  return (
    <div className="page ds-page claude-trader-page">
      <div className="ranking-header">
        <h2>Claude 自動選股交易 <Pill tone="accent" className="paper-sim-pill">模擬帳戶，非真實交易</Pill></h2>
        <button className="refresh-btn" onClick={load} disabled={loading}>
          {loading ? "更新中..." : "↻ 重新整理"}
        </button>
      </div>

      <PillGroup label="策略" className="paper-asset-pills" value={strategy} onChange={setStrategy} options={STRATEGIES} />

      {strategy === "daytrade" && (
        <div className="ct-paused" role="note">
          <b>當沖策略 2026-11-03 起停用。</b>
          用一年的歷史 1 分 K 回測 109 種進出場規則，扣掉手續費和證交稅後全部虧損，所以不再進場；下方保留停用前的交易紀錄供參考。
        </div>
      )}

      {loading ? (
        <Card state="loading" skeletonHeight={260} loadingText="正在讀取 Claude 模擬帳戶的資產、持股與成交紀錄…" />
      ) : !account ? (
        <Card state="empty" emptyText="帳戶尚未建立，等排程第一次執行後就會出現" />
      ) : (
        <>
          {/* L7：起始資金、累計報酬、同期加權指數——沒有這些看不出策略到底贏不贏大盤 */}
          <Card className="ct-perf" title="績效" stamp={summary ? `${summary.start_date} 起 · 已扣手續費與稅${loadedAt ? ` · 更新 ${loadedAt}` : ""}` : null}>
            {summary && (
              <div className="ct-headline">
                <div>
                  <span className="ui-stat-label">累計報酬</span>
                  <b className={`num ${dirClass(summary.total_return_pct)}`}>{fmtPct(summary.total_return_pct)}</b>
                </div>
                <div>
                  <span className="ui-stat-label">同期加權指數</span>
                  <b className={`num ${dirClass(summary.taiex_return_pct)}`}>{fmtPct(summary.taiex_return_pct)}</b>
                  {summary.taiex_start != null && (
                    <span className="ui-stamp">{summary.taiex_start_date} {summary.taiex_start.toLocaleString()} → {summary.taiex_now.toLocaleString()}</span>
                  )}
                </div>
                <div>
                  <span className="ui-stat-label">相對大盤</span>
                  <b className={`num ${dirClass(excess)}`}>{excess != null ? fmtPct(excess, "個百分點") : "—"}</b>
                </div>
              </div>
            )}
            <StatGrid min={120}>
              {summary && <StatCell label="起始資金" value={summary.initial_cash.toLocaleString()} />}
              <StatCell label="目前資產" value={account.equity.toLocaleString()} />
              <StatCell label="現金" value={account.cash.toLocaleString()} />
              <StatCell label="持股市值" value={account.market_value.toLocaleString()} />
              <StatCell label="未實現損益" value={fmtSigned(account.unrealized_pl, { digits: 0 })} valueClass={dirClass(account.unrealized_pl)} />
              <StatCell label="已實現損益" value={fmtSigned(account.realized_pl, { digits: 0 })} valueClass={dirClass(account.realized_pl)} />
            </StatGrid>
          </Card>

          <details className="so-method ui-card ct-rules">
            <summary>策略規則與限制</summary>
            <ul>
              <li><b>規則：</b>{RULES[strategy]}</li>
              {configText && <li>{configText}</li>}
              <li>規則全自動執行、公開透明，不是即時人工判斷；訊號來源權重與門檻會依實際績效定期調整，不是一套規則用到底。</li>
              <li><b>限制：</b>以模擬成交價計算，不含滑價與流動性限制；短期訊號的歷史成效見策略成績單。僅供學習與驗證選股邏輯，不是投資建議。</li>
            </ul>
          </details>

          <Card className="ct-positions" title="目前持股" stamp={positions.length ? `${positions.length} 檔` : null}
            state={positions.length === 0 ? "empty" : "ok"} emptyText={strategy === "daytrade" ? "已停用，無持股" : "目前無持股"}>
            <DataTable rows={positions} rowKey={(p) => p.ticker} onRowClick={(p) => onSelect(p.ticker)}
              columns={[
                stockCol,
                { key: "buy_date", label: strategy === "daytrade" ? "進場時間" : "買入日期", sortable: true, render: (p) => (p.buy_date ? fmtWhen(p.buy_date) : "—") },
                { key: "lots", label: "張數", num: true, sortable: true },
                { key: "avg_cost", label: "均價", num: true, sortable: true },
                { key: "price", label: "現價", num: true, sortable: true },
                { key: "unrealized_pl", label: "未實現損益", num: true, sortable: true, render: (p) => plCell(p.unrealized_pl) },
                { key: "return_pct", label: "報酬率", num: true, sortable: true, render: (p) => <ChangeText pct={p.return_pct} /> },
                { key: "reason", label: "買進理由", render: (p) => <span className="reason-cell">{p.reason ?? "—"}</span> },
              ]} />
          </Card>

          <Card className="ct-orders" title="歷史成交紀錄" stamp={orders.length ? `共 ${orders.length} 筆` : null}
            state={orders.length === 0 ? "empty" : "ok"} emptyText="尚無成交紀錄">
            <DataTable rows={pagedOrders} rowKey={(o) => `${o.created_at}-${o.ticker}-${o.side}`} onRowClick={(o) => onSelect(o.ticker)}
              columns={[
                { key: "created_at", label: "時間", render: (o) => new Date(o.created_at * 1000).toLocaleString("zh-TW", { hour12: false }) },
                stockCol,
                { key: "side", label: "買賣", render: (o) => (o.side === "buy" ? <span className="up">買進</span> : o.side === "sell" ? <span className="down">賣出</span> : o.side) },
                { key: "qty", label: "張數", num: true, render: (o) => (o.qty ? Math.round(o.qty / 1000) : "—") },
                { key: "price", label: "成交價", num: true },
                { key: "realized_pl", label: "已實現損益", num: true, render: (o) => plCell(o.realized_pl) },
                { key: "reason", label: "理由", render: (o) => <span className="reason-cell">{o.reason ?? "—"}</span> },
              ]} />
            <Pagination page={ordersCurPage} totalPages={ordersTotalPages} onChange={setOrdersPage} />
          </Card>
        </>
      )}
    </div>
  );
}
