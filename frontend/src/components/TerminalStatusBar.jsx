import { useEffect, useState } from "react";
import { getMarketOverview, getMarketBreadth } from "../api";
import { isTradingHours } from "../marketHours";
import { ChangeText } from "./ui";

const WS_BASE = (import.meta.env.VITE_API_BASE_URL || "http://localhost:8000").replace(/^http/, "ws");

// U3 看盤頁頂部小狀態列：加權指數即時、漲跌家數、連線狀態（綠點＝即時更新中、灰點＝斷線＋最後資料時間）
// conn：父層個股 WebSocket 的狀態 { state: "live"|"down"|"idle", lastAt: "HH:MM:SS" }
export default function TerminalStatusBar({ conn }) {
  const [ix, setIx] = useState(null);        // { price, prevClose, time, date }
  const [fetchedAt, setFetchedAt] = useState(null);   // V7：頁面刷新時間，跟收盤時間分開標
  const [breadth, setBreadth] = useState(null);

  useEffect(() => {
    getMarketOverview().then((res) => {
      const t = res.data?.taiex;
      if (t) setIx({ price: t.price, prevClose: t.prev_close, time: t.time, date: t.data_date });
      setFetchedAt(new Date().toLocaleTimeString("zh-TW", { hour12: false, hour: "2-digit", minute: "2-digit", timeZone: "Asia/Taipei" }));
      if (res.data?.breadth) setBreadth(res.data.breadth);
    }).catch(() => {});
    const timer = setInterval(() => {
      if (!isTradingHours()) return;
      getMarketBreadth().then((res) => setBreadth(res.data)).catch(() => {});
    }, 60000);
    return () => clearInterval(timer);
  }, []);

  // 指數 WebSocket（只帶點位，漲跌用昨收算）；斷線 3 秒重連
  const [wsKey, setWsKey] = useState(0);
  useEffect(() => {
    const ws = new WebSocket(`${WS_BASE}/ws/index?symbol=IX0001`);
    ws.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.channel !== "indices" || d.index == null) return;
        const time = d.time ? new Date(d.time / 1000).toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" }) : null;
        // V7：盤後 WebSocket 仍會推（時間是推送當下），不能拿來蓋掉收盤時間
        if (!isTradingHours()) return;
        setIx((p) => (p ? { ...p, price: d.index, time } : p));
      } catch { /* 忽略格式錯誤的訊息 */ }
    };
    ws.onclose = () => setTimeout(() => setWsKey((k) => k + 1), 3000);
    return () => { ws.onclose = null; ws.close(); };
  }, [wsKey]);

  const change = ix?.price != null && ix?.prevClose ? Math.round((ix.price - ix.prevClose) * 100) / 100 : null;
  const pct = change != null ? Math.round((change / ix.prevClose) * 10000) / 100 : null;
  // 盤後 WebSocket 仍連著（只有 keepalive），不能說「即時更新中」
  const trading = isTradingHours();
  const live = conn?.state === "live" && trading;
  return (
    <div className="terminal-status" role="status">
      <span className="ts-item">
        <span className="ts-label">加權</span>
        <b className="num">{ix?.price != null ? ix.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—"}</b>
        <ChangeText change={change} pct={pct} />
      </span>
      {breadth && (
        <span className="ts-item ts-breadth">
          <span className="up num">漲 {breadth.up}</span>
          <span className="ts-dim num">平 {breadth.flat}</span>
          <span className="down num">跌 {breadth.down}</span>
        </span>
      )}
      <span className={`ts-item ts-conn ${live ? "is-live" : conn?.state === "down" && trading ? "is-down" : ""}`}>
        <span className="ts-dot" aria-hidden="true" />
        {live ? `即時更新中${conn.lastAt ? ` · ${conn.lastAt}` : ""}`
          : conn?.state === "down" && trading ? `連線中斷，顯示 ${conn.lastAt || "—"} 最後資料，重新連線中…`
          : trading ? "連線中…"
          : `非交易時段・顯示${ix?.date ? ` ${ix.date.slice(5).replace("-", "/")} ` : "最後"}收盤資料（${ix?.time ? ix.time.slice(0, 5) : "13:30"}）${fetchedAt ? `・頁面更新 ${fetchedAt}` : ""}`}
      </span>
    </div>
  );
}
