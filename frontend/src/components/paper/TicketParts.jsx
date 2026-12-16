import useEscape from "../../useEscape";

// 下單面板共用零件（股票、期貨同一套版面語言）

// 一般下單／智慧下單：同一個動作的兩種模式，切換只換下半部，上半部欄位保留
export function ModeTabs({ mode, onChange }) {
  return (
    <div className="ticket-mode" role="tablist" aria-label="下單模式">
      {[["normal", "一般下單"], ["smart", "智慧下單"]].map(([v, label]) => (
        <button key={v} type="button" role="tab" aria-selected={mode === v}
          className={mode === v ? "active" : ""} onClick={() => onChange(v)}>{label}</button>
      ))}
    </div>
  );
}

// 買進／賣出大按鈕：未選是各自顏色的框線，選中才實心（動作色：買紅賣綠）
export function SideButtons({ side, onChange, buyHint, sellHint }) {
  return (
    <div className="ticket-side" role="group" aria-label="買賣方向">
      <button type="button" className={`side-buy ${side === "buy" ? "active" : ""}`} aria-pressed={side === "buy"}
        title={buyHint} onClick={() => onChange("buy")}>買進</button>
      <button type="button" className={`side-sell ${side === "sell" ? "active" : ""}`} aria-pressed={side === "sell"}
        title={sellHint} onClick={() => onChange("sell")}>賣出</button>
    </div>
  );
}

// 數量：－／＋ 步進＋直接輸入
export function QtyStepper({ label, unit, value, onChange }) {
  const n = Number(value) || 0;
  return (
    <div className="ticket-field">
      <span className="ticket-label">{label}</span>
      <div className="ticket-stepper">
        <button type="button" aria-label={`減少${unit}`} disabled={n <= 1} onClick={() => onChange(Math.max(1, n - 1))}>－</button>
        <input type="number" inputMode="numeric" min="1" step="1" aria-label={label} className="num"
          value={value} onChange={(e) => onChange(e.target.value === "" ? "" : Math.max(0, Math.floor(Number(e.target.value))))} />
        <button type="button" aria-label={`增加${unit}`} onClick={() => onChange(n + 1)}>＋</button>
      </div>
    </div>
  );
}

// 斷線提示：明講最後資料時間，下單按鈕由呼叫端停用
export function ConnNotice({ conn }) {
  if (conn.state !== "down") return null;
  return (
    <p className="ticket-conn-down" role="status">
      連線中斷{conn.lastAt ? `，顯示 ${conn.lastAt} 最後資料` : "，尚未取得報價"}；恢復前暫停下單
    </p>
  );
}

// 送出前確認對話框：完整委託內容；送出中按鈕停用＋進度文案，防重複送出
export function ConfirmDialog({ title, tone, children, confirmLabel, submitting, error, onConfirm, onClose }) {
  useEscape(submitting ? null : onClose);
  return (
    <div className="modal-overlay ticket-confirm-overlay" onClick={submitting ? undefined : onClose}>
      <div className={`modal-box ticket-confirm ${tone}`} role="alertdialog" aria-modal="true" aria-label={title}
        onClick={(e) => e.stopPropagation()}>
        <p className="ticket-confirm-title">{title}</p>
        <div className="ticket-confirm-body">{children}</div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="ticket-confirm-actions">
          <button type="button" className="refresh-btn" onClick={onClose} disabled={submitting}>取消</button>
          <button type="button" className={`ticket-submit ${tone}`} onClick={onConfirm} disabled={submitting} autoFocus>
            {submitting ? "送出中…" : error ? "重試" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
