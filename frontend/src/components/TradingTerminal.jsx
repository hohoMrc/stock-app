import { useState, useEffect, useRef, useMemo } from "react";
import { LineChart, Line, BarChart, Bar, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine } from "recharts";
import CandlestickChart from "./CandlestickChart";
import { getTradeValueRanking, getTurnoverRanking, getHistory, getOrderbook, getTrades, getPaperPositions, getWatchlistQuotes, getIntradayChart, getStockLiveQuote, getIntradayCandles } from "../api";
import { isTradingHours } from "../marketHours";
import { mergeLiveBar, mergeIntradayBars } from "../chartUtils";
import { dirClass } from "../priceDir";
import TerminalStatusBar from "./TerminalStatusBar";
import { twToday } from "./market/marketStatus";

const WS_BASE = (import.meta.env.VITE_API_BASE_URL || "http://localhost:8000")
  .replace(/^http/, "ws");

// 分時圖時間軸固定畫到收盤（09:00~13:30），不要隨資料進來越畫越長，
// 還沒到的時間點補空值，recharts 遇到 null 自然留白不畫。
function padIntradayToFullDay(intradayData) {
  const map = new Map(intradayData.map((d) => [d.time, d]));
  const lastRealTime = intradayData.length ? intradayData[intradayData.length - 1].time : null;
  const result = [];
  let lastKnown = null;
  for (let mins = 9 * 60; mins <= 13 * 60 + 30; mins++) {
    const time = `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
    const existing = map.get(time);
    if (existing) {
      lastKnown = existing;
      result.push(existing);
    } else if (lastRealTime != null && time <= lastRealTime) {
      // 已經過去的時間但沒有K棒（例如漲停/跌停鎖死沒成交），價格維持前一筆不變、量為0，
      // 不能留空值，不然 recharts 遇到 null 會斷線，看起來像斷點虛線。
      result.push(lastKnown ? { time, price: lastKnown.price, average: lastKnown.average, volume: 0 } : { time, price: null, average: null, volume: null });
    } else {
      // 還沒到的時間，維持空白讓線不要畫過去
      result.push({ time, price: null, average: null, volume: null });
    }
  }
  return result;
}

const INTERVAL_CONFIG = {
  "1m":  { fetchPeriod: "5d",  defaultPeriod: "1d",  periods: ["1d", "3d", "5d"] },
  "5m":  { fetchPeriod: "1mo", defaultPeriod: "5d",  periods: ["3d", "5d", "1mo"] },
  "15m": { fetchPeriod: "1mo", defaultPeriod: "5d",  periods: ["3d", "5d", "1mo"] },
  "60m": { fetchPeriod: "3mo", defaultPeriod: "5d",  periods: ["5d", "1mo", "3mo"] },
  "1d":  { fetchPeriod: "1y",  defaultPeriod: "3mo", periods: ["1mo", "3mo", "6mo", "1y"] },
  "1wk": { fetchPeriod: "2y",  defaultPeriod: "1y",  periods: ["3mo", "6mo", "1y", "2y"] },
  "1mo": { fetchPeriod: "5y",  defaultPeriod: "2y",  periods: ["1y", "2y", "5y"] },
};

const PERIOD_LABELS = {
  "1d": "1日", "3d": "3日", "5d": "5天",
  "1mo": "1月", "3mo": "3月", "6mo": "6月",
  "1y": "1年", "2y": "2年", "5y": "5年",
};

const INTERVAL_LABELS = {
  "1m": "1分", "5m": "5分", "15m": "15分",
  "60m": "60分", "1d": "日K", "1wk": "週K", "1mo": "月K",
};

export default function TradingTerminal({ watchlist = [], onToggleWatch, username, onSelect }) {
  const [activeTab, setActiveTab]       = useState("value");
  const [listData, setListData]         = useState({ value: [], turnover: [] });
  const [listLoading, setListLoading]   = useState({ value: false, turnover: false });
  const [listUpdatedAt, setListUpdatedAt] = useState({ value: null, turnover: null });
  const loaded = useRef({ value: false, turnover: false });
  const [listWsKey, setListWsKey] = useState(0);   // 遞增觸發排行清單 WebSocket 重連
  const listWsRef = useRef(null);

  const [holdings, setHoldings]               = useState([]);
  const [holdingsLoading, setHoldingsLoading] = useState(false);
  const holdingsLoaded = useRef(false);

  const [watchQuotes, setWatchQuotes]   = useState([]);
  const [watchLoading, setWatchLoading] = useState(false);

  const [selected, setSelected]         = useState(null); // { ticker, name, close, change, change_pct }
  const [chartData, setChartData]       = useState([]);
  const [chartInterval, setChartInterval] = useState("1d");
  const [chartPeriod, setChartPeriod]   = useState("3mo");
  const [chartLoading, setChartLoading] = useState(false);
  const chartPollRef                    = useRef(null);
  const [orderbook, setOrderbook]       = useState({ best_bids: [], best_asks: [] });
  const [trades, setTrades]             = useState([]);
  const [obLoading, setObLoading]       = useState(false);
  const [wsKey, setWsKey]               = useState(0);   // 遞增觸發 WebSocket 重連
  const [selLive, setSelLive]           = useState(null);   // X4：選中個股的最新成交（左右共用）
  // U3：個股 WebSocket 連線狀態，斷線時明講「顯示 HH:MM:SS 最後資料」而不是靜默凍結
  const [conn, setConn]                 = useState({ state: "idle", lastAt: null });
  const wsRef                           = useRef(null);
  const [obTab, setObTab]               = useState("book"); // "book" | "trades"
  const [intradayData, setIntradayData] = useState([]);
  // "loading"：還在抓（顯示載入中，不能寫「今日尚無分時資料」誤導）；"done"：抓完；"error"：抓失敗
  const [intradayStatus, setIntradayStatus] = useState("loading");
  const intradayPollRef                 = useRef(null);

  // 手機版：顯示哪個面板 ("list" 名單 | "quote" 個股行情 | "kline" 個股K線)
  const [mobileView, setMobileView] = useState("list");
  // 手機版行情頁另外排版（走勢在上、五檔在下），桌機維持原本左下區塊，用 JS 判斷才不會兩邊都 render
  const [isMobile, setIsMobile] = useState(() => window.matchMedia("(max-width: 640px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 640px)");
    const onChange = (e) => setIsMobile(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // ── 可拖曳分隔線（控制右側寬度，左側 flex:1 自然伸縮）────────────────
  const [rightWidth, setRightWidth] = useState(560);
  const wrapRef      = useRef(null);
  const rightRef     = useRef(null);
  const isDragging   = useRef(false);
  const dragStartX   = useRef(0);

  const dragStartRW  = useRef(560);

  const onDividerDown = (e) => {
    isDragging.current  = true;
    dragStartX.current  = e.clientX;
    dragStartRW.current = rightRef.current?.getBoundingClientRect().width ?? 560;
    document.body.style.cursor     = "col-resize";
    document.body.style.userSelect = "none";
    e.preventDefault();
  };

  useEffect(() => {
    const onMove = (e) => {
      if (!isDragging.current || !wrapRef.current) return;
      const dx    = e.clientX - dragStartX.current;
      const total = wrapRef.current.getBoundingClientRect().width;
      // 向右拖 → 右側縮小；向左拖 → 右側增大
      const newRW = Math.max(300, Math.min(total - 260, dragStartRW.current - dx));
      setRightWidth(newRW);
    };
    const onUp = () => {
      if (!isDragging.current) return;
      isDragging.current             = false;
      document.body.style.cursor     = "";
      document.body.style.userSelect = "";
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup",   onUp);
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup",   onUp);
    };
  }, []);


  // ── 排行清單 ──────────────────────────────────────────────────────────
  const loadList = async (tab) => {
    setListLoading((p) => ({ ...p, [tab]: true }));
    try {
      const res = tab === "value"
        ? await getTradeValueRanking(50)
        : await getTurnoverRanking(50);
      setListData((p) => ({ ...p, [tab]: res.data.stocks }));
      setListUpdatedAt((p) => ({
        ...p,
        [tab]: new Date().toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" }),
      }));
      loaded.current[tab] = true;
    } catch { /* ignore */ }
    finally { setListLoading((p) => ({ ...p, [tab]: false })); }
  };

  useEffect(() => { loadList("value"); }, []);
  useEffect(() => {
    if (!loaded.current[activeTab] && activeTab !== "watch" && activeTab !== "holdings") loadList(activeTab);
  }, [activeTab]);

  // 首次進來右側是空的，預設選成交值第一名，避免畫面一開始半邊空白
  // 只選股、不切手機畫面：手機要停在名單頁，使用者自己點了才進個股頁
  useEffect(() => {
    if (!selected && listData.value.length > 0) {
      setSelected(listData.value[0]);
    }
  }, [listData.value]);

  // ── 排行清單 WebSocket 即時更新（成交值/成交量/持股分頁，依目前清單的股票代號訂閱）──
  const mergeWsRow = (row, data) => {
    if (data.channel === "books") {
      const bid = data.bids?.[0] ? Math.round(data.bids[0].price * 100) / 100 : row.best_bid;
      const ask = data.asks?.[0] ? Math.round(data.asks[0].price * 100) / 100 : row.best_ask;
      return { ...row, best_bid: bid, best_ask: ask };
    }
    // 盤前試撮（isTrial）不是成交：不能蓋掉最近收盤價
    if (data.channel === "trades" && !data.isTrial) {
      const ref = row.close != null && row.change != null ? row.close - row.change : null;
      let change = row.change, changePct = row.change_pct;
      if (ref != null && data.price != null) {
        change = Math.round((data.price - ref) * 100) / 100;
        changePct = ref ? Math.round((change / ref) * 10000) / 100 : changePct;
      }
      const isBuy  = data.price != null && data.ask != null && data.price >= data.ask;
      const isSell = data.price != null && data.bid != null && data.price <= data.bid;
      return {
        ...row,
        close: data.price ?? row.close,
        change,
        change_pct: changePct,
        trade_volume_zhang: data.volume ?? row.trade_volume_zhang,
        last_size_zhang: data.size ?? row.last_size_zhang,
        last_trade_dir: isBuy ? "buy" : isSell ? "sell" : row.last_trade_dir,
      };
    }
    return row;
  };

  const listTickers = (activeTab === "value" || activeTab === "turnover")
    ? (listData[activeTab] || []).map((s) => s.ticker).join(",")
    : activeTab === "holdings"
    ? holdings.map((p) => p.ticker).join(",")
    : activeTab === "watch"
    ? watchlist.join(",")
    : "";

  useEffect(() => {
    if (!listTickers) return;
    if (listWsRef.current) { listWsRef.current.close(); listWsRef.current = null; }
    const tabKey = activeTab;
    const ws = new WebSocket(`${WS_BASE}/ws/stocks?symbols=${encodeURIComponent(listTickers)}`);
    listWsRef.current = ws;
    ws.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        if (data.event === "keepalive" || !data.symbol) return;
        if (tabKey === "holdings" || tabKey === "watch") {
          const setter = tabKey === "holdings" ? setHoldings : setWatchQuotes;
          setter((prev) => {
            const idx = prev.findIndex((r) => r.ticker === data.symbol);
            if (idx === -1) return prev;
            const updated = mergeWsRow(prev[idx], data);
            if (updated === prev[idx]) return prev;
            const next = [...prev];
            next[idx] = updated;
            return next;
          });
          return;
        }
        setListData((prev) => {
          const rows = prev[tabKey];
          if (!rows) return prev;
          const idx = rows.findIndex((r) => r.ticker === data.symbol);
          if (idx === -1) return prev;
          const updated = mergeWsRow(rows[idx], data);
          if (updated === rows[idx]) return prev;
          const newRows = [...rows];
          newRows[idx] = updated;
          return { ...prev, [tabKey]: newRows };
        });
      } catch (_) {}
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      // 斷線後 3 秒自動重連
      setTimeout(() => setListWsKey((k) => k + 1), 3000);
    };
    return () => {
      ws.onclose = null;   // 清掉 onclose 避免 cleanup 時觸發重連
      ws.close();
      listWsRef.current = null;
    };
  }, [listTickers, activeTab, listWsKey]);

  // ── 持股（模擬下單）──────────────────────────────────────────────────
  const loadHoldings = async () => {
    if (!username) return;
    setHoldingsLoading(true);
    try {
      const res = await getPaperPositions();
      setHoldings(res.data.positions);
      holdingsLoaded.current = true;
    } catch { /* ignore */ }
    finally { setHoldingsLoading(false); }
  };

  useEffect(() => {
    if (activeTab === "holdings" && username && !holdingsLoaded.current) loadHoldings();
  }, [activeTab, username]);

  // ── 自選股：股名/成交價/委買委賣（切到分頁或自選清單變動時重新抓取，WS 接手後續即時更新）──
  const watchTickers = watchlist.join(",");
  useEffect(() => {
    if (activeTab !== "watch") return;
    if (!watchTickers) { setWatchQuotes([]); return; }
    let alive = true;
    setWatchLoading(true);
    getWatchlistQuotes(watchlist)
      .then((res) => { if (alive) setWatchQuotes(res.data.stocks); })
      .catch(() => {})
      .finally(() => { if (alive) setWatchLoading(false); });
    return () => { alive = false; };
  }, [activeTab, watchTickers]);

  // ── K 線資料：日K/15分K/60分K 用即時報價／分鐘K棒校正最後幾根，
  // 邏輯跟「個股查詢」共用（chartUtils.js），兩邊看到的K線才會一致，不會看盤這邊
  // 選了股票之後圖表就凍結在剛打開那一刻、不會跟著即時報價更新。──────────────
  useEffect(() => {
    if (!selected) return;
    const cfg = INTERVAL_CONFIG[chartInterval];
    setChartPeriod(cfg.defaultPeriod);
    const intradayTimeframe = chartInterval === "15m" ? "15" : chartInterval === "60m" ? "60" : null;
    setChartLoading(true);
    setChartData([]);

    let alive = true;
    const load = async () => {
      try {
        const histRes = await getHistory(selected.ticker, cfg.fetchPeriod, chartInterval);
        if (!alive) return;
        let hist = histRes.data.data;
        if (["1d", "1wk", "1mo"].includes(chartInterval)) {
          const quoteRes = await getStockLiveQuote(selected.ticker);
          if (!alive) return;
          hist = mergeLiveBar(hist, quoteRes.data, chartInterval);
        } else if (intradayTimeframe) {
          try {
            const candleRes = await getIntradayCandles(selected.ticker, intradayTimeframe);
            if (!alive) return;
            hist = mergeIntradayBars(hist, candleRes.data.candles);
          } catch (_) {}
        }
        setChartData(hist);
      } catch (_) {
      } finally {
        if (alive) setChartLoading(false);
      }
    };
    load();

    // 每 10 秒自動刷新（交易時段才會真的打 API），日K/15分K/60分K 同時校正圖表最後幾根棒，
    // 跟「個股查詢」頁用同一個刷新頻率，兩邊隔幾秒看都會是一致的資料。
    clearInterval(chartPollRef.current);
    chartPollRef.current = setInterval(async () => {
      if (!isTradingHours()) return;
      try {
        if (["1d", "1wk", "1mo"].includes(chartInterval)) {
          const res = await getStockLiveQuote(selected.ticker);
          setChartData((prev) => mergeLiveBar(prev, res.data, chartInterval));
        } else if (intradayTimeframe) {
          const candleRes = await getIntradayCandles(selected.ticker, intradayTimeframe);
          setChartData((prev) => mergeIntradayBars(prev, candleRes.data.candles));
        }
      } catch (_) {}
    }, 10_000);

    return () => { alive = false; clearInterval(chartPollRef.current); };
  }, [selected?.ticker, chartInterval]);

  // ── 委買委賣 + 成交明細（10 秒自動刷新）────────────────────────────
  useEffect(() => {
    if (!selected) return;
    let alive = true;
    const fetchAll = () => {
      setObLoading(true);
      Promise.all([
        getOrderbook(selected.ticker),
        getTrades(selected.ticker, 20),
      ])
        .then(([obRes, trRes]) => {
          if (!alive) return;
          setOrderbook(obRes.data);
          setTrades(trRes.data.trades || []);
        })
        .catch(() => {})
        .finally(() => { if (alive) setObLoading(false); });
    };
    fetchAll();
    const timer = setInterval(fetchAll, 10000);
    return () => { alive = false; clearInterval(timer); };
  }, [selected?.ticker]);

  // ── 當日分時走勢圖（交易時段內每15秒刷新）────────────────────────
  useEffect(() => {
    if (!selected) { setIntradayData([]); setIntradayStatus("loading"); return; }
    let alive = true;
    setIntradayData([]);
    setIntradayStatus("loading");
    // 跟個股頁共用同一支 /intraday-chart API
    const load = () =>
      getIntradayChart(selected.ticker)
        .then((res) => { if (alive) { setIntradayData(res.data.points); setIntradayStatus("done"); } })
        .catch(() => { if (alive) setIntradayStatus((st) => (st === "done" ? st : "error")); });
    load();
    clearInterval(intradayPollRef.current);
    intradayPollRef.current = setInterval(() => { if (isTradingHours()) load(); }, 15000);
    return () => { alive = false; clearInterval(intradayPollRef.current); };
  }, [selected?.ticker]);

  // ── WebSocket 即時委買委賣 + 成交明細（REST 輪詢仍保留作保底）────────
  useEffect(() => {
    if (!selected) return;
    if (wsRef.current) { wsRef.current.close(); wsRef.current = null; }
    const ws = new WebSocket(`${WS_BASE}/ws/stock?symbol=${selected.ticker}`);
    wsRef.current = ws;
    const stamp = () => new Date().toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" });
    ws.onopen = () => setConn((c) => ({ state: "live", lastAt: c.lastAt }));
    ws.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        setConn({ state: "live", lastAt: stamp() });
        if (data.event === "keepalive") return;
        if (data.channel === "books") {
          const norm = (arr) => (arr || []).map((x) => ({
            price: Math.round(x.price * 100) / 100,
            size: x.size,
          }));
          setOrderbook((prev) => ({
            ...prev,
            best_bids: norm(data.bids),
            best_asks: norm(data.asks),
            is_realtime: true,
          }));
        } else if (data.channel === "trades" && !data.isTrial) {
          const timeStr = data.time
            ? new Date(data.time / 1000).toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" })
            : null;
          const trade = { time: timeStr, price: data.price, size: data.size, bid: data.bid, ask: data.ask };
          setTrades((prev) => [trade, ...prev].slice(0, 20));
          // X4：左側清單與右側 K 線表頭共用這一筆最新成交價（原本各自輪詢，曾出現 2,095 vs 2,090）
          if (data.price != null) setSelLive({ ticker: selected.ticker, price: Math.round(data.price * 100) / 100 });
        }
      } catch (_) {}
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      // 斷線後 3 秒自動重連；期間狀態列顯示最後資料時間
      setConn((c) => ({ state: "down", lastAt: c.lastAt }));
      setTimeout(() => setWsKey((k) => k + 1), 3000);
    };
    return () => {
      ws.onclose = null;   // 清掉 onclose 避免 cleanup 時觸發重連
      ws.close();
      wsRef.current = null;
    };
  }, [selected?.ticker, wsKey]);

  // X4：最新成交到了就同步改 K 線最後一根（盤中、最後一根是今天才改），表頭價格跟左側清單一致
  useEffect(() => {
    if (!selLive || selLive.ticker !== selected?.ticker || !isTradingHours()) return;
    setChartData((prev) => {
      if (!prev.length) return prev;
      const last = prev[prev.length - 1];
      const day = String(last.date ?? last.time ?? "").slice(0, 10);
      if (chartInterval === "1d" && day !== twToday()) return prev;   // 日K 最後一根不是今天（尚未合併當日棒）就不改
      if (last.close === selLive.price) return prev;
      const bar = { ...last, close: selLive.price, high: Math.max(last.high ?? selLive.price, selLive.price), low: Math.min(last.low ?? selLive.price, selLive.price) };
      return [...prev.slice(0, -1), bar];
    });
  }, [selLive, selected?.ticker, chartInterval]);

  const handleSelect = (s) => {
    setSelected(s);
    setMobileView("quote");
  };

  const stocks = activeTab === "watch"
    ? watchQuotes
    : activeTab === "holdings"
    ? holdings.map((p) => ({
        ticker: p.ticker, name: p.name,
        close: p.close ?? p.price, change: p.change, change_pct: p.change_pct,
        trade_volume_zhang: p.trade_volume_zhang ?? p.volume_zhang,
        best_bid: p.best_bid, best_ask: p.best_ask,
        last_size_zhang: p.last_size_zhang, last_trade_dir: p.last_trade_dir,
      }))
    : listData[activeTab];
  // X4：清單中正在看的那檔用同一筆最新成交價（漲跌依原本的參考價重算）
  const stocksLive = (stocks || []).map((r) => {
    if (!selLive || r.ticker !== selLive.ticker || r.close == null || r.close === selLive.price) return r;
    const ref = r.change != null ? r.close - r.change : null;
    if (ref == null) return { ...r, close: selLive.price };
    const change = Math.round((selLive.price - ref) * 100) / 100;
    return { ...r, close: selLive.price, change, change_pct: Math.round(change / ref * 10000) / 100 };
  });

  const prevClose = orderbook.close != null && orderbook.change != null ? orderbook.close - orderbook.change : null;
  // 開盤價：後端 quote 的 openPrice，沒有就用分時第一筆成交價
  const openPrice = orderbook.open ?? intradayData[0]?.price ?? null;
  // 委買委賣/成交明細分頁：桌機放左下區塊、手機放個股行情頁，兩邊共用
  const orderbookTabs = (
    <>
      <div className="terminal-list-tabs ob-tabs">
        {[
          { key: "book",   label: "委買委賣" },
          { key: "trades", label: "成交明細" },
        ].map(({ key, label }) => (
          <button
            key={key}
            className={obTab === key ? "active" : ""}
            onClick={() => setObTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {obTab === "book" ? (
        <OrderBook data={orderbook} loading={obLoading} />
      ) : (
        <TradeList trades={trades} />
      )}
    </>
  );

  return (
    <div className={`terminal-page ${mobileView === "list" ? "is-mobile-list" : ""}`}>
    <TerminalStatusBar conn={selected ? conn : null} />
    <div className={`terminal-wrap ds-page ${mobileView === "list" ? "terminal-mobile-list" : ""}`} ref={wrapRef}>
      {/* ── 手機：個股頁頂部（返回名單 + 行情/K線 分頁）── */}
      {mobileView !== "list" && selected && (
        <div className="terminal-mobile-switcher">
          <button className="tms-back" onClick={() => setMobileView("list")}>‹ 名單</button>
          <span className="tms-title">{selected.ticker} {selected.name || ""}</span>
          {[
            { key: "quote", label: "行情" },
            { key: "kline", label: "K線" },
          ].map(({ key, label }) => (
            <button
              key={key}
              className={mobileView === key ? "active" : ""}
              onClick={() => setMobileView(key)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* ── 手機：個股行情頁（上：當日走勢，下：委買委賣/成交明細）── */}
      {isMobile && mobileView === "quote" && selected && (
        <div className="terminal-mobile-quote">
          <IntradayMiniChart data={intradayData} status={intradayStatus} prevClose={prevClose} openPrice={openPrice} chartHeight={200} />
          {orderbookTabs}
        </div>
      )}

      {/* ── 左側：股票清單 ── */}
      <div className={`terminal-left ${mobileView !== "list" ? "terminal-hide-mobile" : ""}`}>
        <div className="terminal-list-tabs">
          {[
            { key: "value",    label: "成交值" },
            { key: "turnover", label: "週轉率" },
            { key: "watch",    label: "自選" },
            { key: "holdings", label: "持股" },
          ].map(({ key, label }) => (
            <button
              key={key}
              className={activeTab === key ? "active" : ""}
              onClick={() => setActiveTab(key)}
            >
              {label}
            </button>
          ))}
          <button
            className="tl-refresh"
            onClick={() => {
              if (activeTab === "holdings") loadHoldings();
              else if (activeTab !== "watch") loadList(activeTab);
            }}
            title="重新整理"
            aria-label="重新整理清單"
          >
            ↻
          </button>
        </div>
        {listUpdatedAt[activeTab] && (
          <div className="tl-updated">更新 {listUpdatedAt[activeTab]}</div>
        )}
        <div className="tl-table-wrap">
          {(activeTab === "holdings" ? holdingsLoading : activeTab === "watch" ? watchLoading : listLoading[activeTab]) && (
            <div className="tl-loading">載入中...</div>
          )}
          <table className="tl-table">
            <thead>
              <tr>
                <th className="th-left">代號</th>
                <th className="th-left">名稱</th>
                <th>成交價</th>
                <th>漲跌幅</th>
                <th>漲跌</th>
                <th>成交量▼</th>
                <th>委買</th>
                <th>委賣</th>
                <th>單量</th>
              </tr>
            </thead>
            <tbody>
              {stocksLive.map((s) => {
                const up      = s.change > 0;
                const sign    = up ? "+" : "";
                const limitUp = s.is_limit_up;
                const limitDown = s.is_limit_down;
                const vol     = s.trade_volume_zhang;
                const isBuy   = s.last_trade_dir === "buy";
                const isSell  = s.last_trade_dir === "sell";
                const dir     = dirClass(s.change);
                return (
                  <tr
                    key={s.ticker}
                    className={selected?.ticker === s.ticker ? "tl-selected" : ""}
                    onClick={() => handleSelect(s)}
                  >
                    <td className="tl-col-code">
                      <span
                        className={`tl-star ${watchlist.includes(s.ticker) ? "tl-star--on" : ""}`}
                        onClick={(e) => { e.stopPropagation(); onToggleWatch(s.ticker); }}
                        title={watchlist.includes(s.ticker) ? "移除自選" : "加入自選"}
                        role="button"
                        aria-label={watchlist.includes(s.ticker) ? `將 ${s.ticker} 移除自選` : `將 ${s.ticker} 加入自選`}
                      >
                        {watchlist.includes(s.ticker) ? "★" : "☆"}
                      </span>
                      <span
                        className="tl-ticker-link"
                        onClick={(e) => { e.stopPropagation(); onSelect?.(s.ticker); }}
                        title="查看個股頁"
                      >
                        {s.ticker}
                      </span>
                    </td>
                    <td
                      className="tl-col-name tl-ticker-link"
                      onClick={(e) => { e.stopPropagation(); onSelect?.(s.ticker); }}
                      title="查看個股頁"
                    >
                      {s.name || s.ticker}
                    </td>
                    <td className="tl-col-price">
                      <span className={`tl-price ${limitUp ? "limit-up" : limitDown ? "limit-down" : dir}`}>
                        {s.close ?? "—"}
                      </span>
                      {s.is_trial && s.trial_price != null && (
                        <span className="trial-tag" title="盤前試撮價，非成交價；左側價格為最近收盤">試撮 {s.trial_price}</span>
                      )}
                    </td>
                    <td className={`tl-num ${dir}`}>
                      {s.change_pct != null ? `${sign}${s.change_pct}%` : "—"}
                    </td>
                    <td className={`tl-num ${dir}`}>
                      {s.change != null ? `${sign}${s.change}` : "—"}
                    </td>
                    <td className="tl-num">{vol != null ? vol.toLocaleString() : "—"}</td>
                    <td className={`tl-num ${dir}`}>{s.best_bid === 0 ? "市價" : s.best_bid ?? "—"}</td>
                    <td className={`tl-num ${dir}`}>{s.best_ask === 0 ? "市價" : s.best_ask ?? "—"}</td>
                    <td className="tl-col-last">
                      {s.last_size_zhang != null ? (
                        <span className={`tl-last-size ${isBuy ? "buy" : isSell ? "sell" : ""}`}>
                          {s.last_size_zhang.toLocaleString()}
                        </span>
                      ) : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {activeTab === "holdings" && !username && (
            <div className="tl-empty">請先登入才能查看模擬下單持股</div>
          )}
          {activeTab === "holdings" && username && !holdingsLoading && stocks.length === 0 && (
            <div className="tl-empty">尚無持股</div>
          )}
          {activeTab === "watch" && !watchLoading && stocks.length === 0 && (
            <div className="tl-empty">尚未加入自選股</div>
          )}
          {activeTab !== "holdings" && activeTab !== "watch" && !listLoading[activeTab] && stocks.length === 0 && (
            <div className="tl-empty">暫無資料</div>
          )}
        </div>

        {/* ── 委買委賣/成交明細（分頁切換）+ 當日走勢（桌機，選股後顯示；手機放在個股行情頁）── */}
        {selected && !isMobile && (
          <div className="terminal-orderbook">
            <div className="ob-panels">
              <div className="ob-left-col">{orderbookTabs}</div>
              <IntradayMiniChart data={intradayData} status={intradayStatus} prevClose={prevClose} openPrice={openPrice} />
            </div>
          </div>
        )}
      </div>

      {/* ── 可拖曳分隔線 ── */}
      <div className="terminal-divider terminal-hide-mobile" onMouseDown={onDividerDown} />

      {/* ── 右側：圖表 ── */}
      <div
        ref={rightRef}
        className={`terminal-right ${mobileView !== "kline" ? "terminal-hide-mobile" : ""}`}
        style={{ width: rightWidth, minWidth: 0 }}
      >
        {selected ? (
          <>
            {/* 圖表控制列：改下拉選單節省空間 */}
            <div className="terminal-chart-controls">
              <select
                className="tcc-select"
                value={chartInterval}
                onChange={(e) => setChartInterval(e.target.value)}
              >
                {Object.entries(INTERVAL_LABELS).map(([iv, label]) => (
                  <option key={iv} value={iv}>{label}</option>
                ))}
              </select>
              <select
                className="tcc-select"
                value={chartPeriod}
                onChange={(e) => setChartPeriod(e.target.value)}
              >
                {INTERVAL_CONFIG[chartInterval].periods.map((p) => (
                  <option key={p} value={p}>{PERIOD_LABELS[p]}</option>
                ))}
              </select>
            </div>

            {/* K 線圖 */}
            <div className="terminal-chart-area">
              {chartLoading ? (
                <div className="terminal-loading">載入圖表...</div>
              ) : chartData.length > 0 ? (
                <CandlestickChart
                  data={chartData}
                  period={chartPeriod}
                  interval={chartInterval}
                  showMACD={false}
                  priceBasis="原始"
                />
              ) : (
                <div className="terminal-loading">無圖表資料</div>
              )}
            </div>

</>
        ) : (
          <div className="terminal-empty">← 從左側點選股票查看圖表</div>
        )}
      </div>
    </div>
    </div>
  );
}

export function OrderBook({ data, loading }) {
  const bids = (data.best_bids || []).slice(0, 5);
  const asks = (data.best_asks || []).slice(0, 5);
  // V2：標示依時段＋資料日期，不看 is_realtime（Fugle 盤後仍回最後五檔，is_realtime 會是 true）
  const today = twToday();
  const live = isTradingHours() && (!data.date || data.date === today);
  // 盤前（09:00 前）Fugle 五檔是試撮委買賣，不是收盤五檔
  const trial = data.is_trial && !isTradingHours();
  const obLabel = trial ? "盤前試撮委買賣（非成交，09:00 開盤後為即時五檔）"
    : live ? "即時"
    : data.date === today ? "收盤後最後五檔（13:30）"
    : data.date ? `前一交易日收盤五檔（${data.date.slice(5).replace("-", "/")}）`
    : "收盤五檔";

  if (!loading && bids.length === 0 && asks.length === 0) {
    return (
      <div className="ob-empty">
        盤中交易時段將自動顯示即時五檔，收盤後顯示最後快照
      </div>
    );
  }

  const totalBid = bids.reduce((s, b) => s + (b.size || 0), 0);
  const totalAsk = asks.reduce((s, a) => s + (a.size || 0), 0);
  const total    = totalBid + totalAsk;
  const bidPct   = total > 0 ? Math.round((totalBid / total) * 100) : 0;
  const askPct   = 100 - bidPct;
  // 價格 0 代表沒有限價（市價委託），直接顯示目前市價
  const displayPrice = (price) => (price === 0 ? "市價" : price);

  return (
    <div className="ob-wrap">
      <div className="ob-header-row">
        {!loading && bids.length > 0 && (
          <span className={`ob-data-tag ${live ? "ob-tag-live" : "ob-tag-snapshot"}`}>{obLabel}</span>
        )}
        {loading && <span className="ob-refreshing">刷新中</span>}
      </div>

      <div className="ob-grid">
        {/* 委買（紅，台股慣例）：由高到低排列 */}
        <div className="ob-col ob-bid-col">
          <div className="ob-col-header">
            <span>委買價</span>
            <span>張數</span>
          </div>
          {bids.map((b, i) => (
            <div key={i} className="ob-row">
              <span className="ob-price up">{displayPrice(b.price)}</span>
              <span className="ob-qty">{b.size}</span>
              <div className="ob-bar-wrap">
                <div
                  className="ob-bar ob-bar-bid"
                  style={{ width: totalBid > 0 ? `${((b.size / totalBid) * 100).toFixed(0)}%` : "0%" }}
                />
              </div>
            </div>
          ))}
        </div>

        {/* 委賣（綠）：由低到高排列，跟委買一樣把最接近市價的掛單放最上面 */}
        <div className="ob-col ob-ask-col">
          <div className="ob-col-header">
            <span>委賣價</span>
            <span>張數</span>
          </div>
          {asks.map((a, i) => (
            <div key={i} className="ob-row">
              <span className="ob-price down">{displayPrice(a.price)}</span>
              <span className="ob-qty">{a.size}</span>
              <div className="ob-bar-wrap">
                <div
                  className="ob-bar ob-bar-ask"
                  style={{ width: totalAsk > 0 ? `${((a.size / totalAsk) * 100).toFixed(0)}%` : "0%" }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 買賣壓力比 */}
      {total > 0 && (
        <div className="ob-pressure">
          <span className="ob-pct up">{bidPct}% 買</span>
          <div className="ob-pressure-bar">
            <div className="ob-pressure-bid" style={{ width: `${bidPct}%` }} />
            <div className="ob-pressure-ask" style={{ width: `${askPct}%` }} />
          </div>
          <span className="ob-pct down">{askPct}% 賣</span>
        </div>
      )}
    </div>
  );
}

function IntradayMiniChart({ data, status = "done", prevClose, openPrice = null, chartHeight = 110 }) {
  const yDomain = (() => {
    if (!data.length) return ["auto", "auto"];
    // 跟個股頁 S1 同一套：縱軸只由當日成交價與均價線決定，上下各留 8%。
    // 昨收不撐軸（跳空時會把走勢線壓到圖的一側），超出範圍改在標題旁標數值；開盤價本來就在成交價範圍內。
    const values = data.flatMap((d) => [d.price, d.average]).filter((v) => v != null);
    if (!values.length) return ["auto", "auto"];
    const min = Math.min(...values), max = Math.max(...values);
    const pad = Math.max((max - min) * 0.08, max * 0.002);
    return [min - pad, max + pad];
  })();
  const prevCloseOutside = (() => {
    if (prevClose == null || yDomain[0] === "auto") return null;
    if (prevClose > yDomain[1]) return "↑";
    if (prevClose < yDomain[0]) return "↓";
    return null;
  })();
  const gradientOffset = (() => {
    if (prevClose == null || yDomain[0] === "auto") return 0.5;
    const [min, max] = yDomain;
    if (max === min) return 0.5;
    return Math.min(1, Math.max(0, (max - prevClose) / (max - min)));
  })();
  // 用 useMemo 固定住陣列參照：這個元件所在的父層因為委買委賣 WebSocket 更新會很頻繁重新
  // render，若每次 render 都重新產生一個新陣列，會讓 recharts 的 ResponsiveContainer 量測
  // 尺寸跟資料變化的偵測互相觸發，導致 "Maximum update depth exceeded" 無窮迴圈。
  const displayData = useMemo(() => padIntradayToFullDay(data), [data]);

  return (
    <div className="intraday-mini-wrap">
      <div className="ob-title" style={{ marginBottom: 6 }}>
        當日走勢
        {prevCloseOutside && (
          <span className="gates-outside num" style={{ marginLeft: 8 }} title="昨收超出今日走勢範圍，圖上不畫線">
            昨收 {+prevClose.toFixed(2)}{prevCloseOutside}
          </span>
        )}
      </div>
      {data.length > 0 ? (
        <>
          <ResponsiveContainer width="100%" height={chartHeight}>
            <LineChart data={displayData} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="terminalIntradayColor" x1="0" y1="0" x2="0" y2="1">
                  <stop offset={gradientOffset} stopColor="var(--up)" />
                  <stop offset={gradientOffset} stopColor="var(--down)" />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#333" vertical={false} />
              <XAxis dataKey="time" tick={{ fontSize: 9 }} interval="preserveStartEnd" />
              <YAxis domain={yDomain} tick={{ fontSize: 9 }} width={42} tickFormatter={(v) => v.toFixed(2)} />
              <Tooltip formatter={(v, name) => [`${v} 元`, name === "average" ? "均價" : "成交價"]} />
              {prevClose != null && <ReferenceLine y={prevClose} stroke="#888" strokeDasharray="4 4" />}
              {openPrice != null && (
                <ReferenceLine y={openPrice} stroke="#f59e0b" strokeDasharray="2 3"
                  label={{ value: `開 ${openPrice}`, position: "insideTopLeft", fill: "#f59e0b", fontSize: 9 }} />
              )}
              <Line type="monotone" dataKey="average" stroke="#ccc" dot={false} strokeWidth={1} isAnimationActive={false} />
              <Line type="monotone" dataKey="price" stroke="url(#terminalIntradayColor)" dot={false} strokeWidth={1.5} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
          <ResponsiveContainer width="100%" height={36}>
            <BarChart data={displayData} margin={{ top: 0, right: 4, left: 0, bottom: 0 }}>
              <XAxis dataKey="time" hide />
              <YAxis width={42} tick={false} axisLine={false} tickLine={false} />
              <Bar dataKey="volume">
                {displayData.map((d, i) => (
                  <Cell key={i} fill={prevClose == null || d.price >= prevClose ? "var(--up)" : "var(--down)"} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </>
      ) : (
        <p className="tl-loading">
          {status === "loading" ? "分時資料載入中…" : status === "error" ? "分時資料暫時無法取得，稍後自動重試" : "今日尚無分時資料"}
        </p>
      )}
    </div>
  );
}

export function TradeList({ trades }) {
  if (!trades || trades.length === 0) {
    return <div className="tradelist-wrap"><p className="tl-empty">暫無成交明細</p></div>;
  }

  return (
    <div className="tradelist-wrap">
      <div className="tradelist-header">
        <span>時間</span>
        <span>成交價</span>
        <span>張數</span>
        <span>方向</span>
      </div>
      <div className="tradelist-scroll">
        {trades.map((t, i) => {
          const isBuy  = t.price != null && t.ask != null && t.price >= t.ask;
          const isSell = t.price != null && t.bid != null && t.price <= t.bid;
          return (
            <div key={i} className={`tradelist-row ${isBuy ? "buy" : isSell ? "sell" : ""}`}>
              <span className="tl-time">{t.time ?? "—"}</span>
              <span className={`tl-tp ${isBuy ? "up" : isSell ? "down" : ""}`}>{t.price ?? "—"}</span>
              <span className="tl-sz">{t.size ?? "—"}</span>
              <span className={`tl-dir ${isBuy ? "up" : isSell ? "down" : ""}`}>
                {isBuy ? "買" : isSell ? "賣" : "—"}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
