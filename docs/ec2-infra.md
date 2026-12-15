# 後端主機環境（家用主機）

> 檔名沿用舊的 `ec2-infra.md`，避免其他文件的連結失效。內容已從 AWS EC2 改成目前的家用主機。

後端跑在家裡的 Linux 主機上（內網），只有連 VPN 才能 SSH。
主機 IP、SSH 帳號不寫進 repo（此 repo 公開）；指令中的 `$STOCK_HOST` 請自行代換成 `帳號@內網IP`，或在 `~/.ssh/config` 設同名別名。
crontab 本身沒有版控，這份文件是唯一備份，改排程時記得同步更新。

紀錄時間：2026-12-15。機器規格這類資訊會隨時間變動，使用前先 SSH 上去用下方指令現場確認，不要直接假設這份文件還準確。

## 硬體規格

| 項目 | 內容 |
|---|---|
| 主機 | 家用 Linux 主機（內網，需 VPN） |
| CPU／RAM | 2 核／1.6GB RAM（記錄當下約可用 1GB） |
| 硬碟 | 49GB（記錄當下已用 22%） |
| OS | Ubuntu 26.04.1 LTS |
| Python | 3.14（後端 venv） |

確認指令：
```bash
ssh $STOCK_HOST "free -h; df -h /; nproc"
```

**資料檔大小**：
- `backend/stock_cache.db` 約 270MB，是線上服務用的資料庫。
- `backend/backtest_cache.db` 約 780MB，只給離線回測腳本使用。

**富邦憑證**（1.2，2026-12-15 起）：放在 repo 外的 `~/.config/stock-app/`（目錄 700、檔案 600），`.env` 以 `FUBON_APIKEY_CERT_PATH`（行情登入）、`FUBON_CERT_PATH`（期貨登入）指向；`.env` 本身也是 600。不要再把憑證放進 `backend/`。

**共用主機**：跟 stock-app 無關的 `invoice-bot`（LINE 發票機器人）也跑在同一台，兩個服務共用 RAM。

## 對外網路路徑

```
使用者 → https://stock-api.holin.cc
       → Cloudflare Tunnel（cloudflared）
       → Caddy（127.0.0.1:8080）
       → uvicorn / FastAPI（localhost:8000）
```

- 主要入口走 Cloudflare Tunnel，家裡的防火牆不需要對外開 port 給新網址。
- 舊的 DuckDNS 網址走家用防火牆轉發到 Caddy，過渡期仍保留。
- Caddy 同時代理本機其他服務，改 Caddyfile 時要小心，不要動到 stock-app 以外的路由。

## 常駐服務（systemd）

| Service | 用途 |
|---|---|
| `stock-app.service` | 本專案後端（uvicorn，單一 worker，`Restart=always`） |
| `cloudflared.service` | Cloudflare Tunnel，提供 `stock-api.holin.cc` 對外入口 |
| `caddy.service` | 反向代理 |
| `cron.service` | 排程 |
| `invoice-bot.service` | 不相關的 LINE 發票機器人，共用同一台機器 |

後端只能用單一 worker：快取放在 process 記憶體裡，開多個 worker 會各自一份快取。

部署指令見 `CLAUDE.md` 的「部署指令（後端）」章節。

## 排程（crontab，已版控於 `ops/crontab.txt`）

主機時區是台灣時間。

| 時間 | 腳本 | 用途 |
|---|---|---|
| 週一～五 15:30 | `daily_update.py` | 每日股票資料更新（K 線、法人、基本面、融資券、掃描、Telegram 通知） |
| 週六 09:00 | `weekly_scan.py` | 週漲幅急漲掃描（≥20%、日量 ≥1000 張） |
| 週二～六 05:30 | `night_update.py` | 期貨夜盤資料更新 |
| 週一～五 07:30 | `news_update.py` | 新聞摘要更新 |
| 週一～五 15:45、17:30 | `futures_inst_update.py` | 期交所三大法人台指期淨部位存 `futures_inst_positions`（抓近 7 天，最近交易日沒進 DB 就 failed 告警；`--days 45` 可回填） |
| 每天 06:00 | `holiday_update.py` | 證交所開休市日存 `market_holidays`（大盤頁休市判斷，見下方「開休市日」） |
| 每月 1～12 日 13:00、20:00 | `revenue_update.py` | 月營收更新（公布期） |
| 週一～五 09:00～13:59，每 2 分 | `alert_price_check.py` | 個人化價格提醒檢查 |
| 週一～五 09:00～13:59，每 2 分 | `stock_conditional_check.py` | 股票條件單檢查 |
| 週一～五 08:00～13:59、15:00～23:59；週二～六 00:00～05:59，每 2 分 | `futures_conditional_check.py` | 期貨條件單檢查 |
| 同上（日盤＋夜盤時段），每 2 分 | `futures_ema_alert_check.py` | 微台指（TMF）1 分 K 觸及 EMA126 時發 Telegram 通知 |
| 每天 08:00～23:59，每 4 分 | `warm_cache.py` | 從外部打本機 API 預熱快取，避免使用者碰到冷啟動 |
| ~~週一～五 09:00～13:59，每 2 分~~ | `day_trading_check.py` | Claude 當沖帳戶進出場。**2026-11-03 起暫停**，crontab 該行已註解；回測 109 組規則全虧，見 `scripts/backtest_daytrade.py` |
| 每 6 小時 | `find … -delete` | 清理 `backend/log/` 底下超過 1 天的 Fugle／Fubon SDK log（`program.log.*`、`notify.log.*`、`client.log.*`） |

每支排程經 `ops/run_job.sh` → `ops/job_runner.py` 執行，結果寫進 `job_runs` 表。異動排程改 `ops/crontab.txt` 並 commit，再到主機安裝（會整份覆蓋，先備份）：
```bash
ssh $STOCK_HOST "crontab -l > ~/crontab.backup.\$(date +%Y%m%d) && crontab ~/stock-app/ops/crontab.txt"
```

## 開休市日（B1）

- 來源：證交所 OpenAPI `holidaySchedule`（實測只給下一年度）＋證交所網站年度查詢（補當年度），合併存 `market_holidays`。
- `holiday_update.py` 每天 06:00 抓；兩個來源都失敗才算 failed（發 Telegram），DB 舊資料照用。
- DB 沒有某年度的資料時，`is_trading_day` 回 `null`（前端顯示不確定），不會當成平日都開市。
- 維護：不用手動維護行事曆檔。每年 12 月證交所公告下一年度後會自動抓到；若 1 月初監控頁看到 `holiday_update` 持續失敗或下一年度筆數為 0，要人工確認證交所是否改了網址。

## 外部監控（Cloudflare Worker）

`monitor/` 目錄（2026-11-04 起）：
- Cloudflare Worker `stock-api-monitor` 每 5 分鐘打一次 `https://stock-api.holin.cc/`。
- 連續 2 次失敗發 🔴、恢復時發 🟢 到個人 Telegram，狀態存在 KV `STATE`。
- 跑在 Cloudflare 上，所以家用主機斷網或當機時也通知得到。
- 部署指令：`cd monitor && npx wrangler@4 deploy`。
- Telegram token 和 chat ID 是 Worker secret，不在 repo 裡。

## 排程 log

- 每次執行都記在 `job_runs`（監控頁「排程執行紀錄」）；失敗時發 Telegram（只在狀態轉變時發）。stdout 仍導到 `~/logs/<腳本名>.log`。
- 交易日 18:00 後 K 線未更新，Cloudflare Worker 會依 `/api/system/health` 發「資料斷更」告警。
- 懷疑排程斷更時有兩種查法：
  - 看前端「監控」頁（`/api/system/status`）裡各資料表的最新日期反推。
  - 直接執行：
    ```bash
    ssh $STOCK_HOST "tail -50 ~/logs/daily_update.log"
    ```
