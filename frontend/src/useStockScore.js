// D3：個股評分資料（/api/stocks/{ticker}/score）
import { useEffect, useState } from "react";
import { getStockScore } from "./api";

// 切換股票時立刻清掉上一檔的評分（H3：舊資料不能看起來像新這一檔的）
export default function useStockScore(ticker) {
  const [state, setState] = useState({ loading: true, data: null, error: false });
  useEffect(() => {
    let alive = true;
    setState({ loading: true, data: null, error: false });
    getStockScore(ticker)
      .then((res) => { if (alive) setState({ loading: false, data: res.data, error: false }); })
      .catch(() => { if (alive) setState({ loading: false, data: null, error: true }); });
    return () => { alive = false; };
  }, [ticker]);
  return state;
}
