import { useState, useEffect } from "react";
import { getSignalOverview, screenStocks, scanWeeklySurge, scanMaSqueeze, scanWeeklyPullbackMa54, getEma60Watchlist, getEma60Breakouts, getScanBaseDate, getPatternScan, getPatternBacktests, getWatchlistQuotes } from "../api";
import { hasTodayCloseData, isTradingHours } from "../marketHours";
import { Card, PillGroup, DataTable, ChangeText, StrategyBadge } from "./ui";
import { dirClass, fmtSigned } from "../priceDir";

// 後端不同掃描來源回傳的交易所欄位有的是原始代碼（TW/TWO），有的已經是中文，統一轉成手機版卡片用的縮寫
const EXCHANGE_TAG = { TW: "市", TWO: "櫃", "上市": "市", "上櫃": "櫃" };

const DEFAULT_TICKERS = [
  // 半導體
  "2330", "2303", "2454", "3711", "2379", "2344", "2408",
  // 電子製造 / 零組件
  "2317", "2357", "2308", "2382", "2395", "3008", "2301", "2327",
  // 通訊 / 網路
  "2412", "4904", "3045",
  // 金融
  "2882", "2881", "2891", "2886", "2884",
  // 石化 / 傳產
  "1301", "1303", "1326", "2002", "1101",
  // 股金寶找到的高週漲幅個股
  "2481", "3588", "6168", "6226", "6243", "6573", "6834",
];

const EMPTY_FILTERS = {
  min_price: "", max_price: "",
  min_volume: "",
  min_market_cap: "", max_market_cap: "",
  min_capital: "",
  min_pe: "", max_pe: "",
  min_dividend_yield: "",
  min_weekly_change: "",
  near_ma: "", near_ma_pct: "3",
  pattern: "",
  min_prev_day_change: "",
  ma20_rising: false,
  price_above_ma5_ma60: false,
  custom_tickers: "",
};

const MA_OPTIONS = [
  { value: "", label: "不篩選" },
  { value: "ma5",   label: "週線 (MA5)" },
  { value: "ma20",  label: "月線 (MA20)" },
  { value: "ma60",  label: "季線 (MA60)" },
  { value: "ma240", label: "年線 (MA240)" },
  { value: "ema60", label: "EMA60 (指數移動平均)" },
];

// 快速篩選按鈕對應到策略成績單的 scan_type（判定直接讀成績單同一支 API，不在前端另外寫一份）
// 貼線觀察名單是每天「EMA60近線」掃到的股票累積而成，所以看 near_ema60 的判定
const PRESET_SCAN_TYPE = {
  weekly_surge: "weekly_surge",
  bird_beak: "bird_beak",
  weekly_pullback_ma54: "weekly_pullback_ma54",
  ema60_watchlist: "near_ema60",
  ema60_breakout: "ema60_breakout",
};
// 選股三型態（規則式篩選，盤後預算；判定來自 scripts/pattern_backtest.py 的歷史回測，對加權指數超額）
const PATTERN_PRESETS = [
  { key: "pattern_y1", label: "📈 Y1 趨勢突破", sub: "60 日新高・量比 ≥1.5",
    title: "收盤創 60 日新高、MA20 > MA60 且 MA20 較 5 日前上彎、量比 ≥ 1.5、綜合評分 ≥ 58" },
  { key: "pattern_y2", label: "🔁 Y2 拉回買點", sub: "MA20 ±3%・量縮",
    title: "MA60 較 10 日前上彎、收盤在 MA20 ±3% 內、RSI14 介於 40–55、量比 ≤ 0.8、綜合評分 ≥ 50" },
  { key: "pattern_y3", label: "🏦 Y3 法人＋營收", sub: "連買 ≥3 日・營收年增 ≥20%",
    title: "外資或投信連續買超 ≥ 3 個交易日、最近已公告月營收年增 ≥ 20%、收盤 > MA20、綜合評分 ≥ 55" },
];
const PATTERN_KEYS = new Set(PATTERN_PRESETS.map((p) => p.key));
for (const p of PATTERN_PRESETS) PRESET_SCAN_TYPE[p.key] = p.key;

const VERDICT_CLASS = { "有效": "good", "普通": "fair", "無效": "bad", "樣本不足": "pending" };

export default function StockScreener({ onSelect, filters, setFilters, results, setResults, searched, setSearched, autoScan, onAutoScanHandled, active = true, onOpenScorecard }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [resultMode, setResultMode] = useState(""); // "weekly_surge" | ""
  const [screenerTab, setScreenerTab] = useState("quick"); // "quick" | "condition"
  // 策略成績單判定 {scan_type: {verdict, excess_20d}}；null = 還在載入
  const [verdicts, setVerdicts] = useState(null);
  const [autoDefaultDone, setAutoDefaultDone] = useState(false);
  // T4：DB 日 K 掃描（週漲幅、鳥嘴）回傳的掃描基準日（DB 最新收盤日），顯示在結果標題
  const [scanDate, setScanDate] = useState(null);

  // V5：掃描前就標示基準日（DB 最新收盤日）；無效策略點下去先確認
  const [baseDate, setBaseDate] = useState(null);
  const [confirmKey, setConfirmKey] = useState(null);
  useEffect(() => {
    getScanBaseDate().then((res) => setBaseDate(res.data.scan_date || null)).catch(() => {});
  }, []);

  // 三型態的判定來自歷史回測表（不是訊號追蹤），兩支 API 合併成同一份 verdicts，按鈕徽章共用
  const [patternScanDate, setPatternScanDate] = useState(undefined);   // undefined＝載入中、null＝確實還沒掃過
  const [marketFilter, setMarketFilter] = useState(null);   // {close, ma60}：結果頁 Y4 說明用
  useEffect(() => {
    const overview = getSignalOverview(180)
      .then((res) => Object.fromEntries((res.data.data || []).map((s) => [s.scan_type, s])))
      .catch(() => ({}));
    const patterns = getPatternBacktests()
      .then((res) => {
        setPatternScanDate(res.data.last_scan_date || null);
        return Object.fromEntries((res.data.patterns || []).map((p) => [p.pattern, p]));
      })
      .catch(() => { setPatternScanDate(null); return {}; });
    Promise.all([overview, patterns]).then(([a, b]) => setVerdicts({ ...a, ...b }));
  }, []);

  const handlePatternScan = async (key) => {
    setResultMode(key);
    setScanDate(null);
    setMarketFilter(null);
    setLoading(true);
    setError(null);
    setResults([]);
    setFilters({ ...EMPTY_FILTERS });
    try {
      const res = await getPatternScan(key);
      let rows = res.data.stocks || [];
      setScanDate(res.data.scan_date || null);
      setMarketFilter(res.data.index_close != null ? { close: res.data.index_close, ma60: res.data.index_ma60 } : null);
      // 盤中：價格／漲跌幅換成即時報價（訊號本身仍以掃描基準日收盤為準，盤中不重算）
      if (rows.length && isTradingHours()) {
        try {
          const q = await getWatchlistQuotes(rows.map((r) => r.ticker));
          const live = Object.fromEntries((q.data.stocks || []).map((x) => [x.ticker, x]));
          rows = rows.map((r) => (live[r.ticker]?.close != null
            ? { ...r, live_price: live[r.ticker].close, live_change_pct: live[r.ticker].change_pct } : r));
        } catch { /* 即時報價失敗就顯示收盤 */ }
      }
      setResults(rows);
      setSearched(true);
    } catch (e) {
      setError(e?.response?.data?.detail || e.message || "讀取掃描結果失敗");
      setSearched(true);
    } finally {
      setLoading(false);
    }
  };

  // 週漲幅急漲固定條件
  const WEEKLY_SURGE_PRESET = {
    min_weekly_change: "20",  // 週漲幅 ≥ 20%
    min_volume: "1000",       // 日成交量 ≥ 1000 張
    min_capital: "2",         // 股本 ≥ 2 億元
  };

  const handleWeeklySurge = async () => {
    setResultMode("weekly_surge");
    setScanDate(null);
    setLoading(true);
    setError(null);
    setResults([]);
    try {
      const res = await scanWeeklySurge({ min_weekly_change: 20, min_volume: 1000, min_capital: 2 });
      setResults(res.data.stocks);
      setScanDate(res.data.scan_date || null);
      setSearched(true);
    } catch (e) {
      console.error(e);
      setError(e?.response?.data?.detail || e.message || "掃描失敗");
      setSearched(true);
    } finally {
      setLoading(false);
    }
  };

  const handleWeeklyPullbackMa54 = async () => {
    setResultMode("weekly_pullback_ma54");
    setLoading(true);
    setError(null);
    setResults([]);
    setFilters({ ...EMPTY_FILTERS });
    try {
      const res = await scanWeeklyPullbackMa54();
      setResults(res.data.stocks);
      setSearched(true);
    } catch (e) {
      setError(e?.response?.data?.detail || e.message || "掃描失敗");
      setSearched(true);
    } finally {
      setLoading(false);
    }
  };

  const handleEma60Watchlist = async () => {
    setResultMode("ema60_watchlist");
    setLoading(true);
    setError(null);
    setResults([]);
    setFilters({ ...EMPTY_FILTERS });
    try {
      const res = await getEma60Watchlist();
      setResults(res.data.stocks);
      setSearched(true);
    } catch (e) {
      setError(e?.response?.data?.detail || e.message || "查詢失敗");
      setSearched(true);
    } finally {
      setLoading(false);
    }
  };

  const handleEma60Breakouts = async () => {
    setResultMode("ema60_breakout");
    setLoading(true);
    setError(null);
    setResults([]);
    setFilters({ ...EMPTY_FILTERS });
    try {
      const res = await getEma60Breakouts();
      setResults(res.data.stocks);
      setSearched(true);
    } catch (e) {
      setError(e?.response?.data?.detail || e.message || "查詢失敗");
      setSearched(true);
    } finally {
      setLoading(false);
    }
  };

  const handlePattern = async (pattern) => {
    const newFilters = { ...EMPTY_FILTERS, pattern, custom_tickers: filters.custom_tickers };
    setFilters(newFilters);
    // 鳥嘴與分歧：直接掃全市場 DB，不透過 screenStocks
    if (pattern === "bird_beak" && !newFilters.custom_tickers) {
      setResultMode("bird_beak");
      setScanDate(null);
      setLoading(true);
      setError(null);
      setResults([]);
      try {
        const res = await scanMaSqueeze(200);
        setResults(res.data.stocks);
        setScanDate(res.data.scan_date || null);
        setSearched(true);
      } catch (e) {
        setError(e?.response?.data?.detail || e.message || "掃描失敗");
        setSearched(true);
      } finally {
        setLoading(false);
      }
      return;
    }
    setResultMode("");
    runScreen(newFilters);
  };

  // 從大盤狀態首頁「昨日/今日訊號」點進來時，帶著要跑哪個掃描一起過來，
  // 不然只是導到這一頁、畫面卻是空的，還要使用者自己再點一次按鈕。
  useEffect(() => {
    if (!autoScan) return;
    const runners = {
      ma_squeeze:            () => handlePattern("bird_beak"),
    };
    runners[autoScan]?.();
    onAutoScanHandled?.();
  }, [autoScan]);

  // 進頁預設：只自動執行被成績單判定「有效」的策略；沒有有效策略就不預設，顯示引導文字（H6/M4）
  useEffect(() => {
    if (!active || autoDefaultDone || verdicts == null || autoScan || searched || loading) return;
    setAutoDefaultDone(true);
    const runners = {
      weekly_surge: handleWeeklySurge, bird_beak: () => handlePattern("bird_beak"),
      weekly_pullback_ma54: handleWeeklyPullbackMa54, ema60_watchlist: handleEma60Watchlist,
      ema60_breakout: handleEma60Breakouts,
      ...Object.fromEntries(PATTERN_PRESETS.map((p) => [p.key, () => handlePatternScan(p.key)])),
    };
    const best = Object.keys(PRESET_SCAN_TYPE)
      .map((k) => ({ k, v: verdicts[PRESET_SCAN_TYPE[k]] }))
      .filter(({ v }) => v?.verdict === "有效")
      .sort((a, b) => b.v.excess_20d - a.v.excess_20d)[0];
    if (best) runners[best.k]();
  }, [active, verdicts]);

  const handleScreen = () => runScreen(filters);

  const runScreen = async (f) => {
    setResultMode(""); // clear special modes
    setLoading(true);
    setError(null);
    setResults([]);
    try {
      const tickers = f.custom_tickers
        ? f.custom_tickers.split(/[,\s]+/).filter(Boolean)
        : [];

      const n = (v) => v ? parseFloat(v) : null;
      const payload = {
        tickers,
        min_price: n(f.min_price), max_price: n(f.max_price),
        min_volume: n(f.min_volume),
        min_market_cap: n(f.min_market_cap), max_market_cap: n(f.max_market_cap),
        min_capital: n(f.min_capital),
        min_pe: n(f.min_pe), max_pe: n(f.max_pe),
        min_dividend_yield: n(f.min_dividend_yield),
        min_weekly_change: n(f.min_weekly_change),
        near_ma: f.near_ma || null,
        near_ma_pct: parseFloat(f.near_ma_pct) || 3,
        pattern: f.pattern || null,
        min_prev_day_change: n(f.min_prev_day_change),
        ma20_rising: f.ma20_rising || false,
        price_above_ma5_ma60: f.price_above_ma5_ma60 || false,
      };

      const res = await screenStocks(payload);
      setResults(res.data.stocks);
      setSearched(true);
    } catch (e) {
      console.error(e);
      setError(e?.response?.data?.detail || e.message || "篩選失敗，請確認後端是否運行");
      setSearched(true);
    } finally {
      setLoading(false);
    }
  };

  // 切分頁籤時把上一個分頁篩出來的結果清掉，不然切到「條件篩選」下面還會看到
  // 剛剛「快速篩選」跑出來的結果，容易誤會是條件篩選跑出來的。
  const switchTab = (tab) => {
    if (tab === screenerTab) return;
    setScreenerTab(tab);
    setResults([]);
    setSearched(false);
    setError(null);
    setResultMode("");
  };

  const hasMA = !!filters.near_ma;
  const hasPattern = !!filters.pattern;
  const isEma60WatchlistMode = resultMode === "ema60_watchlist";
  const isEma60BreakoutMode = resultMode === "ema60_breakout";
  const isPullbackMa54Mode = resultMode === "weekly_pullback_ma54";
  const PATTERN_LABEL = { bird_beak: "⚡ 鳥嘴與分歧", divergence: "⚡ 鳥嘴與分歧" };

  // U3：結果欄依模式組合，數字欄可排序；首欄股名＋代號固定（窄版橫向捲動）
  const pctCol = (key, label, opts = {}) => ({ key, label, num: true, sortable: true, render: (r) => <ChangeText pct={r[key]} arrow={false} />, ...opts });
  const plainCol = (key, label, opts = {}) => ({ key, label, num: true, sortable: true, ...opts });
  const isPatternMode = PATTERN_KEYS.has(resultMode);
  const patternColumns = [
    { key: "ticker", label: "股票", sortable: true, sortValue: (r) => r.ticker, render: (r) => (
      <span className="rank-stock">
        <span className="rank-name">{r.name}</span>
        <span className="rank-code num">{r.exchange && <span className="mrc-exchange-tag">{EXCHANGE_TAG[r.exchange] ?? r.exchange}</span>}{r.ticker}</span>
      </span>
    ) },
    { key: "price", label: results.some((r) => r.live_price != null) ? "現價" : "收盤", num: true, sortable: true,
      sortValue: (r) => r.live_price ?? r.close, render: (r) => r.live_price ?? r.close ?? "—" },
    { key: "change_pct", label: "漲跌幅", num: true, sortable: true, sortValue: (r) => r.live_change_pct ?? r.change_pct,
      render: (r) => <ChangeText pct={r.live_change_pct ?? r.change_pct} /> },
    { key: "score", label: "評分", num: true, sortable: true, render: (r) => <span className="pattern-score num">{r.score}</span> },
    { key: "vol_ratio", label: "量比", num: true, sortable: true, render: (r) => r.vol_ratio?.toFixed(2) ?? "—" },
    { key: "reasons", label: "入選理由（掃描基準日數值）", render: (r) => (
      <span className="pattern-reasons">
        {r.reasons.join("・")}
        {r.market_below_ma60 && <span className="pattern-market-badge">大盤濾網：指數跌破 MA60，訊號僅供觀察</span>}
      </span>
    ) },
    { key: "stop", label: "參考停損（-8% 或 MA60）", num: true, sortable: true,
      render: (r) => <span title={`以 ${r.stop_basis === "MA60" ? "MA60" : "收盤 -8%"} 為準`}>{r.stop}<small className="pattern-basis">{r.stop_basis}</small></span> },
    { key: "target", label: "參考停利 +20%", num: true, sortable: true },
  ];
  const resultColumns = [
    { key: "ticker", label: "股票", sortable: true, sortValue: (r) => r.ticker, render: (r) => (
      <span className="rank-stock">
        <span className="rank-name">{r.name}</span>
        <span className="rank-code num">{r.exchange && <span className="mrc-exchange-tag">{EXCHANGE_TAG[r.exchange] ?? r.exchange}</span>}{r.ticker}</span>
      </span>
    ) },
    plainCol("close", "股價", { sortValue: (r) => r.close ?? r.price, render: (r) => r.close ?? r.price ?? "—" }),
    pctCol("change_pct", "漲跌幅", { render: (r) => <ChangeText pct={r.change_pct} /> }),
    resultMode === "weekly_surge" && pctCol("weekly_change_pct", "週漲幅"),
    !isEma60WatchlistMode && !isEma60BreakoutMode && plainCol("volume_zhang", "成交量（張）", { render: (r) => r.volume_zhang?.toLocaleString() ?? "—" }),
    isEma60WatchlistMode && { key: "first_seen_date", label: "貼線日期", sortable: true },
    isEma60WatchlistMode && plainCol("entry_price", "進場價"),
    isEma60WatchlistMode && pctCol("since_entry_pct", "累計漲幅"),
    isEma60BreakoutMode && { key: "trigger_date", label: "觸發日期", sortable: true },
    isEma60BreakoutMode && plainCol("trigger_price", "觸發價"),
    isEma60BreakoutMode && pctCol("since_trigger_pct", "累計漲幅"),
    isEma60BreakoutMode && pctCol("return_5d", "5日報酬"),
    isEma60BreakoutMode && pctCol("return_10d", "10日報酬"),
    isEma60BreakoutMode && pctCol("return_20d", "20日報酬"),
    isPullbackMa54Mode && plainCol("ma54", "54MA"),
    isPullbackMa54Mode && plainCol("dev_pct", "收盤距54MA", { render: (r) => (r.dev_pct != null ? `+${r.dev_pct}%` : "—") }),
    isPullbackMa54Mode && pctCol("low_dev_pct", "近2週低點距54MA"),
    isPullbackMa54Mode && plainCol("pullback_pct", "距高點", { render: (r) => <span className="down" title={r.peak != null ? `近26週高點 ${r.peak}` : undefined}>{r.pullback_pct != null ? `${r.pullback_pct}%` : "—"}</span> }),
    hasMA && plainCol("ma_value", MA_OPTIONS.find((o) => o.value === filters.near_ma)?.label || "均線"),
    hasMA && pctCol("ma_deviation_pct", "偏離"),
    hasPattern && { key: "pattern", label: "型態", render: (r) => PATTERN_LABEL[r.pattern] ?? "—" },
  ].filter(Boolean);

  return (
    <div className="page ds-page screener-page">
      <h2>選股篩選</h2>
      <p className="ranking-hint">
        全市場類的篩選（週漲幅急漲／鳥嘴與分歧／週K拉回54MA／貼線觀察名單）都是讀資料庫收盤價，
        平日 15:30 排程更新，目前顯示的是{hasTodayCloseData() ? "今天" : "前一個交易日"}收盤的資料，不是即時股價。
      </p>

      <PillGroup label="篩選方式" className="screener-pills" value={screenerTab} onChange={switchTab}
        options={[{ value: "quick", label: "快速篩選（策略）" }, { value: "condition", label: "條件篩選" }]} />

      {/* 快捷條件按鈕 */}
      {screenerTab === "quick" && baseDate && (
        <p className="screener-base-date">掃描基準：<b className="num">{baseDate.slice(5).replace("-", "/")}</b> 收盤（資料庫最新日 K；當日收盤資料約 15:30 後更新）</p>
      )}
      {screenerTab === "quick" && (
        <p className="screener-base-date">
          Y1～Y3 型態掃描基準：{patternScanDate === undefined
            ? <span className="ui-skeleton screener-base-skel" aria-hidden="true" />
            : <b className="num">{patternScanDate ? `${patternScanDate.slice(5).replace("-", "/")} 收盤` : "尚未產生"}</b>}
          （每個交易日盤後約 17:00 預算，盤中不重算訊號；按鈕下徽章與超額報酬來自 2016 年起歷史回測，超額對加權指數）
        </p>
      )}
      {screenerTab === "quick" && (
      <div className="preset-bar">
        {[
          { key: "weekly_surge", label: "🚀 週漲幅急漲", onClick: handleWeeklySurge,
            title: "週漲幅 ≥ 20% 且 日成交量 ≥ 1000 張 且 股本 ≥ 2 億" },
          { key: "bird_beak", label: "⚡ 鳥嘴與分歧", sub: "日K 5MA／20MA", onClick: () => handlePattern("bird_beak"),
            title: "日K 5MA 與 20MA：近 15 天曾黏合後發散，MA5 站上 MA20 且收盤在 MA5 之上" },
          { key: "weekly_pullback_ma54", label: "🎯 週K拉回54MA", sub: "週K 10／18／54MA", onClick: handleWeeklyPullbackMa54,
            title: "週K漲多拉回54MA：54MA上揚、10MA與18MA都在54MA之上、近26週曾經10>18>54多頭排列、近26週高點 ≥ 54MA×1.5，近2週低點拉回到54MA -3%~+8%，收盤在54MA ~ +20%，日量 ≥ 1000 張" },
          { key: "ema60_watchlist", label: "📋 貼線觀察名單", onClick: handleEma60Watchlist,
            title: "每天被 EMA60近線 掃到的股票會自動加進這份觀察名單，噴出（爆量或站回EMA10）就會發通知並移到「貼線噴出追蹤」；太久沒動靜也會自動清掉（有效性看成績單的「EMA60近線」）" },
          { key: "ema60_breakout", label: "🚀 貼線噴出追蹤", onClick: handleEma60Breakouts,
            title: "最近30天內從貼線觀察名單噴出的股票，噴出後不會消失，繼續放這裡讓你追蹤後續表現。累計漲幅＝(目前股價－觸發價)÷觸發價，即時計算、每次打開頁面都會用最新報價更新；5日/10日/20日報酬＝觸發日之後第5/10/20個交易日的收盤價相對觸發價的漲跌幅，是固定值，交易日數一累積夠就自動算好存起來，之後不會再變動" },
          ...PATTERN_PRESETS.map((p) => ({ ...p, onClick: () => handlePatternScan(p.key) })),
        ].map(({ key, label, sub, onClick, title }) => {
          const v = verdicts?.[PRESET_SCAN_TYPE[key]];
          const invalid = v?.verdict === "無效";
          return (
            <div key={key} className={`preset-item${invalid ? " is-invalid" : ""}`}>
              <button
                className={`preset-btn preset-btn--pattern ${resultMode === key ? "active" : ""}`}
                onClick={invalid ? () => setConfirmKey(key) : () => { setConfirmKey(null); onClick(); }}
                aria-describedby={invalid ? `invalid-${key}` : undefined}
                disabled={loading}
                title={title}
              >
                {label}
                {sub && <span className="preset-btn-sub">{sub}</span>}
              </button>
              <div className="preset-verdict">
                {confirmKey === key && (
                  <div className="preset-invalid-confirm" id={`invalid-${key}`} role="alert">
                    此策略回測判定<b>無效</b>{v?.excess_20d != null ? `（20 日超額 ${fmtSigned(v.excess_20d, { digits: 2, suffix: "%" })}）` : ""}，結果僅供參考。
                    <span className="preset-invalid-actions">
                      <button type="button" onClick={() => { setConfirmKey(null); onClick(); }}>仍要掃描</button>
                      <button type="button" onClick={() => setConfirmKey(null)}>取消</button>
                    </span>
                  </div>
                )}
                {verdicts == null ? (
                  <span className="preset-verdict-loading">判定載入中…</span>
                ) : (
                  <>
                    <StrategyBadge verdict={v?.verdict}>{v?.verdict || "無資料"}</StrategyBadge>
                    {v?.excess_20d != null && (
                      <span className={`preset-excess num ${dirClass(v.excess_20d)}`} title="回測 20 日超額報酬（相對大盤）">
                        超額 {fmtSigned(v.excess_20d, { digits: 2, suffix: "%" })}
                      </span>
                    )}
                  </>
                )}
                {onOpenScorecard && (
                  <button type="button" className="preset-scorecard-link" onClick={() => onOpenScorecard(PRESET_SCAN_TYPE[key])}>
                    成績單 ↗
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      )}

      {screenerTab === "condition" && (
      <div className="filter-form">
        <div className="filter-section-title">基本面條件</div>

        <div className="filter-row">
          <label>股價範圍 (元)</label>
          <div className="filter-inputs">
            <input
              type="number"
              placeholder="最低"
              value={filters.min_price}
              onChange={(e) => setFilters({ ...filters, min_price: e.target.value })}
            />
            <span>～</span>
            <input
              type="number"
              placeholder="最高"
              value={filters.max_price}
              onChange={(e) => setFilters({ ...filters, max_price: e.target.value })}
            />
          </div>
        </div>

        <div className="filter-row">
          <label>日成交量 (≥ 張)</label>
          <input
            type="number"
            placeholder="例：1000"
            value={filters.min_volume}
            onChange={(e) => setFilters({ ...filters, min_volume: e.target.value })}
          />
        </div>

        <div className="filter-row">
          <label>市值範圍 (億元)</label>
          <div className="filter-inputs">
            <input
              type="number"
              placeholder="最低"
              value={filters.min_market_cap}
              onChange={(e) => setFilters({ ...filters, min_market_cap: e.target.value })}
            />
            <span>～</span>
            <input
              type="number"
              placeholder="最高"
              value={filters.max_market_cap}
              onChange={(e) => setFilters({ ...filters, max_market_cap: e.target.value })}
            />
          </div>
        </div>

        <div className="filter-row">
          <label>本益比範圍</label>
          <div className="filter-inputs">
            <input
              type="number"
              placeholder="最小 PE"
              value={filters.min_pe}
              onChange={(e) => setFilters({ ...filters, min_pe: e.target.value })}
            />
            <span>～</span>
            <input
              type="number"
              placeholder="最大 PE"
              value={filters.max_pe}
              onChange={(e) => setFilters({ ...filters, max_pe: e.target.value })}
            />
          </div>
        </div>

        <div className="filter-row">
          <label>最低殖利率 (%)</label>
          <input
            type="number"
            placeholder="例：3"
            value={filters.min_dividend_yield}
            onChange={(e) => setFilters({ ...filters, min_dividend_yield: e.target.value })}
          />
        </div>

        <div className="filter-divider" />
        <div className="filter-section-title">線型條件</div>

        <div className="filter-row">
          <label>股價接近均線</label>
          <select
            value={filters.near_ma}
            onChange={(e) => setFilters({ ...filters, near_ma: e.target.value })}
          >
            {MA_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>

        {hasMA && (
          <div className="filter-row">
            <label>偏離幅度 (%以內)</label>
            <div className="filter-inputs">
              <input
                type="number"
                min="0.5"
                max="20"
                step="0.5"
                value={filters.near_ma_pct}
                onChange={(e) => setFilters({ ...filters, near_ma_pct: e.target.value })}
              />
              <span className="filter-hint">
                股價在均線上方 0~{filters.near_ma_pct}%
              </span>
            </div>
          </div>
        )}

        <div className="filter-row">
          <label>均線型態</label>
          <div className="pattern-btns">
            {[
              { value: "",           label: "不篩選" },
              { value: "bird_beak",  label: "⚡ 鳥嘴與分歧", desc: "日K 5MA 與 20MA：近 15 天曾黏合後發散，MA5 站上 MA20 且收盤在 MA5 之上" },
            ].map((o) => (
              <button
                key={o.value}
                className={`pattern-btn ${filters.pattern === o.value ? "active" : ""}`}
                onClick={() => setFilters({ ...filters, pattern: o.value })}
                title={o.desc}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>

        <div className="filter-divider" />
        <div className="filter-section-title">價量技術條件</div>

        <div className="filter-row">
          <label>前日漲幅 ≥ (%)</label>
          <input
            type="number"
            placeholder="例：9"
            value={filters.min_prev_day_change}
            onChange={(e) => setFilters({ ...filters, min_prev_day_change: e.target.value })}
          />
        </div>

        <div className="filter-row">
          <label>技術訊號</label>
          <div className="tech-signal-checks">
            <label className="check-label">
              <input
                type="checkbox"
                checked={filters.ma20_rising}
                onChange={(e) => setFilters({ ...filters, ma20_rising: e.target.checked })}
              />
              MA20 向上（今日 &gt; 昨日）
            </label>
            <label className="check-label">
              <input
                type="checkbox"
                checked={filters.price_above_ma5_ma60}
                onChange={(e) => setFilters({ ...filters, price_above_ma5_ma60: e.target.checked })}
              />
              收盤價 &gt; MA5 且 MA60
            </label>
          </div>
        </div>

        <div className="filter-divider" />
        <div className="filter-section-title">股票範圍</div>

        <div className="filter-row">
          <label>自訂股票代號</label>
          <input
            type="text"
            placeholder="留空使用預設清單；多筆用逗號分隔（例：2330, 2317）"
            value={filters.custom_tickers}
            onChange={(e) => setFilters({ ...filters, custom_tickers: e.target.value })}
          />
        </div>

        <button className="screen-btn" onClick={handleScreen} disabled={loading}>
          {loading ? "篩選中..." : "開始篩選"}
        </button>
      </div>
      )}

      {loading && (
        <Card className="screener-loading" state="loading" skeletonHeight={180} />
      )}
      {loading && <p className="loading-hint" role="status">掃描全市場中（讀資料庫收盤價），通常數秒到數十秒…</p>}

      {searched && !loading && error && (
        <Card state="error" errorText={`掃描失敗：${error}`} onRetry={null} />
      )}

      {screenerTab === "quick" && !searched && !loading && !error && (
        <p className="screener-guide">
          👆 點選上方策略開始掃描。
          {verdicts && !Object.values(PRESET_SCAN_TYPE).some((t) => verdicts[t]?.verdict === "有效") &&
            "目前沒有被策略成績單判定為「有效」的策略，所以不預設任何一個；每個按鈕下方的徽章是成績單的回測判定。"}
        </p>
      )}

      {searched && !loading && !error && (
        <div className="screen-results sticky-name-table">
          {(() => {
            const v = verdicts?.[PRESET_SCAN_TYPE[resultMode]];
            if (!v) return null;
            return (
              <p className={`screener-verdict-line ${VERDICT_CLASS[v.verdict] || "pending"}`}>
                {v.excess_20d != null
                  ? <>策略成績單：回測 20 日超額報酬{isPatternMode ? "（對加權指數）" : ""} <b>{v.excess_20d > 0 ? "+" : ""}{v.excess_20d}%</b>{isPatternMode && v.count != null ? `（${v.count.toLocaleString()} 筆）` : ""}，判定<b>{v.verdict}</b></>
                  : <>策略成績單：{v.verdict || "尚無判定"}（樣本累積中）</>}
                {onOpenScorecard && (
                  <button type="button" className="preset-scorecard-link" onClick={() => onOpenScorecard(PRESET_SCAN_TYPE[resultMode])}>看成績單 ↗</button>
                )}
              </p>
            );
          })()}
          {isPatternMode && marketFilter?.ma60 != null && (
            <p className={`pattern-market-line ${marketFilter.close < marketFilter.ma60 ? "is-hit" : ""}`}>
              大盤濾網（Y4）：{scanDate?.slice(5).replace("-", "/")} 加權指數收盤 <b className="num">{marketFilter.close.toLocaleString()}</b>
              {marketFilter.close < marketFilter.ma60 ? " 跌破 " : " 站上 "}MA60 <b className="num">{Math.round(marketFilter.ma60).toLocaleString()}</b>
              {marketFilter.close < marketFilter.ma60 ? "，每檔標「訊號僅供觀察」。" : "，不加標濾網徽章。"}
            </p>
          )}
          <Card
            className="screener-results"
            title={`篩選結果（${results.length} 筆）`}
            stamp={scanDate && (resultMode === "weekly_surge" || resultMode === "bird_beak" || isPatternMode) ? `掃描基準：${scanDate} 收盤` : (resultMode ? `資料：${hasTodayCloseData() ? "今天" : "前一交易日"}收盤` : null)}
            state={results.length === 0 ? "empty" : "ok"}
            emptyText={isPatternMode
              ? (scanDate
                ? `${scanDate.slice(5).replace("-", "/")} 無符合 ${PATTERN_PRESETS.find((p) => p.key === resultMode)?.label.replace(/^\S+ /, "")} 條件的股票（不以其他策略補位）。`
                : "盤後掃描尚未產生結果（每個交易日約 17:00 後更新）。")
              : "沒有符合條件的股票。可以放寬條件，或換一個策略看看。"}
          >
            <DataTable columns={isPatternMode ? patternColumns : resultColumns} rows={results} rowKey={(r) => r.ticker}
              onRowClick={(r) => onSelect(r.ticker, resultMode)}
              defaultSort={resultMode === "weekly_surge" ? { key: "weekly_change_pct", dir: "desc" } : isPatternMode ? { key: "score", dir: "desc" } : null} />
            <p className="ui-footnote">
              表頭可點擊排序；點任一列看個股頁與綜合評分。
              {isPatternMode && "入選理由的均線、RSI、量比、評分用還原權息日 K 計算；價格欄為原始價（盤中為即時價）。"}
            </p>
          </Card>
          {isPatternMode && (
            <details className="pattern-rules">
              <summary>策略說明與風險規則（規則參考，非投資建議）</summary>
              <ul>
                <li><b>共用股票池</b>：近 20 日平均成交值 ≥ NT$5,000 萬、收盤 ≥ 10 元、掛牌後日 K ≥ 120 根、排除 ETF／ETN；
                  排除 Fugle 標示的處置股與暫停交易股。<b>全額交割股目前沒有資料來源，未排除</b>。</li>
                {PATTERN_PRESETS.map((p) => <li key={p.key}><b>{p.label.replace(/^\S+ /, "")}</b>：{p.title}。</li>)}
                <li><b>大盤濾網（Y4）</b>：加權指數收盤 &lt; MA60 時仍列出結果，但每檔加標「訊號僅供觀察」。</li>
                <li><b>參考停損</b>＝掃描日收盤 × 0.92 與 MA60 取較高者（MA60 高於收盤時只用 -8%，停損價一定低於參考進場價）；<b>參考停利</b>＝收盤 +20%。只呈現，不下單、不自動停損。</li>
                <li><b>部位與集中度</b>：單一個股建議不超過總資金 10%、同一產業不超過 25%（本頁不做即時檢查）。</li>
                <li>規則式篩選，不是 AI 預測，不保證獲利；回測績效不代表未來表現。</li>
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  );

}
