// U1 統一的載入／錯誤／空狀態：骨架不閃假數字；錯誤只說原因＋重試，不外露後端錯誤原文
export function Skeleton({ height = 14, width = "100%", className = "" }) {
  return <div className={`ui-skeleton ${className}`} style={{ height, width }} aria-hidden="true" />;
}

export function EmptyState({ children = "目前沒有資料", action }) {
  return (
    <div className="ui-empty">
      <p>{children}</p>
      {action}
    </div>
  );
}

export function ErrorState({ children = "資料暫時無法載入", onRetry }) {
  return (
    <div className="ui-empty ui-error" role="alert">
      <p>{children}</p>
      {onRetry && <button type="button" className="ui-retry" onClick={onRetry}>重試</button>}
    </div>
  );
}
