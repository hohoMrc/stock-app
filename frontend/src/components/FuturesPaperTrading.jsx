import { useState, useEffect, forwardRef, useImperativeHandle } from "react";
import {
  getFuturesQuote, getFuturesPaperAccount, getFuturesPaperPositions, getFuturesPaperOrders,
  placeFuturesOrder, depositFuturesCash, getFuturesPaperPerformance,
  createSmartOrder, getSmartOrders, cancelSmartOrder, updateSmartOrderNote,
} from "../api";
import { FUTURES_MARGIN, FUTURES_FEE_PER_LOT, calcFuturesTax } from "../feeCalc";
import { isFuturesTradingHours } from "../marketHours";
import { dirClass, fmtSigned } from "../priceDir";
import Pagination, { PAGE_SIZE } from "./Pagination";
import { Card, StatGrid, StatCell, DataTable, ChangeText, Skeleton } from "./ui";
import usePolledQuote from "./paper/usePolledQuote";
import { ModeTabs, SideButtons, QtyStepper, ConnNotice, ConfirmDialog } from "./paper/TicketParts";
import { friendlyError, fmtTime } from "./paper/format";
import PaperWorkspace, { OrdersArea, SmartRow, PerformanceCard } from "./paper/PaperWorkspace";

const PRODUCT_LABEL = { TXF: "大台指", TMF: "微台指" };
const fmt = (v) => (v == null ? "—" : Number(v).toLocaleString());

const fetchFuturesQuote = async (product) => (await getFuturesQuote(product)).data;

// 下這筆單對既有持倉的影響：平倉幾口、新建幾口（買賣方向跟持倉相反才會平倉，超過持倉口數就反手）
function splitClose(pos, side, qty) {
  const opposite = pos && ((side === "buy" && pos.side === "short") || (side === "sell" && pos.side === "long"));
  const closeQty = opposite ? Math.min(qty, pos.qty) : 0;
  return { closeQty, openQty: qty - closeQty };
}

function effectText(pos, side, qty) {
  const { closeQty, openQty } = splitClose(pos, side, qty);
  const parts = [];
  if (closeQty) parts.push(`平倉${pos.side === "long" ? "多單" : "空單"} ${closeQty} 口`);
  if (openQty) parts.push(`${closeQty ? "並反手" : "新建"}${side === "buy" ? "多單" : "空單"} ${openQty} 口`);
  return parts.join("，");
}

// 智慧單白話句子：「微台指 跌到 36,600 時，市價賣出 1 口（平倉多單 1 口）」
function smartSentence({ product, side, qty, trigger, orderType, direction, pos }) {
  const dirWord = direction === "above" ? "漲到" : "跌到";
  const fill = orderType === "limit" ? `以 ${fmt(trigger)} 點` : "市價";
  const effect = pos !== undefined ? `（以目前持倉計：${effectText(pos, side, qty)}）` : "";
  return `${PRODUCT_LABEL[product]} ${dirWord} ${fmt(trigger)} 時，${fill}${side === "buy" ? "買進" : "賣出"} ${qty} 口${effect}`;
}

// 重新整理/入金按鈕在 PaperTrading.jsx 的頁首，用 ref 往上暴露動作；loading/depositing 狀態由父層擁有
const FuturesPaperTrading = forwardRef(function FuturesPaperTrading({ username, setLoading, setDepositing }, ref) {
  const [account, setAccount] = useState(null);
  const [positions, setPositions] = useState([]);
  const [orders, setOrders] = useState([]);
  const [performance, setPerformance] = useState(null);
  const [smartOrders, setSmartOrders] = useState([]);
  const [loadState, setLoadState] = useState("loading");
  const [loadedAt, setLoadedAt] = useState(null);   // V9：帳戶資料更新時間
  const [mobileTab, setMobileTab] = useState("ticket");
  const [ordersPage, setOrdersPage] = useState(1);

  const product = "TMF";   // 大台指模擬下單暫時關閉，先只開放微台指
  const [mode, setMode] = useState("normal");
  const [side, setSide] = useState("buy");
  const [qty, setQty] = useState(1);
  const [priceMode, setPriceMode] = useState("market");   // market | custom
  const [customPrice, setCustomPrice] = useState("");
  const [trigger, setTrigger] = useState("");
  const [smartType, setSmartType] = useState("stop");
  const [confirm, setConfirm] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [msg, setMsg] = useState("");
  const [formError, setFormError] = useState("");
  const [noteEdit, setNoteEdit] = useState({ id: null, text: "" });

  const { quote, conn } = usePolledQuote(fetchFuturesQuote, product, isFuturesTradingHours);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [acc, pos, ord, perf, smart] = await Promise.all([
        getFuturesPaperAccount(), getFuturesPaperPositions(), getFuturesPaperOrders(50), getFuturesPaperPerformance(), getSmartOrders(),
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
      const res = await depositFuturesCash();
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

  const pos = positions.find((p) => p.product === product);
  const price = quote?.price ?? null;
  const n = Number(qty) || 0;
  const usePrice = priceMode === "custom" ? Number(customPrice) || 0 : price;
  const { closeQty, openQty } = splitClose(pos, side, n);
  const estMargin = openQty * FUTURES_MARGIN[product];
  const estFee = n * FUTURES_FEE_PER_LOT;
  const estTax = usePrice ? calcFuturesTax(usePrice, n, product) : 0;
  const trig = Number(trigger) || 0;
  const direction = price && trig ? (trig >= price ? "above" : "below") : null;
  // X5：載入中（切分頁、剛選商品）跟真的斷線分開；兩者都停用下單，但只有斷線超過 5 秒才寫「中斷」
  const quoteLoading = conn.state === "loading" && !price;
  const offline = conn.state === "down" || !price;

  // 點持倉列：帶入反向平倉（全部口數）；模式不動（智慧分頁就直接掛停損）
  const fillFromPosition = (p, openConfirm = false) => {
    setSide(p.side === "long" ? "sell" : "buy");
    setQty(p.qty);
    setMsg("");
    setFormError("");
    setMobileTab("ticket");
    if (openConfirm) { setMode("normal"); setPriceMode("market"); setSubmitError(""); setConfirm("normal"); }
  };

  const openConfirm = (kind) => {
    setFormError("");
    if (n <= 0) { setFormError("口數需大於 0"); return; }
    if (kind === "normal" && priceMode === "custom" && !(Number(customPrice) > 0)) { setFormError("請輸入有效價格"); return; }
    if (kind === "smart" && trig <= 0) { setFormError("請輸入觸發價"); return; }
    setSubmitError("");
    setConfirm(kind);
  };

  const submit = async () => {
    setSubmitting(true);
    setSubmitError("");
    try {
      if (confirm === "normal") {
        const { data: d } = await placeFuturesOrder(product, side, n, priceMode === "custom" ? Number(customPrice) : undefined);
        const parts = [];
        if (d.closed_qty > 0) parts.push(`${d.side === "buy" ? "回補空單" : "賣出多單"} ${d.closed_qty} 口${d.realized_pl != null ? `（實現損益 ${d.realized_pl.toLocaleString()}）` : ""}`);
        if (d.opened_qty > 0) parts.push(`${d.closed_qty > 0 ? "並反手" : ""}${d.side === "buy" ? "做多" : "做空"} ${d.opened_qty} 口`);
        setMsg(`${PRODUCT_LABEL[d.product]} ${parts.join("，")}，成交價 ${d.price}`);
      } else {
        const { data: d } = await createSmartOrder(product, side, n, trig, smartType);
        setMsg(`已設定智慧單：${smartSentence({ product, side: d.side, qty: d.qty, trigger: d.trigger_price, orderType: d.order_type, direction: d.direction })}`);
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
    try { await cancelSmartOrder(id); loadAll(); } catch (e) { setFormError(friendlyError(e, "取消失敗，請稍後重試")); }
  };
  const commitNote = async () => {
    const { id, text } = noteEdit;
    setNoteEdit({ id: null, text: "" });
    try { await updateSmartOrderNote(id, text); loadAll(); } catch (e) { setFormError(friendlyError(e, "備註更新失敗")); }
  };

  const summary = (
    <Card className="pw-summary" title="帳戶摘要" stamp={`期貨保證金帳戶 · 保證金與手續費為約略值，不模擬每日結算${loadedAt ? ` · 更新 ${loadedAt}` : ""}`}
      state={loadState === "loading" && !account ? "loading" : loadState === "error" && !account ? "error" : "ok"}
      onRetry={loadAll} errorText="帳戶資料載入失敗" skeletonHeight={70}>
      {account && (
        <StatGrid min={130}>
          <StatCell label="權益數" value={fmt(account.equity)} />
          <StatCell label="可用保證金" value={fmt(account.available_margin)} />
          <StatCell label="已用保證金" value={fmt(account.used_margin)} />
          <StatCell label="未實現損益" value={fmtSigned(account.unrealized_pl, { digits: 0 })} valueClass={dirClass(account.unrealized_pl)} />
          <StatCell label="現金" value={fmt(account.cash)} />
        </StatGrid>
      )}
    </Card>
  );

  const ticket = (
    <Card className="ticket" title="下單" stamp="微台指 1 點 = 10 元">
      <ModeTabs mode={mode} onChange={(m) => { setMode(m); setFormError(""); }} />

      <div className="ticket-quote">
        <div className="ticket-inst">
          <span className="ticket-inst-name static">{PRODUCT_LABEL[product]} <span className="num">{quote?.symbol ?? product}</span></span>
          {pos && <span className={`ticket-held ${pos.side === "long" ? "up" : "down"}`}>{pos.side === "long" ? "多" : "空"} {pos.qty} 口</span>}
        </div>
        <div className="ticket-price-row">
          <b className={`ticket-price num ${dirClass(quote?.change)}`}>{price != null ? fmt(price) : quoteLoading ? <Skeleton width={90} height={22} /> : "—"}</b>
          <ChangeText change={quote?.change} pct={quote?.change_pct} className="num" />
        </div>
        <div className="ticket-bidask num">
          <span>買價 <b className="up">{fmt(quote?.bid)}</b></span>
          <span>賣價 <b className="down">{fmt(quote?.ask)}</b></span>
          {conn.lastAt && conn.state === "live" && <span className="ticket-stamp">{conn.lastAt}</span>}
        </div>
        <ConnNotice conn={conn} />
      </div>

      <SideButtons side={side} onChange={setSide}
        buyHint="多單加碼、空單回補；回補口數超過空單口數會反手做多"
        sellHint="空單加碼、多單賣出；賣出口數超過多單口數會反手做空" />
      <QtyStepper label="口數" unit="口數" value={qty} onChange={setQty} />
      {pos && n > 0 && <p className="ticket-hint">這筆單：{effectText(pos, side, n)}</p>}

      {mode === "normal" ? (
        <div className="ticket-lower">
          <div className="ticket-field">
            <span className="ticket-label">委託別</span>
            <div className="ticket-seg" role="group" aria-label="委託別">
              <button type="button" className={priceMode === "market" ? "active" : ""} aria-pressed={priceMode === "market"} onClick={() => setPriceMode("market")}>市價</button>
              <button type="button" className={priceMode === "custom" ? "active" : ""} aria-pressed={priceMode === "custom"} onClick={() => setPriceMode("custom")}>指定價格</button>
            </div>
          </div>
          {priceMode === "custom" && (
            <div className="ticket-field">
              <span className="ticket-label">價格（點）</span>
              <input type="number" inputMode="numeric" step="1" className="ticket-input num" aria-label="指定價格"
                value={customPrice} onChange={(e) => setCustomPrice(e.target.value)} />
              <div className="ticket-quickfill">
                <button type="button" disabled={quote?.bid == null} onClick={() => setCustomPrice(String(quote.bid))}>帶買價</button>
                <button type="button" disabled={quote?.ask == null} onClick={() => setCustomPrice(String(quote.ask))}>帶賣價</button>
                <button type="button" disabled={price == null} onClick={() => setCustomPrice(String(price))}>帶現價</button>
              </div>
              <span className="ticket-hint">模擬用：送出後直接以這個價格記帳成交，不會掛單等待。</span>
            </div>
          )}
          <dl className="ticket-est num">
            <div><dt>預估保證金</dt><dd>{fmt(estMargin)}{closeQty ? "（平倉部分釋放）" : ""}</dd></div>
            <div><dt>手續費</dt><dd>{fmt(estFee)}</dd></div>
            <div><dt>期交稅</dt><dd>{fmt(estTax)}</dd></div>
          </dl>
          <button type="button" className="ticket-submit accent" disabled={offline || submitting} onClick={() => openConfirm("normal")}>
            {quoteLoading ? "報價載入中…" : offline ? "報價中斷，暫停下單" : "送出委託…"}
          </button>
        </div>
      ) : (
        <div className="ticket-lower">
          <div className="ticket-field">
            <span className="ticket-label">觸發價（點）</span>
            <input type="number" inputMode="numeric" step="1" className="ticket-input num" aria-label="觸發價"
              value={trigger} onChange={(e) => setTrigger(e.target.value)} placeholder={price ? `目前 ${fmt(price)}` : ""} />
            {direction && (
              <span className="ticket-hint">條件：價格 {direction === "above" ? "≥" : "≤"} {fmt(trig)}（依目前價 {fmt(price)} 自動判斷漲到或跌到）</span>
            )}
          </div>
          <div className="ticket-field">
            <span className="ticket-label">觸發後</span>
            <div className="ticket-seg" role="group" aria-label="觸發後成交方式">
              <button type="button" className={smartType === "stop" ? "active" : ""} aria-pressed={smartType === "stop"} onClick={() => setSmartType("stop")}>市價成交</button>
              <button type="button" className={smartType === "limit" ? "active" : ""} aria-pressed={smartType === "limit"} onClick={() => setSmartType("limit")}>以觸發價成交</button>
            </div>
          </div>
          <p className="ticket-hint">系統約每 2 分鐘檢查一次，到價才送出；觸發前不是委託。</p>
          <button type="button" className="ticket-submit accent" disabled={offline || submitting} onClick={() => openConfirm("smart")}>
            {quoteLoading ? "報價載入中…" : offline ? "報價中斷，暫停設定" : "設定智慧單…"}
          </button>
        </div>
      )}

      {formError && <p className="error" role="alert">{formError}</p>}
      {msg && <p className="paper-form-msg" role="status">{msg}</p>}
    </Card>
  );

  const positionsCard = (
    <Card className="pw-positions" title="持倉" stamp={positions.length ? "點列帶入反向平倉" : null}
      state={loadState === "loading" && positions.length === 0 ? "loading" : positions.length === 0 ? "empty" : "ok"}
      emptyText="目前沒有期貨持倉。在左側下單面板按「買進」做多或「賣出」做空，持倉會出現在這裡。" skeletonHeight={100}>
      <DataTable rows={positions} rowKey={(p) => p.product} onRowClick={(p) => fillFromPosition(p)}
        columns={[
          { key: "product", label: "商品", render: (p) => PRODUCT_LABEL[p.product] ?? p.product },
          { key: "qty", label: "方向／口數", num: true, render: (p) => (
            <span className={p.side === "long" ? "up" : "down"}>{p.side === "long" ? "多" : "空"} {p.qty}</span>
          ) },
          { key: "avg_price", label: "成本", num: true, render: (p) => fmt(p.avg_price) },
          { key: "price", label: "現價", num: true, render: (p) => fmt(p.price) },
          { key: "unrealized_pl", label: "未實現損益", num: true, render: (p) => (
            <span className={dirClass(p.unrealized_pl)}>{p.unrealized_pl != null ? fmtSigned(p.unrealized_pl, { digits: 0 }) : "—"}</span>
          ) },
          { key: "act", label: "", align: "right", render: (p) => (
            <button type="button" className="pw-close-btn" onClick={(e) => { e.stopPropagation(); fillFromPosition(p, true); }}>平倉</button>
          ) },
        ]} />
    </Card>
  );

  const totalPages = Math.max(1, Math.ceil(orders.length / PAGE_SIZE));
  const curPage = Math.min(ordersPage, totalPages);
  const history = orders.length === 0 ? <p className="pw-empty">尚無成交紀錄</p> : (
    <>
      <DataTable rows={orders.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE)} rowKey={(o) => `${o.created_at}-${o.action}-${o.side}-${o.qty}`}
        columns={[
          { key: "created_at", label: "時間", render: (o) => <span className="num">{fmtTime(o.created_at)}</span> },
          { key: "product", label: "商品", render: (o) => (o.action === "deposit" ? "入金" : PRODUCT_LABEL[o.product]) },
          { key: "side", label: "方向／口數", render: (o) => (o.action === "deposit" ? "—" : (
            <span className={o.side === "long" ? "up" : "down"}>{o.action === "open" ? "建倉" : "平倉"}{o.side === "long" ? "多" : "空"} {o.qty}</span>
          )) },
          { key: "price", label: "成交價", num: true, render: (o) => (o.action === "deposit" ? "—" : fmt(o.price)) },
          { key: "realized_pl", label: "損益", num: true, render: (o) => (o.realized_pl != null
            ? <span className={dirClass(o.realized_pl)}>{fmtSigned(o.realized_pl, { digits: 0 })}</span> : "—") },
        ]} />
      <Pagination page={curPage} totalPages={totalPages} onChange={setOrdersPage} />
    </>
  );
  const renderSmart = (o) => (
    <SmartRow key={o.id} o={o}
      sentence={smartSentence({ product: o.product, side: o.side, qty: o.qty, trigger: o.trigger_price, orderType: o.order_type, direction: o.direction })}
      onCancel={() => cancelSmart(o.id)}
      noteEditing={noteEdit.id === o.id} noteText={noteEdit.text}
      onNoteText={(text) => setNoteEdit((s) => ({ ...s, text }))}
      onNoteStart={() => setNoteEdit({ id: o.id, text: o.user_note || "" })}
      onNoteCommit={commitNote} onNoteCancel={() => setNoteEdit({ id: null, text: "" })} />
  );
  const smartPending = smartOrders.filter((o) => o.status === "pending");

  return (
    <>
      <PaperWorkspace summary={summary} ticket={ticket} positions={positionsCard}
        orders={<OrdersArea smartPending={smartPending} smartDone={smartOrders.filter((o) => o.status !== "pending")}
          renderSmart={renderSmart} history={history} historyCount={orders.length} />}
        performance={<PerformanceCard performance={performance} closeWord="平倉" />}
        mobileTab={mobileTab} onMobileTab={setMobileTab} pendingSmart={smartPending.length} />

      {confirm && (
        <ConfirmDialog
          title={confirm === "normal" ? "確認委託（模擬交易，非真實下單）" : "確認智慧單（模擬交易，非真實下單）"}
          tone={side} submitting={submitting} error={submitError} onConfirm={submit}
          onClose={() => { setConfirm(null); setSubmitError(""); }}
          confirmLabel={confirm === "normal" ? `確認${side === "buy" ? "買進" : "賣出"}` : "確認設定"}>
          {confirm === "normal" ? (
            <p>
              <b className={side === "buy" ? "up" : "down"}>{side === "buy" ? "買進" : "賣出"}</b>{" "}
              {PRODUCT_LABEL[product]} <b className="num">{n}</b> 口（{effectText(pos, side, n)}），
              {priceMode === "custom" ? <>以指定價 <b className="num">{fmt(Number(customPrice))}</b> 點記帳成交</> : <>市價成交（目前 <span className="num">{fmt(price)}</span> 點）</>}。
              {openQty > 0 && <>預估占用保證金 <b className="num">{fmt(estMargin)}</b>，</>}手續費約 {fmt(estFee)}、期交稅約 {fmt(estTax)}。
            </p>
          ) : (
            <>
              <p className="ticket-confirm-sentence">
                {smartSentence({ product, side, qty: n, trigger: trig, orderType: smartType, direction, pos: pos ?? null })}
              </p>
              <p className="ticket-hint">目前價 {fmt(price)} 點。觸發前不是委託，可在「智慧單監控中」取消；平倉或反手以觸發當下的持倉為準。{smartType === "stop" ? "觸發後用當下市價成交，可能和觸發價有落差。" : "觸發後直接以觸發價記帳成交。"}</p>
            </>
          )}
        </ConfirmDialog>
      )}
    </>
  );
});

export default FuturesPaperTrading;
