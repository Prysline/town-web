# town-web 本機玩家主線與交易驗收

## 啟動玩家主線

從 repo 根目錄執行 `npm start`，開啟終端列出的本機網址。預設為 `http://127.0.0.1:3000`，資料保存在 `town.sqlite`。可用 `TOWN_PORT` 和 `TOWN_DB_PATH` 指定埠號與隔離資料庫。既有 schema v1 至 v10 寫入式開啟時會在同一筆交易前移至 v11，保留 T1.1 交易及既有玩家、工作階段和出勤收據。舊版 CLI 命令仍可執行。

完成註冊後進入雨榆町，等待 16 秒行動間隔，再到職業介紹所就任第一個職業 `日領打工`。工作成功會立刻存檔，回城另外更新街道能量、存取時間和資產快照。首次出勤領 1,000，後續出勤保留 600 秒間隔與已存能量檢查。玩家狀態在重新整理與服務重啟後仍可讀回。同一工作請求 ID 可讀回原結果。

服務使用本機 HTTP 和 HttpOnly 工作階段 cookie。密碼使用 scrypt 雜湊，資料檔由本機操作者管理。用獨立暫存資料庫及埠號運行驗收。內建時鐘和亂數只能由測試程序匯入服務工廠時注入，HTTP 沒有對應端點。

`node --test test/player.test.ts` 執行真實 loopback HTTP、受控建角與工作測試以及 schema 遷移驗證。測試環境需允許連入本機暫存埠。

## 預設資料與原版資料

程式庫附的是自創的預設資料 `content/default`：百貨商品 40 款、食堂餐點 12 道、職業 15 種、健身房 5 項、學校 6 門。新城鎮直接使用這份資料。每天日本時間 0 點後，第一次開啟百貨時抽出 20 款，當天所有玩家看到同一批。

本專案不附原作 TOWN ver.1.40 的商品、職業等資料。如果你有原版的 `town` 資料夾，可以自行匯入：

```powershell
npm run import-original -- <原版 town 資料夾>
```

匯入會讀取 `dat_dir` 的 `syouhin.dat`、`job.dat`、`gym.dat`、`school.dat` 和 `love.dat`，在 `content/town-1.40` 產生 JSON。名稱和數值保留原文，不讀取圖片。這個資料夾不會進 Git，內容屬於原作者，請勿另外散布。

匯入後重新啟動伺服器就會使用原版資料。百貨每天抽 80 款，售價是資料價格的 3 倍，庫存是資料庫存除以 5，至少 1 件。贈禮、交通工具、信用卡和約會的資料也會匯入，等對應系統完成後才會使用。

- 已在使用預設資料的城鎮會改用原版資料，百貨貨架到下次換貨才變，食堂菜單立即重抽。玩家已持有的物品不變。預設資料與原版只有 1 號職業相通，其他職業的玩家要重新就職。
- 使用原版資料的城鎮如果找不到 `content/town-1.40`，伺服器會停止啟動並說明原因，不會自動換掉內容。
- 環境變數 `TOWN_PACK` 可指定資料包資料夾，例如 `content/default`。設定後以它為準。
- 用 `shop-cli` 啟用其他版本（例如 `t31-v3`）的城鎮保留自己的貨架。

`node --test test/content-pack.test.ts` 驗證預設資料與每日換貨。`node --test test/import.test.ts` 用合成資料驗證匯入。所有測試都不需要原版資料。

## 榆橋百貨驗收

使用專用的空白 SQLite，先用下方命令切換到自創的測試商品 `t31-v1` 並換貨。領薪並回城後，以同一個玩家進百貨結帳，再查閱持有物。`t31-v1` 販售護腕（100 元、3 回）、鞋刷（250 元、5 回、庫存 1）、護手霜（300 元、2 日）及其他自創用品。售價以貨架顯示為準。

```powershell
$env:TOWN_DB_PATH = Join-Path ([IO.Path]::GetTempPath()) ('town-shop-' + [guid]::NewGuid() + '.sqlite')
$env:TOWN_PORT = '3011'
Write-Output $env:TOWN_DB_PATH
npm start
```

在另一個終端把 `$db` 指向上一步印出或指定的同一個隔離資料庫，再依序操作。新資料庫的初始內容是預設資料 `default-r1`，匯入原版資料後則是 `town-1.40-r3`。`t31-v1` 至 `t31-v3` 是測試用的自創商品。activate 只改生效內容，rotate 才建立新貨架。新版護腕為 120 元、4 回。回退後換貨可補原版，同時保留新版與舊收據。

```powershell
node src/shop-cli.ts $db status
node src/shop-cli.ts $db activate t31-v2
node src/shop-cli.ts $db rotate
node src/shop-cli.ts $db activate t31-v1
node src/shop-cli.ts $db rotate
```

內容資料可用本機命令 `clone <草稿> <來源>`、`configure <草稿>`（從 stdin 讀 JSON）、`publish <草稿>`、`activate <版本>`。輸入範例見 `test/shop.test.ts` 的類別與效果測試。此批使用版本化初始設定（普通 10 種、耐久三倍、滿額可補有效同版本）。效果由下節的使用物品流程執行。

`node --test test/shop.test.ts` 驗證付款、容量、版本、按日耐久、故障與重啟。測試程序可注入時鐘及 checkout 觀察點；正式 HTTP 沒有變更時間、故障或換貨的控制端點。測完停止本機服務。

## 使用物品

持有物頁可直接使用物品。每件商品版本設定使用間隔、身體與腦力消耗，以及 17 項能力的增減。使用時檢查已存能量，不先恢復。按次商品每次扣 1 回，用完移除。按日商品到期前可重複使用。同一商品的不同版本共用使用間隔。同一請求 ID 重送會讀回原結果。沒有效果的舊版本和已過期的物品不能使用。

熱量除以 1000 是增加的公斤數。便當和速食與食堂共用 30 分鐘用餐間隔，飲料、甜點和酒類不受限。部分商品會改變體重或身高。

## 食堂、健身房與學校

從街道地圖或設施清單進入，選一項後確認。付現金。

- 食堂每天日本時間 0 點後由第一位訪客抽出 8 道餐點（原版資料 30 道），全體玩家共用份數。用餐後 30 分鐘才能再點餐，熱量除以 1000 是增加的公斤數。
- 健身房扣身體能量，體重減少消耗點數除以 100 的公斤數。各項訓練共用冷卻時間。
- 學校扣腦力能量，每天一堂。
- 進入設施會先恢復能量再檢查。體重存到小數一位。同一請求 ID 重送只扣一次。

`node --test test/facility.test.ts` 驗證扣款、冷卻、日界、售完與重送。

## 職業

職業介紹所列出資料包的職業（預設 15 種，原版資料 124 種），可搜尋、篩選和分頁。就職需符合能力、體格指數、性別、身高和前置職業。換職業後經驗與出勤歸零。

- 出勤間隔十分鐘，檢查能力、體格指數和能量，扣身體與腦力能量，體重減少身體消耗除以 100 的公斤數。
- 每滿 100 經驗升一級，加薪並發獎金。薪資依各職業的發薪週期一次入帳。升到 15 級以上即精通該職業，可就任進階職業。
- 出勤經驗依身體狀況與疾病增減，見「身體狀況與醫院」。

`node --test test/jobs.test.ts` 驗證條件、發薪、升級與精通。

## 銀行與每日結算

銀行提供普通存款、超級定存、玩家匯款、住宅貸款和通帳。定存以 100 萬元為單位，只能全額解約。同一請求 ID 重送只辦理一次。

- 每個日本日第一次回到街道、更新狀態或登入時結算一次：普通存款利息 0.5%，定存利息 1%，再扣一期貸款。無論隔了幾天都只結算一次。存款不足時仍會扣款，餘額可為負。
- 貸款額度是 `薪資 × 經驗/50 × 出勤/50 + 普通存款 × 2 + 定存 × 2.5`，捨去到萬元。分 12 至 120 期，手續費 5% 至 14%。
- 通帳顯示最近 100 筆。

`node --test test/bank.test.ts` 驗證存提、匯款、貸款與日界結算。

## 身體狀況與醫院

每次進入街道、回到街道或更新狀態時，依能量比例、健康、空腹程度與體格判定身體狀況，並增減疾病指數。指數低於 0 就會生病。狀況和疾病決定下次出勤的經驗增減。肺結核、腦腫瘤、癌症或狀況極差時不能工作。

醫院依目前疾病收費 18,000 至 88,000 元，沒生病時可付 10,000 元打預防針。同一請求 ID 重送只收費一次。治病藥品只對指定的疾病有效，不對症仍會消耗，病名在下次回到街道時更新。

原版的腦腫瘤治療費在畫面寫 64,000 元，但程式沒有扣款。這裡修正為實收 64,000 元。

`node --test test/health.test.ts` 驗證狀況判定、出勤、醫院、藥品與升級。

## 出售

點持有物的品名開啟詳情，可以全部賣出。售價是每回或每日單位價值乘以剩餘量，無手續費。購買時單位價值為單價除以耐久，補充同款時取加權平均，兩者都捨去小數。按日商品依剩餘時間計算。過期物品不能出售。同一請求 ID 重送只入帳一次。schema v6 升級時，既有持有物從最近的購買收據取得單位價值。

`node --test test/item-sale.test.ts` 驗證計價、重送、到期與升級。

## 更新狀態

街道的「更新狀態」恢復能量、套用上限並更新資產快照，間隔 16 秒。從百貨或持有物回街道也會自動更新。不足 30 秒的恢復時間會保留到下次更新。

既有城鎮升級後保留原本的生效版本和貨架。要上架可使用的商品，由操作者執行：

```powershell
node src/shop-cli.ts $db activate t31-v3
node src/shop-cli.ts $db rotate
```

`node --test test/item-use.test.ts` 驗證效果、消耗、間隔、重送、到期、v3 遷移與更新狀態。

## T1.1 本機交易驗收

在 repo 根目錄使用 Node 24.14.0 及 npm 執行 `npm test`。執行期使用 Node 內建 SQLite，會看到實驗性警告，不需安裝驅動。所有測試使用暫存資料庫。本入口的角色由本機驗收者選擇，適用於受信任的測試程序。

## 建種、購買與查驗

以下是 PowerShell 範例。每次獨立驗收使用新的檔案路徑。

```powershell
$db = Join-Path ([IO.Path]::GetTempPath()) ('town-' + [guid]::NewGuid() + '.sqlite')
node src/cli.ts $db seed
$order = '{"product":"V-TEA","request":"r1","quantity":1,"version":"v1"}'
$order | node src/cli.ts $db buy w1-ada
node src/cli.ts $db inspect
$order | node src/cli.ts $db buy w1-ada
```

種子建立 W1（自訂）與 W2（固定），兩世界各有 ada、bea，餘額各 250，`V-TEA` 庫存各 2，兩版本單價為 100／130，初始生效版為 v1。可用 `'{"stock":1,"balance":250}' | node src/cli.ts $db seed -` 建立競購種子，或用餘額 99、庫存 0 查驗拒絕案例。選擇 `w1-ada`、`w1-bea`、`w2-ada` 或具編輯權限的 `w1-editor`、`w2-editor`。查驗使用 `inspect` 的 schema、錢包、庫存、持有物、版本及收據快照。重送同一請求，應讀回同一收據，快照只反映一次扣款。回應為 JSON，成功退出碼 0，拒絕或儲存錯誤退出碼 1。也可用參數陣列直接把 JSON 作為 profile 後的單一引數。

## 編輯與版本

```powershell
'{"source":"v1","version":"trial"}' | node src/cli.ts $db clone w1-editor
'{"version":"trial","product":"V-TEA","name":"Trial tea","price":130}' | node src/cli.ts $db product w1-editor
'{"version":"trial","job":"tea-maker","name":"Tea maker","description":"Makes tea"}' | node src/cli.ts $db job w1-editor
'{"version":"trial"}' | node src/cli.ts $db catalog w1-editor
'{"version":"trial"}' | node src/cli.ts $db publish w1-editor
'{"version":"trial"}' | node src/cli.ts $db activate w1-editor
'{"product":"V-TEA","request":"r2","quantity":1,"version":"trial"}' | node src/cli.ts $db buy w1-ada
```

`publish` 將本機內容版本定稿，`activate` 才切換自訂世界的生效版本。也可直接啟用種子的 v2。W2 拒絕切換。新增 SKU 的庫存為 0。已成功的舊請求仍可重播，版本切換後的新請求須帶生效版本。

## 故障注入與中斷

- 暫時設定 `$env:TOWN_TEST_FAULT = 'after-debit'`、`'after-stock'` 或 `'after-holding'`，再對新請求執行 `buy`。預期回 `storage-unavailable`，前後 `inspect` 快照相同。用 `Remove-Item Env:TOWN_TEST_FAULT` 清理測試設定，再以同鍵重試。
- 自動重現強制終止用 `node --test --test-name-pattern "force termination" test/cli.test.ts`。獨立腳本可啟動同一 CLI，僅為子程序設 `TOWN_TEST_FAULT=before-commit` 或 `after-commit`。讀取 stderr 的 `TOWN_PAUSED <stage>` 後強制終止該子程序，兩處皆在輸出 JSON 前暫停，最長 30 秒。用新程序執行 `inspect` 再以原請求重試。提交前的初始快照應完整保留；提交後三項狀態和收據都應已落盤，重試維持一次效果。
- 跨程序競購可用 `node --test --test-name-pattern "last unit" test/purchase.test.ts`。測試讓兩個獨立買家程序連上同一 SQLite 檔後一起送出操作。

獨立型別檢查使用 TypeScript 5.9 與 Node 24 型別。工具已安裝時，在 repo 根目錄執行 `tsc --noEmit --strict --target es2023 --module nodenext --allowImportingTsExtensions --types node src/server.ts src/cli.ts src/shop-cli.ts test/buyer-process.ts test/purchase.test.ts test/cli.test.ts test/player.test.ts test/shop.test.ts test/item-use.test.ts test/content-pack.test.ts test/item-sale.test.ts test/facility.test.ts test/jobs.test.ts test/bank.test.ts test/health.test.ts test/import.test.ts`。若工具位於外部共用目錄，以 Node 執行該目錄的 `typescript/lib/tsc.js`，並加上 `--typeRoots <工具目錄>/@types`。

## 使用條款與出處

使用條件見 [LICENSE.md](LICENSE.md)。修改或架設時請保留頁尾的出處標示。原作是 TOWN ver.1.40（Copyright (c) 2003-2004 brassiere）。
