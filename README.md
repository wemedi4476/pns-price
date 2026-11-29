# PNS 比價（pns.hk 單價比較）

搜尋 pns.hk 產品（`BP_185711` / `185711` / 關鍵字），以每 100g / 100ml 單價比較找出最平，加入比較後每日 09:00／12:00／15:00／18:00 自動快照價格、保留 7 日。部署在 Cloudflare Workers（靜態頁 + API + Cron 一個 Worker 搞掂）。

## 單價口徑

`單價 = 現在的每件價（優惠價或「買 N 件 $X/件」）÷ 總重量／容量 × 100`

- `BP_185711` 250MLX6，$19 → 19 ÷ 1500ml × 100 = **$1.27/100ml**
- `BP_193709` 250MLX9，$27 買 2 件 $22/件 → 22 ÷ 2250ml × 100 = **$0.98/100ml**（最平）
- `BP_420106` 250MLX24，$66 → 66 ÷ 6000ml × 100 = **$1.10/100ml**
- 卡樂B薄餅薯片 90G，$7.9 → 7.9 ÷ 90g × 100 = **$8.78/100g**

重量／容量取自 API 的 `contentSizeUnit`（`250MLX9`、`90G`、`1L`、`6X250ML` 都讀得到）；買多件優惠取自 `elabFirstMultiBuyDatas`，只在優惠期內生效。讀唔到 size 就 fallback 用每件價。

## 功能

- 搜尋：`GET /api/search?q=&sortCode=mostRelevant` → Worker 代打 pns.hk 公開商品 API，回傳整理後的單價；比價頁搜尋自動加 `sortCode=mostRelevant`
- 搜尋結果標題旁有「清除」，一鍵清空「搜尋結果」清單（已加入「我的比較」的組合不受影響）
- 搜尋結果以**最相關**排序（`sortCode=mostRelevant`，預設；同時轉發 `sortCode` 俾 pns.hk 並 `ignoreSort=false`，再做自家穩定相關度排序；其他 `sortCode` 值只轉發、保留 pns.hk 次序）：產品編號完全相符＞編號首碼／包含＞產品名完全相符＞搜尋字串出現＞名稱首碼＞每個關鍵字都有＞部分關鍵字＞字序＞品牌；同分保留 pns.hk 原本次序（穩定排序）。「我的比較」組合內排名仍按單價
- 產品名連去 pns.hk 官網（冇 url 就用代碼搜尋頁）；新 tab 開啟
- 組合：喺「我的比較」可以開多個組合（例如 檸檬茶、牛奶、豆腐花），每個組合獨立排名、各自最平；搜尋結果按「加入比較」揀加入邊個組合（或新組合），組合名可以改
- 快速跳轉：「我的比較」上方有一條 sticky 選單，列出各組合（名 + 件數），撳一下 smooth scroll 跳到該組合位置，目前組合會高亮
- 最平：每 100g / 100ml 單價純算術排序，保證正確（唔用 AI 揀價）
- 比較／收藏：存 localStorage（`pns_groups`，舊 `pns_compare` 會自動搬過去）；每個組合各自排序，最平高亮，每件貨有 7 日走勢（CSS 柱狀圖，無圖表庫）
- 追蹤：加入／移除組合時同步通知 Worker，記錄要每日快照的產品編號
- 每日快照：09:00、12:00、15:00、18:00（HKT）四次，成功一次就寫 `lastsnap` 停（即每日一個點）；把追蹤產品單價寫入 KV，保留最近 7 日
- 手動快照：UI「立即快照」→ `POST /api/snapshot`，強制更新今日紀錄；同一 account 60 秒內只跑一次
- 前端：Tailwind CLI 編譯成 `public/style.css`（冇 CDN）+ Alpine.js + Phosphor Icons，`public/index.html` 單頁

## 檔案

```
worker/index.js      # 路由、追蹤、歷史查詢、Cron 快照
worker/normalize.js  # 單價／優惠期計算、Browser Run 抓取（測試對象）
public/index.html    # 整個網站
public/style.css     # Tailwind CLI 編譯出嚟（commit 咗，deploy 唔使 build）
src/styles.css       # Tailwind 入口（@import + @source）
test/normalize.test.mjs
wrangler.jsonc
```

## 部署（Cloudflare Workers）

```sh
bun install
bunx wrangler login
bunx wrangler kv namespace create PNS_KV
# 把輸出的 id 貼進 wrangler.jsonc → kv_namespaces[0].id
bunx wrangler deploy
```

部署後網址是 `https://pns-price.<你的 account>.workers.dev`。想在自訂域名上用，到 Workers 設定加 Custom Domain 即可。

Cron 已寫在 `wrangler.jsonc` 的 `triggers.crons`，`wrangler deploy` 時一併建立。

## 本機

```sh
bun install
bun run dev    # bunx wrangler dev，KV 本地模擬，前端連 localhost
bun run css    # 改咗 Tailwind class 先要跑，更新 public/style.css
bun run test   # 單價／優惠期／件數的 assert 檢查
```

## 攞價方式：Cloudflare Browser Run（唔使本地 proxy）

pns.hk 個 API 喺 Akamai 後面，實測：

| 出口 | 結果 |
|---|---|
| Cloudflare Worker 直接 `fetch` | 403 |
| Bun 嘅 `fetch` | 403 |
| 真 Chrome（Browser Run） | **200** |

所以 Worker 用 Browser Run 嘅 Quick Action `scrape`：開真 Chrome 導航去 API，由 XML viewer 攞返原始 OCC XML（`productCategorySearchPage`），再用一個細 XML parser 轉返同 JSON 一樣嘅結構計單價。設定只有一個 binding，已寫入 `wrangler.jsonc`：

```jsonc
"browser": { "binding": "BROWSER" }
```


免費 plan 限制：Browser Run 每日 10 分鐘瀏覽器時間、Quick Actions 每 10 秒 1 個請求（Worker 收到 429 會等 `Retry-After` 重試，最多 3 次）。每次搜尋／每次收藏刷新都係 1 個 Quick Action 請求（約 1–2 秒）；免費 plan 每 10 秒 1 個，短時間連續搜尋要等重試，Workers Paid（US$5/月）就變 30 req/s。


Cron 已設 09:00、12:00、15:00、18:00（HKT，UTC 01:00／04:00／07:00／10:00）四次，成功一次就寫 `lastsnap` 停。四次共用一個 trigger `0 1,4,7,10 * * *`，因為免費 plan 全 account 只限 5 個 cron trigger。

## 注意

- 價格與優惠資料來自 pns.hk，僅供個人比價參考，請自行確認使用條款；API 非官方公開文件，隨時可能改。
- 收藏清單存在瀏覽器 localStorage；同一部機才看得到，但「要追蹤邊幾款」是通知 Worker 的，跨機共用同一份 7 日歷史。
- 第一次收藏後要等下一個快照時段（09:00／12:00／15:00／18:00）才有歷史點，之前圖表顯示「未有記錄」。
- 歷史由舊「每包價」改成「每 100g/100ml 價」，所以 KV key 由 `hist:` 轉咗 `hist2:`，舊點數唔會再顯示（重新儲 7 日）。
- Cloudflare KV 免費額度：10 萬 reads、1000 writes／日；每天寫入次數 = 追蹤產品數 + 1，正常用不會爆。
- pns.hk 只認真瀏覽器流量，所以 Worker 經 Browser Run 攞價；直接 `fetch` 會 403。
