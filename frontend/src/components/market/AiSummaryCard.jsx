import { useEffect, useState } from "react";
import { getTodayFocusSummary } from "../../api";
import { md, twToday } from "./marketStatus";
import { Card, Skeleton } from "../ui";

// M2 AI 摘要卡：標題依後端 phase（該份摘要產生時的盤勢階段，A3），不用產生時間猜。
const TITLE = { pre: "AI 盤前摘要", intraday: "AI 盤中摘要", post: "AI 盤後摘要", closed: "AI 休市日摘要" };

export default function AiSummaryCard() {
  const [state, setState] = useState({ loading: true, data: null, error: false });

  const load = () => {
    setState((s) => ({ ...s, loading: true, error: false }));
    getTodayFocusSummary()
      .then((res) => setState({ loading: false, data: res.data, error: false }))
      .catch(() => setState({ loading: false, data: null, error: true }));
  };
  useEffect(load, []);

  // 降級模板：到後端給的重試時間（HH:MM，台北時間）後自動重抓一次，頁面開著就會換成新摘要
  const retryAt = state.data?.is_fallback ? state.data.retry_at : null;
  useEffect(() => {
    if (!retryAt) return;
    const [h, m] = retryAt.split(":").map(Number);
    const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Taipei" }));
    const target = new Date(now); target.setHours(h, m, 30, 0);
    const wait = target - now;
    if (wait < 0 || wait > 30 * 60_000) return;
    const t = setTimeout(load, wait);
    return () => clearTimeout(t);
  }, [retryAt]);

  const d = state.data;
  const at = d?.generated_at;   // "2026-12-15 17:25"
  const atLabel = at ? (at.slice(0, 10) === twToday() ? at.slice(11, 16) : `${md(at.slice(0, 10))} ${at.slice(11, 16)}`) : null;

  // X0：children 會在 Card 判斷 state 之前就先求值；API 失敗（d＝null）或摘要為 null 時不能讀 d.stale／d.summary，
  // 否則 TypeError 會拖垮整個大盤頁（12/17 盤前 07:54 實際發生）
  const failed = !state.loading && (state.error || !d?.summary);
  return (
    <Card className="mo-ai" title={TITLE[d?.phase] || "AI 摘要"} stamp={atLabel && `產生於 ${atLabel}`}
      state={failed ? "error" : "ok"} onRetry={load} errorText="摘要暫時無法產生">
      {failed ? null : state.loading && !d?.summary ? (
        <div className="mo-ai-body">
          <Skeleton className="mo-skel-line" />
          <Skeleton className="mo-skel-line" />
          <Skeleton className="mo-skel-line" width="60%" />
        </div>
      ) : (
        <>
          {d.stale && <p className="mo-ai-stale">摘要暫時無法產生，以下為 {atLabel} 的摘要</p>}
          {d.is_fallback && (
            <p className="mo-ai-stale">AI 摘要這次沒通過數字核對，暫時只列官方數字；{d.retry_at ? `${d.retry_at} 自動重試` : "稍後自動重試"}。</p>
          )}
          <div className="mo-ai-body">
            {d.summary.split("\n").filter(Boolean).map((line, i) => <p key={i}>{line}</p>)}
          </div>
        </>
      )}
      <p className="ui-footnote">AI 摘要由語言模型產生，可能有誤，僅供參考。</p>
    </Card>
  );
}
