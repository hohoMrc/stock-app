import { Component } from "react";

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(err) {
    return { error: err };
  }

  componentDidCatch(err, info) {
    console.error("[ErrorBoundary]", err, info.componentStack);
  }

  render() {
    // X0：卡片層級（給 fallback）只把那張卡換成錯誤卡，其他卡照常；沒給 fallback 才是整頁錯誤畫面
    if (this.state.error && this.props.fallback) {
      return this.props.fallback(() => this.setState({ error: null }));
    }
    if (this.state.error) {
      return (
        <div style={{
          padding: "20px", color: "var(--accent)",
          background: "#1e1e2e", minHeight: "100vh",
          fontFamily: "monospace", whiteSpace: "pre-wrap",
        }}>
          <h2>⚠️ 發生錯誤</h2>
          <p>{String(this.state.error)}</p>
          <p style={{ color: "#94a3b8", fontSize: "12px" }}>
            {this.state.error?.stack}
          </p>
          <button
            style={{ marginTop: "16px", padding: "8px 16px", cursor: "pointer" }}
            onClick={() => this.setState({ error: null })}
          >
            重試
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
