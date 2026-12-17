import axios from "axios";

const api = axios.create({ baseURL: import.meta.env.VITE_API_BASE_URL || "http://localhost:8000", timeout: 300000 });

// 自動帶入 JWT token
api.interceptors.request.use((config) => {
  const token = localStorage.getItem("token");
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// token 過期/無效：後端統一回這句話（跟登入失敗的「帳號或密碼錯誤」是不同訊息，
// 這裡故意用精確比對，避免把登入表單本身輸入錯密碼也誤判成需要自動登出重開視窗）。
api.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.data?.detail === "Token 無效或已過期") {
      window.dispatchEvent(new CustomEvent("auth:expired"));
    }
    return Promise.reject(err);
  }
);

export const searchStocks = (q) => api.get("/api/stocks/search", { params: { q } });
export const getStock = (ticker) => api.get(`/api/stocks/${ticker}`);
// D5：個股綜合評分（規則式，非 AI），以最近已收盤日為基準
export const getStockScore = (ticker) => api.get(`/api/stocks/${ticker}/score`);
export const getStockLiveQuote = (ticker) => api.get(`/api/stocks/${ticker}/live-quote`);
// adjusted：S4 還原權息日 K（只支援 interval=1d）
export const getHistory = (ticker, period = "3mo", interval = "1d", adjusted = false) =>
  api.get(`/api/stocks/${ticker}/history`, { params: adjusted ? { period, interval, adjusted: true } : { period, interval } });
export const screenStocks = (filters) => api.post("/api/stocks/screen", filters);
export const scanWeeklySurge = (params) => api.get("/api/stocks/scan/weekly-surge", { params });
export const scanMaSqueeze   = (limit = 200) => api.get("/api/stocks/scan/ma-squeeze",  { params: { limit } });
export const scanWeeklyPullbackMa54 = () => api.get("/api/stocks/scan/weekly-pullback-ma54");
export const getEma60Watchlist = () => api.get("/api/stocks/scan/near-ema60/watchlist");
export const getEma60Breakouts = () => api.get("/api/stocks/scan/near-ema60/breakouts");

// 月營收佈告欄
export const getRevenueBoard = (ym) => api.get("/api/revenue", { params: ym ? { ym } : {} });
export const getRevenueMeta = () => api.get("/api/revenue/meta");
export const getTickerRevenue = (ticker) => api.get(`/api/revenue/ticker/${ticker}`);
export const getRevenueIndustry = (ym, market) => api.get("/api/revenue/industry", { params: { ...(ym ? { ym } : {}), ...(market ? { market } : {}) } });
export const getIndustryStocks = (industry, exclude, useParent = false) =>
  api.get(`/api/stocks/industry/${encodeURIComponent(industry)}`, { params: { exclude, use_parent: useParent } });
export const getIndustryTopMovers = (industry, limit = 5, direction = "up") =>
  api.get(`/api/stocks/industry/${encodeURIComponent(industry)}/top-movers`, { params: { limit, direction } });
export const getTradeValueRanking = (limit = 50, force = false) => api.get("/api/stocks/ranking/trade-value", { params: { limit, force } });
export const getTurnoverRanking   = (limit = 50, force = false) => api.get("/api/stocks/ranking/turnover",     { params: { limit, force } });
export const getMoversRanking     = (direction = "up", limit = 50, force = false) => api.get("/api/stocks/ranking/movers", { params: { direction, limit, force } });
export const getIndustryPerformance = (force = false) => api.get("/api/stocks/ranking/industry", { params: { force } });
export const getUpcomingDividends = (days = 60, force = false) => api.get("/api/stocks/dividends/upcoming", { params: { days, force } });
export const getWatchlistQuotes   = (tickers = []) => api.get("/api/stocks/watchlist-quotes", { params: { tickers: tickers.join(",") } });
export const getOrderbook         = (ticker)     => api.get(`/api/stocks/${ticker}/orderbook`);
export const getInstitutionalTrades = (ticker, days = 30) => api.get(`/api/stocks/${ticker}/institutional-trades`, { params: { days } });
export const getIntradayChart = (ticker) => api.get(`/api/stocks/${ticker}/intraday-chart`);
export const getIntradayCandles = (ticker, timeframe = "15") => api.get(`/api/stocks/${ticker}/intraday-candles`, { params: { timeframe } });

// 台指期
export const getFuturesQuote         = (product = "TXF")                  => api.get("/api/futures/quote",         { params: { product } });
export const getFuturesCandles       = (timeframe = "60", product = "TXF") => api.get("/api/futures/candles",        { params: { timeframe, product } });
export const getFuturesInstitutional = ()                                   => api.get("/api/futures/institutional");
export const getUtBotSignals         = ()                                   => api.get("/api/futures/ut-bot-signals");
export const getSupertrendSignals    = ()                                   => api.get("/api/futures/supertrend-signals");
export const getTrades            = (ticker, limit = 30) => api.get(`/api/stocks/${ticker}/trades`, { params: { limit } });

// Auth
export const register = (username, password) => api.post("/api/auth/register", { username, password });
export const login    = (username, password) => api.post("/api/auth/login",    { username, password });

// Admin
export const adminListUsers        = ()                        => api.get("/api/admin/users");
export const adminChangePassword   = (userId, new_password)    => api.patch(`/api/admin/users/${userId}/password`, { new_password });
export const adminDeleteUser       = (userId)                  => api.delete(`/api/admin/users/${userId}`);

// Watchlist（後端版）
export const fetchWatchlist   = ()                => api.get("/api/watchlist");
export const addWatch         = (ticker, groupId = 1) => api.post(`/api/watchlist/${ticker}`, null, { params: { group_id: groupId } });
export const removeWatch      = (ticker)          => api.delete(`/api/watchlist/${ticker}`);
export const updateWatchNote  = (ticker, note)    => api.patch(`/api/watchlist/${ticker}/note`, { note });
export const getWatchlistGroups    = ()                       => api.get("/api/watchlist/groups");
export const renameWatchlistGroup  = (groupId, name)          => api.patch(`/api/watchlist/groups/${groupId}`, { name });
export const updateWatchlistGroup  = (ticker, groupId)        => api.patch(`/api/watchlist/${ticker}/group`, { group_id: groupId });

// 模擬下單
export const getPaperAccount   = ()                          => api.get("/api/paper/account");
export const getPaperPositions = ()                          => api.get("/api/paper/positions");
export const getPaperOrders    = (limit = 50)                => api.get("/api/paper/orders", { params: { limit } });
export const placePaperOrder   = (ticker, side, lots, price)  => api.post("/api/paper/order", { ticker, side, lots, ...(price != null ? { price } : {}) });
export const depositPaperCash  = ()                          => api.post("/api/paper/deposit");
export const getPaperPerformance = ()                        => api.get("/api/paper/performance");
export const createStockSmartOrder = (ticker, side, lots, triggerPrice, orderType = "stop") =>
  api.post("/api/paper/smart-order", { ticker, side, lots, trigger_price: triggerPrice, order_type: orderType });
export const getStockSmartOrders  = ()          => api.get("/api/paper/smart-orders");
export const cancelStockSmartOrder = (orderId)  => api.delete(`/api/paper/smart-orders/${orderId}`);
export const updateStockSmartOrderNote = (orderId, note) => api.patch(`/api/paper/smart-orders/${orderId}/note`, { note });

export const getDaytradePaperAccount   = ()                          => api.get("/api/paper-daytrade/account");
export const getDaytradePaperPositions = ()                          => api.get("/api/paper-daytrade/positions");
export const getDaytradePaperOrders    = (limit = 50)                => api.get("/api/paper-daytrade/orders", { params: { limit } });
export const placeDaytradePaperOrder   = (ticker, side, lots, price)  => api.post("/api/paper-daytrade/order", { ticker, side, lots, ...(price != null ? { price } : {}) });
export const depositDaytradePaperCash  = ()                          => api.post("/api/paper-daytrade/deposit");
export const getDaytradePaperPerformance = ()                        => api.get("/api/paper-daytrade/performance");

export const getFuturesPaperAccount   = ()                    => api.get("/api/paper-futures/account");
export const getFuturesPaperPositions = ()                    => api.get("/api/paper-futures/positions");
export const getFuturesPaperOrders    = (limit = 50)          => api.get("/api/paper-futures/orders", { params: { limit } });
export const placeFuturesOrder = (product, side, qty, price) =>
  api.post("/api/paper-futures/order", { product, side, qty, ...(price != null ? { price } : {}) });
export const depositFuturesCash       = ()                    => api.post("/api/paper-futures/deposit");
export const getFuturesPaperPerformance = ()                  => api.get("/api/paper-futures/performance");
export const createSmartOrder = (product, side, qty, triggerPrice, orderType = "stop") =>
  api.post("/api/paper-futures/smart-order", { product, side, qty, trigger_price: triggerPrice, order_type: orderType });
export const getSmartOrders  = ()          => api.get("/api/paper-futures/smart-orders");
export const cancelSmartOrder = (orderId)  => api.delete(`/api/paper-futures/smart-orders/${orderId}`);
export const updateSmartOrderNote = (orderId, note) => api.patch(`/api/paper-futures/smart-orders/${orderId}/note`, { note });

// 新聞
export const getHotNews = (limit = 30) => api.get("/api/news/hot", { params: { limit } });
export const getNewsSummary = () => api.get("/api/news/summary");

// 個人化提醒
export const createAlert = (body) => api.post("/api/alerts", body);
export const getAlerts   = () => api.get("/api/alerts");
export const updateAlert = (id, body) => api.patch(`/api/alerts/${id}`, body);
export const deleteAlert = (id) => api.delete(`/api/alerts/${id}`);

export const getMarketOverview = () => api.get("/api/market/overview");
export const getMarketBreadth = () => api.get("/api/market/breadth");
export const getMarketInstitutionalHistory = (days = 20) => api.get("/api/market/institutional-history", { params: { days } });
export const getWeeklyCalendar = (days = 8) => api.get("/api/market/calendar/weekly", { params: { days } });
export const getPremarketNews  = (limit = 15) => api.get("/api/market/news/premarket", { params: { limit } });
export const getTodayFocus     = (limit = 10) => api.get("/api/market/news/today-focus", { params: { limit } });
export const getMarketHighlights = () => api.get("/api/market/highlights");
export const getTodayFocusSummary = () => api.get("/api/market/news/today-summary");

// Claude 自動選股交易（長期投資／短期交易，唯讀觀察用）
export const getClaudePortfolio      = (strategy) => api.get(`/api/claude-trader/portfolio/${strategy}`);
export const getClaudeStrategyConfig = ()          => api.get("/api/claude-trader/config");
export const getClaudePerformance    = (strategy) => api.get(`/api/claude-trader/performance/${strategy}`);

// 訊號績效總覽
export const getSignalOverview = (days = 180) => api.get("/api/signals/overview", { params: { days } });

// 系統監控
export const getScanBaseDate = () => api.get("/api/stocks/scan/base-date");
// 選股三型態：盤後預算的掃描結果、歷史回測成績單
export const getPatternScan = (pattern) => api.get(`/api/stocks/scan/patterns/${pattern}`);
export const getPatternBacktests = () => api.get("/api/signals/patterns");
export const getSystemStatus = () => api.get("/api/system/status");
