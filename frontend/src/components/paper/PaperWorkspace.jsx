import { useState } from "react";
import "../../styles/paper-workspace.css";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import { Card, StatGrid, StatCell } from "../ui";
import { fmtTime } from "./format";

// 模擬下單頁版面：頂部帳戶摘要；桌機左欄下單面板（sticky）、右欄持倉＋委託區；
// 手機（<900px）改成「持倉／下單／委託」三分頁，不左右硬塞。
// mobileTab 由父層擁有：點持倉列帶入下單時要能自動切到「下單」。
export default function PaperWorkspace({ summary, ticket, positions, orders, performance, mobileTab, onMobileTab, pendingSmart = 0 }) {
  const tabs = [["positions", "持倉"], ["ticket", "下單"], ["orders", `委託${pendingSmart ? `（${pendingSmart}）` : ""}`]];
  return (
    <div className="pw">
      {summary}
      <div className="pw-mobile-tabs" role="tablist" aria-label="模擬下單區塊">
        {tabs.map(([v, label]) => (
          <button key={v} type="button" role="tab" aria-selected={mobileTab === v}
            className={mobileTab === v ? "active" : ""} onClick={() => onMobileTab(v)}>{label}</button>
        ))}
      </div>
      <div className="pw-grid">
        <aside className={`pw-ticket ${mobileTab === "ticket" ? "m-show" : ""}`}>{ticket}</aside>
        <div className="pw-right">
          <div className={mobileTab === "positions" ? "m-show" : ""}>{positions}</div>
          <div className={mobileTab === "orders" ? "m-show" : ""}>{orders}</div>
        </div>
      </div>
      {performance}
    </div>
  );
}

// 委託區三分頁：委託中／智慧單監控中／成交紀錄。智慧單未觸發前不是委託，必須分開標示，不混列。
export function OrdersArea({ smartPending, smartDone, renderSmart, history, historyCount }) {
  const [tab, setTab] = useState("smart");
  const tabs = [
    ["working", "委託中", 0],
    ["smart", "智慧單監控中", smartPending.length],
    ["history", "成交紀錄", historyCount],
  ];
  return (
    <Card className="pw-orders" title="委託">
      <div className="pw-orders-tabs" role="tablist" aria-label="委託分類">
        {tabs.map(([v, label, n]) => (
          <button key={v} type="button" role="tab" aria-selected={tab === v} className={tab === v ? "active" : ""} onClick={() => setTab(v)}>
            {label}{n ? <span className="pw-count num">{n}</span> : null}
          </button>
        ))}
      </div>
      {tab === "working" && (
        <p className="pw-empty">
          目前沒有掛單中的委託。模擬交易送出即以市價（或指定價）立即成交，不會留在委託簿等待，
          所以這裡不會出現「等待成交／部分成交」。到價才下單請用「智慧下單」，設好後列在「智慧單監控中」。
        </p>
      )}
      {tab === "smart" && (
        <>
          <p className="pw-note">智慧單在觸發前<b>還不是委託</b>：系統盤中約每 2 分鐘檢查一次，到價才送出市價單（或以觸發價成交）。</p>
          {smartPending.length === 0
            ? <p className="pw-empty">沒有監控中的智慧單</p>
            : <ul className="pw-smart-list">{smartPending.map(renderSmart)}</ul>}
          {smartDone.length > 0 && (
            <details className="pw-smart-done">
              <summary>已結束的智慧單（{smartDone.length}）</summary>
              <ul className="pw-smart-list">{smartDone.map(renderSmart)}</ul>
            </details>
          )}
        </>
      )}
      {tab === "history" && history}
    </Card>
  );
}

// 智慧單列：條件白話摘要＋狀態＋取消監控／備註
const SMART_STATUS = { pending: "監控中", triggered: "已觸發成交", failed: "觸發失敗", cancelled: "已取消" };
export function SmartRow({ o, sentence, onCancel, noteEditing, noteText, onNoteText, onNoteStart, onNoteCommit, onNoteCancel }) {
  return (
    <li className={`pw-smart-item s-${o.status}`}>
      <div className="pw-smart-main">
        <span className={`pw-smart-side ${o.side === "buy" ? "up" : "down"}`}>{o.side === "buy" ? "買" : "賣"}</span>
        <span className="pw-smart-text">{sentence}</span>
      </div>
      <div className="pw-smart-meta">
        <span>{SMART_STATUS[o.status] ?? o.status}</span>
        <span className="num">設定 {fmtTime(o.created_at)}</span>
        {o.triggered_at && <span className="num">觸發 {fmtTime(o.triggered_at)}</span>}
        {o.status === "failed" && o.fail_reason && <span className="pw-smart-fail">原因：{o.fail_reason}</span>}
        {noteEditing ? (
          <input className="note-input" autoFocus aria-label="智慧單備註" value={noteText}
            onChange={(e) => onNoteText(e.target.value)} onBlur={onNoteCommit}
            onKeyDown={(e) => { if (e.key === "Enter") onNoteCommit(); if (e.key === "Escape") onNoteCancel(); }} />
        ) : (
          <button type="button" className="pw-note-btn" onClick={onNoteStart}>{o.user_note ? `備註：${o.user_note}` : "＋備註"}</button>
        )}
        {o.status === "pending" && (
          <button type="button" className="remove-btn" onClick={onCancel}>取消監控</button>
        )}
      </div>
    </li>
  );
}

// 已平倉績效（原本頁面就有，移到最下方的可收合卡片，不跟下單流程搶位置）
export function PerformanceCard({ performance, closeWord }) {
  if (!performance) return null;
  return (
    <details className="ui-card pw-perf">
      <summary>交易績效{performance.total_trades ? `（已平倉 ${performance.total_trades} 筆）` : ""}</summary>
      {performance.total_trades === 0 ? (
        <p className="pw-empty">尚無已平倉交易，{closeWord}後才會累積績效統計</p>
      ) : (
        <>
          <StatGrid min={140}>
            <StatCell label="已平倉交易次數" value={performance.total_trades} />
            <StatCell label="勝率" value={`${performance.win_rate}%（${performance.win_count}勝${performance.loss_count}敗）`} />
            <StatCell label="平均獲利" value={performance.avg_win != null ? performance.avg_win.toLocaleString() : "—"} valueClass="up" />
            <StatCell label="平均虧損" value={performance.avg_loss != null ? performance.avg_loss.toLocaleString() : "—"} valueClass="down" />
            <StatCell label="損益比" value={performance.profit_factor ?? "—"} />
            <StatCell label="累計已實現損益" value={performance.total_realized_pl.toLocaleString()}
              valueClass={performance.total_realized_pl > 0 ? "up" : performance.total_realized_pl < 0 ? "down" : ""} />
          </StatGrid>
          {performance.curve.length > 1 && (
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={performance.curve}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} interval="preserveStartEnd"
                  tickFormatter={(v) => { const [, m, d] = v.split("-"); return `${parseInt(m)}/${parseInt(d)}`; }} />
                <YAxis tick={{ fontSize: 11 }} width={60} />
                <Tooltip formatter={(v) => [v.toLocaleString(), "累計已實現損益"]}
                  labelFormatter={(l) => { const [y, m, d] = l.split("-"); return `${y}年${parseInt(m)}月${parseInt(d)}日`; }} />
                <Line type="monotone" dataKey="cumulative_pl" stroke="var(--gold)" dot={false} strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          )}
        </>
      )}
    </details>
  );
}
