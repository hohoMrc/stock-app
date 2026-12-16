import { useEffect, useRef, useState } from "react";
import GlobalSearch from "./GlobalSearch";

// U2 資訊架構：四組（市場／研究／我的／系統），桌機與手機共用同一份設定，改一處兩邊一起變。
// 導覽形式選擇：
// - 桌機：主要頁平鋪＋「更多」（更多裡依組別列次要頁）——常用頁一次點到，比組名下拉少一次點擊
// - 手機（<1100px）：底部導覽列 大盤／看盤／個股／自選＋「更多」（開分組選單，可捲動）
const NAV_GROUPS = [
  { name: "市場", items: [
    { page: "dashboard", label: "大盤狀態", short: "大盤", icon: "📈", primary: true },
    { page: "terminal", label: "看盤", icon: "📺", primary: true },
    { page: "futures", label: "台指期", primary: true },
    { page: "ranking", label: "成交值排行", short: "排行榜", primary: true },
  ] },
  { name: "研究", items: [
    { page: "search", label: "個股查詢", short: "個股", icon: "🔍", primary: true, also: ["detail", "industry"] },
    { page: "screener", label: "選股篩選", primary: true },
    { page: "signal-overview", label: "策略成績單" },
    { page: "revenue", label: "月營收" },
    { page: "dividends", label: "除權息" },
    { page: "news", label: "新聞" },
  ] },
  { name: "我的", items: [
    { page: "watchlist", label: "自選清單", short: "自選", icon: "⭐", primary: true, badge: "watch" },
    { page: "paper", label: "模擬下單", primary: true },
    { page: "alerts", label: "提醒" },
    { page: "claude-trader", label: "Claude 自動交易" },
  ] },
  { name: "系統", admin: true, items: [
    { page: "monitor", label: "監控" },
    { page: "admin", label: "管理" },
  ] },
];

const MOBILE_TABS = ["dashboard", "terminal", "search", "watchlist"];
const ALL_ITEMS = NAV_GROUPS.flatMap((g) => g.items.map((it) => ({ ...it, group: g.name })));
const isActive = (it, activePage) => it.page === activePage || (it.also || []).includes(activePage);

function Badge({ it, watchCount }) {
  return it.badge === "watch" && watchCount > 0 ? <span className="watch-count">{watchCount}</span> : null;
}

// 分組選單（桌機「更多」下拉與手機「更多」面板共用）
function GroupedMenu({ groups, activePage, onGo, watchCount, onlySecondary }) {
  return groups.map((g) => {
    const items = onlySecondary ? g.items.filter((it) => !it.primary) : g.items;
    if (!items.length) return null;
    return (
      <div key={g.name} className="nav-group">
        <div className="nav-group-title">{g.name}</div>
        {items.map((it) => (
          <button key={it.page} type="button" data-open-tab className={isActive(it, activePage) ? "active" : ""}
            aria-current={isActive(it, activePage) ? "page" : undefined} onClick={() => onGo(it.page)}>
            {it.label}<Badge it={it} watchCount={watchCount} />
          </button>
        ))}
      </div>
    );
  });
}

export default function AppNav({ activePage, onGo, isAdmin, username, onLogin, onLogout, watchCount, onSelectStock }) {
  const groups = NAV_GROUPS.filter((g) => !g.admin || isAdmin);
  const [moreOpen, setMoreOpen] = useState(false);       // 桌機「更多」下拉
  const [sheetOpen, setSheetOpen] = useState(false);     // 手機「更多」面板
  const [mSearch, setMSearch] = useState(false);         // 手機搜尋列
  const moreRef = useRef(null);

  useEffect(() => {
    const close = (e) => { if (moreRef.current && !moreRef.current.contains(e.target)) setMoreOpen(false); };
    const esc = (e) => { if (e.key === "Escape") { setMoreOpen(false); setSheetOpen(false); setMSearch(false); } };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, []);

  const go = (page) => { setMoreOpen(false); setSheetOpen(false); onGo(page); };
  const secondaryActive = ALL_ITEMS.some((it) => !it.primary && isActive(it, activePage));

  return (
    <>
      {/* 桌機：主要頁平鋪＋更多（分組） */}
      <nav className="top-nav desktop-only" aria-label="主要導覽">
        {/* V9：主要頁也依組別分群（組間細分隔線＋群組名稱給讀屏），和「更多」選單的分組一致 */}
        {groups.map((g) => {
          const items = g.items.filter((it) => it.primary);
          if (!items.length) return null;
          return (
            <div key={g.name} className="top-nav-group" role="group" aria-label={g.name} title={g.name}>
              {items.map((it) => (
                <button key={it.page} type="button" data-open-tab className={isActive(it, activePage) ? "active" : ""}
                  aria-current={isActive(it, activePage) ? "page" : undefined} onClick={() => go(it.page)}>
                  {it.short || it.label}<Badge it={it} watchCount={watchCount} />
                </button>
              ))}
            </div>
          );
        })}
        <div className="nav-more-wrap" ref={moreRef}>
          <button type="button" className={`nav-more-btn ${secondaryActive ? "active" : ""}`}
            aria-expanded={moreOpen} aria-haspopup="menu" onClick={() => setMoreOpen((v) => !v)}>
            更多 ▾
          </button>
          {moreOpen && (
            <div className="nav-more-menu nav-more-grouped" role="menu">
              <GroupedMenu groups={groups} activePage={activePage} onGo={go} watchCount={watchCount} />
            </div>
          )}
        </div>
      </nav>

      <div className="header-right">
        <div className="desktop-only"><GlobalSearch onSelect={onSelectStock} /></div>
        <button type="button" className="icon-btn mobile-only" aria-label="搜尋股票" aria-expanded={mSearch}
          onClick={() => setMSearch((v) => !v)}>
          {mSearch ? "✕" : "🔍"}
        </button>
        <div className="desktop-only header-user">
          {username ? (
            <>
              <span className="user-email">{username}</span>
              <button type="button" className="logout-btn" onClick={onLogout}>登出</button>
            </>
          ) : (
            <button type="button" className="login-btn" onClick={onLogin}>登入 / 註冊</button>
          )}
        </div>
      </div>

      {/* 手機：搜尋列（標頭下方展開） */}
      {mSearch && (
        <div className="mobile-search-row mobile-only">
          <GlobalSearch autoFocus onSelect={(t) => { setMSearch(false); onSelectStock(t); }} />
        </div>
      )}

      {/* 手機：底部導覽列＋更多面板 */}
      <nav className="bottom-nav" aria-label="主要導覽">
        {MOBILE_TABS.map((p) => {
          const it = ALL_ITEMS.find((x) => x.page === p);
          const on = isActive(it, activePage);
          return (
            <button key={p} type="button" className={on ? "active" : ""} aria-current={on ? "page" : undefined} onClick={() => go(p)}>
              <span className="bottom-nav-icon" aria-hidden="true">{it.icon}</span>
              <span className="bottom-nav-label">{it.short || it.label}<Badge it={it} watchCount={watchCount} /></span>
            </button>
          );
        })}
        <button type="button" className={sheetOpen || (!MOBILE_TABS.some((p) => isActive(ALL_ITEMS.find((x) => x.page === p), activePage))) ? "active" : ""}
          aria-expanded={sheetOpen} onClick={() => setSheetOpen((v) => !v)}>
          <span className="bottom-nav-icon" aria-hidden="true">☰</span>
          <span className="bottom-nav-label">更多</span>
        </button>
      </nav>
      {sheetOpen && (
        <div className="nav-sheet-backdrop" onClick={() => setSheetOpen(false)}>
          <div className="nav-sheet" role="dialog" aria-label="所有頁面" onClick={(e) => e.stopPropagation()}>
            <GroupedMenu groups={groups} activePage={activePage} onGo={go} watchCount={watchCount} />
            <div className="nav-group nav-sheet-account">
              <div className="nav-group-title">帳號</div>
              {username ? (
                <>
                  <span className="nav-sheet-user">{username}</span>
                  <button type="button" onClick={() => { setSheetOpen(false); onLogout(); }}>登出</button>
                </>
              ) : (
                <button type="button" className="nav-sheet-login" onClick={() => { setSheetOpen(false); onLogin(); }}>登入 / 註冊</button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
