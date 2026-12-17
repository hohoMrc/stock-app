// 大盤頁共用：盤勢狀態、台北時間、日期格式。休市判斷以後端 is_trading_day（證交所開休市表，B1）為準，
// 後端不知道（null）時才退回只看星期。
export function twNow() {
  return new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Taipei" }));
}

export function twToday() {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" });   // "2026-12-15"
}

// 模組載入時就讀（App 之後會改寫網址、清掉查詢參數）
const DEV_PHASE = import.meta.env.DEV ? new URLSearchParams(window.location.search).get("phase") : null;
export const DEV_FOLD_OPEN = import.meta.env.DEV && new URLSearchParams(window.location.search).get("fold") === "open";

// "pre" 盤前、"intraday" 盤中、"post" 盤後、"closed" 休市
export function marketStatus(isTradingDay) {
  // 本機驗收用：開發模式可用 ?phase=pre|intraday|post|closed 模擬時段（正式 build 不含）
  if (DEV_PHASE && STATUS_LABEL[DEV_PHASE]) return DEV_PHASE;
  const tw = twNow();
  const weekend = tw.getDay() === 0 || tw.getDay() === 6;
  if (isTradingDay === false || (isTradingDay == null && weekend)) return "closed";
  const mins = tw.getHours() * 60 + tw.getMinutes();
  if (mins < 9 * 60) return "pre";
  if (mins <= 13 * 60 + 30) return "intraday";
  return "post";
}

export const STATUS_LABEL = { pre: "盤前", intraday: "盤中", post: "盤後", closed: "休市" };

export const md = (iso) => (iso ? `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}` : "");

export const fmtNum = (v, digits = 2) =>
  v == null ? "—" : Number(v).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });

// 盤後法人公布時段（14:55～18:00，台北時間）：官方約 15:00 公布，這段時間資料還沒到就輪詢補抓
export function inPublishWindow() {
  const t = new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Taipei", hour12: false }).slice(0, 5);
  return t >= "14:55" && t < "18:00";
}
