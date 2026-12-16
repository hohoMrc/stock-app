import { useState, useEffect, useRef } from "react";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import { searchStocks, getStock, getPaperAccount, getPaperPositions, getPaperOrders, placePaperOrder, depositPaperCash, getPaperPerformance, createStockSmartOrder, getStockSmartOrders, cancelStockSmartOrder, updateStockSmartOrderNote } from "../api";
import { calcFee, calcTax } from "../feeCalc";
import LoginIntro from "./LoginIntro";
import PaperOrderModal from "./PaperOrderModal";
import PaperPageActions from "./PaperPageActions";
import Pagination, { PAGE_SIZE } from "./Pagination";
import FuturesPaperTrading from "./FuturesPaperTrading";
import DaytradePaperTrading from "./DaytradePaperTrading";
import { Card, Pill, PillGroup, StatGrid, StatCell, DataTable, ChangeText } from "./ui";
import { dirClass, fmtSigned } from "../priceDir";

export default function PaperTrading({ username, onRequireLogin, prefillTicker = null, onSelectStock }) {
  const [assetTab, setAssetTab]   = useState("stock"); // "stock" | "futures" | "daytrade"
  const futuresRef = useRef(null);
  const [futuresLoading, setFuturesLoading]     = useState(false);
  const [futuresDepositing, setFuturesDepositing] = useState(false);
  const daytradeRef = useRef(null);
  const [daytradeLoading, setDaytradeLoading]     = useState(false);
  const [daytradeDepositing, setDaytradeDepositing] = useState(false);
  const [account, setAccount]     = useState(null);
  const [positions, setPositions] = useState([]);
  const [orders, setOrders]       = useState([]);
  const [performance, setPerformance] = useState(null);
  const [loading, setLoading]     = useState(false);

  // 下單表單
  const [tickerInput, setTickerInput] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selected, setSelected]       = useState(null); // { ticker, name, price }
  const [side, setSide]               = useState("buy");
  const [lots, setLots]               = useState(1);
  const [submitting, setSubmitting]   = useState(false);
  const [confirming, setConfirming]   = useState(false);   // U3：送單前先確認委託內容
  // 換股票就收起確認區，避免確認到上一檔
  useEffect(() => { setConfirming(false); }, [selected?.ticker]);
  const [formError, setFormError]     = useState("");
  const [formMsg, setFormMsg]         = useState("");
  const [depositing, setDepositing]   = useState(false);
  const [orderModal, setOrderModal]   = useState(null); // { ticker, name } | null

  // 智慧單表單
  const [smartOrders, setSmartOrders]   = useState([]);
  const [smartTicker, setSmartTicker]   = useState("");
  const [smartSide, setSmartSide]       = useState("buy");
  const [smartLots, setSmartLots]       = useState(1);
  const [smartTrigger, setSmartTrigger] = useState("");
  const [smartOrderType, setSmartOrderType] = useState("stop"); // "stop" | "limit"
  const [smartSubmitting, setSmartSubmitting] = useState(false);
  const [smartError, setSmartError]     = useState("");
  const [smartMsg, setSmartMsg]         = useState("");
  const [smartOrdersPage, setSmartOrdersPage] = useState(1);
  const [ordersPage, setOrdersPage]     = useState(1);
  const [editingNoteId, setEditingNoteId] = useState(null);
  const [editingNoteText, setEditingNoteText] = useState("");

  const debounceRef = useRef(null);
  const wrapperRef  = useRef(null);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [accRes, posRes, ordRes, perfRes, smartRes] = await Promise.all([
        getPaperAccount(), getPaperPositions(), getPaperOrders(50), getPaperPerformance(), getStockSmartOrders(),
      ]);
      setAccount(accRes.data);
      setPositions(posRes.data.positions);
      setOrders(ordRes.data.orders);
      setPerformance(perfRes.data);
      setSmartOrders(smartRes.data.orders);
    } catch {
      // 未登入或載入失敗時保持空白，不额外報錯打擾使用者
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (username) loadAll();
  }, [username]);

  useEffect(() => {
    const handler = (e) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) setShowSuggestions(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleTickerChange = (e) => {
    const val = e.target.value;
    setTickerInput(val);
    setSelected(null);
    clearTimeout(debounceRef.current);
    if (val.trim().length < 1) { setSuggestions([]); setShowSuggestions(false); return; }
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await searchStocks(val.trim());
        setSuggestions(res.data.results);
        setShowSuggestions(res.data.results.length > 0);
      } catch {
        setSuggestions([]);
      }
    }, 100);
  };

  const pickTicker = async (ticker) => {
    setTickerInput(ticker);
    setSuggestions([]);
    setShowSuggestions(false);
    setFormError("");
    try {
      const res = await getStock(ticker);
      setSelected({ ticker: res.data.ticker, name: res.data.name, price: res.data.price });
    } catch {
      setFormError("查詢股價失敗，請確認代號");
    }
  };

  // 從股價走勢頁按「模擬下單」帶過來的股票代號，進頁面時自動帶入下單表單
  useEffect(() => {
    if (prefillTicker) pickTicker(prefillTicker);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillTicker]);

  const handleSubmit = async () => {
    if (!username) { onRequireLogin(); return; }
    if (!selected) { setFormError("請先選擇股票"); return; }
    if (!lots || lots <= 0) { setFormError("張數需大於 0"); return; }
    setSubmitting(true);
    setFormError("");
    setFormMsg("");
    try {
      const res = await placePaperOrder(selected.ticker, side, Number(lots));
      const d = res.data;
      setFormMsg(
        `${d.side === "buy" ? "買進" : "賣出"} ${d.ticker} ${d.qty / 1000} 張成交，成交價 ${d.price} 元`
      );
      setSelected(null);
      setTickerInput("");
      setLots(1);
      loadAll();
    } catch (e) {
      setFormError(e.response?.data?.detail || "下單失敗");
    } finally {
      setSubmitting(false);
      setConfirming(false);
    }
  };

  const handleDeposit = async () => {
    setDepositing(true);
    try {
      const res = await depositPaperCash();
      setFormMsg(`已入金 ${res.data.deposit_amount.toLocaleString()} 元`);
      setFormError("");
      loadAll();
    } catch (e) {
      setFormError(e.response?.data?.detail || "入金失敗");
    } finally {
      setDepositing(false);
    }
  };

  const handleSmartSubmit = async () => {
    if (!smartTicker.trim()) { setSmartError("請輸入股票代號"); return; }
    if (!smartLots || smartLots <= 0) { setSmartError("張數需大於 0"); return; }
    if (!smartTrigger || smartTrigger <= 0) { setSmartError("觸發價格需大於 0"); return; }
    setSmartSubmitting(true);
    setSmartError("");
    setSmartMsg("");
    try {
      const res = await createStockSmartOrder(smartTicker.trim(), smartSide, Number(smartLots), Number(smartTrigger), smartOrderType);
      const d = res.data;
      const fillNote = d.order_type === "limit" ? `以 ${d.trigger_price} 成交` : "用當下市價成交";
      setSmartMsg(`已設定：${d.ticker} 股價${d.direction === "above" ? "漲到" : "跌到"} ${d.trigger_price} 時自動${d.side === "buy" ? "買進" : "賣出"}，${fillNote}`);
      setSmartTicker("");
      setSmartTrigger("");
      setSmartOrderType("stop");
      loadAll();
    } catch (e) {
      setSmartError(e.response?.data?.detail || "設定失敗");
    } finally {
      setSmartSubmitting(false);
    }
  };

  const handleSmartCancel = async (orderId) => {
    try {
      await cancelStockSmartOrder(orderId);
      loadAll();
    } catch (e) {
      setSmartError(e.response?.data?.detail || "取消失敗");
    }
  };

  const startNoteEdit = (order) => {
    setEditingNoteId(order.id);
    setEditingNoteText(order.user_note || "");
  };

  const commitNoteEdit = async (orderId) => {
    setEditingNoteId(null);
    try {
      await updateStockSmartOrderNote(orderId, editingNoteText);
      loadAll();
    } catch (e) {
      setSmartError(e.response?.data?.detail || "備註更新失敗");
    }
  };

  if (!username) {
    return (
      <LoginIntro
        title="模擬下單"
        lead="用虛擬資金練習台股買賣，不花真錢就能驗證自己的進出場判斷。"
        points={[
          { label: "起始資金", text: "10 萬元虛擬資金，可再自行入金" },
          { label: "成交方式", text: "以即時市價成交，以張為單位（1 張 = 1000 股）" },
          { label: "交易成本", text: "比照實際：手續費 0.1425%（最低 20 元）、賣出證交稅 0.3%" },
          { label: "智慧單", text: "設定觸價停損／停利，盤中觸價自動成交" },
          { label: "績效追蹤", text: "持股未實現損益、已實現損益與完整交易紀錄" },
        ]}
        onRequireLogin={onRequireLogin}
      />
    );
  }

  const smartOrdersTotalPages = Math.max(1, Math.ceil(smartOrders.length / PAGE_SIZE));
  const smartOrdersCurPage    = Math.min(smartOrdersPage, smartOrdersTotalPages);
  const pagedSmartOrders      = smartOrders.slice((smartOrdersCurPage - 1) * PAGE_SIZE, smartOrdersCurPage * PAGE_SIZE);

  const ordersTotalPages = Math.max(1, Math.ceil(orders.length / PAGE_SIZE));
  const ordersCurPage    = Math.min(ordersPage, ordersTotalPages);
  const pagedOrders      = orders.slice((ordersCurPage - 1) * PAGE_SIZE, ordersCurPage * PAGE_SIZE);

  const gross = selected ? selected.price * lots * 1000 : 0;
  const fee   = gross ? calcFee(gross) : 0;
  const tax   = side === "sell" && gross ? calcTax(gross) : 0;
  const estNet = side === "buy" ? gross + fee : gross - fee - tax;

  return (
    <div className="page ds-page paper-page">
      <div className="paper-page-header">
        <h2>模擬下單 <Pill tone="accent" className="paper-sim-pill">模擬交易，非真實下單</Pill></h2>
        {assetTab === "stock" && (
          <PaperPageActions
            onRefresh={() => loadAll()}
            onDeposit={handleDeposit}
            loading={loading}
            depositing={depositing}
            depositLabel="入金 10 萬"
          />
        )}
        {assetTab === "futures" && (
          <PaperPageActions
            onRefresh={() => futuresRef.current?.refresh()}
            onDeposit={() => futuresRef.current?.deposit()}
            loading={futuresLoading}
            depositing={futuresDepositing}
            depositLabel="入金 100 萬"
          />
        )}
        {assetTab === "daytrade" && (
          <PaperPageActions
            onRefresh={() => daytradeRef.current?.refresh()}
            onDeposit={() => daytradeRef.current?.deposit()}
            loading={daytradeLoading}
            depositing={daytradeDepositing}
            depositLabel="入金 10 萬"
          />
        )}
      </div>

      <PillGroup label="帳戶類型" className="paper-asset-pills" value={assetTab} onChange={setAssetTab}
        options={[{ value: "stock", label: "股票" }, { value: "futures", label: "期貨" }, { value: "daytrade", label: "當沖" }]} />

      {assetTab === "daytrade" && (
        <DaytradePaperTrading
          ref={daytradeRef}
          username={username}
          onRequireLogin={onRequireLogin}
          loading={daytradeLoading}
          setLoading={setDaytradeLoading}
          setDepositing={setDaytradeDepositing}
          onSelectStock={onSelectStock}
        />
      )}

      {assetTab === "futures" && (
        <FuturesPaperTrading
          ref={futuresRef}
          username={username}
          onRequireLogin={onRequireLogin}
          loading={futuresLoading}
          setLoading={setFuturesLoading}
          setDepositing={setFuturesDepositing}
        />
      )}

      {assetTab === "stock" && (
      <>

      {account && (
        <Card className="paper-summary-card" title="帳戶摘要" stamp="股票模擬帳戶 · 已扣手續費與稅">
          <div className="paper-equity">
            <span className="ui-stat-label">總資產</span>
            <b className="num">{account.equity.toLocaleString()}</b>
          </div>
          <StatGrid min={120}>
            <StatCell label="可用資金（現金）" value={account.cash.toLocaleString()} />
            <StatCell label="持股市值" value={account.market_value.toLocaleString()} />
            <StatCell label="未實現損益" value={fmtSigned(account.unrealized_pl, { digits: 0 })} valueClass={dirClass(account.unrealized_pl)} />
            <StatCell label="已實現損益" value={fmtSigned(account.realized_pl, { digits: 0 })} valueClass={dirClass(account.realized_pl)} />
          </StatGrid>
        </Card>
      )}

      <h3 className="paper-section-title">交易績效</h3>
      {!performance || performance.total_trades === 0 ? (
        <p className="no-data">尚無已平倉交易，賣出後才會累積績效統計</p>
      ) : (
        <>
          <div className="info-grid paper-summary">
            <div className="info-item">
              <span className="info-label">已平倉交易次數</span>
              <span className="info-value">{performance.total_trades}</span>
            </div>
            <div className="info-item">
              <span className="info-label">勝率</span>
              <span className="info-value">{performance.win_rate}%（{performance.win_count}勝{performance.loss_count}敗）</span>
            </div>
            <div className="info-item">
              <span className="info-label">平均獲利</span>
              <span className="info-value up">{performance.avg_win != null ? performance.avg_win.toLocaleString() : "—"}</span>
            </div>
            <div className="info-item">
              <span className="info-label">平均虧損</span>
              <span className="info-value down">{performance.avg_loss != null ? performance.avg_loss.toLocaleString() : "—"}</span>
            </div>
            <div className="info-item">
              <span className="info-label">損益比</span>
              <span className="info-value">{performance.profit_factor ?? "—"}</span>
            </div>
            <div className="info-item">
              <span className="info-label">累計已實現損益</span>
              <span className={`info-value ${performance.total_realized_pl > 0 ? "up" : performance.total_realized_pl < 0 ? "down" : ""}`}>
                {performance.total_realized_pl.toLocaleString()}
              </span>
            </div>
          </div>

          {performance.curve.length > 1 && (
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={performance.curve}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 11 }}
                  tickFormatter={(v) => {
                    const [, m, d] = v.split("-");
                    return `${parseInt(m)}/${parseInt(d)}`;
                  }}
                  interval="preserveStartEnd"
                />
                <YAxis tick={{ fontSize: 11 }} width={60} />
                <Tooltip
                  formatter={(v) => [v.toLocaleString(), "累計已實現損益"]}
                  labelFormatter={(l) => {
                    const [y, m, d] = l.split("-");
                    return `${y}年${parseInt(m)}月${parseInt(d)}日`;
                  }}
                />
                <Line type="monotone" dataKey="cumulative_pl" stroke="var(--gold)" dot={false} strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          )}
        </>
      )}

      <Card className="paper-positions-card" title="持股" stamp={positions.length ? `${positions.length} 檔` : null}
        state={positions.length === 0 ? (loading ? "loading" : "empty") : "ok"} emptyText="目前無持股" skeletonHeight={120}>
        <DataTable rows={positions} rowKey={(p) => p.ticker} onRowClick={onSelectStock ? (p) => onSelectStock(p.ticker) : undefined}
          columns={[
            { key: "ticker", label: "股票", sortable: true, render: (p) => (
              <span className="rank-stock wl-stock"><span className="rank-name">{p.name ?? "—"}</span><span className="rank-code num">{p.ticker}</span></span>
            ) },
            { key: "lots", label: "張數", num: true, sortable: true },
            { key: "avg_cost", label: "均價", num: true, sortable: true },
            { key: "price", label: "現價", num: true, sortable: true },
            { key: "market_value", label: "市值", num: true, sortable: true, render: (p) => p.market_value?.toLocaleString() ?? "—" },
            { key: "unrealized_pl", label: "未實現損益", num: true, sortable: true, render: (p) => (
              <span className={dirClass(p.unrealized_pl)}>{p.unrealized_pl != null ? fmtSigned(p.unrealized_pl, { digits: 0 }) : "—"}</span>
            ) },
            { key: "return_pct", label: "報酬率", num: true, sortable: true, render: (p) => <ChangeText pct={p.return_pct} /> },
            { key: "act", label: "", align: "right", render: (p) => (
              <button type="button" className="view-btn" onClick={(e) => { e.stopPropagation(); setOrderModal({ ticker: p.ticker, name: p.name }); }}>交易</button>
            ) },
          ]} />
      </Card>

      <Card className="paper-order-panel" title="下單" stamp="以即時市價成交 · 1 張 = 1000 股">
        <div className="search-bar" ref={wrapperRef} style={{ position: "relative" }}>
          <input
            type="text"
            placeholder="輸入代號或股名（例：2330 或 台積電）"
            aria-label="下單股票代號或股名"
            value={tickerInput}
            onChange={handleTickerChange}
            onFocus={() => suggestions.length > 0 && setShowSuggestions(true)}
            autoComplete="off"
          />
          {showSuggestions && (
            <ul className="search-suggestions">
              {suggestions.map((s) => (
                <li key={s.ticker} onMouseDown={() => pickTicker(s.ticker)}>
                  <span className="sug-ticker">{s.ticker}</span>
                  <span className="sug-name">{s.name}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {selected && (
          <div className="paper-order-form">
            <div className="paper-order-quote">
              <span className="ticker-badge">{selected.ticker}</span>
              <span>{selected.name}</span>
              <span className="price">{selected.price} 元</span>
            </div>

            <div className="paper-side-tabs paper-side-colored" role="group" aria-label="買賣方向">
              <button type="button" className={`side-buy ${side === "buy" ? "active" : ""}`} aria-pressed={side === "buy"} onClick={() => { setSide("buy"); setConfirming(false); }}>買進</button>
              <button type="button" className={`side-sell ${side === "sell" ? "active" : ""}`} aria-pressed={side === "sell"} onClick={() => { setSide("sell"); setConfirming(false); }}>賣出</button>
            </div>

            <label className="paper-lots-label">
              張數（1 張 = 1000 股）
              <input
                type="number"
                min="1"
                step="1"
                value={lots}
                onChange={(e) => { setLots(e.target.value); setConfirming(false); }}
              />
            </label>

            <div className="paper-order-preview">
              <span>金額 {gross.toLocaleString()} 元</span>
              <span>手續費 {fee.toLocaleString()} 元</span>
              {side === "sell" && <span>證交稅 {tax.toLocaleString()} 元</span>}
              <span>{side === "buy" ? "預估扣款" : "預估入帳"} {Math.round(estNet).toLocaleString()} 元</span>
            </div>

            {!confirming ? (
              <button type="button" className={`detail-btn paper-submit ${side}`} disabled={submitting}
                onClick={() => { if (!lots || lots <= 0) { setFormError("張數需大於 0"); return; } setFormError(""); setConfirming(true); }}>
                {side === "buy" ? "買進…" : "賣出…"}
              </button>
            ) : (
              <div className={`paper-confirm ${side}`} role="alertdialog" aria-label="確認委託">
                <p className="paper-confirm-title">確認委託（模擬交易，非真實下單）</p>
                <p className="paper-confirm-body">
                  <b className={side === "buy" ? "up" : "down"}>{side === "buy" ? "買進" : "賣出"}</b>{" "}
                  {selected.ticker} {selected.name} {lots} 張（{(lots * 1000).toLocaleString()} 股），
                  以市價成交（目前 {selected.price} 元），{side === "buy" ? "預估扣款" : "預估入帳"} <b>{Math.round(estNet).toLocaleString()}</b> 元
                  （含手續費 {fee.toLocaleString()}{side === "sell" ? `、證交稅 ${tax.toLocaleString()}` : ""}）。實際成交價以送出當下為準。
                </p>
                <div className="paper-confirm-actions">
                  <button type="button" className="refresh-btn" onClick={() => setConfirming(false)} disabled={submitting}>取消</button>
                  <button type="button" className={`detail-btn paper-submit ${side}`} onClick={handleSubmit} disabled={submitting} autoFocus>
                    {submitting ? "送出中..." : `確認${side === "buy" ? "買進" : "賣出"}`}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {formError && <p className="error">{formError}</p>}
        {formMsg && <p className="paper-form-msg" role="status">{formMsg}</p>}
      </Card>

      <h3 className="paper-section-title">智慧單（到價自動買賣）</h3>
      <p className="ranking-hint">
        設定股價到多少自動成交，不用一直盯盤。系統每 2 分鐘檢查一次（盤中 09:00-13:50），
        觸價後用當下市價成交（不保證剛好成交在設定的價位）。買進當天不能設定同一天觸發的
        賣出智慧單成交，會受現股不可當沖限制。
      </p>
      <div className="paper-order-panel paper-smart-panel ui-card">
        <input
          type="text"
          className="paper-smart-ticker"
          aria-label="智慧單股票代號"
          placeholder="股票代號（例：2330）"
          value={smartTicker}
          onChange={(e) => setSmartTicker(e.target.value)}
        />
        <div className="paper-side-tabs paper-side-colored" role="group" aria-label="智慧單買賣方向">
          <button type="button" className={`side-buy ${smartSide === "buy" ? "active" : ""}`} aria-pressed={smartSide === "buy"} onClick={() => setSmartSide("buy")}>買進</button>
          <button type="button" className={`side-sell ${smartSide === "sell" ? "active" : ""}`} aria-pressed={smartSide === "sell"} onClick={() => setSmartSide("sell")}>賣出</button>
        </div>
        <label className="paper-lots-label">
          張數（1 張 = 1000 股）
          <input type="number" min="1" step="1" value={smartLots} onChange={(e) => setSmartLots(e.target.value)} />
        </label>
        <label className="paper-lots-label">
          觸發股價
          <input type="number" step="0.01" value={smartTrigger} onChange={(e) => setSmartTrigger(e.target.value)} />
        </label>
        <div className="paper-side-tabs">
          <button
            className={smartOrderType === "stop" ? "active" : ""}
            onClick={() => setSmartOrderType("stop")}
            title="觸價後用當下市價成交，可能有滑價，跟真實停損/停利單一樣"
          >
            觸價後市價成交
          </button>
          <button
            className={smartOrderType === "limit" ? "active" : ""}
            onClick={() => setSmartOrderType("limit")}
            title="觸價後直接用你設定的觸發股價成交，價格不會跑掉；但條件比較嚴格，要漲/跌到那個價位或更好才會觸發"
          >
            限價成交
          </button>
        </div>
        <button className="detail-btn" onClick={handleSmartSubmit} disabled={smartSubmitting}>
          {smartSubmitting ? "送出中..." : "設定智慧單"}
        </button>
        {smartError && <p className="error">{smartError}</p>}
        {smartMsg && <p className="paper-form-msg">{smartMsg}</p>}
      </div>

      {smartOrders.length === 0 ? (
        <p className="no-data">{loading ? "載入中..." : "尚無智慧單"}</p>
      ) : (
        <div className="ranking-table-wrap">
          <table className="result-table">
            <thead>
              <tr>
                <th>代號</th><th>買賣</th><th>張數</th><th>觸發價</th>
                <th>設定時間</th><th>成交時間</th><th>狀態</th><th>系統備註</th><th>備註</th><th>操作</th>
              </tr>
            </thead>
            <tbody>
              {pagedSmartOrders.map((o) => (
                <tr key={o.id}>
                  <td className="col-ticker">{o.ticker}</td>
                  <td>{o.side === "buy" ? "買進" : "賣出"}</td>
                  <td>{o.lots}</td>
                  <td>{o.trigger_price}（{o.direction === "above" ? "漲到" : "跌到"}）</td>
                  <td>{o.created_at ? new Date(o.created_at * 1000).toLocaleString("zh-TW", { hour12: false }) : "—"}</td>
                  <td>{o.triggered_at ? new Date(o.triggered_at * 1000).toLocaleString("zh-TW", { hour12: false }) : "—"}</td>
                  <td>{{ pending: "待觸發", triggered: "已成交", failed: "失敗", cancelled: "已取消" }[o.status]}</td>
                  <td>{o.status === "failed" ? o.fail_reason : "—"}</td>
                  <td className="note-cell">
                    {editingNoteId === o.id ? (
                      <input
                        className="note-input"
                        autoFocus
                        value={editingNoteText}
                        onChange={(e) => setEditingNoteText(e.target.value)}
                        onBlur={() => commitNoteEdit(o.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitNoteEdit(o.id);
                          if (e.key === "Escape") setEditingNoteId(null);
                        }}
                      />
                    ) : (
                      <span className="note-text" onClick={() => startNoteEdit(o)} title="點擊編輯備註">
                        {o.user_note || <span className="note-placeholder">點擊新增</span>}
                      </span>
                    )}
                  </td>
                  <td>
                    {o.status === "pending" && (
                      <button className="view-btn" onClick={() => handleSmartCancel(o.id)}>取消</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination page={smartOrdersCurPage} totalPages={smartOrdersTotalPages} onChange={setSmartOrdersPage} />
        </div>
      )}

      <h3 className="paper-section-title">歷史成交紀錄</h3>
      {orders.length === 0 ? (
        <p className="no-data">{loading ? "載入中..." : "尚無成交紀錄"}</p>
      ) : (
        <div className="ranking-table-wrap">
          <table className="result-table">
            <thead>
              <tr>
                <th>時間</th><th>代號</th><th>名稱</th><th>買賣</th><th>股數</th>
                <th>成交價</th><th>手續費</th><th>證交稅</th><th>金額</th><th>已實現損益</th>
              </tr>
            </thead>
            <tbody>
              {pagedOrders.map((o, i) => {
                const isDeposit = o.side === "deposit";
                return (
                  <tr key={i}>
                    <td>{new Date(o.created_at * 1000).toLocaleString("zh-TW", { hour12: false })}</td>
                    <td className="col-ticker">{isDeposit ? "—" : o.ticker}</td>
                    <td className="col-name">{isDeposit ? "入金" : (o.name ?? "—")}</td>
                    <td className={isDeposit ? "" : o.side === "buy" ? "deviation-up" : "deviation-down"}>
                      {isDeposit ? "入金" : o.side === "buy" ? "買進" : "賣出"}
                    </td>
                    <td>{isDeposit ? "—" : o.qty.toLocaleString()}</td>
                    <td>{isDeposit ? "—" : o.price}</td>
                    <td>{isDeposit ? "—" : o.fee}</td>
                    <td>{isDeposit ? "—" : o.tax}</td>
                    <td>{o.net_amount.toLocaleString()}</td>
                    <td>{o.realized_pl != null ? o.realized_pl.toLocaleString() : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <Pagination page={ordersCurPage} totalPages={ordersTotalPages} onChange={setOrdersPage} />
        </div>
      )}

      {orderModal && (
        <PaperOrderModal
          ticker={orderModal.ticker}
          name={orderModal.name}
          initialSide="sell"
          onClose={() => setOrderModal(null)}
          onSuccess={(d) => {
            setFormMsg(`${d.side === "buy" ? "買進" : "賣出"} ${d.ticker} ${d.qty / 1000} 張成交，成交價 ${d.price} 元`);
            setFormError("");
            loadAll();
          }}
        />
      )}
      </>
      )}
    </div>
  );
}
