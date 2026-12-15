// U1 Footer：全站共用的資料來源彙總＋非投資建議聲明
export default function Footer({ compact = false }) {
  return (
    <footer className={`site-footer${compact ? " site-footer-terminal" : ""}`}>
      <p className="site-footer-disclaimer">本站資訊僅供參考，非投資建議；投資前請自行判斷並承擔風險。</p>
      <p className="site-footer-sources">
        資料來源：富邦 Fugle（即時報價）、臺灣證券交易所、證券櫃檯買賣中心、臺灣期貨交易所、公開資訊觀測站（月營收）、鉅亨網／中央社（新聞）；大盤與新聞的 AI 摘要由 Groq 語言模型產生，可能有誤。
      </p>
    </footer>
  );
}
