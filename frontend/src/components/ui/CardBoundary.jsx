import ErrorBoundary from "../ErrorBoundary";
import Card from "./Card";

// X0：卡片層級錯誤邊界。某張卡資料異常（盤前／休市／資料源中斷時欄位為 null）拋錯，只影響這張卡
export default function CardBoundary({ title, children }) {
  return (
    <ErrorBoundary fallback={(reset) => (
      <Card title={title} state="error" onRetry={reset} errorText="這張卡暫時無法顯示，其他資料不受影響" />
    )}>
      {children}
    </ErrorBoundary>
  );
}
