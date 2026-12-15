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

  const d = state.data;
  const at = d?.generated_at;   // "2026-12-15 17:25"
  const atLabel = at ? (at.slice(0, 10) === twToday() ? at.slice(11, 16) : `${md(at.slice(0, 10))} ${at.slice(11, 16)}`) : null;

  return (
    <Card className="mo-ai" title={TITLE[d?.phase] || "AI 摘要"} stamp={atLabel && `產生於 ${atLabel}`}
      state={state.loading && !d ? "ok" : state.error || !d?.summary ? "error" : "ok"} onRetry={load} errorText="摘要暫時無法產生">
      {state.loading && !d ? (
        <div className="mo-ai-body">
          <Skeleton className="mo-skel-line" />
          <Skeleton className="mo-skel-line" />
          <Skeleton className="mo-skel-line" width="60%" />
        </div>
      ) : (
        <>
          {d.stale && <p className="mo-ai-stale">摘要暫時無法產生，以下為 {atLabel} 的摘要</p>}
          <div className="mo-ai-body">
            {d.summary.split("\n").filter(Boolean).map((line, i) => <p key={i}>{line}</p>)}
          </div>
        </>
      )}
      <p className="ui-footnote">AI 摘要由語言模型產生，可能有誤，僅供參考。</p>
    </Card>
  );
}
