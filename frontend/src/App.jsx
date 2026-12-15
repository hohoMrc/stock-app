import { useState, useEffect, useRef } from "react";
import StockSearch from "./components/StockSearch";
import StockDetail from "./components/StockDetail";
import StockScreener from "./components/StockScreener";
import IndustryStocks from "./components/IndustryStocks";
import WatchList from "./components/WatchList";
import AuthModal from "./components/AuthModal";
import WatchNoteModal from "./components/WatchNoteModal";
import TradeValueRanking from "./components/TradeValueRanking";
import TradingTerminal from "./components/TradingTerminal";
import AdminPage from "./components/AdminPage";
import SystemMonitor from "./components/SystemMonitor";
import FuturesPage from "./components/FuturesPage";
import PaperTrading from "./components/PaperTrading";
import NewsPage from "./components/NewsPage";
import AlertsPage from "./components/AlertsPage";
import DividendCalendar from "./components/DividendCalendar";
import ClaudeTrader from "./components/ClaudeTrader";
import SignalOverview from "./components/SignalOverview";
import RevenuePage from "./components/RevenuePage";
import MarketOverview from "./components/MarketOverview";
import {
  fetchWatchlist, addWatch, removeWatch, updateWatchNote,
  getWatchlistGroups, renameWatchlistGroup, updateWatchlistGroup,
} from "./api";

const ADMIN_USERNAME = "hoholin";
import "./App.css";
import "./styles/ds-pages.css";   // D6：各頁套設計 token（要在 App.css 之後）

const DEFAULT_TICKERS = [
  "2330", "2303", "2454", "3711", "2379", "2344", "2408",
  "2317", "2357", "2308", "2382", "2395", "3008", "2301", "2327",
  "2412", "4904", "3045",
  "2882", "2881", "2891", "2886", "2884",
  "1301", "1303", "1326", "2002", "1101",
  "2481", "3588", "6168", "6226", "6243", "6573", "6834",
];

const INIT_FILTERS = {
  min_price: "", max_price: "",
  min_volume: "",
  min_market_cap: "", max_market_cap: "",
  min_capital: "",
  min_pe: "", max_pe: "",
  min_dividend_yield: "",
  min_weekly_change: "",
  near_ma: "", near_ma_pct: "3",
  pattern: "",
  custom_tickers: "",
};

// 網址 <-> 畫面狀態互轉，讓切頁會反映在網址上，重新整理/上一頁/下一頁才不會跳掉。
// 個股頁深層連結統一用 ?symbol=XXXX&scan=YYYY（從 TG 通知點進來，scan 決定預設顯示的均線）。
// R4：舊格式 ?ticker=XXXX 仍可開啟（相容已分享出去的連結），第一次同步網址時會被改寫成 symbol=。
function parseStateFromLocation() {
  const params = new URLSearchParams(window.location.search);
  const isSearchPage = ["search", "stock"].includes(params.get("page"));
  const ticker = isSearchPage ? null : (params.get("symbol") || params.get("ticker"));
  const industry = params.get("industry");
  if (ticker) {
    return {
      activePage: "detail", selectedTicker: ticker,
      selectedTickerContext: params.get("scan") || null,
      selectedIndustry: null, paperPrefillTicker: null,
    };
  }
  if (industry) {
    return {
      activePage: "industry", selectedTicker: null, selectedTickerContext: null,
      selectedIndustry: {
        name: industry,
        excludeTicker: params.get("exclude") || null,
        useParent: params.get("parent") === "1",
      },
      paperPrefillTicker: null,
    };
  }
  // L2：個股查詢頁深連結，重新整理／分享連結都能還原該檔（page=stock 為別名）
  if (isSearchPage) {
    return {
      activePage: "search", selectedTicker: null, selectedTickerContext: null,
      selectedIndustry: null, paperPrefillTicker: null,
      searchPageTicker: params.get("symbol") || null,
    };
  }
  if (params.get("page") === "paper" && params.get("paperTicker")) {
    return {
      activePage: "paper", selectedTicker: null, selectedTickerContext: null,
      selectedIndustry: null, paperPrefillTicker: params.get("paperTicker"),
    };
  }
  return {
    activePage: params.get("page") || "dashboard",
    selectedTicker: null, selectedTickerContext: null,
    selectedIndustry: null, paperPrefillTicker: null,
  };
}

function buildUrlFromState(s) {
  const params = new URLSearchParams();
  if (s.activePage === "detail" && s.selectedTicker) {
    params.set("symbol", s.selectedTicker);
    if (s.selectedTickerContext) params.set("scan", s.selectedTickerContext);
  } else if (s.activePage === "industry" && s.selectedIndustry) {
    params.set("page", "industry");
    params.set("industry", s.selectedIndustry.name);
    if (s.selectedIndustry.excludeTicker) params.set("exclude", s.selectedIndustry.excludeTicker);
    if (s.selectedIndustry.useParent) params.set("parent", "1");
  } else if (s.activePage === "search" && s.searchPageTicker) {
    params.set("page", "search");
    params.set("symbol", s.searchPageTicker);
  } else if (s.activePage === "paper" && s.paperPrefillTicker) {
    params.set("page", "paper");
    params.set("paperTicker", s.paperPrefillTicker);
  } else {
    params.set("page", s.activePage);
  }
  const qs = params.toString();
  return qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
}

const SITE_NAME = "台股分析";
const PAGE_TITLES = {
  dashboard: "大盤狀態", terminal: "看盤", futures: "台指期", ranking: "成交值排行",
  search: "個股查詢", screener: "選股篩選", watchlist: "自選清單", paper: "模擬下單",
  alerts: "提醒", dividends: "除權息", news: "新聞", "claude-trader": "Claude 自動交易",
  "signal-overview": "策略成績單", revenue: "月營收佈告欄", admin: "管理", monitor: "監控",
};

// 滑鼠中鍵點股票/產業列時設成 true：handleSelectStock/handleSelectIndustry 看到就改開新分頁，不在原頁跳轉
let openInNewTabPending = false;
// 中鍵點到這些元素不處理，避免誤觸「移除」「取消委託」之類的動作；
// 純粹進個股頁的按鈕（如排行榜「查看」）加 data-open-tab 屬性放行
const INTERACTIVE_SELECTOR = "button, a, input, select, textarea, label, [role=button]";
const OPEN_TAB_SELECTOR = "[data-open-tab]";

export default function App() {
  const initialNavState = parseStateFromLocation();
  const [activePage, setActivePage] = useState(initialNavState.activePage);
  const [scorecardFocus, setScorecardFocus] = useState(null);   // 從選股頁點「成績單 ↗」要捲到哪個策略
  const [selectedTicker, setSelectedTicker] = useState(initialNavState.selectedTicker);
  const [selectedTickerContext, setSelectedTickerContext] = useState(initialNavState.selectedTickerContext);
  const [selectedIndustry, setSelectedIndustry] = useState(initialNavState.selectedIndustry);
  // 個股查詢頁：搜尋框跟查詢結果放同一頁，不用跳到「detail」頁再按返回才能查下一檔
  const [searchPageTicker, setSearchPageTicker] = useState(initialNavState.searchPageTicker ?? null);
  // S6：個股查詢送出後、結果回來前，舊結果淡化並標示查詢中
  const [searchPending, setSearchPending] = useState(false);
  const [pageHistory, setPageHistory] = useState([]);
  const [paperPrefillTicker, setPaperPrefillTicker] = useState(initialNavState.paperPrefillTicker);

  // 每次切頁狀態變動就同步進網址（第一次進頁時只 replace，不佔用一筆歷史記錄）
  const isFirstNavSync = useRef(true);
  useEffect(() => {
    const navState = { activePage, selectedTicker, selectedTickerContext, selectedIndustry, paperPrefillTicker, searchPageTicker };
    const url = buildUrlFromState(navState);
    if (isFirstNavSync.current) {
      isFirstNavSync.current = false;
      window.history.replaceState(navState, "", url);
      return;
    }
    if (url !== window.location.pathname + window.location.search) {
      window.history.pushState(navState, "", url);
    }
  }, [activePage, selectedTicker, selectedTickerContext, selectedIndustry, paperPrefillTicker, searchPageTicker]);

  // L1：分頁標題。個股頁先放代號，StockDetail 載入股名後改成「台積電 2330｜台股分析」
  useEffect(() => {
    const t = activePage === "detail" ? selectedTicker : activePage === "search" ? searchPageTicker : null;
    if (t) { document.title = `${t}｜${SITE_NAME}`; return; }
    const name = activePage === "industry" && selectedIndustry ? `${selectedIndustry.name} 產業` : PAGE_TITLES[activePage];
    document.title = name ? `${name}｜${SITE_NAME}` : SITE_NAME;
  }, [activePage, selectedTicker, searchPageTicker, selectedIndustry]);

  // 瀏覽器上一頁/下一頁：從 history state 還原（沒有 state 代表更早的紀錄，退回用網址自己解析）
  useEffect(() => {
    const onPopState = (e) => {
      const s = e.state || parseStateFromLocation();
      setActivePage(s.activePage);
      setSelectedTicker(s.selectedTicker ?? null);
      setSelectedTickerContext(s.selectedTickerContext ?? null);
      setSelectedIndustry(s.selectedIndustry ?? null);
      setPaperPrefillTicker(s.paperPrefillTicker ?? null);
      // 本機還原行為：回到沒帶 symbol 的查詢頁時保留上一檔，不清空
      if (s.searchPageTicker) setSearchPageTicker(s.searchPageTicker);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // 篩選頁狀態提升，切頁後不遺失
  const [screenerFilters, setScreenerFilters] = useState(INIT_FILTERS);
  const [screenerResults, setScreenerResults] = useState([]);
  const [screenerSearched, setScreenerSearched] = useState(false);
  const [screenerAutoScan, setScreenerAutoScan] = useState(null);

  // 選股篩選點格子快速查看個股：右側滑出面板，不跳轉頁面、不影響篩選結果
  const [quickView, setQuickView] = useState(null); // { ticker, context } | null
  const openQuickView  = (ticker, context = null) => setQuickView({ ticker, context });
  const closeQuickView = () => setQuickView(null);
  // 手機版面板內上一檔/下一檔：在目前的篩選結果清單裡移動，不用關掉面板再點下一格
  const quickViewIndex = quickView ? screenerResults.findIndex((r) => r.ticker === quickView.ticker) : -1;
  const quickViewPrev = () => {
    if (quickViewIndex > 0) setQuickView({ ticker: screenerResults[quickViewIndex - 1].ticker, context: quickView.context });
  };
  const quickViewNext = () => {
    if (quickViewIndex >= 0 && quickViewIndex < screenerResults.length - 1) {
      setQuickView({ ticker: screenerResults[quickViewIndex + 1].ticker, context: quickView.context });
    }
  };

  // 帳號狀態
  const [username, setUsername] = useState(() => localStorage.getItem("username") || null);
  const [showAuth, setShowAuth] = useState(false);
  const [authExpired, setAuthExpired] = useState(false); // 是否是因為token過期才自動彈出登入視窗
  const [pendingWatch, setPendingWatch] = useState(null); // 等待填備注的 ticker
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef(null);

  const logout = () => {
    localStorage.removeItem("token");
    localStorage.removeItem("username");
    setUsername(null);
    setWatchlist([]);
    setWatchNotes({});
  };

  // token 過期/無效時（api.js 攔截器偵測到後端那句「Token 無效或已過期」），
  // 自動登出並彈出登入視窗，不用讓使用者自己意會那句錯誤訊息代表要重新登入。
  useEffect(() => {
    const onAuthExpired = () => {
      logout();
      setAuthExpired(true);
      setShowAuth(true);
    };
    window.addEventListener("auth:expired", onAuthExpired);
    return () => window.removeEventListener("auth:expired", onAuthExpired);
  }, []);

  // 自選清單（登入後從後端同步，否則用 localStorage）
  const [watchlist, setWatchlist] = useState(() => {
    try { return JSON.parse(localStorage.getItem("watchlist") || "[]"); }
    catch { return []; }
  });
  const [watchNotes, setWatchNotes] = useState({});
  const [watchAddedAt, setWatchAddedAt] = useState({});
  const [watchGroups, setWatchGroups] = useState([]);           // [{group_id, name}]，固定10組
  const [watchGroupByTicker, setWatchGroupByTicker] = useState({});

  useEffect(() => {
    if (username) {
      fetchWatchlist()
        .then((res) => {
          setWatchlist(res.data.tickers);
          setWatchNotes(res.data.notes || {});
          setWatchAddedAt(res.data.added_at || {});
          setWatchGroupByTicker(res.data.groups_by_ticker || {});
        })
        .catch(() => {});
      getWatchlistGroups()
        .then((res) => setWatchGroups(res.data.groups || []))
        .catch(() => {});
    } else {
      localStorage.setItem("watchlist", JSON.stringify(watchlist));
    }
  }, [username]);

  useEffect(() => {
    const handler = (e) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target)) setMoreMenuOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleUpdateNote = async (ticker, note) => {
    setWatchNotes((prev) => ({ ...prev, [ticker]: note }));
    try { await updateWatchNote(ticker, note); } catch { /* ignore */ }
  };

  const toggleWatch = async (ticker) => {
    if (!username) { setShowAuth(true); return; }
    const has = watchlist.includes(ticker);
    if (has) {
      // 移除：直接執行
      setWatchlist((prev) => prev.filter((t) => t !== ticker));
      setWatchNotes((prev) => { const n = { ...prev }; delete n[ticker]; return n; });
      try { await removeWatch(ticker); } catch {
        setWatchlist((prev) => [...prev, ticker]);
      }
    } else {
      // 加入：先彈備注視窗
      setPendingWatch(ticker);
    }
  };

  const confirmAddWatch = async (ticker, note, groupId = 1) => {
    setPendingWatch(null);
    setWatchlist((prev) => [...prev, ticker]);
    setWatchAddedAt((prev) => ({ ...prev, [ticker]: Date.now() / 1000 }));
    setWatchGroupByTicker((prev) => ({ ...prev, [ticker]: groupId }));
    if (note) setWatchNotes((prev) => ({ ...prev, [ticker]: note }));
    try {
      await addWatch(ticker, groupId);
    } catch {
      // addWatch 失敗才 rollback
      setWatchlist((prev) => prev.filter((t) => t !== ticker));
      setWatchNotes((prev) => { const n = { ...prev }; delete n[ticker]; return n; });
      setWatchGroupByTicker((prev) => { const n = { ...prev }; delete n[ticker]; return n; });
      return;
    }
    // 備注儲存失敗不影響加入
    if (note) {
      try { await updateWatchNote(ticker, note); } catch { /* ignore */ }
    }
  };

  const renameWatchGroup = async (groupId, name) => {
    setWatchGroups((prev) => prev.map((g) => g.group_id === groupId ? { ...g, name } : g));
    try { await renameWatchlistGroup(groupId, name); } catch { /* ignore */ }
  };

  const moveWatchGroup = async (ticker, groupId) => {
    const prevGroupId = watchGroupByTicker[ticker];
    setWatchGroupByTicker((prev) => ({ ...prev, [ticker]: groupId }));
    try { await updateWatchlistGroup(ticker, groupId); } catch {
      setWatchGroupByTicker((prev) => ({ ...prev, [ticker]: prevGroupId }));
    }
  };

  const goBack = () => {
    setPageHistory((prev) => {
      const history = [...prev];
      const target = history.pop() || "search";
      setActivePage(target);
      return history;
    });
  };

  // 中鍵開新分頁：各列表只綁 onClick（中鍵不會觸發 click），所以在這裡攔 auxclick，
  // 標記後對同一個元素補發一次 click，讓原本的 onClick → onSelect 流程照跑，最後在 handleSelect* 分流
  useEffect(() => {
    const isPlainTarget = (e) => e.button === 1 && e.target instanceof Element
      && (!e.target.closest(INTERACTIVE_SELECTOR) || e.target.closest(OPEN_TAB_SELECTOR));
    const onMouseDown = (e) => { if (isPlainTarget(e)) e.preventDefault(); };   // 擋掉 Windows 中鍵自動捲動
    const onAuxClick = (e) => {
      if (!isPlainTarget(e)) return;
      e.preventDefault();
      openInNewTabPending = true;
      try {
        e.target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      } finally {
        openInNewTabPending = false;
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("auxclick", onAuxClick);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("auxclick", onAuxClick);
    };
  }, []);

  const openInNewTab = (navState) => {
    window.open(buildUrlFromState(navState), "_blank", "noopener");
  };

  const handleSelectStock = (ticker, context = null) => {
    if (openInNewTabPending) {
      openInNewTab({ activePage: "detail", selectedTicker: ticker, selectedTickerContext: context });
      return;
    }
    setSelectedTicker(ticker);
    setSelectedTickerContext(context);
    setPageHistory((prev) => [...prev, activePage]);
    setActivePage("detail");
  };

  const handleSelectIndustry = (industry, fromTicker, useParent = false) => {
    if (openInNewTabPending) {
      openInNewTab({ activePage: "industry", selectedIndustry: { name: industry, excludeTicker: fromTicker, useParent } });
      return;
    }
    setSelectedIndustry({ name: industry, excludeTicker: fromTicker, useParent });
    setPageHistory((prev) => [...prev, activePage]);
    setActivePage("industry");
  };

  // ticker 為 null 時代表從導覽列直接進入，不帶入任何股票
  const goToPaperTrading = (ticker = null) => {
    if (openInNewTabPending) {
      openInNewTab({ activePage: "paper", paperPrefillTicker: ticker });
      return;
    }
    setPaperPrefillTicker(ticker);
    setActivePage("paper");
  };

  // 導覽列切頁：中鍵點擊時改開新分頁
  const goPage = (page) => {
    if (openInNewTabPending) {
      openInNewTab({ activePage: page });
      return;
    }
    setActivePage(page);
  };

  return (
    <div className="app">
      <header className="header">
        <h1 onClick={() => goPage("dashboard")}>台股分析工具</h1>

        {/* 桌機版：帳號區 + 導覽 */}
        <div className="header-right desktop-only">
          {username ? (
            <div className="user-info">
              <span className="user-email">{username}</span>
              <button className="logout-btn" onClick={logout}>登出</button>
            </div>
          ) : (
            <button className="login-btn" onClick={() => setShowAuth(true)}>登入 / 註冊</button>
          )}
        </div>
        <nav className="top-nav desktop-only">
          <button
            className={activePage === "dashboard" ? "active" : ""}
            data-open-tab onClick={() => goPage("dashboard")}
          >
            大盤狀態
          </button>
          <button
            className={activePage === "terminal" ? "active" : ""}
            data-open-tab onClick={() => goPage("terminal")}
          >
            看盤
          </button>
          <button
            className={activePage === "futures" ? "active" : ""}
            data-open-tab onClick={() => goPage("futures")}
          >
            台指期
          </button>
          <button
            className={activePage === "ranking" ? "active" : ""}
            data-open-tab onClick={() => goPage("ranking")}
          >
            排行榜
          </button>
          <button
            className={["search", "detail", "industry"].includes(activePage) ? "active" : ""}
            data-open-tab onClick={() => goPage("search")}
          >
            個股查詢
          </button>
          <button
            className={activePage === "screener" ? "active" : ""}
            data-open-tab onClick={() => goPage("screener")}
          >
            選股篩選
          </button>
          <button
            className={activePage === "watchlist" ? "active" : ""}
            data-open-tab onClick={() => goPage("watchlist")}
          >
            自選清單
            {watchlist.length > 0 && (
              <span className="watch-count">{watchlist.length}</span>
            )}
          </button>
          <button
            className={activePage === "paper" ? "active" : ""}
            data-open-tab onClick={() => goToPaperTrading()}
          >
            模擬下單
          </button>
          <div className="nav-more-wrap" ref={moreMenuRef}>
            <button
              className={`nav-more-btn ${["alerts", "dividends", "news", "claude-trader", "signal-overview"].includes(activePage) ? "active" : ""}`}
              onClick={() => setMoreMenuOpen((v) => !v)}
            >
              更多 ▾
            </button>
            {moreMenuOpen && (
              <div className="nav-more-menu">
                <button
                  className={activePage === "alerts" ? "active" : ""}
                  data-open-tab onClick={() => { goPage("alerts"); setMoreMenuOpen(false); }}
                >
                  提醒
                </button>
                <button
                  className={activePage === "dividends" ? "active" : ""}
                  data-open-tab onClick={() => { goPage("dividends"); setMoreMenuOpen(false); }}
                >
                  除權息
                </button>
                <button
                  className={activePage === "news" ? "active" : ""}
                  data-open-tab onClick={() => { goPage("news"); setMoreMenuOpen(false); }}
                >
                  新聞
                </button>
                <button
                  className={activePage === "claude-trader" ? "active" : ""}
                  data-open-tab onClick={() => { goPage("claude-trader"); setMoreMenuOpen(false); }}
                >
                  Claude自動交易
                </button>
                <button
                  className={activePage === "signal-overview" ? "active" : ""}
                  data-open-tab onClick={() => { goPage("signal-overview"); setMoreMenuOpen(false); }}
                >
                  策略成績單
                </button>
                <button
                  className={activePage === "revenue" ? "active" : ""}
                  data-open-tab onClick={() => { goPage("revenue"); setMoreMenuOpen(false); }}
                >
                  月營收佈告欄
                </button>
              </div>
            )}
          </div>
          {username === ADMIN_USERNAME && (
            <button
              className={activePage === "admin" ? "active" : ""}
              data-open-tab onClick={() => goPage("admin")}
            >
              管理
            </button>
          )}
          {username === ADMIN_USERNAME && (
            <button
              className={activePage === "monitor" ? "active" : ""}
              data-open-tab onClick={() => goPage("monitor")}
            >
              監控
            </button>
          )}
        </nav>

        {/* 手機版：漢堡按鈕 */}
        <button
          className="hamburger-btn mobile-only"
          onClick={() => setMenuOpen((v) => !v)}
          aria-label="選單"
        >
          {menuOpen ? "✕" : "☰"}
        </button>

        {/* 手機版：展開選單 */}
        {menuOpen && (
          <div className="mobile-menu" onClick={() => setMenuOpen(false)}>
            <button
              className={activePage === "dashboard" ? "active" : ""}
              onClick={() => setActivePage("dashboard")}
            >大盤狀態</button>
            <button
              className={activePage === "terminal" ? "active" : ""}
              onClick={() => setActivePage("terminal")}
            >看盤</button>
            <button
              className={["search", "detail", "industry"].includes(activePage) ? "active" : ""}
              onClick={() => setActivePage("search")}
            >個股查詢</button>
            <button
              className={activePage === "screener" ? "active" : ""}
              onClick={() => setActivePage("screener")}
            >選股篩選</button>
            <button
              className={activePage === "news" ? "active" : ""}
              onClick={() => setActivePage("news")}
            >新聞</button>
            <button
              className={activePage === "watchlist" ? "active" : ""}
              onClick={() => setActivePage("watchlist")}
            >
              自選清單{watchlist.length > 0 && <span className="watch-count">{watchlist.length}</span>}
            </button>
            <button
              className={activePage === "ranking" ? "active" : ""}
              onClick={() => setActivePage("ranking")}
            >成交值排行</button>
            <button
              className={activePage === "futures" ? "active" : ""}
              onClick={() => setActivePage("futures")}
            >台指期</button>
            <button
              className={activePage === "paper" ? "active" : ""}
              onClick={() => goToPaperTrading()}
            >模擬下單</button>
            <button
              className={activePage === "alerts" ? "active" : ""}
              onClick={() => setActivePage("alerts")}
            >提醒</button>
            <button
              className={activePage === "dividends" ? "active" : ""}
              onClick={() => setActivePage("dividends")}
            >除權息</button>
            <button
              className={activePage === "claude-trader" ? "active" : ""}
              onClick={() => setActivePage("claude-trader")}
            >Claude自動交易</button>
            <button
              className={activePage === "signal-overview" ? "active" : ""}
              onClick={() => setActivePage("signal-overview")}
            >策略成績單</button>
            <button
              className={activePage === "revenue" ? "active" : ""}
              onClick={() => setActivePage("revenue")}
            >月營收佈告欄</button>
            {username === ADMIN_USERNAME && (
              <button
                className={activePage === "admin" ? "active" : ""}
                onClick={() => setActivePage("admin")}
              >管理</button>
            )}
            {username === ADMIN_USERNAME && (
              <button
                className={activePage === "monitor" ? "active" : ""}
                onClick={() => setActivePage("monitor")}
              >監控</button>
            )}
            <div className="mobile-menu-divider" />
            {username ? (
              <>
                <span className="mobile-menu-user">{username}</span>
                <button className="mobile-menu-logout" onClick={logout}>登出</button>
              </>
            ) : (
              <button className="mobile-menu-login" onClick={() => setShowAuth(true)}>登入 / 註冊</button>
            )}
          </div>
        )}
      </header>

      <main className={`main${activePage === "terminal" ? " main-terminal" : ""}${activePage === "futures" ? " main-wide" : ""}`}>
        {activePage === "dashboard" && (
          <MarketOverview
            onSelect={(t) => handleSelectStock(t)}
            onSelectIndustry={(ind) => handleSelectIndustry(ind, null, true)}
            onNavigate={(p, scan) => {
              if (scan) setScreenerAutoScan(scan);
              setActivePage(p);
            }}
          />
        )}
        {activePage === "search" && (
          <>
            <StockSearch hasResult={!!searchPageTicker} onSelect={(t) => setSearchPageTicker(t)} onFail={() => setSearchPageTicker(null)} onPending={setSearchPending} />
            {searchPageTicker && (
              <div className={`sd-result ${searchPending ? "is-pending" : ""}`} aria-busy={searchPending}>
              {searchPending && <div className="sd-pending-badge" role="status">查詢中…</div>}
              <StockDetail
                setDocTitle
                ticker={searchPageTicker}
                scanContext={null}
                onBack={null}
                onIndustry={handleSelectIndustry}
                watchlist={watchlist}
                onToggleWatch={toggleWatch}
                onPaperTrade={goToPaperTrading}
                username={username}
                onRequireLogin={() => setShowAuth(true)}
              />
              </div>
            )}
          </>
        )}
        {activePage === "detail" && selectedTicker && (
          <StockDetail
            setDocTitle
            ticker={selectedTicker}
            scanContext={selectedTickerContext}
            onBack={goBack}
            onIndustry={handleSelectIndustry}
            watchlist={watchlist}
            onToggleWatch={toggleWatch}
            onPaperTrade={goToPaperTrading}
            username={username}
            onRequireLogin={() => setShowAuth(true)}
          />
        )}
        {activePage === "industry" && selectedIndustry && (
          <IndustryStocks
            industry={selectedIndustry.name}
            excludeTicker={selectedIndustry.excludeTicker}
            useParent={selectedIndustry.useParent}
            onSelect={(t) => handleSelectStock(t)}
            onBack={goBack}
          />
        )}
        {activePage === "watchlist" && (
          <WatchList
            watchlist={watchlist}
            watchNotes={watchNotes}
            watchAddedAt={watchAddedAt}
            watchGroups={watchGroups}
            watchGroupByTicker={watchGroupByTicker}
            onRemove={toggleWatch}
            onAdd={(t) => { if (!watchlist.includes(t)) toggleWatch(t); }}
            onSelect={(t) => handleSelectStock(t)}
            onUpdateNote={handleUpdateNote}
            onRenameGroup={renameWatchGroup}
            onMoveGroup={moveWatchGroup}
          />
        )}
        {activePage === "ranking" && (
          <TradeValueRanking
            onSelect={(t) => handleSelectStock(t)}
            onSelectIndustry={(ind) => handleSelectIndustry(ind, null, true)}
          />
        )}
        {activePage === "terminal" && (
          <TradingTerminal watchlist={watchlist} onToggleWatch={toggleWatch} username={username} onSelect={(t) => handleSelectStock(t)} />
        )}
        {activePage === "futures" && (
          <FuturesPage
            username={username}
            onRequireLogin={() => setShowAuth(true)}
            onNavigate={(p) => setActivePage(p)}
          />
        )}
        {activePage === "news" && <NewsPage onSelectStock={handleSelectStock} />}
        {activePage === "alerts" && (
          <AlertsPage
            username={username}
            onRequireLogin={() => setShowAuth(true)}
            onSelect={(t) => handleSelectStock(t)}
          />
        )}
        {activePage === "dividends" && (
          <DividendCalendar onSelect={(t) => handleSelectStock(t)} />
        )}
        {activePage === "claude-trader" && <ClaudeTrader onSelect={(t) => handleSelectStock(t)} />}
        {activePage === "signal-overview" && <SignalOverview focus={scorecardFocus} />}
        {activePage === "revenue" && (
          <RevenuePage watchlist={watchlist} onSelect={(t) => handleSelectStock(t)} />
        )}
        {activePage === "paper" && (
          <PaperTrading
            username={username}
            onRequireLogin={() => setShowAuth(true)}
            prefillTicker={paperPrefillTicker}
            onSelectStock={(t) => handleSelectStock(t)}
          />
        )}
        {activePage === "admin" && username === ADMIN_USERNAME && (
          <AdminPage />
        )}
        {activePage === "monitor" && username === ADMIN_USERNAME && (
          <SystemMonitor />
        )}

        {/* 保持 DOM 存在（display:none 效果），避免切頁時狀態消失 */}
        <div style={{ display: activePage === "screener" ? "block" : "none" }}>
          <StockScreener
            filters={screenerFilters}
            setFilters={setScreenerFilters}
            results={screenerResults}
            setResults={setScreenerResults}
            searched={screenerSearched}
            setSearched={setScreenerSearched}
            onSelect={openQuickView}
            autoScan={screenerAutoScan}
            onAutoScanHandled={() => setScreenerAutoScan(null)}
            active={activePage === "screener"}
            onOpenScorecard={(scanType) => { setScorecardFocus(scanType); setActivePage("signal-overview"); }}
          />
        </div>
      </main>

      {/* M3：全站共用頁尾——資料來源彙總＋免責聲明 */}
      <footer className={`site-footer${activePage === "terminal" ? " site-footer-terminal" : ""}`}>
        <p className="site-footer-disclaimer">本站資訊僅供參考，非投資建議；投資前請自行判斷並承擔風險。</p>
        <p className="site-footer-sources">
          資料來源：富邦 Fugle（即時報價）、臺灣證券交易所、證券櫃檯買賣中心、臺灣期貨交易所、公開資訊觀測站（月營收）、鉅亨網／中央社（新聞）；大盤與新聞的 AI 摘要由 Groq 語言模型產生，可能有誤。
        </p>
      </footer>

      {quickView && (
        <div className="quickview-overlay" onClick={closeQuickView}>
          <div className="quickview-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="quickview-topbar">
              <button
                className="quickview-nav-btn"
                onClick={quickViewPrev}
                disabled={quickViewIndex <= 0}
              >‹ 上一檔</button>
              <button className="quickview-close" onClick={closeQuickView} title="關閉" aria-label="關閉快速查看">✕</button>
              <button
                className="quickview-nav-btn"
                onClick={quickViewNext}
                disabled={quickViewIndex < 0 || quickViewIndex >= screenerResults.length - 1}
              >下一檔 ›</button>
            </div>
            <StockDetail
              ticker={quickView.ticker}
              scanContext={quickView.context}
              onBack={closeQuickView}
              onIndustry={(industry, fromTicker, useParent) => {
                closeQuickView();
                handleSelectIndustry(industry, fromTicker, useParent);
              }}
              watchlist={watchlist}
              onToggleWatch={toggleWatch}
              onPaperTrade={(t) => { closeQuickView(); goToPaperTrading(t); }}
              username={username}
              onRequireLogin={() => setShowAuth(true)}
            />
          </div>
        </div>
      )}

      {showAuth && (
        <AuthModal
          message={authExpired ? "登入已過期，請重新登入" : null}
          onSuccess={(name) => { setUsername(name); setShowAuth(false); setAuthExpired(false); }}
          onClose={() => { setShowAuth(false); setAuthExpired(false); }}
        />
      )}

      {pendingWatch && (
        <WatchNoteModal
          ticker={pendingWatch}
          groups={watchGroups}
          onConfirm={confirmAddWatch}
          onCancel={() => setPendingWatch(null)}
        />
      )}

      {/* 手機底部導覽列 */}
      <nav className="bottom-nav">
        <button
          className={activePage === "terminal" ? "active" : ""}
          onClick={() => setActivePage("terminal")}
        >
          <span className="bottom-nav-icon">📺</span>
          <span className="bottom-nav-label">看盤</span>
        </button>
        <button
          className={activePage === "ranking" ? "active" : ""}
          onClick={() => setActivePage("ranking")}
        >
          <span className="bottom-nav-icon">🏆</span>
          <span className="bottom-nav-label">排行</span>
        </button>
        <button
          className={["search", "detail", "industry"].includes(activePage) ? "active" : ""}
          onClick={() => setActivePage("search")}
        >
          <span className="bottom-nav-icon">🔍</span>
          <span className="bottom-nav-label">個股</span>
        </button>
        <button
          className={activePage === "screener" ? "active" : ""}
          onClick={() => setActivePage("screener")}
        >
          <span className="bottom-nav-icon">📊</span>
          <span className="bottom-nav-label">篩選</span>
        </button>
        <button
          className={activePage === "watchlist" ? "active" : ""}
          onClick={() => setActivePage("watchlist")}
        >
          <span className="bottom-nav-icon">⭐</span>
          <span className="bottom-nav-label">
            自選{watchlist.length > 0 && <span className="watch-count">{watchlist.length}</span>}
          </span>
        </button>
        <button
          className={activePage === "paper" ? "active" : ""}
          onClick={() => goToPaperTrading()}
        >
          <span className="bottom-nav-icon">💰</span>
          <span className="bottom-nav-label">下單</span>
        </button>
      </nav>
    </div>
  );
}
