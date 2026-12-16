import { useState, useEffect, useRef, useMemo } from "react";
import { LineChart, Line, BarChart, Bar, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine, ReferenceDot, ComposedChart, Legend } from "recharts";
import CandlestickChart from "./CandlestickChart";
import { ScoreCard, IndicatorGrid, ScoreMethod } from "./StockScore";
import useStockScore from "../useStockScore";
import "../styles/stock-detail.css";
import AlertModal from "./AlertModal";
import FullscreenIcon from "./FullscreenIcon";
import DataStamp from "./DataStamp";
import { getStock, getStockLiveQuote, getHistory, getInstitutionalTrades, getIntradayChart, getIntradayCandles, getTickerRevenue, getOrderbook, getTrades } from "../api";
import { OrderBook, TradeList } from "./TradingTerminal";
import { isTradingHours } from "../marketHours";
import { mergeLiveBar, mergeIntradayBars } from "../chartUtils";
import { dirClass, roundTo } from "../priceDir";
import { ChangeText, Pill, StatCell } from "./ui";

const INTERVAL_CONFIG = {
  "15m": { fetchPeriod: "1mo", defaultPeriod: "5d",  periods: ["5d","1mo"] },
  "60m": { fetchPeriod: "3mo", defaultPeriod: "5d",  periods: ["5d","1mo","3mo"] },
  "1d":  { fetchPeriod: "1y",  defaultPeriod: "3mo", periods: ["1mo","3mo","6mo","1y"] },
  "1wk": { fetchPeriod: "2y",  defaultPeriod: "1y",  periods: ["3mo","6mo","1y","2y"] },
  "1mo": { fetchPeriod: "5y",  defaultPeriod: "2y",  periods: ["1y","2y","5y"] },
};

const SCAN_DEFAULT_MA = {
  bird_beak: { ma5: true,  ma10: false, ma20: true,  ma30: false, ma60: false, ema10: false, ema60: false },
  near_ema60: { ma5: false, ma10: false, ma20: false, ma30: false, ma60: false, ema10: true,  ema60: true  },
};

// 分時圖的時間軸要一開始就固定畫到收盤（09:00~13:30），不要隨著資料進來越畫越長，
// 所以把還沒到的時間點也補成空值放進資料陣列，recharts 遇到 null 就自然不畫、留白，
// 讓線隨時間慢慢往右延伸，但橫軸範圍/刻度全程都不會變動。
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

// 當日走勢右側：委買委賣五檔 / 成交明細（沿用看盤頁的元件），盤中每 10 秒刷新，盤後只抓一次最後快照
function QuoteSidePanel({ ticker }) {
  const [tab, setTab] = useState("book");
  const [orderbook, setOrderbook] = useState({ best_bids: [], best_asks: [] });
  const [trades, setTrades] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    setOrderbook({ best_bids: [], best_asks: [] });
    setTrades([]);
    const fetchAll = () => {
      setLoading(true);
      Promise.all([getOrderbook(ticker), getTrades(ticker, 30)])
        .then(([ob, tr]) => {
          if (!alive) return;
          setOrderbook(ob.data);
          setTrades(tr.data.trades || []);
        })
        .catch(() => {})
        .finally(() => { if (alive) setLoading(false); });
    };
    fetchAll();
    const timer = setInterval(() => { if (isTradingHours()) fetchAll(); }, 10000);
    return () => { alive = false; clearInterval(timer); };
  }, [ticker]);

  return (
    <div className="intraday-side">
      <div className="terminal-list-tabs ob-tabs">
        {[{ key: "book", label: "委買委賣" }, { key: "trades", label: "成交明細" }].map(({ key, label }) => (
          <button key={key} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>
      {tab === "book" ? <OrderBook data={orderbook} loading={loading} /> : <TradeList trades={trades} />}
    </div>
  );
}

// L5：法人買賣超四捨五入到整數張（原始資料是股數換算，會有小數）
const fmtZhang = (v) => (v == null ? "—" : roundTo(v).toLocaleString());
const fmtZhangAxis = (v) => (Math.abs(v) >= 10000 ? `${roundTo(v / 10000, 1)}萬` : roundTo(v).toLocaleString());

// 這幾種週期的最後一根要接即時價（L9：週K／月K 原本停在載入時的快照）
const LIVE_BAR_INTERVALS = ["1d", "1wk", "1mo"];
const INTERVAL_LABEL = { "1d": "日K", "1wk": "週K", "1mo": "月K", "15m": "15分K", "60m": "60分K" };

const INTRADAY_X_TICKS = ["09:00", "10:00", "11:00", "12:00", "13:00", "13:30"];

const EXCHANGE_LABELS = { TW: "上市・證交所", TWO: "上櫃・櫃買中心" };

// V9：查無代號時「搜尋其他股票」：桌機直接聚焦頂部搜尋框，手機先展開搜尋再聚焦
function focusHeaderSearch() {
  const desk = document.querySelector(".header .desktop-only input");
  if (desk && desk.offsetParent) { desk.focus(); return; }
  document.querySelector('.header button[aria-label="搜尋股票"]')?.click();
  setTimeout(() => [...document.querySelectorAll(".header input")].find((el) => el.offsetParent)?.focus(), 50);
}

// V8：評分基準說明。盤中評分不變（只用已收盤日 K）；收盤後要等資料源補上當天還原日 K 才重算，後端每 15 分鐘檢查
function scoreBasisNote(basis, quoteDate, live) {
  if (!basis) return "評分以已收盤日 K 計算";
  const b = basis.slice(5).replace("-", "/");
  if (live) return `評分以 ${b} 收盤計算，盤中不變動`;
  if (quoteDate && basis < quoteDate) return `評分以 ${b} 收盤計算；${quoteDate.slice(5).replace("-", "/")} 的還原日 K 由資料源盤後補上後自動重算（每 15 分鐘檢查）`;
  return `評分以 ${b} 收盤計算`;
}

export default function StockDetail({ setDocTitle = false, ticker, scanContext = null, onBack, onIndustry, watchlist = [], onToggleWatch, onPaperTrade, username, onRequireLogin }) {
  const [info, setInfo] = useState(null);
  const [infoErr, setInfoErr] = useState(null);   // V9：404＝查無此代號，其他＝暫時載不到
  // S4：K 線「還原權息」開關，預設原始價（跟盤面一致）；只有日 K 能切
  const [adjustedK, setAdjustedK] = useState(false);
  const lastIntervalRef = useRef(null);
  const score = useStockScore(ticker);   // D3：評分獨立載入，失敗不影響其他區塊
  const [showAlertModal, setShowAlertModal] = useState(false);
  const [mobileTab, setMobileTab] = useState("quote"); // 手機版分頁："quote"|"kline"|"inst"|"rev"，桌面版不生效
  const [chartOptionsExpanded, setChartOptionsExpanded] = useState(false); // 手機版K線週期「更多」收合，桌面版不生效
  const [history, setHistory] = useState([]);
  const [period, setPeriod] = useState("3mo");
  const [chartType, setChartType] = useState("candle"); // "candle" | "line"
  const [interval, setIntervalKey] = useState("1d");     // "1d" | "1wk" | "1mo"
  // L1：主頁面的個股頁把分頁標題換成「股名 代號｜台股分析」（快速查看面板不改）
  useEffect(() => {
    if (setDocTitle && info?.name && info?.ticker === ticker) document.title = `${info.name} ${ticker}｜台股分析`;
  }, [setDocTitle, info, ticker]);

  const [loading, setLoading] = useState(true);
  const [chartLoading, setChartLoading] = useState(false); // 只有切換K線區間/週期時用，不擋整頁
  const [live, setLive] = useState(false);   // 是否正在即時刷新
  const pollRef = useRef(null);
  const lastTickerRef = useRef(null);
  const [instTrades, setInstTrades] = useState([]);
  const [revenue, setRevenue] = useState(null);   // null = 載入中
  const [instLoading, setInstLoading] = useState(false);
  const [intradayData, setIntradayData] = useState([]);
  const [intradayLoading, setIntradayLoading] = useState(false);
  const intradayPollRef = useRef(null);
  // K 線佔滿瀏覽器畫面（只用 CSS 蓋滿視窗，不進瀏覽器全螢幕），按 Esc 還原
  const [klineFull, setKlineFull] = useState(false);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") setKlineFull(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // 前 5 個完整交易日的平均成交量（張），給當日走勢標題列比較今天量能用
  const [avgVol5, setAvgVol5] = useState(null);
  useEffect(() => {
    let alive = true;
    setAvgVol5(null);
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" }); // YYYY-MM-DD
    getHistory(ticker, "1mo", "1d")
      .then((res) => {
        // 排除今天（盤中只是累計量），日K 的 volume 單位是股，換成張
        const days = (res.data.data || []).filter((d) => d.date < today && d.volume).slice(-5);
        if (alive && days.length) setAvgVol5(Math.round(days.reduce((s, d) => s + d.volume, 0) / days.length / 1000));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [ticker]);
  // useMemo 固定陣列參照，避免每次 render 都產生新陣列讓 recharts 的 ResponsiveContainer
  // 尺寸量測跟資料變化偵測互相觸發，導致無窮迴圈（看盤頁已實際踩到這個問題）。
  // 必須放在任何 early return 之前，不然 hooks 呼叫順序在不同 render 之間會不一致。
  const intradayDisplayData = useMemo(() => padIntradayToFullDay(intradayData), [intradayData]);

  useEffect(() => {
    const cfg = INTERVAL_CONFIG[interval];
    // 只有換週期才重設顯示區間；切還原權息不要把使用者選的區間打回預設
    if (lastIntervalRef.current !== interval) setPeriod(cfg.defaultPeriod);
    lastIntervalRef.current = interval;
    const useAdjusted = adjustedK && interval === "1d";
    const intradayTimeframe = interval === "15m" ? "15" : interval === "60m" ? "60" : null;
    // 只有真的換股票才要擋整頁顯示「載入中」；單純切K線區間/週期（ticker沒變）
    // 不用重打 getStock（報價跟interval無關），也不用整頁重載，只換圖表資料即可直接切換。
    const tickerChanged = lastTickerRef.current !== ticker;
    lastTickerRef.current = ticker;

    let alive = true;
    const load = async () => {
      if (tickerChanged) setLoading(true); else setChartLoading(true);
      try {
        let currentInfo = info;
        if (tickerChanged) {
          let infoRes;
          try {
            infoRes = await getStock(ticker);
          } catch (e) {
            // 新股票查不到：清掉上一檔的報價／K 線，不能讓舊資料看起來像這一檔的
            if (alive) { setInfo(null); setHistory([]); setInfoErr(e?.response?.status === 404 ? "notfound" : "error"); }
            return;
          }
          setInfoErr(null);
          if (!alive) return;
          currentInfo = infoRes.data;
          setInfo(currentInfo);
        }
        let histRes;
        try {
          histRes = await getHistory(ticker, cfg.fetchPeriod, interval, useAdjusted);
        } catch (e) {
          if (!useAdjusted) throw e;
          // 還原日 K 拿不到就退回原始價並關掉開關，不讓 K 線整塊空白
          histRes = await getHistory(ticker, cfg.fetchPeriod, interval);
          if (alive) setAdjustedK(false);
        }
        if (!alive) return;
        let hist = histRes.data.data;
        if (LIVE_BAR_INTERVALS.includes(interval)) {
          hist = mergeLiveBar(hist, currentInfo, interval);
        } else if (intradayTimeframe) {
          try {
            const candleRes = await getIntradayCandles(ticker, intradayTimeframe);
            if (!alive) return;
            hist = mergeIntradayBars(hist, candleRes.data.candles);
          } catch (_) {}
        }
        setHistory(hist);
      } finally {
        if (alive) { setLoading(false); setChartLoading(false); }
      }
    };
    load();

    // 每 10 秒自動刷新報價（交易時段才會真的打 API），日K/15分K/60分K 同時校正圖表最後幾根棒。
    // isTradingHours() 要放在 interval callback 裡面每次都重新判斷，不能只在 effect 掛載當下
    // 判斷一次——不然使用者若在非交易時段開著頁面，等到開盤時刻到了也不會自動開始輪詢。
    clearInterval(pollRef.current);
    setLive(isTradingHours());
    pollRef.current = setInterval(async () => {
      if (!isTradingHours()) { setLive(false); return; }
      setLive(true);
      try {
        // 輪詢用輕量版報價（不像 getStock 整包快取5分鐘，會導致每10秒打的API
        // 大部分時間只拿到舊快取、K線看起來像沒在更新），用合併的方式更新
        // info，PE/殖利率/注意處置旗標這些輕量版沒有的欄位維持原本的值不會被蓋掉。
        const res = await getStockLiveQuote(ticker);
        setInfo((prev) => ({ ...prev, ...res.data }));
        if (LIVE_BAR_INTERVALS.includes(interval)) {
          setHistory((prev) => mergeLiveBar(prev, res.data, interval));
        } else if (intradayTimeframe) {
          const candleRes = await getIntradayCandles(ticker, intradayTimeframe);
          setHistory((prev) => mergeIntradayBars(prev, candleRes.data.candles));
        }
      } catch (_) {}
    }, 10_000);
    return () => { alive = false; clearInterval(pollRef.current); };
  }, [ticker, interval, adjustedK]);

  // 三大法人買賣超（近30天）＋月營收，只需在切換股票時抓一次，不用跟報價一樣輪詢
  useEffect(() => {
    let alive = true;
    setInstLoading(true);
    setRevenue(null);
    getTickerRevenue(ticker)
      .then((res) => { if (alive) setRevenue(res.data.rows); })
      .catch(() => { if (alive) setRevenue([]); });
    getInstitutionalTrades(ticker, 30)
      .then((res) => { if (alive) setInstTrades(res.data.records); })
      .catch(() => { if (alive) setInstTrades([]); })
      .finally(() => { if (alive) setInstLoading(false); });
    return () => { alive = false; };
  }, [ticker]);


  // 當日分時走勢圖，切換股票時抓一次，交易時段內每15秒刷新
  useEffect(() => {
    let alive = true;
    const load = () =>
      getIntradayChart(ticker)
        .then((res) => { if (alive) setIntradayData(res.data.points); })
        .catch(() => { if (alive) setIntradayData([]); });
    setIntradayLoading(true);
    load().finally(() => { if (alive) setIntradayLoading(false); });

    clearInterval(intradayPollRef.current);
    intradayPollRef.current = setInterval(() => { if (isTradingHours()) load(); }, 15_000);
    return () => { alive = false; clearInterval(intradayPollRef.current); };
  }, [ticker]);

  if (loading) return <div className="page"><p>載入中...</p></div>;
  if (!info) {
    // V9：不要只寫「無法載入資料」——分清楚是代號不存在還是暫時載不到，並給下一步
    const notFound = infoErr === "notfound";
    return (
      <div className="page sd-notfound">
        <h2>{notFound ? `查無此代號：${ticker}` : "個股資料暫時無法載入"}</h2>
        <p className="ui-footnote">{notFound
          ? "上市、上櫃股票與 ETF 都查不到這個代號，可能輸入錯誤或已下市。請用上方搜尋框輸入代號或股名重新查詢。"
          : "可能是網路或資料來源暫時異常，請稍後重新整理。"}</p>
        <div className="sd-notfound-actions">
          {onBack && <button type="button" className="refresh-btn" onClick={onBack}>← 返回</button>}
          <button type="button" className="refresh-btn" onClick={focusHeaderSearch}>搜尋其他股票</button>
          {!notFound && <button type="button" className="refresh-btn" onClick={() => window.location.reload()}>重新整理</button>}
        </div>
      </div>
    );
  }

  const naText = ticker.startsWith("00") ? "不適用" : "—";
  // Y軸範圍要涵蓋昨收，不然股價跳空時參考線會被裁到圖外，看不出跟昨收的落差
  const intradayPrevClose = info.price != null && info.change != null ? info.price - info.change : null;
  // 今日振幅%，手機版行情分頁的簡易統計列用
  const todayAmplitudePct = (info.high != null && info.low != null && intradayPrevClose)
    ? (((info.high - info.low) / intradayPrevClose) * 100).toFixed(2)
    : null;
  // 三關價：用前一交易日高低算出上關/中關/下關（費波那契 0.382），常見於當沖找支撐壓力
  const intradayGates = (() => {
    if (info.prev_high == null || info.prev_low == null) return null;
    const range = info.prev_high - info.prev_low;
    return {
      upper: +(info.prev_high + range * 0.382).toFixed(2),
      mid:   +((info.prev_high + info.prev_low) / 2).toFixed(2),
      lower: +(info.prev_low - range * 0.382).toFixed(2),
    };
  })();
  const intradayYDomain = (() => {
    if (!intradayData.length) return ["auto", "auto"];
    // S1：縱軸只由當日成交價與均價線決定，上下各留 8% 邊距。
    // 昨收與三關價都不撐軸：跳空或單邊走勢時，昨收離今天價格很遠，納入的話走勢線會被壓到圖的一側。
    // 不在範圍內的參考價改在標題列標數值與方向；紅漲綠跌的分色仍以昨收為界（超出時整條同色）。
    const values = intradayData.flatMap((d) => [d.price, d.average]).filter((v) => v != null);
    if (!values.length) return ["auto", "auto"];
    const min = Math.min(...values), max = Math.max(...values);
    // 整天幾乎不動（例如一價到底）時，邊距至少用股價的 0.2%，避免軸變成一條線
    const pad = Math.max((max - min) * 0.08, max * 0.002);
    return [min - pad, max + pad];
  })();
  // 超出縱軸範圍的昨收／三關價（recharts 的 ReferenceLine 預設會丟掉範圍外的線）
  const intradayGatesOutside = (() => {
    if (intradayYDomain[0] === "auto") return [];
    const [min, max] = intradayYDomain;
    const refs = intradayGates
      ? [["上關", intradayGates.upper], ["中關", intradayGates.mid], ["下關", intradayGates.lower]]
      : [];
    if (intradayPrevClose != null) refs.unshift(["昨收", +intradayPrevClose.toFixed(2)]);
    return refs
      .filter(([, v]) => v > max || v < min)
      .map(([label, value]) => ({ label, value, dir: value > max ? "↑" : "↓" }));
  })();
  // 價格線紅漲綠跌：用漸層在昨收的 Y 座標分色，不用逐點判斷
  const intradayGradientOffset = (() => {
    if (intradayPrevClose == null || intradayYDomain[0] === "auto") return 0.5;
    const [min, max] = intradayYDomain;
    if (max === min) return 0.5;
    return Math.min(1, Math.max(0, (max - intradayPrevClose) / (max - min)));
  })();
  // Y軸只標上緣/中間/下緣三個刻度，配合 AxisEdgeTick 把上下緣畫成色塊，仿看盤App樣式
  const intradayTicks = intradayYDomain[0] === "auto" ? undefined : (() => {
    const [min, max] = intradayYDomain;
    return [min, (min + max) / 2, max].map((v) => +v.toFixed(2));
  })();
  // 當天最高/最低點，標上浮動色塊價格牌
  const intradayHighPoint = intradayData.reduce((a, d) => (d.price != null && (!a || d.price > a.price) ? d : a), null);
  const intradayLowPoint  = intradayData.reduce((a, d) => (d.price != null && (!a || d.price < a.price) ? d : a), null);

  return (
    <div className="page sd-page">
      {onBack && <button className="back-btn" onClick={onBack}>← 返回</button>}

      {/* D2：Hero（即時報價）＋綜合評分卡並排，窄版上下堆疊 */}
      <div className="sd-top">
        <section className="ui-card sd-hero" aria-label="即時報價">
          <div className="sd-hero-name">
            <h2>{info.name}</h2>
            <span className="sd-hero-code num">{ticker}</span>
            {EXCHANGE_LABELS[info.exchange] && <Pill>{EXCHANGE_LABELS[info.exchange]}</Pill>}
            {live && <span className="live-dot" title="即時報價自動更新中">●</span>}
          </div>
          <div className="sd-hero-badges">
            {info.source && (
              <span className="source-badge" title="資料來源">
                {{ fugle: "富邦 Fugle", twse: "TWSE", yfinance: "Yahoo Finance" }[info.source] ?? info.source}
              </span>
            )}
            {info.is_attention             && <span className="warn-badge attention-badge"   title="注意股">注意股</span>}
            {info.is_disposition           && <span className="warn-badge disposition-badge" title="處置股">處置股</span>}
            {info.is_unusually_recommended && <span className="warn-badge attention-badge"   title="異常推介股">異常推介</span>}
            {info.is_specific_abnormally   && <span className="warn-badge disposition-badge" title="特定異常股">特定異常</span>}
            {info.is_halted                && <span className="warn-badge halted-badge"       title="暫停交易">暫停交易</span>}
            {info.industry && (
              <span
                className="industry-badge clickable"
                onClick={() => onIndustry && onIndustry(info.industry, ticker)}
                title="點擊查看同產業個股"
              >
                {info.industry}
              </span>
            )}
          </div>
          <div className="sd-hero-price">
            <span className={`sd-price num ${dirClass(info.change)}`}>{info.price ?? "—"}</span>
            {info.change != null && info.change_pct != null && (
              <ChangeText className="sd-change" change={info.change} pct={info.change_pct} />
            )}
          </div>
          {/* M8：開高低、昨收、振幅、成交量、量比，數字跟上方即時報價同一份 info */}
          <div className="sd-stats">
        <StatCell label="開盤" value={info.open} valueClass={info.open != null && intradayPrevClose != null ? dirClass(info.open - intradayPrevClose) : ""} />
        <StatCell label="最高" value={info.high} valueClass={info.high != null && intradayPrevClose != null ? dirClass(info.high - intradayPrevClose) : ""} />
        <StatCell label="最低" value={info.low} valueClass={info.low != null && intradayPrevClose != null ? dirClass(info.low - intradayPrevClose) : ""} />
        <StatCell label="昨收" value={intradayPrevClose != null ? +intradayPrevClose.toFixed(2) : null} />
        <StatCell label="振幅" className="stat-amplitude" value={todayAmplitudePct != null ? `${todayAmplitudePct}%` : null} />
        <StatCell label="成交量(張)" value={info.volume_zhang != null ? info.volume_zhang.toLocaleString() : null} />
        <StatCell label="量比(5日)" title="今日累計量 ÷ 前 5 日均量（盤中為累計中）"
          valueClass={avgVol5 && info.volume_zhang >= avgVol5 ? "up" : ""}
          value={avgVol5 && info.volume_zhang != null ? (info.volume_zhang / avgVol5).toFixed(2) : null} />
          </div>
          {/* D4：白話摘要與警示由後端規則組裝（非 AI），以評分基準日收盤計算 */}
          {score.data?.summary && (
            <p className="sd-summary">
              <b>{score.data.score.basisDate} 收盤</b>：{score.data.summary}
            </p>
          )}
          {score.data?.warnings?.length > 0 && (
            <ul className="sd-warnings" aria-label="警示">
              {score.data.warnings.map((w) => <li key={w}>⚠ {w}</li>)}
            </ul>
          )}
          {/* V8：評分基準日跟報價日不同時講清楚何時更新（資料源還原日 K 盤後一段時間才補上當天那根） */}
          <DataStamp note={`報價${info.quote_date ? ` ${info.quote_date}` : ""}・${live ? "盤中即時更新" : "最近收盤"}・${scoreBasisNote(score.data?.score?.basisDate, info.quote_date, live)}`} />
          <div className="sd-hero-actions">
            {onToggleWatch && (
              <button
                className={`watch-btn ${watchlist.includes(ticker) ? "watched" : ""}`}
                onClick={() => onToggleWatch(ticker)}
                title={watchlist.includes(ticker) ? "從自選清單移除" : "加入自選清單"}
              >
                {watchlist.includes(ticker) ? "★ 已加入" : "☆ 加入自選"}
              </button>
            )}
            {onPaperTrade && (
              <button className="paper-trade-btn" onClick={() => onPaperTrade(ticker)}>
                模擬下單
              </button>
            )}
            <button
              className="paper-trade-btn"
              onClick={() => (username ? setShowAlertModal(true) : onRequireLogin?.())}
            >
              🔔 設定提醒
            </button>
          </div>
        </section>
        <ScoreCard state={score} />

      <div className="mobile-detail-tabs">
        {[
          { key: "quote",   label: "行情" },
          { key: "kline",   label: "K線" },
          { key: "inst",    label: "法人" },
          { key: "rev",     label: "營收" },
        ].map(({ key, label }) => (
          <button key={key} className={mobileTab === key ? "active" : ""} onClick={() => setMobileTab(key)}>
            {label}
          </button>
        ))}
      </div>

      <div className={`chart-section intraday-section tab-quote ${mobileTab === "quote" ? "mobile-active" : ""}`}>
        <div className="chart-header">
          <h3>當日走勢</h3>
          {intradayGates && (
            <span
              className="gates-help"
              tabIndex={0}
              title={`三關價（以前一交易日高 ${info.prev_high}／低 ${info.prev_low} 計算）：\n上關＝昨高＋（昨高−昨低）×0.382\n中關＝（昨高＋昨低）÷2\n下關＝昨低−（昨高−昨低）×0.382\n常用來當盤中壓力／支撐參考，非買賣訊號`}
              aria-label="三關價計算方式說明"
            >
              ⓘ 三關
            </span>
          )}
          {intradayGatesOutside.length > 0 && (
            <span className="gates-outside num" title="這些參考價超出今日走勢範圍，圖上不畫線">
              {intradayGatesOutside.map((g) => `${g.label} ${g.value}${g.dir}`).join("　")}
            </span>
          )}
          <div className="intraday-header-stats">
            {info.volume_zhang != null && (
              <span className="intraday-avg" title="盤中為目前累計量，跟前 5 日完整一天的均量比">
                總量 <b>{info.volume_zhang.toLocaleString()}</b> 張
                {avgVol5 ? (
                  <>
                    <span className="intraday-sep">·</span>5日均量 {avgVol5.toLocaleString()} 張
                    <span className={`intraday-vol-ratio ${info.volume_zhang >= avgVol5 ? "up" : ""}`}>
                      （{(info.volume_zhang / avgVol5).toFixed(2)} 倍）
                    </span>
                  </>
                ) : null}
              </span>
            )}
            {intradayData.length > 0 && intradayData[intradayData.length - 1].average != null && (
              <span className="intraday-avg">均價 {intradayData[intradayData.length - 1].average}</span>
            )}
          </div>
        </div>

        <div className="intraday-split">
        <div className="intraday-main">
        {intradayLoading && intradayData.length === 0 ? (
          <p className="loading-hint">載入中...</p>
        ) : intradayData.length > 0 ? (
          <>
            <ResponsiveContainer width="100%" height={180}>
              {/* top/bottom margin 留多一點，不然當天最高/最低點的浮動價格牌太靠近上下緣時會被裁掉 */}
              <LineChart data={intradayDisplayData} margin={{ top: 24, right: 16, left: 0, bottom: 20 }}>
                <defs>
                  <linearGradient id="intradayPriceColor" x1="0" y1="0" x2="0" y2="1">
                    <stop offset={intradayGradientOffset} stopColor="var(--up)" />
                    <stop offset={intradayGradientOffset} stopColor="var(--down)" />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#333" vertical={false} />
                {/* R1：走勢圖跟五檔並排只有半寬，自動刻度會塞 11 個時間標籤互相重疊，改固定整點 */}
                <XAxis dataKey="time" tick={{ fontSize: 10 }} ticks={INTRADAY_X_TICKS} interval={0} />
                <YAxis
                  domain={intradayYDomain}
                  ticks={intradayTicks}
                  width={55}
                  tick={<AxisEdgeTick ticks={intradayTicks} />}
                />
                <Tooltip
                  formatter={(v, name) => [`${v} 元`, name === "average" ? "均價" : "成交價"]}
                  labelFormatter={(l) => `${l}`}
                />
                {intradayPrevClose != null && (
                  <ReferenceLine y={intradayPrevClose} stroke="#888" strokeDasharray="4 4" />
                )}
                {intradayGates && (
                  <>
                    <ReferenceLine y={intradayGates.upper} stroke="#facc15" strokeDasharray="2 3" label={{ value: `上關 ${intradayGates.upper}`, position: "insideBottomRight", fontSize: 10, fill: "#facc15" }} />
                    <ReferenceLine y={intradayGates.mid} stroke="#a78bfa" strokeDasharray="2 3" label={{ value: `中關 ${intradayGates.mid}`, position: "insideBottomRight", fontSize: 10, fill: "#a78bfa" }} />
                    <ReferenceLine y={intradayGates.lower} stroke="#facc15" strokeDasharray="2 3" label={{ value: `下關 ${intradayGates.lower}`, position: "insideBottomRight", fontSize: 10, fill: "#facc15" }} />
                  </>
                )}
                <Line type="monotone" dataKey="average" stroke="#ccc" dot={false} strokeWidth={1} isAnimationActive={false} />
                <Line type="monotone" dataKey="price" stroke="url(#intradayPriceColor)" dot={false} strokeWidth={1.5} isAnimationActive={false} />
                {intradayHighPoint && (
                  <ReferenceDot x={intradayHighPoint.time} y={intradayHighPoint.price} r={0}
                    label={<PriceBadge value={intradayHighPoint.price} color="var(--up)" dy={-12} />} />
                )}
                {intradayLowPoint && (
                  <ReferenceDot x={intradayLowPoint.time} y={intradayLowPoint.price} r={0}
                    label={<PriceBadge value={intradayLowPoint.price} color="var(--down)" dy={12} />} />
                )}
              </LineChart>
            </ResponsiveContainer>
            <ResponsiveContainer width="100%" height={60}>
              <BarChart data={intradayDisplayData} margin={{ top: 0, right: 16, left: 0, bottom: 0 }}>
                <XAxis dataKey="time" hide />
                <YAxis width={55} tick={false} axisLine={false} tickLine={false} />
                <Bar dataKey="volume">
                  {intradayDisplayData.map((d, i) => (
                    <Cell key={i} fill={intradayPrevClose == null || d.price >= intradayPrevClose ? "var(--up)" : "var(--down)"} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </>
        ) : (
          <p className="no-data">今日尚無分時資料</p>
        )}
        </div>
        <QuoteSidePanel ticker={ticker} />
        </div>
      </div>
      </div>

      <div className={`chart-section tab-kline ${mobileTab === "kline" ? "mobile-active" : ""} ${klineFull ? "is-fullscreen" : ""}`}>
        <div className="chart-header">
          <div className="chart-header-left">
            <h3>股價走勢</h3>
            <div className="chart-type-btns">
              {[
                { label: "日K",   type: "candle", iv: "1d" },
                { label: "週K",   type: "candle", iv: "1wk" },
                { label: "月K",   type: "candle", iv: "1mo" },
              ].map(({ label, type, iv }) => (
                <button
                  key={label}
                  className={(chartType === type && (type === "line" || interval === iv)) ? "active" : ""}
                  onClick={() => { setChartType(type); if (type === "candle") setIntervalKey(iv); }}
                >
                  {label}
                </button>
              ))}
              {chartType === "candle" && interval === "1d" && (
                <button
                  className={adjustedK ? "active" : ""}
                  aria-pressed={adjustedK}
                  onClick={() => setAdjustedK((v) => !v)}
                  title="開啟後 K 棒與均線改用還原權息價，數字跟上方綜合評分、技術指標一致；關閉為原始成交價（跟盤面、券商 App 一致）"
                >
                  還原權息
                </button>
              )}
              <button
                className={`chart-more-toggle ${chartOptionsExpanded ? "active" : ""}`}
                onClick={() => setChartOptionsExpanded((v) => !v)}
              >
                更多 {chartOptionsExpanded ? "▴" : "▾"}
              </button>
            </div>
          </div>
          <div className={`chart-more-section ${chartOptionsExpanded ? "expanded" : ""}`}>
            <div className="chart-type-btns">
              {[
                { label: "15分K", type: "candle", iv: "15m" },
                { label: "60分K", type: "candle", iv: "60m" },
                { label: "折線",  type: "line",   iv: "1d" },
              ].map(({ label, type, iv }) => (
                <button
                  key={label}
                  className={(chartType === type && (type === "line" || interval === iv)) ? "active" : ""}
                  onClick={() => { setChartType(type); if (type === "candle") setIntervalKey(iv); }}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="period-btns">
              {INTERVAL_CONFIG[interval].periods.map((p) => (
                <button
                  key={p}
                  className={period === p ? "active" : ""}
                  onClick={() => setPeriod(p)}
                >
                  {{ "5d":"5天","1mo":"1個月","3mo":"3個月","6mo":"6個月","1y":"1年","2y":"2年","5y":"5年" }[p]}
                </button>
              ))}
              <button
                className="futures-fullscreen-btn"
                onClick={() => setKlineFull((v) => !v)}
                title={klineFull ? "還原（Esc）" : "佔滿畫面"}
                aria-label={klineFull ? "還原" : "佔滿畫面"}
              >
                <FullscreenIcon exit={klineFull} />
              </button>
            </div>
          </div>
        </div>

        <div className="kline-body" style={{ position: "relative" }}>
        {/* L9：切換週期時舊圖表淡化＋文字，避免新按鈕狀態配舊圖表被誤讀 */}
        {chartLoading && <div className="kline-loading-mask">載入{INTERVAL_LABEL[interval] ?? ""}中…</div>}
        <div className="kline-body-inner" style={{ opacity: chartLoading ? 0.35 : 1, transition: "opacity 0.15s" }}>
        {history.length > 0 ? (
          chartType === "candle" ? (
            <CandlestickChart data={history} period={period} interval={interval} height={320} priceBasis={adjustedK && interval === "1d" ? "還原" : "原始"} defaultMA={SCAN_DEFAULT_MA[scanContext] ?? null} fill={klineFull} />
          ) : (
            <ResponsiveContainer width="100%" height={klineFull ? "100%" : 320}>
              <LineChart data={history}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 11 }}
                  tickFormatter={(v) => {
                    const [, m, d] = v.split("-");
                    return `${parseInt(m)}月${parseInt(d)}日`;
                  }}
                  interval="preserveStartEnd"
                />
                <YAxis
                  domain={["auto", "auto"]}
                  tick={{ fontSize: 11 }}
                  width={65}
                  tickFormatter={(v) => `${v} 元`}
                />
                <Tooltip
                  formatter={(v) => [`${v} 元`, "收盤價"]}
                  labelFormatter={(l) => {
                    const [y, m, d] = l.split("-");
                    return `${y}年${parseInt(m)}月${parseInt(d)}日`;
                  }}
                />
                <Line type="monotone" dataKey="close" stroke="#2563eb" dot={false} strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          )
        ) : (
          <p className="no-data">無股價資料</p>
        )}
        </div>
        </div>
      </div>

      <div className={`tab-quote ${mobileTab === "quote" ? "mobile-active" : ""}`}>
        <IndicatorGrid state={score} />
      </div>

      <div className={`data-stamp-row tab-quote ${mobileTab === "quote" ? "mobile-active" : ""}`}>
        {/* 本益比／淨值比／殖利率、融資融券都是證交所／櫃買中心盤後公布，標出是哪一天的資料 */}
        <DataStamp note={`本益比・淨值比：${info.fundamentals_date ? `資料日期 ${info.fundamentals_date}` : "尚無資料"} · 融資融券：${info.margin_date ? `資料日期 ${info.margin_date}` : "尚無資料"} · 來源 證交所／櫃買中心（盤後公布）`} />
      </div>
      <section className={`ui-card sd-section tab-quote ${mobileTab === "quote" ? "mobile-active" : ""}`}>
        <div className="sd-section-head"><h3 className="ds-title">基本面速覽</h3></div>
        <div className="fund-quick-grid">
        <InfoItem label="52週高" value={info.week_52_high ?? "—"} />
        <InfoItem label="52週低" value={info.week_52_low ?? "—"} />
        <InfoItem label="本益比" value={info.pe_ratio ?? naText} />
        <InfoItem label="股價淨值比" value={info.pb_ratio ?? naText} />
        <InfoItem label="殖利率" value={info.dividend_yield != null ? `${info.dividend_yield}%` : naText} />
        <InfoItem
          label="資券使用率"
          value={
            info.margin_balance != null && info.margin_quota
              ? `${((info.margin_balance / info.margin_quota) * 100).toFixed(1)}%`
              : "—"
          }
        />
        <InfoItem label="融資餘額(張)" value={info.margin_balance != null ? info.margin_balance.toLocaleString() : "—"} />
        <InfoItem label="融券餘額(張)" value={info.short_balance != null ? info.short_balance.toLocaleString() : "—"} />
        <InfoItem
          label="下次除權息"
          value={
            info.next_ex_dividend_date
              ? `${info.next_ex_dividend_date}${info.next_ex_dividend_cash != null ? `（${info.next_ex_dividend_cash}元）` : ""}`
              : "—"
          }
        />
        </div>
      </section>

      {!instLoading && instTrades.length > 0 && (
        <div className={`institutional-section tab-inst ${mobileTab === "inst" ? "mobile-active" : ""}`}>
          <h3>三大法人買賣超（近{instTrades.length}個交易日，張）</h3>
          <DataStamp date={instTrades[instTrades.length - 1]?.date} source="證交所／櫃買中心（盤後公布）" />
          <ResponsiveContainer width="100%" height={180}>
            <BarChart data={instTrades} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis
                dataKey="date"
                tick={{ fontSize: 11 }}
                tickFormatter={(v) => {
                  const [, m, d] = v.split("-");
                  return `${parseInt(m)}/${parseInt(d)}`;
                }}
              />
              {/* L5：軸刻度大於萬張時用「萬」縮寫，單位仍是張，跟下方表格一致 */}
              <YAxis tick={{ fontSize: 11 }} width={50} tickFormatter={fmtZhangAxis} />
              <Tooltip
                labelFormatter={(l) => {
                  const [y, m, d] = l.split("-");
                  return `${y}年${parseInt(m)}月${parseInt(d)}日`;
                }}
                formatter={(v, name) => {
                  const label = { foreign_net: "外資", trust_net: "投信", dealer_net: "自營商", total_net: "合計" }[name] || name;
                  return [`${fmtZhang(v)} 張`, label];
                }}
              />
              <Bar dataKey="total_net" name="total_net">
                {instTrades.map((r, i) => (
                  <Cell key={i} fill={r.total_net >= 0 ? "var(--up)" : "var(--down)"} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          <table className="inst-table">
            <thead>
              <tr>
                <th>日期</th><th>外資</th><th>投信</th><th>自營商</th><th>合計</th>
              </tr>
            </thead>
            <tbody>
              {[...instTrades].reverse().map((r) => (
                <tr key={r.date}>
                  <td>{r.date.slice(5)}</td>
                  <td className={dirClass(roundTo(r.foreign_net))}>{fmtZhang(r.foreign_net)}</td>
                  <td className={dirClass(roundTo(r.trust_net))}>{fmtZhang(r.trust_net)}</td>
                  <td className={dirClass(roundTo(r.dealer_net))}>{fmtZhang(r.dealer_net)}</td>
                  <td className={dirClass(roundTo(r.total_net))}>{fmtZhang(r.total_net)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <RevenueSection rows={revenue} active={mobileTab === "rev"} />

      <div className={`tab-quote ${mobileTab === "quote" ? "mobile-active" : ""}`}>
        <ScoreMethod />
      </div>

      {showAlertModal && (
        <AlertModal
          ticker={ticker}
          name={info.name}
          onClose={() => setShowAlertModal(false)}
        />
      )}
    </div>
  );
}

export function InfoItem({ label, value }) {
  return (
    <StatCell label={label} value={value} />
  );
}

// 分時圖 Y 軸上/下緣刻度畫成色塊（仿看盤App樣式），中間刻度維持普通文字
function AxisEdgeTick({ x, y, payload, ticks }) {
  const isTop    = !!ticks && payload.value === ticks[ticks.length - 1];
  const isBottom = !!ticks && payload.value === ticks[0];
  const label = payload.value.toFixed(2);
  if (!isTop && !isBottom) {
    return <text x={x} y={y} dy={3} textAnchor="end" fontSize={10} fill="#94a3b8">{label}</text>;
  }
  const color = isTop ? "var(--up)" : "var(--down)";
  const w = label.length * 6 + 8;
  return (
    <g transform={`translate(${x - w},${y - 8})`}>
      <rect width={w} height={16} rx={3} fill={color} />
      <text x={w / 2} y={11} textAnchor="middle" fontSize={10} fontWeight={700} fill="#04202b">{label}</text>
    </g>
  );
}

// 分時圖最高/最低點的浮動價格牌
function PriceBadge({ value, color, dy = 0, viewBox }) {
  if (!viewBox) return null;
  const label = String(value);
  const w = label.length * 6 + 10;
  const x = viewBox.x, y = viewBox.y + dy;
  // R1：開盤第一分鐘就是最高／最低時，徽章會蓋到左邊 Y 軸價格；左緣最多貼齊繪圖區（Y 軸寬 55）
  const left = Math.max(x - w / 2, 57);
  return (
    <g transform={`translate(${left},${y - 8})`}>
      <rect width={w} height={16} rx={3} fill={color} />
      <text x={w / 2} y={11} textAnchor="middle" fontSize={10} fontWeight={700} fill="#04202b">{label}</text>
    </g>
  );
}


// 月營收 vs 股價：綠色柱是月營收（億，右軸）、橘線是月底收盤價（左軸），下方列近 12 個月明細
function RevenueSection({ rows, active }) {
  const data = useMemo(
    () => (rows || []).map((r) => ({ ...r, revYi: r.rev != null ? Math.round(r.rev / 1000) / 100 : null })),  // 千元 → 億
    [rows],
  );
  const recent = data.slice(-12).reverse();
  const pctCls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
  const fmtPct = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v}%`);

  return (
    <div className={`institutional-section tab-rev ${active ? "mobile-active" : ""}`}>
      <h3>月營收 vs 股價{data.length > 0 && `（${data[0].ym.replace("-", "/")} 起）`}</h3>
      {rows == null ? (
        <p className="no-data">載入中...（第一次看這檔要補歷史股價，可能要幾秒）</p>
      ) : data.length === 0 ? (
        <p className="no-data">沒有月營收資料（ETF、金融股或新上市可能沒有）</p>
      ) : (
        <>
          <ResponsiveContainer width="100%" height={280}>
            <ComposedChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#333" vertical={false} />
              <XAxis dataKey="ym" tick={{ fontSize: 11 }} minTickGap={40} tickFormatter={(v) => v.replace("-", "/")} />
              <YAxis yAxisId="price" tick={{ fontSize: 11 }} width={44} />
              <YAxis yAxisId="rev" orientation="right" tick={{ fontSize: 11 }} width={44} tickFormatter={(v) => `${v}億`} />
              {/* L6：預設白底 tooltip 在深色主題下對比太低，改深底 */}
              <Tooltip
                contentStyle={{ background: "#131a22", border: "1px solid #334155", borderRadius: 6 }}
                labelStyle={{ color: "#e2e8f0" }}
                itemStyle={{ color: "#e2e8f0" }}
                labelFormatter={(l) => l.replace("-", "/")}
                formatter={(v, name) => (name === "月營收" ? [`${v} 億`, name] : [v, name])}
              />
              <Legend />
              <Bar yAxisId="rev" dataKey="revYi" name="月營收" fill="var(--dim)" fillOpacity={0.6} />
              <Line yAxisId="price" dataKey="price" name="月股價" stroke="#f59e0b" strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
          <table className="inst-table rev-table">
            <thead>
              <tr><th>年月</th><th>營收(億)</th><th>月增</th><th>年增</th><th>累計年增</th></tr>
            </thead>
            <tbody>
              {recent.map((r) => (
                <tr key={r.ym}>
                  <td>{r.ym.replace("-", "/")}</td>
                  <td>{r.revYi ?? "—"}</td>
                  <td className={pctCls(r.mom_pct)}>{fmtPct(r.mom_pct)}</td>
                  <td className={pctCls(r.yoy_pct)}>{fmtPct(r.yoy_pct)}</td>
                  <td className={pctCls(r.cum_yoy_pct)}>{fmtPct(r.cum_yoy_pct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
