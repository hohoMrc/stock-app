import { useState, useEffect, useRef, forwardRef, useImperativeHandle } from "react";
import {
  searchStocks, getStock, getOrderbook, getPaperAccount, getPaperPositions, getPaperOrders, placePaperOrder,
  depositPaperCash, getPaperPerformance, createStockSmartOrder, getStockSmartOrders, cancelStockSmartOrder,
  updateStockSmartOrderNote,
} from "../../api";
import { calcFee, calcTax } from "../../feeCalc";
import { isTradingHours } from "../../marketHours";
import { dirClass, fmtSigned } from "../../priceDir";
import { Card, StatGrid, StatCell, DataTable, ChangeText, Skeleton } from "../ui";
import Pagination, { PAGE_SIZE } from "../Pagination";
import usePolledQuote from "./usePolledQuote";
import { ModeTabs, SideButtons, QtyStepper, ConnNotice, ConfirmDialog } from "./TicketParts";
import { friendlyError, fmtTime } from "./format";
import PaperWorkspace, { OrdersArea, SmartRow, PerformanceCard } from "./PaperWorkspace";

const fmt = (v) => (v == null ? "—" : Number(v).toLocaleString());

// 個股下單面板報價：五檔 API 同時給現價與買一／賣一
async function fetchStockQuote(ticker) {
  const { data } = await getOrderbook(ticker);
  return {
    price: data.close, change: data.change, change_pct: data.change_pct,
    bid: data.best_bids?.[0]?.price ?? null, ask: data.best_asks?.[0]?.price ?? null,
  };
}

// 智慧單白話句子：「台積電 跌到 1,950 元時，市價賣出 1 張（目前持有 2 張）」
function stockSmartSentence({ name, ticker, side, lots, trigger, orderType, direction, held }) {
  const dirWord = direction === "above" ? "漲到" : "跌到";
  const fill = orderType === "limit" ? `以 ${fmt(trigger)} 元` : "市價";
  const sideWord = side === "buy" ? "買進" : "賣出";
  const heldNote = side === "sell" && held != null ? (held > 0 ? `（目前持有 ${held} 張）` : "（目前未持有，觸發時若仍無持股會失敗）") : "";
  return `${name || ticker} ${dirWord} ${fmt(trigger)} 元時，${fill}${sideWord} ${lots} 張${heldNote}`;
}

const StockWorkspace = forwardRef(function StockWorkspace({ username, prefillTicker, onSelectStock, setLoading, setDepositing }, ref) {
  const [account, setAccount] = useState(null);
  const [positions, setPositions] = useState([]);
  const [orders, setOrders] = useState([]);
  const [performance, setPerformance] = useState(null);
  const [smartOrders, setSmartOrders] = useState([]);
  const [loadState, setLoadState] = useState("loading");
  const [loadedAt, setLoadedAt] = useState(null);   // V9：帳戶資料更新時間   // loading | ok | error
  const [mobileTab, setMobileTab] = useState("ticket");
  const [ordersPage, setOrdersPage] = useState(1);

  // 下單面板：商品、方向、張數由一般／智慧兩種模式共用，切模式不重置
  const [mode, setMode] = useState("normal");
  const [inst, setInst] = useState(null);                  // { ticker, name }
  const [side, setSide] = useState("buy");
  const [lots, setLots] = useState(1);
  const [trigger, setTrigger] = useState("");
  const [smartType, setSmartType] = useState("stop");      // stop：觸價後市價／limit：以觸發價成交
  const [confirm, setConfirm] = useState(null);            // "normal" | "smart" | null
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [msg, setMsg] = useState("");
  const [formError, setFormError] = useState("");
  const [noteEdit, setNoteEdit] = useState({ id: null, text: "" });

  // 代號／股名搜尋
  const [query, setQuery] = useState("");
  const [sugs, setSugs] = useState([]);
  const [showSugs, setShowSugs] = useState(false);
  const debounceRef = useRef(null);
  const searchRef = useRef(null);

  const { quote, conn } = usePolledQuote(fetchStockQuote, inst?.ticker, isTradingHours);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [acc, pos, ord, perf, smart] = await Promise.all([
        getPaperAccount(), getPaperPositions(), getPaperOrders(50), getPaperPerformance(), getStockSmartOrders(),
      ]);
      setAccount(acc.data);
      setPositions(pos.data.positions);
      setOrders(ord.data.orders);
      setPerformance(perf.data);
      setSmartOrders(smart.data.orders);
      setLoadState("ok");
      setLoadedAt(new Date().toLocaleTimeString("zh-TW", { hour12: false, hour: "2-digit", minute: "2-digit", timeZone: "Asia/Taipei" }));
    } catch {
      setLoadState((s) => (s === "ok" ? "ok" : "error"));
    } finally {
      setLoading(false);
    }
  };

  const handleDeposit = async () => {
    setDepositing(true);
    try {
      const res = await depositPaperCash();
      setMsg(`已入金 ${res.data.deposit_amount.toLocaleString()} 元`);
      loadAll();
    } catch (e) {
      setFormError(friendlyError(e, "入金失敗，請稍後重試"));
    } finally {
      setDepositing(false);
    }
  };

  useImperativeHandle(ref, () => ({ refresh: loadAll, deposit: handleDeposit }));
  useEffect(() => { if (username) loadAll(); }, [username]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const h = (e) => { if (searchRef.current && !searchRef.current.contains(e.target)) setShowSugs(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const pick = async (ticker, name) => {
    setQuery("");
    setSugs([]);
    setShowSugs(false);
    setFormError("");
    if (name) { setInst({ ticker, name }); return; }
    try {
      const res = await getStock(ticker);
      setInst({ ticker: res.data.ticker, name: res.data.name });
    } catch {
      setFormError("查不到這檔股票，請確認代號");
    }
  };

  // 從個股頁「模擬下單」帶過來的代號（深連結）
  useEffect(() => { if (prefillTicker) pick(prefillTicker); }, [prefillTicker]);   // eslint-disable-line react-hooks/exhaustive-deps

  const onQuery = (e) => {
    const v = e.target.value;
    setQuery(v);
    clearTimeout(debounceRef.current);
    if (!v.trim()) { setSugs([]); setShowSugs(false); return; }
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await searchStocks(v.trim());
        setSugs(res.data.results);
        setShowSugs(res.data.results.length > 0);
      } catch { setSugs([]); }
    }, 100);
  };

  // 點持倉列：帶入商品＋反向（賣出）＋全部張數；模式不動（在智慧分頁就直接掛停損）
  const fillFromPosition = (p, openConfirm = false) => {
    setInst({ ticker: p.ticker, name: p.name });
    setSide("sell");
    setLots(p.lots);
    setMsg("");
    setFormError("");
    setMobileTab("ticket");
    if (openConfirm) { setMode("normal"); setSubmitError(""); setConfirm("normal"); }
  };

  const held = inst ? (positions.find((p) => p.ticker === inst.ticker)?.lots ?? 0) : null;
  const price = quote?.price ?? null;
  const n = Number(lots) || 0;
  const gross = price ? price * n * 1000 : 0;
  const fee = gross ? calcFee(gross) : 0;
  const tax = side === "sell" && gross ? calcTax(gross) : 0;
  const estNet = side === "buy" ? gross + fee : gross - fee - tax;
  const trig = Number(trigger) || 0;
  const direction = price && trig ? (trig >= price ? "above" : "below") : null;
  // X5：載入中（切分頁、剛選商品）跟真的斷線分開；兩者都停用下單，但只有斷線超過 5 秒才寫「中斷」
  const quoteLoading = conn.state === "loading" && !price;
  const offline = conn.state === "down" || !price;

  const openConfirm = (kind) => {
    setFormError("");
    if (!inst) { setFormError("請先選擇股票"); return; }
    if (n <= 0) { setFormError("張數需大於 0"); return; }
    if (kind === "smart" && trig <= 0) { setFormError("請輸入觸發價"); return; }
    setSubmitError("");
    setConfirm(kind);
  };

  const submit = async () => {
    setSubmitting(true);
    setSubmitError("");
    try {
      if (confirm === "normal") {
        const { data: d } = await placePaperOrder(inst.ticker, side, n);
        setMsg(`${d.side === "buy" ? "買進" : "賣出"} ${d.ticker} ${d.qty / 1000} 張成交，成交價 ${d.price} 元`);
      } else {
        const { data: d } = await createStockSmartOrder(inst.ticker, side, n, trig, smartType);
        setMsg(`已設定智慧單：${stockSmartSentence({ ...inst, side: d.side, lots: d.lots ?? n, trigger: d.trigger_price, orderType: d.order_type, direction: d.direction })}`);
        setTrigger("");
      }
      setConfirm(null);
      loadAll();
    } catch (e) {
      setSubmitError(friendlyError(e, confirm === "normal" ? "下單失敗，請稍後重試" : "智慧單設定失敗，請稍後重試"));
    } finally {
      setSubmitting(false);
    }
  };

  const cancelSmart = async (id) => {
    try { await cancelStockSmartOrder(id); loadAll(); } catch (e) { setFormError(friendlyError(e, "取消失敗，請稍後重試")); }
  };
  const commitNote = async () => {
    const { id, text } = noteEdit;
    setNoteEdit({ id: null, text: "" });
    try { await updateStockSmartOrderNote(id, text); loadAll(); } catch (e) { setFormError(friendlyError(e, "備註更新失敗")); }
  };

  // ── 頂部帳戶摘要 ──
  const summary = (
    <Card className="pw-summary" title="帳戶摘要" stamp={`股票模擬帳戶 · 已扣手續費與稅${loadedAt ? ` · 更新 ${loadedAt}` : ""}`}
      state={loadState === "loading" && !account ? "loading" : loadState === "error" && !account ? "error" : "ok"}
      onRetry={loadAll} errorText="帳戶資料載入失敗" skeletonHeight={70}>
      {account && (
        <StatGrid min={130}>
          <StatCell label="總資產" value={fmt(account.equity)} />
          <StatCell label="可用資金" value={fmt(account.cash)} />
          <StatCell label="持股市值" value={fmt(account.market_value)} />
          <StatCell label="未實現損益" value={fmtSigned(account.unrealized_pl, { digits: 0 })} valueClass={dirClass(account.unrealized_pl)} />
          <StatCell label="已實現損益" value={fmtSigned(account.realized_pl, { digits: 0 })} valueClass={dirClass(account.realized_pl)} />
        </StatGrid>
      )}
    </Card>
  );

  // ── 左欄下單面板 ──
  const ticket = (
    <Card className="ticket" title="下單" stamp="1 張 = 1000 股">
      <ModeTabs mode={mode} onChange={(m) => { setMode(m); setFormError(""); }} />

      <div className="ticket-search search-bar" ref={searchRef}>
        <input type="text" placeholder={inst ? `換股票（目前 ${inst.ticker}）` : "輸入代號或股名（例：2330）"}
          aria-label="下單股票代號或股名" value={query} onChange={onQuery} autoComplete="off"
          onFocus={() => sugs.length > 0 && setShowSugs(true)} />
        {showSugs && (
          <ul className="search-suggestions">
            {sugs.map((s) => (
              <li key={s.ticker} onMouseDown={() => pick(s.ticker, s.name)}>
                <span className="sug-ticker">{s.ticker}</span><span className="sug-name">{s.name}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {inst ? (
        <div className="ticket-quote">
          <div className="ticket-inst">
            <button type="button" className="ticket-inst-name" onClick={() => onSelectStock?.(inst.ticker)} title="看個股頁">
              {inst.name} <span className="num">{inst.ticker}</span>
            </button>
            {held > 0 && <span className="ticket-held up">持有 {held} 張</span>}
          </div>
          <div className="ticket-price-row">
            <b className={`ticket-price num ${dirClass(quote?.change)}`}>{price ?? (quoteLoading ? <Skeleton width={90} height={22} /> : "—")}</b>
            <ChangeText change={quote?.change} pct={quote?.change_pct} className="num" />
          </div>
          <div className="ticket-bidask num">
            <span>買價 <b className="up">{quote?.bid ?? "—"}</b></span>
            <span>賣價 <b className="down">{quote?.ask ?? "—"}</b></span>
            {conn.lastAt && conn.state === "live" && <span className="ticket-stamp">{conn.lastAt}</span>}
          </div>
          <ConnNotice conn={conn} />
        </div>
      ) : (
        <p className="pw-empty">先搜尋股票，或在右側持倉點一列帶入</p>
      )}

      <SideButtons side={side} onChange={setSide} />
      <QtyStepper label="張數" unit="張數" value={lots} onChange={setLots} />

      {mode === "normal" ? (
        <div className="ticket-lower">
          <div className="ticket-field">
            <span className="ticket-label">委託別</span>
            <div className="ticket-fixed">市價（送出即以當下市價成交）</div>
          </div>
          <dl className="ticket-est num">
            <div><dt>預估金額</dt><dd>{fmt(gross)}</dd></div>
            <div><dt>手續費</dt><dd>{fmt(fee)}</dd></div>
            {side === "sell" && <div><dt>證交稅</dt><dd>{fmt(tax)}</dd></div>}
            <div className="ticket-est-total"><dt>{side === "buy" ? "預估扣款" : "預估入帳"}</dt><dd>{fmt(Math.round(estNet))}</dd></div>
          </dl>
          {side === "sell" && inst && held === 0 && <p className="ticket-warn">目前未持有這檔，現股無法賣出</p>}
          <button type="button" className="ticket-submit accent" disabled={!inst || offline || submitting} onClick={() => openConfirm("normal")}>
            {quoteLoading && inst ? "報價載入中…" : offline && inst ? "報價中斷，暫停下單" : "送出委託…"}
          </button>
        </div>
      ) : (
        <div className="ticket-lower">
          <div className="ticket-field">
            <span className="ticket-label">觸發價（元）</span>
            <input type="number" inputMode="decimal" step="0.01" className="ticket-input num" aria-label="觸發價"
              value={trigger} onChange={(e) => setTrigger(e.target.value)} placeholder={price ? `目前 ${price}` : ""} />
            {direction && (
              <span className="ticket-hint">條件：價格 {direction === "above" ? "≥" : "≤"} {fmt(trig)}（依目前價 {price} 自動判斷漲到或跌到）</span>
            )}
          </div>
          <div className="ticket-field">
            <span className="ticket-label">觸發後</span>
            <div className="ticket-seg" role="group" aria-label="觸發後成交方式">
              <button type="button" className={smartType === "stop" ? "active" : ""} aria-pressed={smartType === "stop"} onClick={() => setSmartType("stop")}>市價成交</button>
              <button type="button" className={smartType === "limit" ? "active" : ""} aria-pressed={smartType === "limit"} onClick={() => setSmartType("limit")}>以觸發價成交</button>
            </div>
          </div>
          <p className="ticket-hint">系統盤中（09:00–13:50）約每 2 分鐘檢查一次。現股當天買進不能當天由智慧單賣出。</p>
          <button type="button" className="ticket-submit accent" disabled={!inst || offline || submitting} onClick={() => openConfirm("smart")}>
            {quoteLoading && inst ? "報價載入中…" : offline && inst ? "報價中斷，暫停設定" : "設定智慧單…"}
          </button>
        </div>
      )}

      {formError && <p className="error" role="alert">{formError}</p>}
      {msg && <p className="paper-form-msg" role="status">{msg}</p>}
    </Card>
  );

  // ── 右欄：持倉 ──
  const positionsCard = (
    <Card className="pw-positions" title="持倉" stamp={positions.length ? `${positions.length} 檔 · 點列帶入下單` : null}
      state={loadState === "loading" && positions.length === 0 ? "loading" : positions.length === 0 ? "empty" : "ok"}
      emptyText="目前沒有持股。在左側下單面板搜尋股票、按「買進」送出後，持股會出現在這裡。" skeletonHeight={120}>
      <DataTable rows={positions} rowKey={(p) => p.ticker} onRowClick={(p) => fillFromPosition(p)}
        rowClassName={(p) => (inst?.ticker === p.ticker ? "is-selected" : "")}
        columns={[
          { key: "ticker", label: "商品", sortable: true, render: (p) => (
            <span className="rank-stock wl-stock"><span className="rank-name">{p.name ?? "—"}</span><span className="rank-code num">{p.ticker}</span></span>
          ) },
          { key: "lots", label: "方向／張數", num: true, sortable: true, render: (p) => <span className="up">多 {p.lots}</span> },
          { key: "avg_cost", label: "成本", num: true, sortable: true },
          { key: "price", label: "現價", num: true, sortable: true },
          { key: "unrealized_pl", label: "未實現損益", num: true, sortable: true, render: (p) => (
            <span className="pw-pl">
              <span className={dirClass(p.unrealized_pl)}>{p.unrealized_pl != null ? fmtSigned(p.unrealized_pl, { digits: 0 }) : "—"}</span>
              <ChangeText pct={p.return_pct} className="pw-pl-pct" />
            </span>
          ) },
          { key: "act", label: "", align: "right", render: (p) => (
            <button type="button" className="pw-close-btn" onClick={(e) => { e.stopPropagation(); fillFromPosition(p, true); }}>平倉</button>
          ) },
        ]} />
    </Card>
  );

  // ── 右欄：委託區 ──
  const real = orders;
  const totalPages = Math.max(1, Math.ceil(real.length / PAGE_SIZE));
  const curPage = Math.min(ordersPage, totalPages);
  const history = real.length === 0 ? <p className="pw-empty">尚無成交紀錄</p> : (
    <>
      <DataTable rows={real.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE)} rowKey={(o) => `${o.created_at}-${o.ticker}-${o.side}`}
        columns={[
          { key: "created_at", label: "時間", render: (o) => <span className="num">{fmtTime(o.created_at)}</span> },
          { key: "ticker", label: "商品", render: (o) => (o.side === "deposit" ? "入金" : (
            <span className="rank-stock wl-stock"><span className="rank-name">{o.name ?? "—"}</span><span className="rank-code num">{o.ticker}</span></span>
          )) },
          { key: "side", label: "方向／張數", render: (o) => (o.side === "deposit" ? "—"
            : <span className={o.side === "buy" ? "up" : "down"}>{o.side === "buy" ? "買進" : "賣出"} {o.qty / 1000}</span>) },
          { key: "price", label: "成交價", num: true, render: (o) => (o.side === "deposit" ? "—" : o.price) },
          { key: "net_amount", label: "金額", num: true, render: (o) => fmt(o.net_amount) },
          { key: "realized_pl", label: "損益", num: true, render: (o) => (o.realized_pl != null
            ? <span className={dirClass(o.realized_pl)}>{fmtSigned(o.realized_pl, { digits: 0 })}</span> : "—") },
        ]} />
      <Pagination page={curPage} totalPages={totalPages} onChange={setOrdersPage} />
    </>
  );
  const nameOf = (t) => positions.find((p) => p.ticker === t)?.name;
  const renderSmart = (o) => (
    <SmartRow key={o.id} o={o}
      sentence={stockSmartSentence({ name: nameOf(o.ticker), ticker: o.ticker, side: o.side, lots: o.lots, trigger: o.trigger_price, orderType: o.order_type, direction: o.direction })}
      onCancel={() => cancelSmart(o.id)}
      noteEditing={noteEdit.id === o.id} noteText={noteEdit.text}
      onNoteText={(text) => setNoteEdit((s) => ({ ...s, text }))}
      onNoteStart={() => setNoteEdit({ id: o.id, text: o.user_note || "" })}
      onNoteCommit={commitNote} onNoteCancel={() => setNoteEdit({ id: null, text: "" })} />
  );
  const smartPending = smartOrders.filter((o) => o.status === "pending");
  const ordersCard = (
    <OrdersArea smartPending={smartPending} smartDone={smartOrders.filter((o) => o.status !== "pending")}
      renderSmart={renderSmart} history={history} historyCount={real.length} />
  );

  return (
    <>
      <PaperWorkspace summary={summary} ticket={ticket} positions={positionsCard} orders={ordersCard}
        performance={<PerformanceCard performance={performance} closeWord="賣出" />}
        mobileTab={mobileTab} onMobileTab={setMobileTab} pendingSmart={smartPending.length} />

      {confirm && inst && (
        <ConfirmDialog
          title={confirm === "normal" ? "確認委託（模擬交易，非真實下單）" : "確認智慧單（模擬交易，非真實下單）"}
          tone={side} submitting={submitting} error={submitError} onConfirm={submit}
          onClose={() => { setConfirm(null); setSubmitError(""); }}
          confirmLabel={confirm === "normal" ? `確認${side === "buy" ? "買進" : "賣出"}` : "確認設定"}>
          {confirm === "normal" ? (
            <p>
              <b className={side === "buy" ? "up" : "down"}>{side === "buy" ? "買進" : "賣出"}</b>{" "}
              {inst.ticker} {inst.name} <b className="num">{n}</b> 張（{fmt(n * 1000)} 股），市價成交（目前 <span className="num">{price}</span> 元），
              {side === "buy" ? "預估扣款" : "預估入帳"} <b className="num">{fmt(Math.round(estNet))}</b> 元
              （含手續費 {fmt(fee)}{side === "sell" ? `、證交稅 ${fmt(tax)}` : ""}）。實際成交價以送出當下為準。
            </p>
          ) : (
            <>
              <p className="ticket-confirm-sentence">
                {stockSmartSentence({ ...inst, side, lots: n, trigger: trig, orderType: smartType, direction, held })}
              </p>
              <p className="ticket-hint">目前價 {price} 元。觸發前不是委託，可在「智慧單監控中」取消；{smartType === "stop" ? "觸發後用當下市價成交，可能和觸發價有落差。" : "觸發後直接以觸發價記帳成交。"}</p>
            </>
          )}
        </ConfirmDialog>
      )}
    </>
  );
});

export default StockWorkspace;
