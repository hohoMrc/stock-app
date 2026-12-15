// 台股漲跌顏色慣例：漲紅（.up）、跌綠（.down）、平盤中性（空字串）。全站共用，不要各頁自己寫一份。
export const dirClass = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
