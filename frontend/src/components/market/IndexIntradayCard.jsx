import { useEffect, useMemo, useRef, useState } from "react";
import { ComposedChart, Line, Bar, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine, ReferenceDot } from "recharts";
import { getIntradayChart } from "../../api";
import { fmtSigned } from "../../priceDir";
import { fmtNum, md } from "./marketStatus";
import { ChartCard } from "../ui";

// M3 主欄卡 1：加權／櫃買指數當日走勢。
// 著色選擇：高於昨收紅、低於昨收綠（與看盤頁小走勢圖一致）；縱軸只依當日成交高低縮放（同 S1），
// 昨收超出範圍時不撐軸，改在標頭標數值。分時 volume 是「每分鐘成交金額（元）」（B2 查證）。
function padFullDay(points) {
  const map = new Map(points.map((p) => [p.time, p]));
  const last = points.length ? points[points.length - 1].time : null;
  const out = [];
  let prev = null;
  for (let m = 9 * 60; m <= 13 * 60 + 30; m++) {
    const time = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    const p = map.get(time);
    if (p) {
      out.push({ time, price: p.price, vol: p.volume != null ? p.volume / 1e8 : null, up: prev == null || p.price >= prev });
      prev = p.price;
    } else if (last && time <= last) {
      out.push({ time, price: prev, vol: 0, up: true });
    } else {
      out.push({ time, price: null, vol: null, up: true });
    }
  }
  return out;
}

function TipBox({ active, payload, prevClose }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  if (d.price == null) return null;
  const chg = prevClose != null ? d.price - prevClose : null;
  return (
    <div className="mo-tip num">
      <div>{d.time}</div>
      <div>指數 <b>{fmtNum(d.price)}</b></div>
      {chg != null && <div className={chg > 0 ? "up" : chg < 0 ? "down" : ""}>漲跌 {fmtSigned(chg, { digits: 2 })}</div>}
      {d.vol != null && <div>量 {d.vol.toFixed(1)} 億</div>}
    </div>
  );
}

// 加權／櫃買共用一張圖卡；切換後昨收基準、縱軸、日期跟著換（預設加權）
const INDEXES = {
  taiex: { symbol: "IX0001", name: "加權指數" },
  otc:   { symbol: "IX0043", name: "櫃買指數" },
};
const TOGGLE = [{ value: "taiex", label: "加權" }, { value: "otc", label: "櫃買" }];

export default function IndexIntradayCard({ taiex, otc, status }) {
  const [which, setWhich] = useState("taiex");
  const [chart, setChart] = useState(null);   // {points, date, prev_close, high, low, is_stored}
  const [error, setError] = useState(false);
  const { symbol, name } = INDEXES[which];
  const quote = which === "otc" ? otc : taiex;
  const points = chart?.points ?? null;
  // 盤前／休市後端回的是 DB 存的最近交易日走勢：日期、昨收基準、高低點都用走勢那天自己的，不拿今日報價套
  const dataDate = chart?.date ?? quote?.data_date;
  const sameDay = chart?.date != null && chart.date === quote?.data_date;
  const prevClose = sameDay ? quote?.prev_close : (chart?.prev_close ?? (chart?.date ? null : quote?.prev_close));
  const dayHigh = sameDay ? quote?.high : chart?.high, dayLow = sameDay ? quote?.low : chart?.low;
  const lastDay = chart?.is_stored;

  const current = useRef(symbol);
  current.current = symbol;
  // 快速切換時，晚回來的舊指數回應直接丟掉
  const fetchPoints = (sym) => {
    setError(false);
    getIntradayChart(sym)
      .then((res) => { if (current.current === sym) setChart({ ...res.data, points: res.data.points || [] }); })
      .catch(() => { if (current.current === sym) setError(true); });
  };
  const load = () => fetchPoints(symbol);
  useEffect(() => {
    setChart(null);   // 切換指數時先回到載入骨架，不要讓舊指數的線配新的昨收
    fetchPoints(symbol);
    if (status !== "intraday") return undefined;
    const t = setInterval(() => fetchPoints(symbol), 60_000);   // 盤中每分鐘更新
    return () => clearInterval(t);
    // fetchPoints 每次 render 都是新函式，但只用到穩定的 setter 與 ref，不需列入依賴
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, symbol]);

  const data = useMemo(() => (points ? padFullDay(points) : []), [points]);
  const real = (points || []).filter((p) => p.price != null);
  const hi = real.length ? real.reduce((a, b) => (b.price > a.price ? b : a)) : null;
  const lo = real.length ? real.reduce((a, b) => (b.price < a.price ? b : a)) : null;
  const domain = hi && lo ? (() => {
    const pad = Math.max((hi.price - lo.price) * 0.08, hi.price * 0.001);
    return [lo.price - pad, hi.price + pad];
  })() : ["auto", "auto"];
  const split = hi && lo && prevClose != null && hi.price !== lo.price
    ? Math.min(1, Math.max(0, (domain[1] - prevClose) / (domain[1] - domain[0]))) : 0.5;
  const prevOutside = prevClose != null && hi && lo
    ? (prevClose > domain[1] ? "↑" : prevClose < domain[0] ? "↓" : null) : null;

  return (
    <ChartCard title={`${name}走勢${dataDate ? ` ${md(dataDate)}` : ""}${lastDay ? "（最近交易日）" : ""}`}
      periods={TOGGLE} period={which} onPeriod={setWhich} periodLabel="指數"
      stamp={<>{prevOutside && <span className="num">昨收 {fmtNum(prevClose)}{prevOutside}・</span>}{dataDate ? `${md(dataDate)} · ` : ""}來源 富邦 Fugle</>}
      state={error ? "error" : points == null ? "loading" : !real.length ? "empty" : "ok"} onRetry={load}
      errorText="走勢暫時無法載入"
      emptyText={status === "closed" ? "今日休市，無當日走勢" : status === "pre" ? "尚未開盤，09:00 後顯示當日走勢" : "暫無走勢資料"}
      footnote={`${lastDay ? `${status === "closed" ? "今日休市" : "尚未開盤"}，顯示最近交易日 ${md(dataDate)} 走勢；` : ""}虛線為${lastDay ? "該日" : ""}昨收；下方為每分鐘成交金額（紅：該分鐘指數上漲或持平，綠：下跌）。`}
      readout={hi && lo && <>
        {/* 標頭的最高／最低用報價的盤中高低點（與狀態列一致）；圖上的點標在分 K 收盤的最高／最低位置 */}
        <span>最高 <b className="up">{fmtNum(dayHigh ?? hi.price)}</b> <span className="mo-dim">{hi.time}</span></span>
        <span>最低 <b className="down">{fmtNum(dayLow ?? lo.price)}</b> <span className="mo-dim">{lo.time}</span></span>
      </>}>
      {real.length > 0 && (
        <>
          <ResponsiveContainer width="100%" height={220}>
            <ComposedChart data={data} margin={{ top: 6, right: 6, left: 0, bottom: 0 }} syncId="mo-ix">
              <defs>
                <linearGradient id="moIxSplit" x1="0" y1="0" x2="0" y2="1">
                  <stop offset={split} stopColor="var(--up)" />
                  <stop offset={split} stopColor="var(--down)" />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="time" tick={{ fontSize: 10, fill: "var(--dim)" }} interval={59} />
              <YAxis domain={domain} tick={{ fontSize: 10, fill: "var(--dim)" }} width={58}
                tickFormatter={(v) => Math.round(v).toLocaleString()} />
              <Tooltip content={<TipBox prevClose={prevClose} />} />
              {prevClose != null && !prevOutside && (
                <ReferenceLine y={prevClose} stroke="var(--dim)" strokeDasharray="4 4" />
              )}
              <ReferenceDot x={hi.time} y={hi.price} r={3} fill="var(--up)" stroke="none" />
              <ReferenceDot x={lo.time} y={lo.price} r={3} fill="var(--down)" stroke="none" />
              <Line type="linear" dataKey="price" stroke="url(#moIxSplit)" dot={false} strokeWidth={1.6} isAnimationActive={false} connectNulls={false} />
            </ComposedChart>
          </ResponsiveContainer>
          <ResponsiveContainer width="100%" height={56}>
            <ComposedChart data={data} margin={{ top: 0, right: 6, left: 0, bottom: 0 }} syncId="mo-ix">
              <XAxis dataKey="time" hide />
              <YAxis width={58} tick={false} axisLine={false} />
              <Tooltip content={() => null} />
              <Bar dataKey="vol" isAnimationActive={false}>
                {data.map((d, i) => <Cell key={i} fill={d.up ? "var(--up)" : "var(--down)"} fillOpacity={0.7} />)}
              </Bar>
            </ComposedChart>
          </ResponsiveContainer>
        </>
      )}
    </ChartCard>
  );
}
