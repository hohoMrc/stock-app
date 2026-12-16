import { useEffect, useRef, useState, useCallback } from "react";

const stamp = () => new Date().toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" });

// 下單面板用的報價輪詢：盤中每 5 秒、盤後每 60 秒抓一次。
// 抓失敗時保留最後一筆報價、狀態標成 down，讓面板明講「連線中斷，顯示 HH:MM:SS 最後資料」並停用下單，
// 而不是靜默凍結還能按。
export default function usePolledQuote(fetcher, key, isLiveHours) {
  const [quote, setQuote] = useState(null);
  const [conn, setConn] = useState({ state: "idle", lastAt: null });
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const poll = useCallback(async (k) => {
    try {
      const q = await fetcherRef.current(k);
      setQuote(q);
      setConn({ state: "live", lastAt: stamp() });
    } catch {
      setConn((c) => ({ state: "down", lastAt: c.lastAt }));
    }
  }, []);

  useEffect(() => {
    setQuote(null);
    setConn({ state: "idle", lastAt: null });
    if (!key) return undefined;
    let alive = true;
    let timer;
    const tick = async () => {
      await poll(key);
      if (alive) timer = setTimeout(tick, isLiveHours() ? 5000 : 60000);
    };
    tick();
    return () => { alive = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, poll]);

  return { quote, conn, refresh: () => key && poll(key) };
}
