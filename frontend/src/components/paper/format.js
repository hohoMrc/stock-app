// 模擬下單頁共用的格式化工具

// 錯誤訊息：後端 4xx 的 detail 是寫給使用者看的業務訊息（資金不足等），照顯示；
// 其他（5xx、網路錯誤）不外露原文，改成可理解的說法
export function friendlyError(e, fallback) {
  const status = e?.response?.status;
  const detail = e?.response?.data?.detail;
  if (status === 401) return "登入已過期，請重新登入後再試";
  if (status >= 400 && status < 500 && typeof detail === "string") return detail;
  if (!e?.response) return "連線失敗，請檢查網路後重試";
  return fallback;
}

export const fmtTime = (ts) => (ts ? new Date(ts * 1000).toLocaleString("zh-TW", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
