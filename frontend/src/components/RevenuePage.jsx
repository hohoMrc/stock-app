import { useState, useEffect, useMemo } from "react";
import { getRevenueBoard, getRevenueIndustry } from "../api";
import { Card, PillGroup, StatGrid, StatCell, DataTable } from "./ui";

// 榜單定義：sortKey / dir 決定預設排序，另附過濾條件
// baseKey：成長率榜的比較基準欄位，基準太小的會被排除（見 GROWTH_BASE_MIN）
// V6：原「最新公布」其實就是依營收排序（API 沒有各公司公布時間，無法真的依公布時間排），和「營收規模榜」重複，拿掉
const RANKS = [
  { id: "scale",    label: "營收規模榜", sortKey: "rev",         dir: "desc" },
  { id: "yoy",      label: "年增榜",     sortKey: "yoy_pct",     dir: "desc", baseKey: "rev_ly" },
  { id: "mom",      label: "月增榜",     sortKey: "mom_pct",     dir: "desc", baseKey: "rev_prev" },
  { id: "cum_yoy",  label: "累計年增榜", sortKey: "cum_yoy_pct", dir: "desc", baseKey: "cum_ly" },
  { id: "high12",   label: "近12月新高", sortKey: "rev",         dir: "desc", only12mHigh: true },
  { id: "yoy_drop", label: "年減最多",   sortKey: "yoy_pct",     dir: "asc",  baseKey: "rev_ly" },
  { id: "mine",     label: "我的自選",   sortKey: "yoy_pct",     dir: "desc", onlyWatch: true },
];

// 成長率榜排除「分母太小」的公司：基準期營收不到 3 千萬（千元），成長率動輒上萬 %，
// 會霸佔榜首卻不代表真的成長。建材營造業交屋才一次認列營收、天生大起大落，預設也排除
// （使用者自己選了建材營造產業時就不排除）。跟後端 revenue_update.py 的通知同一套規則。
const GROWTH_BASE_MIN = 30000;
const LUMPY_INDUSTRY = "建材營造";

// 月營收規模門檻（單位：千元；1 億 = 100,000 千元）
const SCALE_FILTERS = [
  { id: "all", label: "不限規模", min: 0 },
  { id: "1e",  label: "1 億以上",   min: 100000 },
  { id: "10e", label: "10 億以上",  min: 1000000 },
  { id: "100e",label: "100 億以上", min: 10000000 },
];

const MARKETS = [
  { id: "all", label: "上市＋上櫃" },
  { id: "L",   label: "只看上市" },
  { id: "O",   label: "只看上櫃" },
];

// 千元 → 億元。M10：單位統一用「億」（原本 1 億以上用億、以下用萬，掃讀時會看錯量級）
function fmtRev(thousand) {
  if (thousand == null) return "—";
  const yi = thousand / 100000; // 千元 → 億
  const digits = yi >= 100 ? 0 : yi >= 1 ? 1 : 2;
  return yi.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }) + " 億";
}

function fmtPct(v) {
  if (v == null) return "—";
  return (v > 0 ? "+" : "") + v.toFixed(1) + "%";
}

// M10：成長率超過 ±1000% 多半是基期太小（去年同期營收極低），封頂顯示並加註「低基期」
const EXTREME_PCT = 1000;
function PctCell({ v, className = "" }) {
  if (v == null || Math.abs(v) < EXTREME_PCT) return <span className={className}>{fmtPct(v)}</span>;
  return (
    <span className={className} title={`實際 ${fmtPct(v)}，基期營收過低，成長率失真`}>
      {v > 0 ? ">+1,000%" : "<-1,000%"}
      <span className="rev-lowbase">低基期</span>
    </span>
  );
}

// M10：全市場近 2,000 檔一次渲染會卡，先顯示前 100 檔，按鈕再載入
const PAGE_SIZE = 100;

// 台股慣例：漲/增用紅、跌/減用綠（對應 App 既有 --up / --down）
function pctClass(v) {
  if (v == null) return "";
  return v > 0 ? "up" : v < 0 ? "down" : "";
}

const MARKET_LABEL = { L: "上市", O: "上櫃" };

export default function RevenuePage({ watchlist = [], onSelect }) {
  const [board, setBoard] = useState({ ym: null, months: [], rows: [] });
  const [industryBoard, setIndustryBoard] = useState({ industries: [] });
  const [loading, setLoading] = useState(true);
  const [ym, setYm] = useState(null);

  const [rank, setRank] = useState("scale");
  const [market, setMarket] = useState("all");
  const [scale, setScale] = useState("all");
  const [industry, setIndustry] = useState("all");
  const [query, setQuery] = useState("");
  const [showIndustryBoard, setShowIndustryBoard] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [colSort, setColSort] = useState(null);   // 點欄位排序：對全部符合條件的公司排，不只排已顯示的前 N 檔

  useEffect(() => {
    setLoading(true);
    getRevenueBoard(ym)
      .then((res) => {
        setBoard(res.data);
        if (!ym && res.data.ym) setYm(res.data.ym);
      })
      .finally(() => setLoading(false));
  }, [ym]);

  useEffect(() => {
    const mkt = market === "all" ? undefined : market;
    getRevenueIndustry(ym, mkt).then((res) => setIndustryBoard(res.data));
  }, [ym, market]);

  const industries = useMemo(() => {
    const set = new Set(board.rows.map((r) => r.industry).filter(Boolean));
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [board.rows]);

  const watchSet = useMemo(() => new Set(watchlist), [watchlist]);

  // ── KPI：依「市場」範圍（不受規模/產業/榜單/搜尋影響）統計整月概況 ──
  const kpi = useMemo(() => {
    const scope = board.rows.filter((r) => market === "all" || r.market === market);
    let sumRev = 0, sumRevLy = 0, sumCum = 0, sumCumLy = 0;
    let up = 0, down = 0, momUp = 0, counted = 0;
    for (const r of scope) {
      if (r.rev != null) sumRev += r.rev;
      if (r.rev_ly != null) sumRevLy += r.rev_ly;
      if (r.cum != null) sumCum += r.cum;
      if (r.cum_ly != null) sumCumLy += r.cum_ly;
      if (r.yoy_pct != null) {
        counted++;
        if (r.yoy_pct > 0) up++; else if (r.yoy_pct < 0) down++;
      }
      if (r.mom_pct != null && r.mom_pct > 0) momUp++;
    }
    return {
      total: scope.length,
      sumRev,
      yoyPct: sumRevLy ? (sumRev - sumRevLy) / sumRevLy * 100 : null,
      cumYoyPct: sumCumLy ? (sumCum - sumCumLy) / sumCumLy * 100 : null,
      up, down, momUp, counted,
      upRatio: counted ? Math.round(up / counted * 100) : 0,
    };
  }, [board.rows, market]);

  const kpiReady = !loading && kpi.total > 0;

  const rankDef = RANKS.find((r) => r.id === rank) || RANKS[0];

  // ── 清單：套用市場/規模/產業/搜尋/榜單過濾 + 排序 ──
  const rows = useMemo(() => {
    const scaleMin = SCALE_FILTERS.find((s) => s.id === scale)?.min ?? 0;
    const q = query.trim().toLowerCase();
    let list = board.rows.filter((r) => {
      if (market !== "all" && r.market !== market) return false;
      // V6：「不限規模」不篩；舊寫法 rev < 0 也會被濾掉，當月營收為負的 8 家證券／投資公司因此和「已公告家數」對不上
      if (scaleMin > 0 && (r.rev ?? 0) < scaleMin) return false;
      if (industry !== "all" && r.industry !== industry) return false;
      if (rankDef.only12mHigh && r.is_12m_high !== true) return false;
      if (rankDef.onlyWatch && !watchSet.has(r.ticker)) return false;
      if (rankDef.baseKey) {
        if ((r[rankDef.baseKey] ?? 0) < GROWTH_BASE_MIN) return false;
        if (industry === "all" && r.industry === LUMPY_INDUSTRY) return false;
      }
      if (q && !(r.name?.toLowerCase().includes(q) || r.ticker?.toLowerCase().includes(q))) return false;
      return true;
    });
    const { sortKey, dir } = rankDef;
    list = [...list].sort((a, b) => {
      const av = a[sortKey], bv = b[sortKey];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return dir === "asc" ? av - bv : bv - av;
    });
    return list;
  }, [board.rows, market, scale, industry, query, rankDef, watchSet]);

  // 換榜單／篩選就回到前 100 檔
  useEffect(() => { setVisibleCount(PAGE_SIZE); }, [rows]);
  useEffect(() => { setColSort(null); }, [rank]);

  // 年增率長條的刻度：用清單中 |yoy| 的 95 百分位當滿格，避免極端值壓扁其他
  const yoyScale = useMemo(() => {
    const vals = rows.map((r) => Math.abs(r.yoy_pct ?? 0)).filter((v) => v > 0).sort((a, b) => a - b);
    if (!vals.length) return 100;
    const p = vals[Math.floor(vals.length * 0.95)] || vals[vals.length - 1];
    return Math.max(p, 20);
  }, [rows]);

  const high12Accumulating =
    rank === "high12" && board.rows.length > 0 && board.rows.every((r) => r.is_12m_high == null);

  // U3：表格欄位；首欄名次＋股名代號固定；年增率保留長條（以清單 95 百分位為滿格）
  const revColumns = [
    // X7：名次＝目前畫面的排序位置（點欄位排序後跟著重排），不再顯示原榜單名次讓人誤以為是年增名次
    { key: "rank", label: "名次・公司", sortable: true, sortValue: (r) => -r.rank, render: (r) => (
      <span className="rank-stock">
        <span className={`rank-num ${r.seq <= 3 ? "is-top" : ""}`}>{r.seq}</span>
        <span className="rank-name">{r.name}{r.is_12m_high === true && <span className="rev-high-badge">新高</span>}</span>
        <span className="rank-code num">{r.ticker} · {MARKET_LABEL[r.market] || ""}{r.industry ? ` · ${r.industry}` : ""}</span>
      </span>
    ) },
    { key: "rev", label: "當月營收（億）", num: true, sortable: true, render: (r) => fmtRev(r.rev).replace(" 億", "") },
    { key: "yoy_pct", label: "年增率", num: true, sortable: true, render: (r) => (
      <span className="rev-yoy-row">
        <span className="rev-yoy-track" aria-hidden="true">
          <span className={`rev-yoy-fill ${pctClass(r.yoy_pct)}`} style={{ width: `${Math.min(Math.abs(r.yoy_pct ?? 0) / yoyScale * 100, 100)}%` }} />
        </span>
        <PctCell v={r.yoy_pct} className={pctClass(r.yoy_pct)} />
      </span>
    ) },
    { key: "mom_pct", label: "月增", num: true, sortable: true, render: (r) => <PctCell v={r.mom_pct} className={pctClass(r.mom_pct)} /> },
    { key: "cum_yoy_pct", label: "累計年增", num: true, sortable: true, render: (r) => <PctCell v={r.cum_yoy_pct} className={pctClass(r.cum_yoy_pct)} /> },
  ];

  // 名次＝榜單預設排序的位置；欄位排序在全部資料上做，再切出前 N 檔顯示
  const sortedRows = useMemo(() => {
    const ranked = rows.map((r, i) => ({ ...r, rank: i + 1, seq: i + 1 }));
    if (!colSort) return ranked;
    // 「公司」欄依名次排（同 revColumns 的 sortValue），其餘欄位依數值
    const val = colSort.key === "rank" ? (r) => -r.rank : (r) => r[colSort.key];
    const out = ranked.sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      return colSort.dir === "asc" ? va - vb : vb - va;
    });
    return out.map((r, k) => ({ ...r, seq: k + 1 }));
  }, [rows, colSort]);

  const ymLabel = ym ? `${ym.slice(0, 4)} 年 ${parseInt(ym.slice(5), 10)} 月` : "";

  return (
    <div className="page ds-page revenue-page">
      <div className="revenue-header">
        <h2>{ymLabel || "月"} 營收</h2>
        {board.months.length > 0 && (
          <PillGroup label="營收月份" className="revenue-month-pills" value={ym} onChange={setYm}
            options={board.months.slice(0, 6).map((m) => ({ value: m, label: `${parseInt(m.slice(5), 10)} 月` }))} />
        )}
      </div>

      {/* KPI 統計卡（M9：資料到齊前一律顯示「—」，不先閃「0 萬／0 家」） */}
      <Card className="rev-kpi-card" title="整月概況"
        stamp={kpiReady ? `已公告 ${kpi.total.toLocaleString()} 家 · 來源 證交所／櫃買中心彙總表 · 每日更新` : "來源 證交所／櫃買中心彙總表"}>
        <StatGrid min={130}>
          <StatCell label="全體合計營收" value={kpiReady ? fmtRev(kpi.sumRev) : "—"} />
          <StatCell label="合計年增率" value={kpiReady ? fmtPct(kpi.yoyPct) : "—"} valueClass={kpiReady ? pctClass(kpi.yoyPct) : ""} />
          <StatCell label="年增家數" value={kpiReady ? <>{kpi.up} <span className="rev-kpi-sub">家 · {kpi.upRatio}%</span></> : "—"} />
          <StatCell label="累計年增率" value={kpiReady ? fmtPct(kpi.cumYoyPct) : "—"} valueClass={kpiReady ? pctClass(kpi.cumYoyPct) : ""} />
        </StatGrid>
      {/* 年增 / 年減 家數分布長條 */}
      {kpiReady && kpi.counted > 0 && (
        <div className="rev-dist">
          <div className="rev-dist-bar">
            <span className="seg up" style={{ flex: kpi.up || 0.001 }} />
            <span className="seg down" style={{ flex: kpi.down || 0.001 }} />
          </div>
          <div className="rev-dist-legend">
            <span className="up">年增 {kpi.up} 家</span>
            <span className="muted">月增 {kpi.momUp} 家</span>
            <span className="down">年減 {kpi.down} 家</span>
          </div>
        </div>
      )}
      </Card>

      {/* 產業成長榜（熱度長條，可收合） */}
      <button className="revenue-industry-toggle" onClick={() => setShowIndustryBoard((v) => !v)}>
        {showIndustryBoard ? "▾" : "▸"} 產業成長榜（同產業營收合計年增率）
      </button>
      {showIndustryBoard && industryBoard.industries.length > 0 && (() => {
        const maxAbs = Math.max(...industryBoard.industries.map((i) => Math.abs(i.yoy_pct ?? 0)), 1);
        return (
          <div className="rev-heat">
            {industryBoard.industries.slice(0, 20).map((i) => (
              <div key={i.industry} className="rev-heat-row">
                <span className="rev-heat-name" title={i.industry}>{i.industry}</span>
                <span className="rev-heat-track">
                  <span
                    className={`rev-heat-fill ${pctClass(i.yoy_pct)}`}
                    style={{ width: `${Math.min(Math.abs(i.yoy_pct ?? 0) / maxAbs * 100, 100)}%` }}
                  />
                </span>
                <span className={`rev-heat-val ${pctClass(i.yoy_pct)}`}>{fmtPct(i.yoy_pct)}</span>
              </div>
            ))}
          </div>
        );
      })()}

      {/* 榜單切換 */}
      <PillGroup label="榜單" className="revenue-ranks" value={rank} onChange={setRank}
        options={RANKS.map((r) => ({ value: r.id, label: r.label }))} />

      {/* 篩選 + 搜尋 */}
      <div className="revenue-filters">
        <PillGroup label="市場" value={market} onChange={setMarket}
          options={MARKETS.map((m) => ({ value: m.id, label: m.label }))} />
        <div className="revenue-filter-selects">
          <select aria-label="營收規模" value={scale} onChange={(e) => setScale(e.target.value)}>
            {SCALE_FILTERS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
          <select aria-label="產業" value={industry} onChange={(e) => setIndustry(e.target.value)}>
            <option value="all">全部產業</option>
            {industries.map((i) => <option key={i} value={i}>{i}</option>)}
          </select>
        </div>
        <input
          className="revenue-search"
          aria-label="搜尋股名或代號"
          placeholder="搜尋股名或代號"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {rankDef.baseKey && (
        <p className="ranking-hint">
          已排除比較基準營收不到 3 千萬的公司{industry === "all" ? "，以及交屋才認列營收、成長率大起大落的建材營造業" : ""}，
          避免分母太小造成上萬 % 的失真數字。
        </p>
      )}

      {loading && <Card state="loading" skeletonHeight={360} />}

      {!loading && high12Accumulating && (
        <p className="no-data">近 12 月新高需要累積 12 個月的歷史資料，目前資料累積中，請之後再看。</p>
      )}

      {!loading && !high12Accumulating && rows.length === 0 && (
        <p className="no-data">沒有符合條件的個股。</p>
      )}

      {!loading && rows.length > 0 && (
        <>
          <p className="revenue-count">共 {rows.length} 檔{rows.length > visibleCount ? `，顯示前 ${visibleCount} 檔` : ""}{colSort ? `（已依「${revColumns.find((c) => c.key === colSort.key)?.label}」對全部 ${rows.length} 檔排序）` : ""}・金額單位：億元</p>
          <DataTable key={rank} className="rev-table" columns={revColumns} rowKey={(r) => r.ticker}
            sort={colSort} onSortChange={(s) => { setColSort(s); setVisibleCount(PAGE_SIZE); }}
            rows={sortedRows.slice(0, visibleCount)}
            onRowClick={onSelect ? (r) => onSelect(r.ticker) : undefined} />
          {rows.length > visibleCount && (
            <button className="refresh-btn rev-more" onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}>
              再顯示 {Math.min(PAGE_SIZE, rows.length - visibleCount)} 檔（剩 {rows.length - visibleCount} 檔）
            </button>
          )}
        </>
      )}
    </div>
  );
}
