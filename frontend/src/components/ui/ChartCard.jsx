import Card from "./Card";
import { PillGroup } from "./Pill";

// U1 ChartCard：圖表卡外框（標題、資料時間、期間切換 pill、圖例、固定位置的讀數列），K 線／走勢／量柱共用
export default function ChartCard({ title, stamp, periods, period, onPeriod, periodLabel = "期間", legend, readout, footnote, state, onRetry, errorText, emptyText, children, className = "" }) {
  return (
    <Card title={title} stamp={stamp} state={state} onRetry={onRetry} errorText={errorText} emptyText={emptyText} skeletonHeight={260} className={`ui-chart-card ${className}`}
      actions={periods && <PillGroup options={periods} value={period} onChange={onPeriod} label={periodLabel} />}>
      {legend && <div className="ui-chart-legend">{legend}</div>}
      {readout && <div className="ui-chart-readout num">{readout}</div>}
      {children}
      {footnote && <p className="ui-footnote">{footnote}</p>}
    </Card>
  );
}
