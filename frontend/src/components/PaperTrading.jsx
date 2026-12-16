import { useState, useRef } from "react";
import LoginIntro from "./LoginIntro";
import PaperPageActions from "./PaperPageActions";
import FuturesPaperTrading from "./FuturesPaperTrading";
import DaytradePaperTrading from "./DaytradePaperTrading";
import StockWorkspace from "./paper/StockWorkspace";
import { Pill, PillGroup } from "./ui";

// 模擬下單頁外殼：標題、帳戶類型切換、重新整理／入金。
// 股票與期貨用同一套「持倉＋一般／智慧下單＋委託」單頁版面（components/paper/），當沖帳戶維持原樣。
const ACCOUNTS = {
  stock:    { label: "股票", deposit: "入金 10 萬" },
  futures:  { label: "期貨", deposit: "入金 100 萬" },
  daytrade: { label: "當沖", deposit: "入金 10 萬" },
};

export default function PaperTrading({ username, onRequireLogin, prefillTicker = null, onSelectStock }) {
  const [assetTab, setAssetTab] = useState("stock");
  const refs = { stock: useRef(null), futures: useRef(null), daytrade: useRef(null) };
  const [loading, setLoadingMap] = useState({});
  const [depositing, setDepositingMap] = useState({});
  const setter = (setMap, key) => (v) => setMap((m) => ({ ...m, [key]: v }));

  if (!username) {
    return (
      <LoginIntro
        title="模擬下單"
        lead="用虛擬資金練習台股與微台指買賣，不花真錢就能驗證自己的進出場判斷。"
        points={[
          { label: "同一頁完成", text: "持倉、一般下單、智慧下單、委託與成交紀錄放在同一頁，點持倉就能帶入平倉" },
          { label: "起始資金", text: "股票 10 萬、期貨 100 萬虛擬資金，可再自行入金" },
          { label: "成交方式", text: "以即時市價成交；股票以張為單位（1 張 = 1000 股），期貨以口為單位" },
          { label: "交易成本", text: "比照實際：手續費 0.1425%（最低 20 元）、賣出證交稅 0.3%；期貨手續費與期交稅為約略值" },
          { label: "智慧單", text: "設定觸價停損／停利，送出前用一句白話確認條件，盤中到價自動成交" },
        ]}
        onRequireLogin={onRequireLogin}
      />
    );
  }

  const common = {
    username, onRequireLogin,
    setLoading: setter(setLoadingMap, assetTab), setDepositing: setter(setDepositingMap, assetTab),
  };

  return (
    <div className="page ds-page paper-page">
      <div className="paper-page-header">
        <h2>模擬下單 <Pill tone="accent" className="paper-sim-pill">模擬交易，非真實下單</Pill></h2>
        <PaperPageActions
          onRefresh={() => refs[assetTab].current?.refresh()}
          onDeposit={() => refs[assetTab].current?.deposit()}
          loading={!!loading[assetTab]}
          depositing={!!depositing[assetTab]}
          depositLabel={ACCOUNTS[assetTab].deposit}
        />
      </div>

      <PillGroup label="帳戶類型" className="paper-asset-pills" value={assetTab} onChange={setAssetTab}
        options={Object.entries(ACCOUNTS).map(([value, a]) => ({ value, label: a.label }))} />

      {assetTab === "stock" && (
        <StockWorkspace ref={refs.stock} {...common} prefillTicker={prefillTicker} onSelectStock={onSelectStock} />
      )}
      {assetTab === "futures" && <FuturesPaperTrading ref={refs.futures} {...common} />}
      {assetTab === "daytrade" && (
        <DaytradePaperTrading ref={refs.daytrade} {...common} loading={!!loading.daytrade} onSelectStock={onSelectStock} />
      )}
    </div>
  );
}
