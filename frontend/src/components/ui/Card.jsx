import { ErrorState, EmptyState, Skeleton } from "./State";

// U1 Card：標題列（標題＋右上角資料時間／來源／動作）＋內容區。
// state：loading（骨架）／error（錯誤＋重試）／empty（空狀態）／ok；只影響這張卡，不拖垮整頁
export default function Card({
  title, stamp, actions, state = "ok", onRetry, errorText, emptyText, skeletonHeight = 140,
  className = "", as: Tag = "section", children, ...rest
}) {
  return (
    <Tag className={`ui-card ${className}`} {...rest}>
      {(title || stamp || actions) && (
        <header className="ui-card-head">
          {title && <h3 className="ui-card-title">{title}</h3>}
          <div className="ui-card-meta">
            {stamp && <span className="ui-stamp">{stamp}</span>}
            {actions}
          </div>
        </header>
      )}
      {state === "loading" ? <Skeleton height={skeletonHeight} />
        : state === "error" ? <ErrorState onRetry={onRetry}>{errorText}</ErrorState>
        : state === "empty" ? <EmptyState>{emptyText}</EmptyState>
        : children}
    </Tag>
  );
}
