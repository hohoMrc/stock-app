# 台股分析工具（stock.holin.cc）系統架構總覽

> 用途：給架構審查／優化建議使用。
> 整理日期：2026-12-15。
> 已刻意排除機密：主機 IP、SSH 帳號、API Key／Token、Telegram chat ID、憑證檔名、內部帳號名稱一律不列。
> 文中的數字（資料筆數、耗時）是整理當天在正式環境實測的值。

---

## 1. 一句話說明

這是一個台股／台指期分析網站，提供以下功能：

- 大盤狀態、即時看盤
- 個股查詢、選股掃描、策略成績單
- 月營收、新聞與 AI 摘要
- 模擬下單、價格提醒
- 一套全自動的「Claude 模擬交易帳戶」

架構分成三塊：

- **前端**：React，部署在 Vercel。
- **後端**：FastAPI，跑在家用主機上。
- **儲存**：SQLite 當作本地資料倉儲兼快取。
- **排程**：crontab，每天盤後把外部資料落地進資料庫。

---

## 2. 整體架構圖

```
使用者瀏覽器
   │  HTTPS
   ▼
┌───────────────────────────┐        ┌────────────────────────────────────┐
│ 前端 React + Vite（Vercel） │──API──▶│ Cloudflare Tunnel → Caddy 反向代理   │
│ stock.holin.cc            │◀──WS───│   → uvicorn / FastAPI（單一 process）│
└───────────────────────────┘        └──────────────┬─────────────────────┘
                                                    │
                     ┌──────────────────────────────┼──────────────────────────────┐
                     ▼                              ▼                              ▼
          ┌────────────────────┐        ┌────────────────────────┐      ┌────────────────────┐
          │ 程序內記憶體快取     │        │ SQLite：stock_cache.db  │      │ 外部資料來源（見 §4） │
          │（dict + TTL）       │        │（約 270MB，30 張表）     │      │ 富邦/Fugle、證交所、 │
          └────────────────────┘        └───────────▲────────────┘      │ 櫃買、期交所、鉅亨… │
                                                    │                    └────────────────────┘
                                         ┌──────────┴──────────┐
                                         │ crontab 排程腳本      │──▶ Telegram 通知
                                         │（盤後更新、盤中檢查） │
                                         └─────────────────────┘

外部監控：Cloudflare Worker 每 5 分鐘打 API 健康檢查，連續失敗就推 Telegram。
```

---

## 3. 技術元件

| 層 | 技術 | 備註 |
|---|---|---|
| 前端 | React 19 + Vite 8（rolldown）<br>recharts（一般圖表）<br>自製 CandlestickChart（K 線） | 部署在 Vercel，push 到 GitHub 後自動部署。<br>沒有前端測試，只有 oxlint。 |
| 對外入口 | Cloudflare Tunnel → Caddy → uvicorn | 家用主機不直接開 port。<br>舊網址（DuckDNS + 防火牆轉發）過渡期仍保留。 |
| 後端 | Python 3.14、FastAPI、uvicorn | 單一 worker（沒有 `--workers`）。<br>systemd 管理，`Restart=always`。 |
| 主機 | 家用 Linux 主機：2 核、1.6GB RAM、49GB 硬碟 | 需要 VPN 才能 SSH。<br>部署方式是手動 `git pull` 後重啟服務。 |
| 資料庫 | SQLite：`stock_cache.db`（約 270MB） | 另有 `backtest_cache.db`（約 780MB），只給離線回測腳本用。 |
| 驗證 | 自製帳號：PBKDF2-SHA256（26 萬次）＋ JWT | token 存在前端 localStorage。 |
| AI | Groq：openai/gpt-oss-120b | 只用在大盤與新聞的 AI 摘要。個股 AI 分析已於 2026-12-15 下線（原本用的 llama-3.3-70b-versatile 在 Groq 已無法使用）。 |
| 通知 | Telegram Bot | 排程結果、價格提醒、期貨 EMA 觸價。 |
| 監控 | Cloudflare Worker + KV | 主機斷網時也能發出通知。 |

### 程式碼規模（集中度偏高）

| 檔案 | 行數 | 內容 |
|---|---|---|
| `backend/app/services/stock_data.py` | 3,691 | 即時報價、K 線、掃描、排行、法人、除權息、WebSocket 全部在這支 |
| `backend/app/db.py` | 1,832 | 所有資料表的 schema 與 CRUD |
| `backend/app/services/futures_data.py` | 662 | 台指期報價、K 線、法人部位 |
| `backend/app/services/claude_trader.py` | 627 | 自動交易策略 |
| `frontend/src/components/StockDetail.jsx`、`TradingTerminal.jsx`、`FuturesPage.jsx` | 各約 800～1,100 | 單一元件承擔整頁邏輯 |

---

## 4. 資料來源：從哪裡來、怎麼來

### 4.1 外部來源一覽

| 來源 | 取得方式 | 提供的資料 | 時效 |
|---|---|---|---|
| **富邦 Neo SDK → Fugle Market Data**（主力） | 用富邦 API Key 登入後換到 Fugle 行情 token，建立 RestClient 和 WebSocketClient | • 個股即時報價、五檔、逐筆<br>• 分時、分 K<br>• 歷史日 K<br>• 成交值排行（`snapshot/actives`）<br>• 全市場報價快照<br>• 加權指數（IX0001）<br>• 股利 | 即時（WebSocket／REST） |
| **富邦期貨行情** | 富邦 SDK 期貨模式 | 台指期、微台指報價與 K 線 | 即時 |
| **期交所 MIS**（mis.taifex） | POST `getQuoteList`、`getChartData1M` | 台指期、微台指報價與 1 分 K | 即時，用來補富邦延遲 |
| **期交所 OpenAPI** | `FutContractsDate` | 三大法人期貨未平倉 | 盤後約 15:00 |
| **證交所**（openapi.twse、www.twse） | REST、CSV | • 上市三大法人<br>• 本益比、淨值比、殖利率<br>• 融資融券<br>• 月營收彙總<br>• 日成交月報（K 線備援）<br>• 法人金額 | 盤後 |
| **櫃買中心**（tpex openapi） | REST | 上櫃的同類資料（法人、基本面、融資券、月營收） | 盤後 |
| **證交所 MIS**（mis.twse） | REST | 即時報價備援 | 即時 |
| **公開資訊觀測站**（mopsov） | 網頁 | 股票清單、產業別補充 | 不定期 |
| **yfinance**（Yahoo） | Python 套件 | • 分鐘 K（1m～60m）<br>• K 線最後備援<br>• 加權指數歷史（^TWII） | 延遲，盤中常不準 |
| **鉅亨網** | api.cnyes.com | 台股新聞 | 約 10 分鐘 |
| **中央社 RSS** | feedburner | 財經新聞 | 約 10 分鐘 |
| **Groq LLM** | Groq SDK | 大盤新聞焦點摘要、新聞頁今日重點（個股 AI 分析已下線） | 呼叫時產生 |

### 4.2 為什麼有這麼多備援

- **個股 K 線**依序嘗試：SQLite → Fugle historical → 證交所／櫃買月報 → yfinance。
  - Fugle 一次最多只能抓一年日 K。
  - Fugle 偶爾有 T+0 延遲。
  - yfinance 盤中常不準，所以排在最後。
- **台指期**：富邦行情在漲跌停或劇烈波動時會延遲。這時如果期交所 MIS 的成交量比較大，就改用期交所的價格、高低與成交量，並把期交所 1 分 K 補進 K 線。
  - 期交所 1 分 K 用「結束時間」標記，偶爾會出現 10:60 這種時間。程式有特別處理。
- **期貨漲跌基準**：用期交所 `CRefPrice`（前一日結算價），不是前一日收盤價。

---

## 5. 資料庫：哪些資料存在 DB、為什麼

### 5.1 資料表清單（`stock_cache.db`）

| 資料表 | 筆數 | 資料期間 | 誰寫入 | 誰讀取 |
|---|---|---|---|---|
| `candles`（日 K + ema60） | 約 110 萬 | 2016-01 ～ 今 | `daily_update`、補缺口、往前回補 | 個股 K 線、所有全市場掃描、回測、週漲幅 |
| `stock_meta`（代號、名稱、產業、市場） | 2,076 | — | 啟動時載入、不定期更新 | 搜尋、產業頁、名稱解析 |
| `institutional_trades`（個股三大法人，張） | 約 22.8 萬 | 2026-07 ～ 今 | `daily_update` | 個股法人、法人連買掃描 |
| `market_institutional`（大盤法人金額，億） | 113 | 2026-07 ～ 今 | `daily_update` | 大盤「法人買賣超歷史」 |
| `fundamentals`（本益比、淨值比、殖利率） | 約 20.7 萬 | 2026-07 ～ 今 | `daily_update` | 個股基本面、選股條件 |
| `margin_trading`（融資融券） | 約 20.9 萬 | 2026-07 ～ 今 | `daily_update` | 個股頁 |
| `monthly_revenue`（月營收） | 約 22.5 萬 | 2016-01 ～ 今 | `revenue_update`（每月 1～12 日）、`revenue_backfill` | 月營收佈告欄、個股營收 |
| `futures_candles` | 約 31 萬 | — | `night_update`、盤中寫入 | 台指期 K 線 |
| `scan_signals`（每次訊號＋5/10/20 日報酬） | 10,615 | — | 每日掃描後寫入、事後回填報酬 | 策略成績單（判定有效／無效） |
| `scan_signals_holiday_backup` | 537 | — | 一次性備份 | 沒有程式在讀（殘留表） |
| `ema60_watchlist`、`ema60_watch_events`、`ema60_breakout_invalidated` | 6／1,665／132 | — | EMA60 追蹤排程 | EMA60 觀察名單、突破訊號 |
| `news_summaries` | 102 | 2026-07 ～ 今 | `news_update`（07:30） | 新聞頁「今日新聞重點」 |
| `users`、`watchlists`、`watchlist_groups` | 少量 | — | 使用者操作 | 登入、自選清單 |
| `paper_*`（現股、當沖、期貨：帳戶、部位、委託、條件單） | 少量 | — | 使用者下單、條件單排程、Claude 自動交易 | 模擬下單、Claude 交易頁 |
| `price_alerts` | 4 | — | 使用者設定 | `alert_price_check` 排程 |
| `claude_strategy_config` | 1 | — | 策略定期檢討 | Claude 自動交易 |

### 5.2 為什麼這些資料要存 DB（而不是每次即時抓）

1. **全市場掃描需要大量歷史 K 線。** 選股掃描、策略成績單、週漲幅都要掃約 2,000 檔 × 數百天。
   - 如果即時打 Fugle，會碰到額度和速率限制，一次掃描要十幾分鐘。
   - 從 SQLite 讀只要數秒到數十秒。
2. **外部 API 的歷史深度不夠。** Fugle 一次只給一年日 K。月 K 要 5 年、回測要 10 年，只能自己累積回補。
3. **盤後資料一天只變一次。** 法人、本益比、融資券、月營收都是盤後才公布，存起來當天就不用重抓，也能做「近 N 日」的歷史查詢。
4. **外部來源不穩定。** 證交所／櫃買的 API 偶爾會失敗、改格式或擋 IP。資料落地後，網站不會跟著掛掉。
5. **需要「歷史快照」才能算的東西。** 例如訊號發生後 5/10/20 日的報酬（策略成績單）、近 12 個月營收新高、月營收年增，都需要過去的資料，只能自己存。
6. **使用者資料。** 帳號、自選、模擬交易、提醒本來就是本站自己的資料。

### 5.3 哪些資料「不」進 DB（即時抓＋記憶體快取）

| 資料 | 來源 | 快取 TTL |
|---|---|---|
| 個股即時報價、五檔、逐筆、分時 | Fugle REST／WebSocket | 無快取，或極短 |
| 成交值、週轉率、漲跌幅排行 | Fugle snapshot | 5 分鐘 |
| 全市場報價（漲跌家數） | Fugle snapshot | 60 秒（前端盤中每分鐘輪詢） |
| 加權指數 | Fugle IX0001 | 30 秒 |
| 個股基本資訊 | Fugle + DB 合併 | 5 分鐘 |
| K 線查詢結果 | DB／外部 | 10 分鐘 |
| 月營收佈告欄 | DB 查詢結果 | 5 分鐘 |
| 新聞 | 鉅亨網、中央社 | 10 分鐘 |
| 全市場技術掃描結果 | DB 計算 | 1 小時 |

**重要特性：快取是「uvicorn process 內的 Python dict」。**

- 重啟服務後全部清空。冷啟動時，大盤頁第一次載入實測要約 35 秒。
- 為了不讓使用者遇到冷啟動，`warm_cache.py` 每 4 分鐘「從外部打本機 API」來預熱。如果直接 import 函式在腳本裡算，算出來的快取存在腳本自己的記憶體，網站那個 process 根本拿不到。
- 這也代表目前**不能開多個 worker**，否則每個 worker 各有一份快取。

---

## 6. 即時資料流（WebSocket）

| 端點 | 用途 | 上游 |
|---|---|---|
| `/ws/stock` | 單一個股逐筆、五檔（看盤頁） | Fugle WebSocket |
| `/ws/stocks` | 多檔報價（看盤頁清單） | Fugle WebSocket |
| `/ws/index` | 加權指數（大盤頁） | Fugle WebSocket（IX0001） |
| `/ws/futures` | 台指期即時（台指期頁） | 富邦期貨 WebSocket |

- 後端對每個上游只維持一條連線，再分發給多個前端 listener。斷線由 `fubon_ws_reconnect.py` 負責重連。
- 前端會丟掉超過 15 秒的舊成交（期貨），避免重連後把舊資料當成新的。

---

## 7. 排程（crontab，台灣時間）

> crontab **沒有版控**，唯一的備份是 `docs/ec2-infra.md`（2026-12-15 已更新為家用主機）。

| 時間 | 腳本 | 做什麼 |
|---|---|---|
| 週一～五 15:30 | `daily_update.py` | 1. 更新全市場日 K<br>2. 抓法人、基本面、融資券<br>3. 跑各種掃描<br>4. 寫入 `scan_signals`<br>5. 發 Telegram |
| 週六 09:00 | `weekly_scan.py` | 週漲幅急漲掃描（≥20%、日量 ≥1000 張） |
| 週二～六 05:30 | `night_update.py` | 期貨夜盤資料 |
| 週一～五 07:30 | `news_update.py` | 新聞抓取與 AI 摘要 |
| 每月 1～12 日 13:00、20:00 | `revenue_update.py` | 月營收更新（公布期） |
| 週一～五 09～13 時，每 2 分 | `alert_price_check.py` | 價格提醒 |
| 週一～五 09～13 時，每 2 分 | `stock_conditional_check.py` | 現股條件單 |
| 日盤＋夜盤時段，每 2 分 | `futures_conditional_check.py` | 期貨條件單 |
| 日盤＋夜盤時段，每 2 分 | `futures_ema_alert_check.py` | 微台指觸及 EMA126 通知 |
| 每天 08～23 時，每 4 分 | `warm_cache.py` | 預熱 API 快取 |
| 每 6 小時 | `find … -delete` | 清理 SDK log |
| （已停用） | `day_trading_check.py` | Claude 當沖：回測 109 組規則全部虧損，2026-11-03 起暫停 |

- 排程腳本不寫執行紀錄到 DB，只印 stdout 並發 Telegram。
- 要確認有沒有斷更，只能看前端「監控」頁（各資料表最新日期）反推。

---

## 8. 前端頁面與資料來源對照

| 頁面 | 主要 API | 資料來源 |
|---|---|---|
| 大盤狀態 | `/api/market/overview`、`/breadth`、`/ws/index` | Fugle 即時 + DB 掃描結果 + 證交所／櫃買法人 |
| 看盤 | 個股 REST + `/ws/stock(s)` | Fugle 即時 |
| 台指期 | `/api/futures/*` + `/ws/futures` | 富邦期貨 + 期交所 MIS + DB |
| 成交值排行 | `/api/stocks/ranking/*` | Fugle snapshot |
| 個股查詢／個股頁 | `/api/stocks/{t}`、`/history` | Fugle + DB（K 線、法人、基本面、營收） |
| 選股篩選 | `/api/stocks/scan/*` | DB（`candles`、`fundamentals`、`institutional_trades`） |
| 策略成績單 | `/api/signals/overview` | DB（`scan_signals`） |
| 月營收佈告欄 | `/api/revenue/*` | DB（`monthly_revenue`） |
| 新聞 | `/api/news/*` | 鉅亨網、中央社 + DB（`news_summaries`） |
| 除權息 | `/api/stocks/dividends` | Fugle 股利 |
| 模擬下單／當沖／期貨模擬 | `/api/paper*` | DB + 即時報價成交 |
| 提醒 | `/api/alerts` | DB + 排程 |
| Claude 自動交易 | `/api/claude-trader/*` | DB + yfinance（加權指數對照） |
| 監控 | `/api/system/status` | DB 各表最新日期 |

---

## 9. 本次修復（P0～P3）期間遇到的問題

本次依修復規格完成 H1～H7、M1～M10、L1～L9，以下是過程中碰到的問題。

### 9.1 資料面

1. **微台指漲停時報價卡住。** 富邦行情延遲，改成「期交所 MIS 成交量比較大時採用期交所資料」，K 線也用期交所 1 分 K 補。
2. **台指期漲跌顯示 5934 點（正確是 3202 點）。** 漲跌基準用錯，改用期交所前一日結算價 `CRefPrice`。
3. **分 K 當機：`minute must be in 0..59, not 60`。** 期交所 1 分 K 偶爾回傳 `106000`（10:60），改用 timedelta 加分鐘的方式解析。
4. **上櫃法人數字跟其他網站不一樣。** 查證後確認本站跟櫃買中心官方一致，是其他網站算法不同，沒有改。
5. **期交所三大法人期貨部位盤中抓取失敗**（`Expecting value`）。可能只是盤後才有資料，但 log 沒有分辨「還沒公布」和「真的失敗」。
6. **AI 新聞摘要時間語意錯誤。** 盤中寫「收於」、把舊新聞說成「今日」。現在依盤前／盤中／盤後規則限制用語，盤中出現「收盤」字樣就重試一次，非今日的新聞會標日期。
7. **新聞「台股觀察」重複。** 後端是「一檔股票一列」，同一篇文章提到 9 檔就重複 9 次。目前在前端依連結去重，後端資料結構沒改。
8. **大盤「盤前快訊」和「今日焦點」其實是同一批新聞。** 已合併成一區。

### 9.2 效能面（只記錄，尚未處理）

1. **冷啟動慢。** 後端重啟後大盤頁第一次載入約 35 秒，目前完全靠 `warm_cache.py` 每 4 分鐘預熱。
2. **策略成績單 API 超過 10 秒。** 沒有結果快取，每次都重新計算。
3. **週漲幅掃描約 40 秒，而且會卡住整個服務。** 單一 process 加同步運算，掃描期間其他請求都在等。
4. **月營收一次渲染約 2,000 列會卡頓。** 已改成每次顯示 100 檔，按鈕再載入，沒有做虛擬捲動。
5. **SQLite 讀寫鎖。** 程式註解裡記錄過「DB 被預熱整批讀鎖住」，讓月 K 往前回補失敗。排程寫入和線上讀取在同一個檔案上競爭。

### 9.3 程式與維運面

1. **後端錯誤訊息外露。** 很多 router 用 `HTTPException(500, detail=str(e))`，會把內部例外原文回給前端。當初只修了個股 AI 分析那一支（H2），該功能已於 2026-12-15 下線。
2. **沒有全站共用的漲紅跌綠樣式。** `.up`／`.down` 由各區塊各自定義，大盤頁卡片原本有 class 卻沒顏色（L4 已補大盤頁）。其他頁面可能還有同樣的問題。
3. **前端狀態集中在 `App.jsx`。** 頁面切換、網址同步、自選、選股狀態都在一個元件裡。這次加深連結（L2）時要同時改 parse、build、popstate 三處。
4. **沒有前端測試。** 驗收全靠瀏覽器手動測和 lint、build。
5. **部署是手動的。** 前端自動部署；後端要 VPN + SSH + `git pull` + 重啟，沒有 CI 測試，也沒有回滾機制。
6. **文件檔名沿用舊名。** 主機文件 `docs/ec2-infra.md` 的內容已更新為家用主機（2026-12-15），但檔名還叫 ec2。
7. **crontab 沒有版控**，排程異動只能靠手動同步文件。
8. **殘留資料表** `scan_signals_holiday_backup` 沒有程式在用。
9. **yfinance 仍在多處使用**（分鐘 K、K 線備援、加權指數歷史），盤中常延遲或不準。
10. **專案根目錄放有交易憑證檔**（有 `.gitignore`，沒進版控），但跟原始碼放在同一個目錄。
11. **新聞 tooltip、圖表 tooltip 這類細節**散在各元件 inline style，沒有共用設定。

### 9.4 驗證過程的限制

1. 自動化瀏覽器無法縮小視窗，窄版面（935px、390px）是用同網域 iframe 模擬驗證。
2. 本機 `vite preview` 打正式 API 會被 CORS 擋（後端只允許正式網域），所以本機只能驗證不需要 API 的畫面。
3. 未登入畫面不能用登出帳號的方式測（會影響使用者），是用本機預覽驗證。
4. 盤後才會出現的狀態（例如法人公布後「尚未公布」換成「資料日期」）在盤中無法驗證。
5. 本機 Python 3.9 不支援 `X | None` 型別語法，後端只能在伺服器（3.14）上測試。

---

## 10. 建議審查方向（給優化參考）

以下只是根據上面的問題整理的方向，還沒評估成本。

1. **快取外移。** 換成 Redis 或 SQLite 快取表，讓重啟不會冷啟動，也能開多個 worker。
2. **長時間運算改背景工作。** 掃描、策略成績單改成排程預先算好寫進 DB，API 只讀結果，不讓同步運算卡住服務。
3. **拆分大型模組。** `stock_data.py` 可依領域拆成報價、K 線、掃描、排行、法人；`db.py` 依資料表拆分。
4. **統一錯誤處理。** 用全域 exception handler 統一回傳友善訊息，詳細內容只寫 log。
5. **資料來源抽象化。** 每類資料定義「主來源 → 備援」的統一介面，取代各函式各自 try/except 串接。
6. **排程可觀測性。** 排程結果寫入 DB（執行時間、成功／失敗、筆數），監控頁直接顯示；crontab 納入版控。
7. **評估 SQLite 的極限。** 觀察寫入競爭與檔案成長（K 線約 110 萬筆，回測庫約 780MB），決定是否要開 WAL 模式或換資料庫。
8. **部署自動化。** 後端加上 CI 測試與一鍵部署、回滾。
9. **前端拆分。** 用 router 取代手刻網址同步，抽出共用的漲跌色、資料標示、tooltip 樣式。
