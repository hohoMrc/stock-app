// 台股現股手續費／證交稅試算（比照 backend/app/services/paper_trading.py 的公式）
export const COMMISSION_RATE = 0.001425;
export const COMMISSION_MIN  = 20;
export const TAX_RATE        = 0.003;
export const DAY_TRADE_TAX_RATE = 0.0015; // 現股當沖賣出證交稅減半

export const calcFee = (amount) => Math.max(Math.round(amount * COMMISSION_RATE), COMMISSION_MIN);
export const calcTax = (amount, rate = TAX_RATE) => Math.round(amount * rate);

// 期貨模擬（比照 backend/app/services/paper_futures.py 的約略值，只用於下單前預估顯示）
export const FUTURES_MULTIPLIER = { TXF: 200, TMF: 10 };
export const FUTURES_MARGIN     = { TXF: 636000, TMF: 31800 };
export const FUTURES_FEE_PER_LOT = 50;
export const FUTURES_TAX_RATE    = 0.00002;
export const calcFuturesTax = (price, qty, product) => Math.round(price * FUTURES_MULTIPLIER[product] * qty * FUTURES_TAX_RATE);
