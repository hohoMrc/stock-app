import { useState, useEffect, useRef } from "react";
import { getWatchlistQuotes } from "../api";
import WatchAddBox from "./WatchAddBox";
import { isTradingHours } from "../marketHours";
import { Card, Pill, DataTable, ChangeText } from "./ui";

// 後端不同來源回傳的交易所欄位有的是原始代碼（TW/TWO），有的已經是中文，統一轉成手機版卡片用的縮寫
const EXCHANGE_TAG = { TW: "市", TWO: "櫃", "上市": "市", "上櫃": "櫃" };

export default function WatchList({
  watchlist, watchNotes = {}, watchAddedAt = {}, watchGroups = [], watchGroupByTicker = {},
  onRemove, onSelect, onUpdateNote, onRenameGroup, onMoveGroup, onAdd, username, onLogin,
}) {
  const [stocks, setStocks] = useState([]);
  const [loading, setLoading] = useState(false);
  const [live, setLive] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const pollRef = useRef(null);
  // 追蹤哪個 ticker 正在編輯備注
  const [editingTicker, setEditingTicker] = useState(null);
  const [editingNote, setEditingNote] = useState("");
  // 分組頁籤：目前選的分組（"all" 或 group_id），以及正在重新命名的分組
  const [activeGroup, setActiveGroup] = useState("all");
  const [renamingGroupId, setRenamingGroupId] = useState(null);
  const [renamingName, setRenamingName] = useState("");

  const fetchAll = async (silent = false) => {
    if (!watchlist.length) { setStocks([]); return; }
    if (!silent) setLoading(true);
    // 用輕量的批次報價 API（一次請求、後端平行打即時報價），不要每檔各打一次完整個股資料：
    // 個股 API 會連本益比/融資/K線一起算，25 檔冷快取要 20 秒以上，這頁只需要價格和漲跌
    try {
      const res = await getWatchlistQuotes(watchlist);
      setStocks(res.data.stocks.map((s) => ({ ...s, price: s.close ?? null })));
    } catch {
      if (!silent) setStocks(watchlist.map((t) => ({ ticker: t, name: "—", price: null })));
    }
    setUpdatedAt(new Date().toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    if (!silent) setLoading(false);
  };

  useEffect(() => {
    fetchAll();
    clearInterval(pollRef.current);
    setLive(isTradingHours());
    pollRef.current = setInterval(() => {
      if (!isTradingHours()) { setLive(false); return; }
      setLive(true);
      fetchAll(true);
    }, 30_000);
    return () => clearInterval(pollRef.current);
  }, [watchlist]);

  const startEdit = (ticker) => {
    setEditingTicker(ticker);
    setEditingNote(watchNotes[ticker] || "");
  };

  const commitEdit = (ticker) => {
    if (onUpdateNote) onUpdateNote(ticker, editingNote);
    setEditingTicker(null);
  };

  const startRenameGroup = (g) => {
    setRenamingGroupId(g.group_id);
    setRenamingName(g.name);
  };

  const commitRenameGroup = () => {
    const name = renamingName.trim();
    if (name && onRenameGroup) onRenameGroup(renamingGroupId, name);
    setRenamingGroupId(null);
  };

  const countByGroup = {};
  watchlist.forEach((t) => {
    const gid = watchGroupByTicker[t] || 1;
    countByGroup[gid] = (countByGroup[gid] || 0) + 1;
  });

  const filteredStocks = activeGroup === "all"
    ? stocks
    : stocks.filter((s) => (watchGroupByTicker[s.ticker] || 1) === activeGroup);

  const fmtAdded = (t) => (watchAddedAt[t] ? new Date(watchAddedAt[t] * 1000).toLocaleDateString("zh-TW") : "—");
  // U3：表格欄位；互動欄（分組、備注、移除）擋掉整列點擊
  const stop = (e) => e.stopPropagation();
  const columns = [
    { key: "ticker", label: "股票", sortable: true, sortValue: (r) => r.ticker, render: (s) => (
      <span className="rank-stock wl-stock">
        <span className="rank-name">{s.name}</span>
        <span className="rank-code num">{s.exchange && <span className="mrc-exchange-tag">{EXCHANGE_TAG[s.exchange] ?? s.exchange}</span>}{s.ticker}</span>
      </span>
    ) },
    { key: "price", label: live ? "現價" : "收盤", num: true, sortable: true, render: (s) => <>
      <span className={s.change > 0 ? "up" : s.change < 0 ? "down" : ""}>{s.price ?? "—"}</span>
      {/* 盤前試撮：價格欄是最近收盤，試撮價另標 */}
      {s.is_trial && s.trial_price != null && <span className="trial-tag" title="盤前試撮價，非成交價">試撮 {s.trial_price}</span>}
    </> },
    { key: "change_pct", label: "漲跌（幅）", num: true, sortable: true, render: (s) => <ChangeText change={s.change} pct={s.change_pct} /> },
    { key: "added", label: "加入日期", sortable: true, sortValue: (s) => watchAddedAt[s.ticker] ?? null, render: (s) => fmtAdded(s.ticker) },
    username && watchGroups.length > 0 && { key: "group", label: "分組", render: (s) => (
      <select className="group-select" aria-label={`${s.ticker} 的分組`} onClick={stop}
        value={watchGroupByTicker[s.ticker] || 1}
        onChange={(e) => onMoveGroup && onMoveGroup(s.ticker, parseInt(e.target.value, 10))}>
        {watchGroups.map((g) => <option key={g.group_id} value={g.group_id}>{g.name}</option>)}
      </select>
    ) },
    { key: "note", label: "備注", render: (s) => (
      <span className="note-cell" onClick={stop}>
        {editingTicker === s.ticker ? (
          <input className="note-input" autoFocus aria-label={`${s.ticker} 備注`} value={editingNote}
            onChange={(e) => setEditingNote(e.target.value)} onBlur={() => commitEdit(s.ticker)}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") commitEdit(s.ticker); if (e.key === "Escape") setEditingTicker(null); }} />
        ) : (
          <button type="button" className="note-text" onClick={() => onUpdateNote && startEdit(s.ticker)} title="點擊編輯備注">
            {watchNotes[s.ticker] || <span className="note-placeholder">＋ 備注</span>}
          </button>
        )}
      </span>
    ) },
    { key: "remove", label: "", align: "right", render: (s) => (
      <button type="button" className="remove-btn" aria-label={`移除 ${s.ticker}`} onClick={(e) => { stop(e); onRemove(s.ticker); }}>移除</button>
    ) },
  ].filter(Boolean);

  // V7：依報價實際資料日期標示（取最新那天），不再用時鐘猜「今天／前一交易日」
  const quoteDate = stocks.map((x) => x.quote_date).filter(Boolean).sort().pop();
  const closeLabel = quoteDate ? `${quoteDate.slice(5).replace("-", "/")} 收盤價` : "最近收盤價";

  return (
    <div className="page ds-page watchlist-page">
      <h2>自選清單</h2>

      {!username && (
        <Card className="wl-intro" title="登入後可以做更多">
          <ul className="wl-intro-list">
            <li>自選清單跨裝置同步（未登入只存在這台瀏覽器）</li>
            <li>把股票分成多個群組、雙擊或按 ✎ 改組名</li>
            <li>每檔加備注、設到價提醒，在看盤頁快速切換</li>
          </ul>
          <button type="button" className="login-btn" onClick={onLogin}>登入 / 註冊</button>
        </Card>
      )}

      <Card className="wl-card" title={`我的自選（${watchlist.length}）`}
        stamp={updatedAt ? (live ? `盤中即時價 · 每 30 秒更新 · ${updatedAt}` : `${closeLabel} · 更新 ${updatedAt}`) : null}
        state={watchlist.length > 0 && loading ? "loading" : "ok"} skeletonHeight={240}>
        {onAdd && <WatchAddBox watchlist={watchlist} onAdd={onAdd} />}

        {watchlist.length === 0 ? (
          <div className="ui-empty">
            <p>尚未加入任何股票</p>
            <p className="empty-hint">用上方搜尋框直接加入，或在個股頁、看盤頁點 ☆ 加入自選</p>
          </div>
        ) : (
          <>
            {username && watchGroups.length > 0 && (
              <div className="ui-pill-group wl-groups" role="group" aria-label="自選分組">
                <Pill active={activeGroup === "all"} onClick={() => setActiveGroup("all")}>全部（{watchlist.length}）</Pill>
                {watchGroups.map((g) => (
                  renamingGroupId === g.group_id ? (
                    <input key={g.group_id} className="group-rename-input" autoFocus aria-label="分組名稱"
                      value={renamingName} onChange={(e) => setRenamingName(e.target.value)} onBlur={commitRenameGroup}
                      onKeyDown={(e) => { if (e.key === "Enter") commitRenameGroup(); if (e.key === "Escape") setRenamingGroupId(null); }} />
                  ) : (
                    <span key={g.group_id} className="wl-group-pill">
                      <Pill active={activeGroup === g.group_id} onClick={() => setActiveGroup(g.group_id)}
                        onDoubleClick={() => startRenameGroup(g)} title="雙擊可重新命名分組">
                        {g.name}（{countByGroup[g.group_id] || 0}）
                      </Pill>
                      {activeGroup === g.group_id && onRenameGroup && (
                        <button type="button" className="wl-rename" aria-label={`重新命名分組 ${g.name}`} onClick={() => startRenameGroup(g)}>✎</button>
                      )}
                    </span>
                  )
                ))}
              </div>
            )}
            <DataTable columns={columns} rows={filteredStocks} rowKey={(r) => r.ticker}
              onRowClick={(r) => onSelect(r.ticker)} empty="這個分組還沒有股票" />
          </>
        )}
      </Card>
    </div>
  );
}
