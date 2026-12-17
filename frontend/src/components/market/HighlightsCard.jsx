import { useEffect, useState } from "react";
import { getMarketHighlights } from "../../api";
import { Card, ChangeText, StrategyBadge } from "../ui";

// M4 側欄卡 2：今日掃描亮點。只放策略成績單判定「有效」「普通」的策略（後端 /market/highlights 已過濾），
// 空狀態是正常狀態（A 決定 2），不拿無效策略補位。徽章沿用選股頁定義。

export default function HighlightsCard({ onSelect, onOpenScorecard, onSummary }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const load = () => {
    setError(false);
    getMarketHighlights().then((res) => setData(res.data)).catch(() => setError(true));
  };
  useEffect(load, []);

  const items = data?.items || [];
  const strategies = data?.strategies || [];
  // T4：base_date＝這次掃描依據的收盤日；items 的 scan_date 是訊號命中日，策略當天沒命中時會比較早
  const baseDate = data?.base_date;
  const hitDate = items[0]?.scan_date;
  const isToday = !!(baseDate && hitDate === baseDate);
  // 大盤頁第三層摺疊列的一行摘要
  const summary = error ? "暫時無法載入" : data == null ? "載入中…"
    : `${isToday ? `${items.length} 檔有效策略訊號` : "無有效策略訊號"}・基準 ${baseDate ? baseDate.slice(5).replace("-", "/") : "—"}`;
  useEffect(() => { onSummary?.(summary); }, [summary, onSummary]);

  return (
    <Card title="掃描亮點" stamp={baseDate && `掃描基準：${baseDate} 收盤`}
      state={error ? "error" : data == null ? "loading" : "ok"} onRetry={load} errorText="亮點暫時無法載入">
      {data && (
        <>
          {data.stale && (
            <p className="mo-warn">每日掃描落後：應有 {data.expected_date} 收盤資料，目前只到 {baseDate}。</p>
          )}
          {!isToday && (
            <p className="ui-empty">{baseDate ? `${baseDate.slice(5).replace("-", "/")} 收盤` : "最新一次"}掃描無符合有效策略的訊號</p>
          )}
          {items.length > 0 && !isToday && <p className="ui-stamp mo-hl-sub">最近一次訊號：{hitDate}</p>}
          {items.map((it) => (
            <button type="button" key={`${it.scan_type}-${it.ticker}`} className="mo-hl-row" onClick={() => onSelect(it.ticker)}>
              <span className="mo-hl-name"><b className="num">{it.ticker}</b> {it.name}</span>
              <ChangeText pct={it.change_pct} />
              <span className="mo-hl-reason">
                {it.reason}
                <StrategyBadge verdict={it.verdict} />
              </span>
            </button>
          ))}
          <p className="ui-footnote">
            {strategies.length
              ? `納入策略：${strategies.map((s) => `${s.label}（${s.verdict}）`).join("、")}；其餘策略在成績單判定無效或樣本不足，不列入。`
              : "目前沒有判定有效或普通的策略。"}
            {onOpenScorecard && <button type="button" className="mo-link" onClick={onOpenScorecard}> 看策略成績單 →</button>}
          </p>
        </>
      )}
    </Card>
  );
}
