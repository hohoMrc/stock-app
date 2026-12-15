import { useState, useEffect } from "react";
import { BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid } from "recharts";
import { getSystemStatus } from "../api";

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
};

// 1.4：排程執行紀錄（job_runs）
const JOB_LABELS = {
  daily_update: "每日資料更新",
  weekly_scan: "週漲幅掃描",
  night_update: "期貨夜盤更新",
  news_update: "新聞摘要",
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

const PIE_COLORS = ["#60a5fa", "#fbbf24", "#4ade80", "#f87171", "#a78bfa", "#34d399", "#94a3b8"];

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

      {error && <p className="error">❌ {error}</p>}
      {loading && !data && <p className="loading-hint">載入中...</p>}

      {data && (
        <>
          <div className="stock-card market-panel">
            <h3 className="paper-section-title">📅 資料新鮮度</h3>
            <div className="info-grid">
              {Object.entries(FRESHNESS_LABELS).map(([key, label]) => {
                const date = data.data_freshness?.[key];
                const n = daysAgo(date);
                return (
                  <div key={key} className="info-item">
                    <span className="info-label">{label}</span>
                    <span className="info-value">{date ?? "—"}</span>
                    <span className="info-label">{n == null ? "" : `距今 ${n} 天`}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="stock-card market-panel">
            <h3 className="paper-section-title">⏱ 排程執行紀錄</h3>
            {(data.jobs || []).length === 0 ? (
              <p className="no-data">尚無紀錄（排程改由 ops/run_job.sh 執行後才會開始記錄）</p>
            ) : (
              <div className="ranking-table-wrap">
                <table className="result-table job-runs-table">
                  <thead>
                    <tr>
                      <th>排程</th><th>最後執行</th><th>狀態</th><th>耗時</th><th>筆數</th><th>最後成功</th><th>24h 失敗</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.jobs.map((j) => (
                      <tr key={j.job} className={`job-${j.last_status}`}>
                        <td title={j.job}>{JOB_LABELS[j.job] ?? j.job}</td>
                        <td>{fmtJobTime(j.last_started_at)}</td>
                        <td title={j.last_message || ""}>
                          {jobStatusText(j)}
                          {j.last_message && j.last_status !== "success" && (
                            <div className="job-message">{j.last_message.split("\n").slice(-2).join(" / ")}</div>
                          )}
                        </td>
                        <td>{j.last_duration_s != null ? `${Math.round(j.last_duration_s)}s` : "—"}</td>
                        <td>{j.last_rows ?? "—"}</td>
                        <td>{fmtJobTime(j.last_success_at)}</td>
                        <td>{j.failed_24h || 0}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="stock-card market-panel">
            <h3 className="paper-section-title">📊 近14日掃描訊號趨勢</h3>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={data.daily_scan_counts || []} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 11 }}
                  tickFormatter={(v) => {
                    const [, m, d] = v.split("-");
                    return `${parseInt(m)}/${parseInt(d)}`;
                  }}
                />
                <YAxis tick={{ fontSize: 11 }} width={30} allowDecimals={false} />
                <Tooltip
                  labelFormatter={(l) => {
                    const [y, m, d] = l.split("-");
                    return `${y}年${parseInt(m)}月${parseInt(d)}日`;
                  }}
                  formatter={(v, name) => [`${v} 檔`, SCAN_LABELS[name] ?? name]}
                />
                <Legend formatter={(name) => SCAN_LABELS[name] ?? name} />
                <Bar dataKey="bird_beak" name="bird_beak" fill="#60a5fa" />
                <Bar dataKey="weekly_surge" name="weekly_surge" fill="#fbbf24" />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="stock-card market-panel">
            <h3 className="paper-section-title">📋 掃描訊號</h3>
            <div className="market-link-list">
              {(data.scans || []).map((s) => (
                <div key={s.scan_type} className="market-link-row">
                  <span>{SCAN_LABELS[s.scan_type] ?? s.scan_type}</span>
                  <span className="market-link-count">
                    {s.latest_date ?? "—"}（{s.latest_count ?? 0} 筆）
                  </span>
                </div>
              ))}
              {(!data.scans || data.scans.length === 0) && (
                <p className="no-data">目前沒有掃描紀錄</p>
              )}
            </div>
          </div>

          <div className="stock-card market-panel">
            <h3 className="paper-section-title">💾 資料庫（共 {data.db_size_mb} MB）</h3>
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie
                  data={(data.table_sizes || []).map((t) => ({ ...t, name: TABLE_LABELS[t.name] ?? t.name }))}
                  dataKey="mb"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  outerRadius={80}
                  label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
                >
                  {(data.table_sizes || []).map((_, i) => (
                    <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip formatter={(v) => [`${v} MB`, ""]} />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </div>
  );
}
