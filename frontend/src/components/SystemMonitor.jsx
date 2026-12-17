import { useState, useEffect } from "react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid } from "recharts";
import { getSystemStatus } from "../api";
import { Card, DataTable } from "./ui";

// 對照 backend/app/services/signal_tracking.py 的 SCAN_LABELS，維持全站命名一致
const SCAN_LABELS = {
  weekly_surge: "週漲幅急漲",
  bird_beak: "鳥嘴與分歧",
  near_ema60: "EMA60近線",
  volume_breakout: "量價突破",
  institutional_buying: "法人連買",
  ema60_breakout: "EMA60貼線噴出",
  ut_bot_long: "UT Bot 多單",
  ut_bot_short: "UT Bot 空單",
  supertrend_long: "SuperTrend 多單",
  supertrend_short: "SuperTrend 空單",
  volume_breakout_loose: "量價突破(寬鬆)",
  rs_momentum: "RS動能",
  tmf_ema126_touch: "微台EMA126觸價",
  tmf_15m_below_ema60: "微台15分K跌破EMA60",
};

const FRESHNESS_LABELS = {
  candles: "股票日K",
  institutional_trades: "三大法人",
  news_summaries: "新聞摘要",
  holiday_calendar: "休市日曆（最後成功抓取）",   // X2：抓取失敗沿用上一份，這裡看最後成功日
  pattern_scan: "選股三型態掃描（基準日）",       // Y8：盤後預算；落後 DB 收盤日 ≥2 個交易日或排程失敗就標紅
};

// 1.4：排程執行紀錄（job_runs）
const JOB_LABELS = {
  daily_update: "每日資料更新",
  weekly_scan: "週漲幅掃描",
  night_update: "期貨夜盤更新",
  news_update: "新聞摘要",
  pattern_scan: "選股三型態掃描",
  revenue_update: "月營收更新",
  alert_price_check: "價格提醒",
  stock_conditional_check: "股票條件單",
  futures_conditional_check: "期貨條件單",
  futures_ema_alert_check: "微台 EMA 提醒",
  warm_cache: "快取預熱",
};

const STATUS_LABELS = {
  success: "✅ 成功",
  warning: "⚠️ 部分失敗",
  failed: "❌ 失敗",
  running: "⏳ 執行中",
};

// 「running」超過 3 小時多半是 job_runner 本身被砍掉、沒機會寫入結束紀錄
function jobStatusText(j) {
  if (j.last_status === "running" && j.last_started_at) {
    const hours = (Date.now() - new Date(j.last_started_at).getTime()) / 3600000;
    if (hours > 3) return "⏳ 執行中（可能已中斷）";
  }
  return STATUS_LABELS[j.last_status] ?? j.last_status;
}

const fmtJobTime = (iso) => (iso ? iso.slice(5, 16).replace("T", " ") : "—");

// U3 狀態燈：ok＝綠、warn＝琥珀、bad＝紅（文字同時寫出狀態，不只靠顏色）
function Light({ level, children }) {
  return <span className={`mon-light mon-${level}`}><span className="mon-dot" aria-hidden="true" />{children}</span>;
}
// 資料新鮮度：0–1 天正常、2–3 天（多半是週末）延遲、超過 3 天過期
const freshLevel = (n) => (n == null ? "bad" : n <= 1 ? "ok" : n <= 3 ? "warn" : "bad");
// 排程：失敗＝紅；部分失敗或疑似中斷＝琥珀；成功但 24h 內有失敗＝琥珀
function jobLevel(j) {
  if (j.last_status === "failed") return "bad";
  if (j.last_status === "warning") return "warn";
  if (j.last_status === "running") return jobStatusText(j).includes("中斷") ? "warn" : "ok";
  return (j.failed_24h || 0) > 0 ? "warn" : "ok";
}

const TABLE_LABELS = {
  candles: "股票日K",
  futures_candles: "期貨K棒",
  institutional_trades: "三大法人",
  fundamentals: "基本面",
  margin_trading: "資券",
  scan_signals: "掃描訊號",
  news_summaries: "新聞摘要",
  stock_meta: "股票基本資料",
  ema60_watchlist: "EMA60觀察名單",
  ema60_watch_events: "EMA60事件",
  ema60_breakout_invalidated: "EMA60失效紀錄",
  users: "使用者帳號",
  watchlists: "自選股",
  watchlist_groups: "自選股分組",
  price_alerts: "價格提醒",
  claude_strategy_config: "Claude策略設定",
  paper_accounts: "模擬股票帳戶",
  paper_positions: "模擬股票持倉",
  paper_orders: "模擬股票委託",
  paper_daytrade_accounts: "模擬當沖帳戶",
  paper_daytrade_positions: "模擬當沖持倉",
  paper_daytrade_orders: "模擬當沖委託",
  paper_futures_accounts: "模擬期貨帳戶",
  paper_futures_positions: "模擬期貨持倉",
  paper_futures_orders: "模擬期貨委託",
  paper_futures_conditional_orders: "模擬期貨條件單",
  paper_conditional_orders: "模擬股票條件單",
};

function daysAgo(dateStr) {
  if (!dateStr) return null;
  const diffMs = new Date().setHours(0, 0, 0, 0) - new Date(dateStr).setHours(0, 0, 0, 0);
  return Math.round(diffMs / 86400000);
}

export default function SystemMonitor() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = () => {
    setLoading(true);
    setError(null);
    getSystemStatus()
      .then((res) => setData(res.data))
      .catch((e) => setError(e?.response?.data?.detail || "載入失敗"))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  return (
    <div className="page ds-page monitor-page">
      <div className="ranking-header">
        <h2>系統監控</h2>
        <button className="refresh-btn" onClick={load} disabled={loading}>
          {loading ? "更新中..." : "↻ 重新整理"}
        </button>
      </div>

      {error && !data && <Card state="error" errorText={error} onRetry={load} />}
      {loading && !data && <Card state="loading" skeletonHeight={300} />}

      {data && (
        <>
          <Card title="資料新鮮度" stamp="0–1 天正常 · 2–3 天延遲（多半是週末） · 超過 3 天過期">
            <DataTable rows={Object.entries(FRESHNESS_LABELS).map(([key, label]) => ({ key, label, date: data.data_freshness?.[key], n: daysAgo(data.data_freshness?.[key]) }))}
              rowKey={(r) => r.key}
              columns={[
                { key: "label", label: "資料" },
                { key: "date", label: "最新資料日" },
                { key: "n", label: "狀態", render: (r) => {
                  const f = data.data_freshness || {};
                  // 選股三型態從沒掃過：不是「落後」，是尚未執行（排程失敗才標紅）
                  if (r.key === "pattern_scan" && !f.pattern_scan) {
                    return <Light level={f.pattern_scan_stale ? "bad" : "warn"}>
                      {f.pattern_scan_stale ? "尚未產生結果（首次掃描失敗）" : "尚未執行（盤後約 17:00 首次掃描）"}
                    </Light>;
                  }
                  let level = freshLevel(r.n);
                  if (r.key === "pattern_scan" && f.pattern_scan_stale) level = "bad";
                  // 休市日曆今天抓取失敗：日期雖新，仍至少標黃提醒
                  if (r.key === "holiday_calendar" && f.holiday_calendar_stale && level === "ok") level = "warn";
                  return (
                  <Light level={level}>
                    {r.n == null ? "無資料" : r.n === 0 ? "今天" : `距今 ${r.n} 天`}
                    {r.key === "holiday_calendar" && data.data_freshness?.holiday_calendar_stale && "・今天抓取失敗，沿用這份日曆"}
                    {r.key === "pattern_scan" && data.data_freshness?.pattern_scan_lag > 0 &&
                      `・落後最新收盤日 ${data.data_freshness.pattern_scan_lag} 個交易日${data.data_freshness.pattern_scan_stale ? "（掃描失敗或未執行）" : "（盤後約 17:00 掃描）"}`}
                  </Light>
                  );
                } },
              ]} />
          </Card>

          <Card title="排程執行紀錄" stamp={(data.jobs || []).length ? `${data.jobs.filter((j) => jobLevel(j) !== "ok").length} 個需要注意` : null}
            state={(data.jobs || []).length === 0 ? "empty" : "ok"} emptyText="尚無紀錄（排程改由 ops/run_job.sh 執行後才會開始記錄）">
            <DataTable className="job-runs-table" rows={data.jobs || []} rowKey={(j) => j.job}
              defaultSort={{ key: "level", dir: "desc" }}
              columns={[
                { key: "job", label: "排程", sortable: true, render: (j) => <span title={j.job}>{JOB_LABELS[j.job] ?? j.job}</span> },
                { key: "level", label: "狀態", sortable: true, sortValue: (j) => ({ ok: 0, warn: 1, bad: 2 })[jobLevel(j)], render: (j) => (
                  <span>
                    <Light level={jobLevel(j)}>{jobStatusText(j).replace(/^[^\s]+\s/, "")}</Light>
                    {/* X2：預設只顯示一句話摘要；原文（已遮掉伺服器路徑）收在「詳細」裡 */}
                    {j.error_summary && <div className="job-message">{j.error_summary}</div>}
                    {j.last_message && j.last_status !== "success" && (
                      <details className="job-detail">
                        <summary>詳細</summary>
                        <pre>{j.last_message}</pre>
                      </details>
                    )}
                  </span>
                ) },
                { key: "last_started_at", label: "最後執行", sortable: true, render: (j) => fmtJobTime(j.last_started_at) },
                { key: "last_success_at", label: "最後成功", sortable: true, render: (j) => fmtJobTime(j.last_success_at) },
                { key: "last_duration_s", label: "耗時", num: true, sortable: true, render: (j) => (
                  j.last_duration_s == null ? "—" : (
                    <span>
                      {Math.round(j.last_duration_s)}s
                      {/* X2：各步驟耗時（job_runner 依輸出的「[標籤]」切段記錄），先有數據再決定要不要優化 */}
                      {j.last_steps && Object.keys(j.last_steps).length > 1 && (
                        <details className="job-detail">
                          <summary>步驟</summary>
                          <ul className="job-steps">
                            {Object.entries(j.last_steps).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                              <li key={k}><span>{k}</span><b className="num">{Math.round(v)}s</b></li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </span>
                  )
                ) },
                { key: "last_rows", label: "筆數", num: true, sortable: true },
                { key: "failed_24h", label: "24h 失敗", num: true, sortable: true, render: (j) => <span className={j.failed_24h ? "mon-fail-count" : ""}>{j.failed_24h || 0}</span> },
              ]} />
          </Card>

          <Card title="近 14 日掃描訊號趨勢" stamp="每日入選檔數">
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={data.daily_scan_counts || []} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: "var(--dim)" }}
                  tickFormatter={(v) => { const [, m, d] = v.split("-"); return `${parseInt(m)}/${parseInt(d)}`; }} />
                <YAxis tick={{ fontSize: 11, fill: "var(--dim)" }} width={30} allowDecimals={false} />
                <Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10 }}
                  labelFormatter={(l) => { const [y, m, d] = l.split("-"); return `${y}年${parseInt(m)}月${parseInt(d)}日`; }}
                  formatter={(v, name) => [`${v} 檔`, SCAN_LABELS[name] ?? name]} />
                <Legend formatter={(name) => SCAN_LABELS[name] ?? name} />
                <Bar dataKey="bird_beak" name="bird_beak" fill="var(--accent)" />
                <Bar dataKey="weekly_surge" name="weekly_surge" fill="var(--ma20)" />
              </BarChart>
            </ResponsiveContainer>
          </Card>

          <Card title="掃描訊號" stamp={`最近有訊號的日期與筆數${data.scan_base_date ? `・一般掃描基準日 ${data.scan_base_date}` : ""}`}
            state={!data.scans || data.scans.length === 0 ? "empty" : "ok"} emptyText="目前沒有掃描紀錄">
            <DataTable rows={data.scans || []} rowKey={(r) => r.scan_type}
              columns={[
                { key: "scan_type", label: "訊號", sortable: true, render: (r) => SCAN_LABELS[r.scan_type] ?? r.scan_type },
                // X2：這欄是「最近一次有訊號」的日期，不是掃描日；日期舊時看「狀態」分辨無訊號還是排程失敗
                { key: "latest_date", label: "最近訊號日", sortable: true, render: (r) => r.latest_date ?? "—" },
                { key: "latest_count", label: "筆數", num: true, sortable: true, render: (r) => r.latest_count ?? 0 },
                { key: "status", label: "狀態", sortable: true, render: (r) => (
                  <Light level={r.status === "failed" ? "bad" : "ok"}>{r.status_text ?? "—"}</Light>
                ) },
              ]} />
          </Card>

          <Card title="資料庫" stamp={`共 ${data.db_size_mb} MB`}>
            {(() => {
              const total = (data.table_sizes || []).reduce((a, t) => a + (t.mb || 0), 0) || 1;
              return (
                <DataTable rows={(data.table_sizes || []).map((t) => ({ ...t, label: TABLE_LABELS[t.name] ?? t.name, pct: t.mb / total * 100 }))}
                  rowKey={(t) => t.name} defaultSort={{ key: "mb", dir: "desc" }}
                  columns={[
                    { key: "label", label: "資料表", sortable: true, render: (t) => <span title={t.name}>{t.label}</span> },
                    { key: "mb", label: "大小（MB）", num: true, sortable: true },
                    { key: "pct", label: "占比", num: true, sortable: true, render: (t) => (
                      <span className="mon-share"><span className="mon-share-bar" style={{ width: `${t.pct}%` }} aria-hidden="true" />{t.pct.toFixed(0)}%</span>
                    ) },
                  ]} />
              );
            })()}
          </Card>
          <p className="ui-footnote">後端運行時間、WebSocket 連線數、外部來源（Fugle／證交所）最近成功時間：status API 目前沒有提供。</p>
        </>
      )}
    </div>
  );
}
