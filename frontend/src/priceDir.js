// 台股漲跌顏色慣例：漲紅（.up）、跌綠（.down）、平盤中性（空字串）。全站共用，不要各頁自己寫一份。
export const dirClass = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");

// R3：四捨五入後的 -0（例如 -0.3 張 → Math.round 得 -0，toLocaleString 會印出「-0」）一律當 0。
// 顯示與上色都要用「四捨五入後」的值，不然畫面寫 0 卻被上成綠色。
export const roundTo = (v, digits = 0) => {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return r === 0 ? 0 : r;   // -0 === 0 為 true，回傳字面 0 去掉負號
};

// 帶正負號的數字（正數加「+」），digits 為最多小數位數
export const fmtSigned = (v, { digits = 2, suffix = "" } = {}) => {
  if (v == null) return "—";
  const r = roundTo(v, digits);
  return `${r > 0 ? "+" : ""}${r.toLocaleString(undefined, { maximumFractionDigits: digits })}${suffix}`;
};
