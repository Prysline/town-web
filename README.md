# town-web T1.1 本機驗收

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

獨立型別檢查使用 TypeScript 5.9 與 Node 24 型別。工具已安裝時，在 repo 根目錄執行 `tsc --noEmit --strict --target es2023 --module nodenext --allowImportingTsExtensions --types node src/cli.ts test/buyer-process.ts test/purchase.test.ts test/cli.test.ts`。若工具位於外部共用目錄，以 Node 執行該目錄的 `typescript/lib/tsc.js`，並加上 `--typeRoots <工具目錄>/@types`。
