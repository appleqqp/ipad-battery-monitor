# 內新國小版：網站放在 Cloudflare（要登入才看得到）

GitHub Pages 免費版一定公開，所以內新版改成：

- **GitHub Actions**：照樣每 30 分鐘從 Jamf 抓電量。
- **Cloudflare Pages**：放網頁和 `data.json`。
- **Cloudflare Access**：擋在網站前面，只有允許的 Email 登入後才看得到。

GitHub 上**不留任何校內資料**：上一輪的電量紀錄只放在上鎖的網站裡，流程用 Access 的「服務權杖」讀回來。

**安全閘門**：每次執行前，流程會先用沒登入的方式連網站（包含 `xxxx.專案名稱.pages.dev` 這種部署網址）。只要沒被 Access 擋下來，就停止，不抓資料、也不發布。

## 一、建立 Cloudflare Pages 專案（先放空白頁）

1. 登入 https://dash.cloudflare.com 。
2. 左邊 **Workers & Pages** → **Create** → **Pages** → **Upload assets**（直接上傳）。
3. 專案名稱建議 `neixin-ipad-monitor`。名稱會變成網址 `https://neixin-ipad-monitor.pages.dev`，全世界不能重複，被用走就換一個。
4. 按 **Create project** 就好，**不用上傳任何檔案**。第一次部署交給 GitHub 流程；勾「建立空白紀錄」跑第一次時，網站還沒部署（522）也能正常開始。

## 二、開啟 Zero Trust，設定 Access

1. 左邊 **Zero Trust**。第一次會要你取一個團隊名稱，選 **Free** 方案（50 人以內免費）。
2. **Access → Applications → Add an application → Self-hosted**：
   - Application name：`iPad 電量監控站`
   - 網域加兩筆：
     - `neixin-ipad-monitor.pages.dev`
     - `*.neixin-ipad-monitor.pages.dev`（每次部署的預覽網址也要擋）
   - 登入方式：用預設的 **One-time PIN**。輸入 Email 後會收到驗證碼，不用另外串 Google。
3. 政策 1：`允許學校帳號`，Action 選 **Allow**，Include → **Emails ending in** 填學校信箱網域，或用 **Emails** 列出可以看的老師。
4. **Access → Service Auth → Service Tokens → Create**：名稱 `github-actions`，期限選 Non-expiring。
   - 記下 **Client ID** 和 **Client Secret**，Secret 只顯示一次。
5. 回到這個 Application，新增政策 2：`GitHub 流程`，Action 選 **Service Auth**，Include → **Service Token** → 選 `github-actions`。

## 三、建立 Cloudflare API 權杖（讓 GitHub 能發布）

1. 右上角頭像 → **My Profile → API Tokens → Create Token → Create Custom Token**。
2. 權限只給 **Account → Cloudflare Pages → Edit**，Account Resources 選你的帳號。
3. 記下權杖。另外在 **Workers & Pages** 頁面右側可以看到 **Account ID**。

## 四、填到 GitHub

專案 **Settings → Secrets and variables → Actions**：

| 分頁 | 名稱 | 填什麼 |
|---|---|---|
| Secrets | `CLOUDFLARE_API_TOKEN` | 第三步的 API 權杖 |
| Secrets | `CLOUDFLARE_ACCOUNT_ID` | Account ID |
| Secrets | `CF_ACCESS_CLIENT_ID` | 服務權杖的 Client ID |
| Secrets | `CF_ACCESS_CLIENT_SECRET` | 服務權杖的 Client Secret |
| Variables | `CF_PAGES_PROJECT` | Pages 專案名稱，例如 `neixin-ipad-monitor` |

原本的 `JAMF_*` Secrets 照舊使用。

## 五、啟動

1. **Actions** → 「iPad 電量監控（每 30 分鐘）」→ **Enable workflow**。
2. **Run workflow**，勾「首次架站…建立空白紀錄」。
3. 用無痕視窗開網站，應該先看到 Cloudflare 的登入頁；用允許的 Email 收驗證碼登入後，才看得到電量。

## 之後

- **鬧鐘（Apps Script）** 照 README 設定，不受影響。
- 平板改名時注意：名稱要只有英數字、`-`、`_`，不然網頁上會顯示「未公開名稱#編號」（`config.json` 的 `privacy` 可以調整）。
