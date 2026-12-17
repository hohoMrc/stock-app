import { useEffect, useRef, useState, useCallback } from "react";

const stamp = () => new Date().toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" });

// 下單面板用的報價輪詢：盤中每 5 秒、盤後每 60 秒抓一次。
// 抓失敗時保留最後一筆報價、狀態標成 down，讓面板明講「連線中斷，顯示 HH:MM:SS 最後資料」並停用下單，
// 而不是靜默凍結還能按。
// X5：state＝loading（還沒拿到第一筆）／live／down。只有超過 DOWN_AFTER_MS 都拿不到報價才算 down，
// 切分頁瞬間、單次請求失敗不會閃「報價中斷」
const DOWN_AFTER_MS = 5000;

export default function usePolledQuote(fetcher, key, isLiveHours) {
  const [quote, setQuote] = useState(null);
  const [conn, setConn] = useState({ state: "loading", lastAt: null });
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const okAtRef = useRef(Date.now());   // 最後一次成功（或開始載入）的時間

  const poll = useCallback(async (k) => {
    try {
      const q = await fetcherRef.current(k);
      setQuote(q);
      okAtRef.current = Date.now();
      setConn({ state: "live", lastAt: stamp() });
      return true;
    } catch {
      const down = Date.now() - okAtRef.current > DOWN_AFTER_MS;
      setConn((c) => ({ state: down ? "down" : c.state, lastAt: c.lastAt }));
      return false;
    }
  }, []);

  useEffect(() => {
    setQuote(null);
    setConn({ state: "loading", lastAt: null });
    okAtRef.current = Date.now();
    if (!key) return undefined;
    let alive = true;
    let timer;
    const tick = async () => {
      const ok = await poll(key);
      // 失敗就 2 秒後重試，才能在 5 秒門檻前恢復、或確實判定為中斷
      if (alive) timer = setTimeout(tick, !ok ? 2000 : isLiveHours() ? 5000 : 60000);
    };
    tick();
    return () => { alive = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, poll]);

  return { quote, conn, refresh: () => key && poll(key) };
}
