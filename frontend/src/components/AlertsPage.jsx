import { useState, useEffect } from "react";
import { getAlerts, deleteAlert, getWatchlistQuotes } from "../api";
import { Card, DataTable, Pill, ChangeText } from "./ui";
import GlobalSearch from "./GlobalSearch";
import AlertModal from "./AlertModal";
import LoginIntro from "./LoginIntro";
import { isTradingHours } from "../marketHours";

const SCAN_LABEL = {
  bird_beak: "鳥嘴與分歧",
  near_ema60: "EMA60近線",
  volume_breakout: "量價突破",
  institutional_buying: "法人連買",
};

function describeCondition(a) {
  if (a.alert_type === "price_above") return `價格 ≥ ${a.target_price} 元`;
  if (a.alert_type === "price_below") return `價格 ≤ ${a.target_price} 元`;
  return `${SCAN_LABEL[a.scan_type] ?? a.scan_type} 訊號`;
}

export default function AlertsPage({ username, onRequireLogin, onSelect }) {
  const [alerts, setAlerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [editingAlert, setEditingAlert] = useState(null);
  const [creating, setCreating] = useState(null);       // 頁內新增：選好的股票代號
  const [quotes, setQuotes] = useState({});             // ticker → { name, close, change_pct }
  const [quotesAt, setQuotesAt] = useState(null);       // V9：現價更新時間

  const load = () => {
    setLoading(true);
    setError(null);
    getAlerts()
      .then((res) => setAlerts(res.data.alerts || []))
      .catch((e) => setError(e?.response?.data?.detail || e.message))
      .finally(() => setLoading(false));
  };

  useEffect(() => { if (username) load(); }, [username]);

  // 補股名與目前價，跟條件價對照（同自選頁的批次報價）
  useEffect(() => {
    const tickers = [...new Set(alerts.map((a) => a.ticker))];
    if (!tickers.length) return;
    getWatchlistQuotes(tickers)
      .then((res) => {
        setQuotes(Object.fromEntries((res.data.stocks || []).map((q) => [q.ticker, q])));
        setQuotesAt(new Date().toLocaleTimeString("zh-TW", { hour12: false, hour: "2-digit", minute: "2-digit", timeZone: "Asia/Taipei" }));
      })
      .catch(() => {});
  }, [alerts]);

  const handleDelete = async (id) => {
    try {
      await deleteAlert(id);
      setAlerts((prev) => prev.filter((a) => a.id !== id));
    } catch (e) {
      setError(e?.response?.data?.detail || e.message);
    }
  };

  if (!username) {
    return (
      <LoginIntro
        title="提醒"
        lead="替關注的股票設條件，盤中自動幫你盯盤。"
        points={[
          { label: "價格提醒", text: "股價漲到或跌破你設定的價位時觸發（盤中約每 2 分鐘檢查）" },
          { label: "訊號提醒", text: "個股出現「鳥嘴與分歧」選股訊號時觸發（目前唯一經策略成績單驗證仍可用的訊號）" },
          { label: "觸發紀錄", text: "提醒頁會標示每筆提醒的觸發時間，可隨時修改或刪除" },
        ]}
        onRequireLogin={onRequireLogin}
      />
    );
  }

  const fmtTime = (ts) => new Date(ts * 1000).toLocaleString("zh-TW", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  // 距離條件還差多少：價格提醒才有
  const gap = (a) => {
    const c = quotes[a.ticker]?.close;
    if (c == null || a.alert_type === "scan_signal" || !a.target_price) return null;
    return Math.round((a.target_price - c) / c * 10000) / 100;
  };
  const columns = [
    { key: "ticker", label: "股票", sortable: true, render: (a) => (
      <span className="rank-stock wl-stock"><span className="rank-name">{quotes[a.ticker]?.name || a.ticker}</span><span className="rank-code num">{a.ticker}</span></span>
    ) },
    { key: "cond", label: "條件", sortable: true, sortValue: (a) => describeCondition(a), render: (a) => describeCondition(a) },
    { key: "price", label: "目前價", num: true, sortable: true, sortValue: (a) => quotes[a.ticker]?.close, render: (a) => (
      <span>{quotes[a.ticker]?.close ?? "—"} <ChangeText pct={quotes[a.ticker]?.change_pct} className="alert-chg" /></span>
    ) },
    { key: "gap", label: "距條件", num: true, sortable: true, sortValue: gap, render: (a) => {
      const g = gap(a);
      return g == null ? "—" : a.active ? `${g > 0 ? "+" : ""}${g}%` : "—";
    } },
    { key: "active", label: "狀態", sortable: true, sortValue: (a) => (a.active ? 1 : 0), render: (a) => (
      a.active ? <Pill tone="accent">等待中</Pill> : <span className="alert-done">已觸發 · {fmtTime(a.triggered_at)}</span>
    ) },
    { key: "act", label: "", align: "right", render: (a) => (
      <span className="watchlist-actions" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="view-btn" onClick={() => setEditingAlert(a)}>編輯</button>
        <button type="button" className="remove-btn" aria-label={`刪除 ${a.ticker} 的提醒`} onClick={() => handleDelete(a.id)}>刪除</button>
      </span>
    ) },
  ];

  // V9：目前價依報價實際日期標示（盤中即時／某日收盤）
  const qd = Object.values(quotes).map((q) => q.quote_date).filter(Boolean).sort().pop();
  const quoteLabel = qd ? (isTradingHours() ? "目前價為盤中即時價" : `目前價為 ${qd.slice(5).replace("-", "/")} 收盤價`) : "目前價";

  return (
    <div className="page ds-page alerts-page">
      <h2>提醒</h2>

      <Card className="alert-add" title="新增提醒" stamp="價格提醒盤中約每 2 分鐘檢查；訊號提醒收盤後檢查">
        <div className="alert-add-row">
          <GlobalSearch placeholder="搜尋要設提醒的股票" onSelect={(t) => setCreating(t)} />
          <span className="ui-stamp">選好股票後設定條件（價格突破／跌破、選股訊號）</span>
        </div>
      </Card>

      <Card className="alert-list" title={`我的提醒（${alerts.length}）`}
        stamp={quotesAt ? `${quoteLabel} · 更新 ${quotesAt}` : null}
        state={loading ? "loading" : error && alerts.length === 0 ? "error" : alerts.length === 0 ? "empty" : "ok"}
        onRetry={load} errorText={`載入失敗：${error}`} skeletonHeight={160} loadingText="正在讀取你的到價提醒與目前價…"
        emptyText="尚未設定任何提醒：用上方搜尋框，或在個股頁點「🔔 設定提醒」建立">
        {error && alerts.length > 0 && <p className="error">{error}</p>}
        <DataTable columns={columns} rows={alerts} rowKey={(a) => a.id}
          onRowClick={onSelect ? (a) => onSelect(a.ticker) : undefined}
          defaultSort={{ key: "active", dir: "desc" }} />
        <p className="ui-footnote">
          觸發後提醒會停用並在這裡標示觸發時間，可編輯後重新啟用。Telegram 推播目前只發到站方頻道，尚未支援個人通知。
        </p>
      </Card>

      {editingAlert && (
        <AlertModal
          ticker={editingAlert.ticker}
          name=""
          editAlert={editingAlert}
          onClose={() => setEditingAlert(null)}
          onSuccess={load}
        />
      )}
      {creating && (
        <AlertModal ticker={creating} name={quotes[creating]?.name || ""} onClose={() => setCreating(null)} onSuccess={load} />
      )}
    </div>
  );
}
