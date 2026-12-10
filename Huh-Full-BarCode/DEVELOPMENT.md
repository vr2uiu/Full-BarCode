# DEVELOPMENT.md — 開發者接手文件

> **這份文件的目的是什麼？**
> [`README.md`](README.md) 是寫給「使用者」的。
> 這一份是寫給「後續接手開發的人，或未來的 AI 工作階段」的。
> 目標：**只讀這個資料夾，就能安全地繼續開發，不需要任何額外對話記憶。**
>
> 本文件是在一次「新鮮情境測試」之後補寫的 —— 當時請一個對本專案毫無記憶的
> 代理只靠資料夾內容嘗試接手，結果列出約 40 項「一定要知道但檔案裡找不到」的資訊。
> 那些資訊現在都寫在下面。

---

## 1. 專案意圖與需求來源

| 項目 | 內容 |
| --- | --- |
| 對外顯示名稱 | **Huhtamaki HK (WMS-Barcode)**；副標題「批次條碼產生器 (有問題聯絡 Wilson Ho - 62080195)」（HTML 的 `<title>` 仍是「批次二維碼產生器」） |
| 一句話 | 純前端的**批次條碼**產生器 |
| 需求來源 | 使用者要求參考 [barcode-maker.com/Qrcode](https://barcode-maker.com/Qrcode) 做一個「可以產生二維碼的網站」；後續追加：① 新增 **Data Matrix / PDF417 / UPC-A / UPC-E** 四種格式 ② 切換格式時自動套用預設尺寸（一維 500×200、二維 300×300）③ **下載路徑必須正確設定**（存放於 `\Downloads\`，不存在時本地建立） |
| 明確需求 | ① 能用 **CSV 輸入** 要編碼的資料 ② 能**複製貼上**輸入 ③ 輸出條碼 ④ 可讓使用者**選擇高度與闊度** |
| 使用者的額外約束 | 「如果需要下載插件請通知我」→ 因此**不得引入任何需要安裝的依賴**；介面使用**繁體中文** |
| 目標使用者 | Huhtamaki-HK 倉庫（WMS）需要一次產生大量實體標籤／序號的人；資料通常來自 Excel，且**含中文** |
| 已實作格式 | **QR Code**（`qrkit.js`）、**Data Matrix**（`datamatrix.js`）、**PDF417**（`pdf417.js`）、**UPC-A / UPC-E / EAN-13 / Code 128**（`barcode1d.js`）。左欄其餘格式（GS1-14、EAN-8、Aztec）保留版面但未啟用 |
| 刻意縮減的範圍 | 左欄保留尚未實作格式的版面位置；未啟用者的縮圖是裝飾圖案，不是真編碼 |

**品牌名稱是刻意的，請不要「順手改回」QR Code Studio。**
顯示名稱與維修聯絡資訊出現在這些地方，改名時要一起改：

| 位置 | 內容 |
| --- | --- |
| [`Huh-BarCode.html`](Huh-BarCode.html) `<title>` 與 `.topbar h1` | 產品名稱與副標題（含電話） |
| [`Huh-BarCode.html`](Huh-BarCode.html) 說明對話框（`#dlgHelp`）最後一條 | 聯絡資訊 |
| [`README.md`](README.md) 標題與開頭 | 對外文件 |
| [`.topbar h1 span`](assets/css/styles.css) 的響應式規則 | **副標題內含維修電話，窄螢幕不可 `display:none`**；目前改為縮小字級並允許換行 |

> **主頁檔名是 `Huh-BarCode.html`（不是 `index.html`）。**
> 專案曾經叫 `index.html`，改名後 `tools/serve.cjs`、`tools/run-browser-tests.cjs`
> 與 `tools/apptest.html` 都一度指到不存在的檔案而全面失效（見 §4 陷阱 20）。
> 現在 `serve.cjs` 會依序找 `Huh-BarCode.html` → `index.html`，因此兩種檔名都能跑。

**目前沒有任何 issue tracker、規格書或 CHANGELOG**；需求來源就只有上面這一節。

---

## 2. 架構與資料流

### 檔案職責

| 檔案 | 行數(約) | 職責 | 是否碰 DOM |
| --- | --- | --- | --- |
| [`Huh-BarCode.html`](Huh-BarCode.html) | 300 | 三欄版面、3 個 `<dialog>`、toast 容器、SVG 圖示 sprite | — |
| [`assets/css/styles.css`](assets/css/styles.css) | 882 | 主題變數、三欄佈局、響應式、列印版面 | — |
| [`assets/js/vendor/qrcode-generator.js`](assets/js/vendor/qrcode-generator.js) | 2297 | QR 編碼引擎（MIT，已內嵌，**請勿修改**） | 否 |
| [`assets/js/parse.js`](assets/js/parse.js) | 213 | 純資料處理：輸入解析、CSV/TSV、編碼偵測、檔名、序號 | **否（可獨立測試）** |
| [`assets/js/qrkit.js`](assets/js/qrkit.js) | 261 | QR：尺寸運算、Canvas 繪製、SVG 輸出 | 是（建立 canvas） |
| [`assets/js/datamatrix.js`](assets/js/datamatrix.js) | ~1390 | Data Matrix ECC200：高階編碼、GF(256) RS、模組放置、Canvas、SVG | 是（建立 canvas） |
| [`assets/js/pdf417.js`](assets/js/pdf417.js) | ~1220 | PDF417：高階壓縮、GF(929) RS、列組裝、Canvas、SVG | 是（建立 canvas） |
| [`assets/js/barcode1d.js`](assets/js/barcode1d.js) | ~620 | 一維：UPC-A / UPC-E / EAN-13 / Code 128 編碼、尺寸運算、Canvas、SVG | 是（建立 canvas） |
| [`assets/js/zip.js`](assets/js/zip.js) | 144 | 自製 ZIP（僅 STORE 模式） | 否 |
| [`assets/js/app.js`](assets/js/app.js) | ~1850 | 狀態、事件綁定、繪製佇列、下載管線、對話框、格式能力偵測、直接存檔 | 是 |

### 部署／執行方式（三種模式，程式碼要同時支援）

| 檔案 | 用途 |
| --- | --- |
| [`啟動.bat`](啟動.bat) | **建議的啟動方式**。檢查 Node.js → 啟動 `tools/serve.cjs` → 自動開瀏覽器。一般使用者只需雙擊這一個檔案。**必須維持純 ASCII**（見 §4 陷阱 14）。 |
| [`tools/serve.cjs`](tools/serve.cjs) | 本機伺服器。除了提供靜態檔案，還提供 `/__status`、`/__save` 與 `/__saved/<檔名>` 三個端點：前兩者讓頁面**直接把檔案寫進 Downloads**，第三者讓自動化測試**把剛存的檔案讀回來驗證**。啟動時自動建立存檔資料夾。 |
| 存檔資料夾 | **使用者自己的 Downloads**（`%USERPROFILE%\Downloads`）。可用 `--download-dir <路徑>` 或環境變數 `WMS_BARCODE_DOWNLOAD_DIR` 覆寫；取不到使用者家目錄時退回 `<專案>/Downloads`。**不再使用專案底下的 `download/`**。 |

| 模式 | 頁面來源 | 存檔行為 |
| --- | --- | --- |
| 1. 本機伺服器 | `http://127.0.0.1:<port>/` | 偵測到 `/__status` → 用 `POST /__save` 直接寫入 Downloads，**不跳任何視窗** |
| 2. 已選資料夾 | 任何來源（含 `file://`） | 使用者按過「變更…」→ 用 File System Access API 直接寫入該資料夾，**不跳任何視窗**（重新整理後需重選） |
| 3. 瀏覽器下載 | 沒有伺服器、也沒有選資料夾 | 退回 `<a download>`，位置由瀏覽器的下載設定決定。畫面會顯示**黃色警示** |

`state.localSave` 保存伺服器偵測結果（`{ downloadDir }` 或 `null`），
`state.dirHandle` 保存使用者選擇的資料夾；`persistFile()` 是唯一的存檔出口，
三種模式都在這裡分流（`saveViaDirectory()` / `saveViaServer()` / `saveBlob()`）。

**`persistFile()` 的優先順序是「已選資料夾 → 伺服器 → 瀏覽器下載」。**
把 `dirHandle` 排在伺服器之前是刻意的：使用者按了「變更…」就是明確要換位置，
那個選擇必須蓋過伺服器的預設 Downloads。要退回預設就按「回復預設存檔位置」
（`resetSaveFolder()` 會清掉 `dirHandle`）。
寫入自選資料夾失敗時（權限在重整後失效、資料夾被搬走…）會**先退回伺服器的 Downloads**，
沒有伺服器才退回瀏覽器下載。

`updateSaveTarget()` 會讓「變更…」按鈕**在任何情況下都出現**（只要 `canPickFolder()`），
包含已經用 `啟動.bat` 開啟、預設存到 Downloads 的時候 —— 以前有伺服器時會把按鈕藏起來，
等於使用者完全無法改路徑。「回復預設存檔位置」則只在
「使用者自己選過 **而且** 伺服器預設路徑還在」時出現。

> **這三種模式是被真實問題逼出來的。** 使用者回報「檔案沒放進專案資料夾」，
> 追查後發現：他用 `file://` 直接開 `Huh-BarCode.html`（不是透過 `啟動.bat`），
> 而 `file://` 下偵測不到本機伺服器，於是走了模式 3 —— 檔案跑到瀏覽器自己的下載資料夾。
> 模式 2 就是為了讓「直接開檔」的使用者也能達到同樣效果而加的。

> **為什麼預設改成使用者的 Downloads？** 這是使用者的明確要求
> （「下載路徑必須正確設定，例如存放下載於 `\Downloads\`，如沒有便本地創建」）。
> 而且「Downloads」是使用者直覺上會去找檔案的地方 —— Windows 檔案總管的側邊欄就有它。
> `啟動.bat` 與 `serve.cjs` 都會在資料夾不存在時自動建立。
> `啟動.bat` 先用 `%USERPROFILE%\Downloads`，取不到才用 `%~dp0Downloads`（純批次語法，
> **不可用括號區塊搭配 `%DL%`**，那會在剖析時就展開成舊值）。

**載入順序**（`Huh-BarCode.html` 檔尾，全部是傳統 `<script>`，不可改成 ES 模組）：
`qrcode-generator.js` → `parse.js` → `zip.js` → `qrkit.js` → `barcode1d.js` →
`datamatrix.js` → `pdf417.js` → `app.js`

### 主要資料流

```
使用者輸入（textarea / CSV 拖放 / 序號產生器）
   │
   ├─ input 事件 → debounce 260ms
   ▼
state.input ──► rebuild()
   │
   ├─ parseInput(text, MAX_ITEMS+1)   ← parse.js，每行一筆，Tab 後為顯示文字
   ├─ state.items = parsed.map(makeItem)      （此時還沒有條碼）
   ├─ renderGrid()                            （建立卡片 DOM）
   └─ step()  每批 10ms 的編碼迴圈
         ├─ encodeItem(item) 依 state.format 分派：
         │     qrcode            → QRKit.build(value, ec)      結果放 item.qr
         │     upca/upce/ean13/code128 → Barcode1D.encode(...) 結果放 item.symbol
         │     datamatrix / pdf417     → DataMatrix.build(value) / PDF417.build(value)
         └─ later(step) 直到全部編碼完
               │
               ├─ updateBadges()      版本／模組數／符號尺寸／失敗筆數
               ├─ fixFailedCards()    把失敗的卡片換成錯誤樣式（並同步成功卡片的顯示文字）
               └─ invalidatePreviews()
                     └─ enqueueVisibleCards()  ← getBoundingClientRect 判斷可見範圍
                           └─ enqueueCard → scheduleDraw → runDrawBatch
                                 └─ drawCard → renderModule(item).drawToCanvas(…, previewOptions())
```

```
下載
   ├─ 單筆：downloadSingle →  SVG：buildSymbolSvg(item, downloadOptions(item))
   │                         其他：renderSymbolCanvas(item, …) → canvasToBlob → persistFile(...)
   └─ 全部：downloadAll → 每批 40ms → buildEntry() → ZipWriter.createZip → persistFile(.zip)
```

```
存檔分派（persistFile 是唯一出口）
   state.localSave（偵測到本機伺服器）→ saveViaServer()   POST /__save → 直接寫入 Downloads
   state.dirHandle（使用者選過資料夾）→ saveViaDirectory()
   都沒有                              → saveBlob()       <a download>，位置由瀏覽器決定
```

```
CSV 匯入
   drop / 檔案選擇 → FileReader.readAsArrayBuffer → decodeBuffer()
      （UTF-16 BOM → UTF-8 BOM → 嚴格 UTF-8 → Big5 → GBK → Shift_JIS → 寬鬆 UTF-8）
   → openCsvDialog → detectDelimiter → refreshCsvPreview（欄位對應／預覽／統計）
   → applyCsv('replace'|'append') → 寫回 textarea → rebuild()
```

### 四個關鍵事實

1. **`renderCanvas(symbol, opts)` 就等於 `drawToCanvas(canvas, symbol, opts, 1)`** ——
   每個編碼模組的同一個繪製函式同時服務**預覽、列印、下載**三條路徑，
   只有 scale 與是否繪入文字不同。
2. **預覽的說明文字是 HTML，下載的說明文字是繪進圖裡的**。這是刻意的
   （見 §3），但也意味著預覽與下載的圖高不同：下載圖高 = 代碼高 + 文字帶。
3. **`window.QRStudio`** 是刻意對外開放的唯讀檢視介面（含 `state`、`rebuild`、
   `buildEntry`、`fileNameFor`、`mergeOptions`、`setFormat`、`applySizePreset`…）。
   整合測試靠它驅動，**修改 app.js 時請保留這個介面**，
   否則 `tools/apptest.html` 會失效。
4. **`item.symbol` 是「非 QR 條碼」的統一容器**，`item.symbol.format` 決定用哪個模組算繪
   （`app.js` 的 `renderModule()`）。QR 走 `item.qr`，因為 `qrcode-generator` 的物件模型
   與其他模組不同。`hasSymbol(item)` 是「這筆有沒有編碼成功」的單一判斷來源 ——
   **不要再用 `item.qr` 判斷可下載項目**（那正是陷阱 #17）。

---

## 3. 關鍵設計決策與理由

> 這些決策多半有其原因，**改動前請先讀理由**。

| 決策 | 理由 | 記載位置 |
| --- | --- | --- |
| 不使用 ES 模組，全部傳統 `<script>` | 讓 `file://` 直接雙擊就能用（ESM 在 `file://` 會被 CORS 擋下） | README |
| QR 引擎內嵌，不用 CDN | 使用者要求不得安裝插件；且要能離線使用 | README |
| 自製 ZIP（STORE 模式）而非 JSZip | 少一個依賴；PNG/JPG 已壓縮，二次壓縮沒有收益 | `zip.js` 檔頭 |
| 預覽與下載分離（預覽用受限尺寸、下載才用完整尺寸） | 大量條碼時記憶體友善，且下載品質不受預覽大小影響 | README |
| 模組邊界四捨五入到整數像素，且以單一 Canvas 路徑填滿 | 避免模組之間出現縫隙或模糊 | `qrkit.js` |
| **不使用 `IntersectionObserver`**，改用 `getBoundingClientRect` | IO 與 rAF 一樣依賴瀏覽器產生畫面框架；背景分頁或無頭環境可能完全得不到回呼，屆時 QR 永遠不會被畫出來 | `app.js` 繪製佇列區註解 |
| **不只用 `requestAnimationFrame`**，改用 `later()`（rAF + 120ms 計時器保險） | 同上：只依賴 rAF 會讓繪製與編碼流程永久停擺 | `app.js` `later()` 註解 |
| 靜區預設「標準 4 模組」而非固定 px | QR 規範要求 4 模組靜區，用 px 會隨尺寸改變而失效，影響可掃描性 | README |
| `guessHeader` 要求**每一欄**都像標題才判定為標題列 | 早期用 `some()`，第一筆資料若含「名稱／編號」就會被當成標題而**靜默丟掉** | `parse.js` 註解 |
| 格式資訊用單一 `DOWNLOAD_FORMATS` 表 | 原本 MIME／副檔名／是否向量分散三處，新增格式漏改一處就「單筆對、批次錯」 | `app.js` 註解 |
| 儲存加上 `version`，還原時只接受已知欄位並做範圍檢查 | 直接 `Object.assign` 會把舊版／損壞欄位帶進來 | `app.js` `mergeOptions` |
| 捲動監聽掛在 `document`（capture）而非 `.grid` | 視窗高度不足時 CSS 會改成由 `.panel--work` 捲動，只綁 `.grid` 會漏掉而不補畫 | `app.js` `bindEvents` |
| **啟動時實際偵測 WebP 能力**，不支援就把選項移除 | `canvas.toBlob` 存在不代表支援該格式（不支援時回 `null`，不會丟錯）。少了偵測，單筆下載只壞一筆，但**批次下載會整批失敗** | `app.js` `detectWebpSupport()` |
| 有損格式（JPG／WEBP）在 UI 與文件中明確標示 | QR 是黑白幾何圖形，有損壓縮的振鈴假影可能影響可掃描性，而本專案無法自動驗證。使用者需要知道取捨 | README 選項說明 |
| **未設定直接存檔時用「黃色警示」而不是灰色小字** | 真實案例：使用者在 `file://` 開檔，檔案跑到瀏覽器下載資料夾，而他以為是 `啟動.bat` 壞了。原本的提示太不明顯，看不出「檔案不會進專案資料夾」 | `app.js` `updateSaveTarget()` |
| **用 File System Access API 當 `file://` 的替代方案** | 網頁無法指定下載路徑，但 `showDirectoryPicker()` 可以讓使用者**指定一次**資料夾，之後就能直接寫入（`file://` 是 secure context，這個 API 可用 —— 已實測確認）。這樣「直接雙擊 index.html」的使用者也能達成同樣效果 | `app.js` `chooseSaveFolder()` / `saveViaDirectory()` |
| **用本機伺服器直接寫檔，而不是只靠瀏覽器下載** | **網頁基於安全限制無法指定下載路徑**（沒有任何 API 可以做到）。使用者要求「按下下載全部後檔案直接放進專案的 download」，唯一可靠作法是由本機程式代寫。因此 `serve.cjs` 提供 `POST /__save`，頁面偵測到就改走這條路 | `app.js` `persistFile()`、`serve.cjs` |
| `/__save` 要求自訂標頭 `X-QR-Save` 並檢查 `Origin` | 本機伺服器監聽 127.0.0.1，任何本機程式都能連。自訂標頭會讓跨來源請求觸發 CORS 預檢，而本伺服器**不回應任何 CORS 標頭**，因此其他網頁無法用它寫檔 | `serve.cjs` `isSameOrigin()` |
| 檔名一律經過清洗與 `path.relative` 二次檢查 | 避免 `../` 之類的檔名把檔案寫到 `download/` 之外 | `serve.cjs` `sanitizeName()` / `handleSave()` |
| 同名檔案自動加 ` (1)`、` (2)` | 直接寫檔時沒有瀏覽器的「覆蓋／保留兩份」詢問，若直接覆蓋會讓使用者默默失去上一份 | `serve.cjs` `uniquePath()` |
| **一維與二維共用「同一個介面」而不是共用程式碼** | QR 是模組矩陣、一維是條狀，繪製邏輯本質不同；但兩者都提供 `drawToCanvas` / `renderCanvas` / `buildSvg` 與相同的算繪選項物件，因此 `app.js` 只需要三個極薄的分派函式（`drawSymbolToCanvas` / `renderSymbolCanvas` / `buildSymbolSvg`），預覽、列印、下載、ZIP 全部沿用同一條路徑 | `app.js` 算繪分派區 |
| 一維條碼的靜區依**各自規範**（EAN-13 11/7、Code 128 10/10 模組），而不是沿用 QR 的 4 模組 | 靜區不足會直接影響掃描率；各格式的規範值不同，用同一個數字會做出掃不到的條碼 | `barcode1d.js` `QUIET_ZONES` |
| 一維條碼的預覽與卡片欄寬自動放大（260px / `--card-min: 300px`） | EAN-13 有 113 個模組，沿用 QR 的 132px 欄寬會讓每個模組不到 1 像素、完全看不清楚。只調整一維，**QR 的行為完全不變** | `app.js` `drawCard` / `syncFormatFields` |
| 一維條碼的樣式表**取自公開參考實作後逐項核對**，不憑記憶撰寫 | Code 128 有 107 個樣式，錯一個就會產生掃不到的條碼，而且錯誤極難用肉眼發現 | `barcode1d.js` 檔頭註解 |
| **`kind: '1d' \| '2d'` 是格式行為的單一開關** | 「是不是二維」同時決定預設尺寸、容錯欄位是否可用、卡片欄寬、預覽寬度、中繼資訊的顯示方式。散在六處各寫一次判斷，新增格式時漏一處就會不一致。現在由 `isMatrixFormat()` / `hasEcOption()` / `SUPPORTED_FORMATS[x].keepAspect` 集中決定 | `app.js` `SUPPORTED_FORMATS` 與 `syncFormatFields()` |
| **切換格式時自動套用該種類的預設尺寸** | 使用者的明確要求：選一維要 500 × 200、選二維要 300 × 300。一維條碼不可能是正方形，所以切到一維時要**一併解除長寬鎖定**。只在種類改變時套用，這樣同一種類內調整過的尺寸不會被蓋掉 | `app.js` `SIZE_PRESETS` / `applySizePreset()` |
| **存檔位置預設為使用者的 Downloads，而不是專案資料夾** | 使用者的明確要求（「存放下載於 `\Downloads\`，如沒有便本地創建」）。同時也是使用者直覺會去找檔案的位置。為了讓測試仍能驗證，另外加了 `/__saved/<檔名>` 端點 | `serve.cjs` `defaultDownloadDir()` / `resolveDownloadDir()` |
| **存檔路徑旁邊直接放一個「變更…」按鈕，而且有伺服器時也要出現** | 使用者的明確要求（「除了預設，加 1 個按鍵給用家可自選其他路徑」）。以前的 `#btnChooseFolder` 只在沒有伺服器時出現，那等於用 `啟動.bat` 開啟的人**完全無法**改路徑。同時提供「回復預設存檔位置」避免使用者選了就回不去 | `app.js` `updateSaveTarget()` / `resetSaveFolder()`；`styles.css` `.save-row` |
| **`dirHandle` 的優先權高於 `localSave`** | 按「變更…」是明確要換位置，那個選擇必須蓋過伺服器的預設 Downloads；否則按鈕按了卻沒作用 | `app.js` `persistFile()` |
| **`gen-testdata.cjs` 的測資不手寫檢查碼** | 手寫過兩次錯的檢查碼，編碼器照規格拒絕、產生資料的腳本直接崩潰。改成「給 11／6 位讓編碼器算，再推導出等價的長寫法」 | `tools/gen-testdata.cjs` UPC-A / UPC-E 區段 |
| **Data Matrix 只產生正方形符號** | 長方形符號放進本工具的正方形輸出框會被拉伸，模組不再是正方形，掃描器讀不出來。ISO 16022 允許長方形，所以這是刻意的取捨，不是實作缺陷 | `datamatrix.js` `SQUARE_ONLY` |
| **PDF417 由寬度推導畫布高度** | PDF417 的長寬比由列數／欄數決定，硬拉進 300 × 300 會讓模組變成非正方形而無法掃描。因此 `computeLayout` 保持模組正方形、依模組數決定高度 | `pdf417.js` `computeLayout()` |
| **Data Matrix 的 RS 交錯照 ISO 16022 Annex G.2（由第 1 區塊開始）** | 這是唯一有「業界慣例分歧」的地方：bwip-js／Zint 由第 9 區塊開始。兩者都是合法符號。保留 ISO 的順序並留一個開關，比默默跟隨某一方誠實 | `datamatrix.js` `addErrorCorrection()` 的 `ecSlot` |

### 沒有寫下理由、但需要知道的數值

這些是調校值，改動前請先量測：

| 數值 | 值 | 說明 |
| --- | --- | --- |
| `MAX_ITEMS` | 3000 | 一次處理上限，超過會截斷並提示 |
| `VIEWPORT_MARGIN` | 320 | 畫面外多遠的卡片就先畫好（px） |
| dpr 上限 | 2 | 預覽繪製的裝置像素比上限，避免 4K 螢幕記憶體暴增 |
| 編碼批次預算 | 10ms/批 | `rebuild()` 的 `step()` |
| 繪製批次預算 | 12ms/批 | `runDrawBatch()` |
| 下載批次預算 | 40ms/批 | `downloadAll()` 的 `step()` |
| 檔名截斷 | 48 字元 | `sanitizeFileName` |
| 說明文字 | `fontSize = H × 0.058`，`bandHeight = fontSize × 1.8` | `qrkit.js` `computeLayout` |
| `later()` 保險計時器 | 120ms | rAF 未被服務時的備援 |
| debounce | 輸入 260ms／選項 200ms／儲存 400ms | 各處不同，改動請一併確認 |
| 預設值（二維） | 寬高 300 × 300、鎖定長寬比、預覽 120、容錯 M、靜區 4 模組、顏色黑白 | `DEFAULT_OPTIONS`（等於 `SIZE_PRESETS['2d']`） |
| 預設值（一維） | 寬高 500 × 200、**解除**長寬鎖定 | `SIZE_PRESETS['1d']`，由 `setFormat()` 在種類改變時套用 |
| Data Matrix 符號 | 只挑正方形（`SQUARE_ONLY`） | `datamatrix.js` `lookupSymbol()` |
| PDF417 欄數目標 | 依現有資料量選最少列數；長字串時把長寬比拉近 3 | `pdf417.js` 的欄／列選擇 |

---

## 4. 已修正的陷阱（**請不要改回去**）

每一項都有對應的自動化測試守住；若你改壞了，測試會失敗。

| # | 症狀 | 根本原因 | 修法 | 守住的測試 |
| --- | --- | --- | --- | --- |
| 1 | 「放開以匯入 CSV」遮罩壓在輸入框上、進度條與空狀態同時顯示、輸出區被擠成 0 高度 | 作者樣式 `.dropzone{display:grid}`、`.progress{display:flex}`、`.empty{display:flex}` 覆蓋了 UA 樣式的 `[hidden]{display:none}` | `styles.css` 加上 `[hidden]{display:none!important}` | apptest 初始狀態 |
| 2 | QR 圖完全空白（canvas 停在 10×10） | 繪製只靠 `IntersectionObserver` 與 `requestAnimationFrame`；背景分頁／無頭環境拿不到回呼，`drawing` 卡在 `true` | 改用 `getBoundingClientRect` 判斷可見範圍；`later()` 為 rAF 加上計時器保險 | apptest「已繪製卡片數 = 5」 |
| 3 | **整個介面只渲染一半**（格式清單空白、事件沒綁定、輸入無反應） | 同一個 IIFE 內有兩個 `var FORMATS`：左欄格式目錄（陣列）被下載格式表（物件）覆蓋 → `FORMATS.forEach` 拋 TypeError，`init()` 中斷 | 改名為 `FORMAT_CATALOG` 與 `DOWNLOAD_FORMATS` | `tools/check-scope.cjs` + apptest 全部 |
| 4 | 極端情況下第一筆資料被靜默丟掉 | `guessHeader` 用 `some()`，任一欄像標題就算標題 | 改 `every()`，並排除結尾為數字者 | selftest 4 項 `guessHeader` |
| 5 | `abc"def,ghi` 被解析成同一欄（整列錯位） | 非引號狀態下遇到 `"` 就進入引號模式，把後面的分隔符號一起吞掉 | 只有欄位開頭（`field === ''`）的 `"` 才進入引號模式 | selftest 2 項 `parseDelimited` |
| 6 | 使用者清空數字欄位時得到最小值而非預設值 | `Number('') === 0` 通過 `isFinite`，`fallback` 永遠不會被用到 | 空字串／空白／null 一律回傳 `fallback` | selftest 7 項 `clampNumber` |
| 7 | 剛好 3000 筆時誤報「已截斷」 | 判斷式用 `parsed.length >= MAX_ITEMS` | 多解析一筆來判斷是否真的截斷 | （人工） |
| 8 | 短視窗時捲動不會補畫 QR | 捲動監聽綁在 `.grid`，但 `@media (max-height:800px)` 下是 `.panel--work` 在捲動 | 改為 `document` capture 監聽 | （人工／apptest 覆蓋可見範圍邏輯） |
| 9 | 設定悄悄不再被保存，使用者以為有記住 | `persist()` 的 `catch` 是空的 | 第一次失敗時明確提示 | （人工） |
| 10 | 舊版存檔的殘留欄位被帶進新版本 | `restore()` 用 `Object.assign` 無條件合併 | 加 `version` + `mergeOptions()` 白名單與範圍檢查 | apptest 6 項 `mergeOptions` |
| 11 | 驗證器對無法驗證的案例回報 PASS | `verify_qr_decode.py` 對版本 >4 回傳 `True, '略過'` | 改為第三種狀態 `UNSUPPORTED`，並讓整體驗證失敗 | 負向測試（注入 v7 案例→exit 1） |
| 12 | 頁首的維修聯絡電話在窄螢幕會消失 | `.topbar h1 span { display: none }` 在 `max-width:860px` 把副標題整個藏起來 —— 但副標題現在含維修電話 | 改為不隱藏：`min-height` 取代固定高度、h1 允許 `flex-wrap`、窄螢幕縮小字級並允許換行 | apptest 2 項（把 iframe 縮到 700px 檢查仍可見） |
| 13 | 輸入框出現看似預設內容的示範文字 | `#input` 的 `placeholder` 是 `huh*FL901…`，使用者會以為那是預設值 | 移除 `placeholder`，輸入框預設完全空白（`index.html#demo` 仍可選擇性載入示範資料） | apptest 2 項（無 placeholder 且值為空） |
| 14 | **`啟動.bat` 完全無法執行**（整支腳本被拆壞，出現一堆「不是內部或外部命令」） | `cmd.exe` 讀 `.bat` 是依**系統 OEM 字碼頁**逐位元組解析，**不是**依 `chcp`。UTF-8 中文寫在 `echo` / `rem` 行會被拆成多位元組垃圾，連 `@echo off` 之後的行都遭殃。加 `chcp 65001` 也救不了 | `啟動.bat` 改成**純 ASCII**（0 個非 ASCII 位元組）。中文說明改放在 README | 以 `cmd /c` 實跑測試版腳本並確認 `/__status` 回應 200（見下方驗證流程） |
| 15 | 主控台中文變亂碼 | `serve.cjs` 的 `console.log` 用中文；輸出被重導向到檔案時不是 TTY，Node 直接寫 UTF-8 位元組，被以 CP950 解讀就變亂碼 | `serve.cjs` 的主控台輸出改成 ASCII（原始碼註解仍可用中文） | 人工檢視 |
| 16 | **EAN-13 卡片顯示的號碼少了檢查碼**（輸入 12 位卻顯示 12 位，與條碼實際內容不符） | 卡片是在「編碼之前」就由 `renderGrid()` 建好，而一維條碼的顯示文字要等編碼後才知道（`symbol.text` 才是補完檢查碼的 13 位）。原本的 `fixFailedCards()` 只處理「變成錯誤」的卡片，不會更新成功卡片的文字 | `fixFailedCards()` 擴充為編碼後校正：錯誤卡片換樣式，**成功卡片同步更新 caption** | apptest「EAN-13 卡片顯示文字為 13 位數字」 |
| 17 | **按「下載全部」時一維條碼完全無法下載**，畫面顯示「目前沒有可下載的 QR Code。」 | `downloadAll()` 用 `state.items.filter(function (i) { return i.qr; })` 判斷「有沒有編碼成功」，但一維條碼的結果放在 `item.symbol`、`item.qr` 永遠是 null，因此被判定為 0 筆可下載。<br>**根因是新增格式時只改了 `updateBadges` 與卡片點擊，漏改這一處** | 改用既有的 `hasSymbol()` 判斷（單一來源），並把錯誤訊息由「QR Code」改為「條碼」 | apptest「『下載全部』的實際路徑」步驟（單筆 PNG + 多筆 ZIP，涵蓋 EAN-13、Code 128、以及 QR 的迴歸） |
| 18 | **使用者回報「啟動.bat 沒有把檔案放進 download 資料夾」** | 實際上是他在 `file://` 直接開了 `index.html`（不是透過 `啟動.bat`），所以偵測不到本機伺服器、走了瀏覽器下載。證據：`C:\Users\user\Downloads\1-5963587563632.png`（本工具的檔名格式）。<br>原本的提示只是按鈕下方一行小字，使用者不會注意到 | ① 未設定直接存檔時改成**黃色警示**並說明後果；② 新增**模式 2**：按一次「選擇存檔資料夾」（File System Access API）之後就能直接存檔；③ 資料夾名稱改為大小寫不拘地解析 | apptest「沒有本機伺服器時的存檔」步驟 + 人工比對 `file://` 與 `http://` 兩種模式的畫面 |
| 19 | 測試因為資料夾改名而失敗（但功能正常） | apptest 用 `fetch('/Downloads/…')` **硬寫**資料夾名稱；伺服器改成解析 `download`/`Downloads` 之後就對不上 | 改為從 `state.localSave.downloadDir` 推導網址（`savedUrlBase()`），不再寫死 | 人工（這正是「測試寫死環境細節」的典型問題） |
| 20 | **整條工具鏈失效**：`serve.cjs` 的 `/` 回 404、`apptest.html` 全數失敗、截圖全部空白 | 專案把 `index.html` 改名為 `Huh-BarCode.html`，但 `serve.cjs`、`run-browser-tests.cjs`、`apptest.html` 都還指著 `index.html`，而它已經不存在 | `serve.cjs` 新增 `APP_PAGES = ['Huh-BarCode.html', 'index.html']` 與 `appPage()`（依序找存在的檔名）；`run-browser-tests.cjs` 改從 `/__status` 取得 `appPage`；`apptest.html` 的 iframe 改成 `../Huh-BarCode.html` | apptest 全部（它靠 iframe 載入主頁，載不到就整份失敗） |
| 21 | **存檔位置改到專案之外後，自動化測試讀不回檔案** | apptest 原本用靜態路徑 `GET /Downloads/xxx.png` 讀回剛存的檔案；但靜態處理器只服務專案目錄，而 Downloads 現在在專案之外 | `serve.cjs` 新增受控端點 `GET /__saved/<檔名>`（一樣做 `sanitizeName` 與 `path.relative` 二次檢查），測試改走它 | apptest「直接存檔到 Downloads」與「下載全部」步驟 |
| 22 | 測試資料裡「應該是有效的」檢查碼其實是錯的（**同一個錯踩了兩次**） | 手寫 UPC-A / UPC-E 的檢查碼時憑記憶填，例如寫了 `999999999999`（正確應為 `999999999993`）。編碼器照規格拒絕，產生測試資料的腳本直接崩潰 | 測資一律「只給 11 位（或 6 位）讓編碼器自己算檢查碼」，再從結果推導出 12/13 位或 7/8 位的等價寫法。**不要手寫檢查碼** | `tools/gen-testdata.cjs` 的 UPC-A / UPC-E 區段 |
| 23 | **UPC-E 的條碼完全錯誤**（可被自己的解碼器讀出正確內容，因為兩邊錯得一樣） | 奇偶結構表的 E/O 語意搞反：`E` 指的是 **even parity（樣式中有偶數個 1）→ 要用 EAN_G**，`O` 是 odd parity → EAN_L。原本寫成 E → EAN_L，整組 L/G 顛倒 | 改成 `(pattern[i] === 'E') ? EAN_G[d] : EAN_L[d]`，並在註解寫明「E/O 指同位性，與 EAN_L/EAN_G 的命名直覺相反」 | 與 bwip-js 逐模組比對（4/4 相同）+ zxing-cpp 端到端解碼 + OpenCV BarcodeDetector |
| 24 | **Data Matrix 的模組被拉伸 2～4 倍**（圖看起來正常，但掃描器讀不出來） | ISO 16022 允許長方形符號，而「最小可容納」規則在某些資料量會選到 32×8、26×12 等；但本工具的輸出框是正方形（300×300），放進去就把模組垂直拉長 | `datamatrix.js` 加 `SQUARE_ONLY` 旗標，`lookupSymbol()` 跳過長方形符號（與 QR 行為一致、也與 bwip-js 預設相同）。要改回長方形必須同時讓 `computeLayout` 保持長寬比 | 量測 `unitX === unitY`（模組必須是正方形）＋ zxing-cpp 端到端解碼 |
| 25 | 「7 位數的 UPC-E」在不同工具代表不同東西 | bwip-js 把 7 位解讀成「數字系統 ＋ 6 位壓縮碼（檢查碼自動算）」；JsBarcode 與本專案解讀成「數字系統 0 ＋ 6 位 ＋ 檢查碼」。兩者都常見，沒有唯一答案 | 採用 JsBarcode 慣例並**寫進 README**，同時支援 6 位（自動算檢查碼）與 8 位（完整寫法）。與 bwip 比對時要轉換 | `tools/gen-testdata.cjs`（三種長度都要產生相同的 `bits`） |
| 26 | Data Matrix 144×144 與 bwip-js 逐模組不同 | 糾錯碼字交錯順序的**標準歧異**：ISO 16022 Annex G.2 由第 1 區塊開始（ZXing／libdmtx），bwip-js／Zint 由第 9 區塊開始。ISO 16022 Edition 3 圖 A.2 的註記就寫明了這件事 | 保留 ISO 的順序，並在 `addErrorCorrection()` 留下單一開關 `ecSlot` 可切換；兩者在 zxing-cpp 下都能解 | zxing-cpp 對兩種交錯都做端到端解碼 |

---

## 5. 驗證方式（實際可執行）

### 環境

| 工具 | 版本 | 備註 |
| --- | --- | --- |
| Node.js | 18+（實測 v24） | `gen-testdata.cjs` 需要全域 `Blob` |
| Python | 3.8+（實測 3.14） | `verify_qr_decode.py` / `verify_barcode1d.py` 只用標準函式庫；`verify_upc_opencv.py` 需要 `opencv-python`，`verify_2d_decode.py` 的端到端解碼需要 `zxing-cpp` |
| Chrome 或 Edge | 任一近期版本 | 只有瀏覽器測試需要 |

本機實測可用路徑（DSH 內建工具鏈）：

```
node   : C:\Program Files\nodejs\node.exe
python : C:\Python314\python.exe
chrome : C:\Program Files (x86)\Google\Chrome\Application\chrome.exe
```

**本次新增的獨立解碼器**（與本專案程式碼毫無關係，用來證明產出的條碼真的解得回原文）：

| 工具 | 用途 | 取得方式 |
| --- | --- | --- |
| `zxing-cpp` 3.1.1 | **Data Matrix / PDF417 / UPC / EAN / Code 128 / QR 的端到端解碼** | 下載 `zxing_cpp-3.1.1-cp312-abi3-win_amd64.whl` 解壓到工作區的 `.pydeps\`，用 `PYTHONPATH` 指向它即可 import（abi3 輪子在 Python 3.12+ 都能用） |
| `opencv-python-headless` | 另一條獨立管線：`cv2.barcode.BarcodeDetector` 以真實影像解碼 EAN-13 / UPC-A / UPC-E | 已安裝於 `C:\Python314` |
| `bwip-js` 4.7.0（MIT） | 逐模組比對用的參考編碼器 | `bwipjs.raw({bcid:'datamatrix',text:t,scale:1,paddingwidth:0,paddingheight:0})[0]` → `{pixx,pixy,pixs}`，`pixs` 是攤平的位元陣列 |
| `zint` / `libdmtx` 規格文件 | 交叉核對 RS 多項式與碼字表 | 見 §3 |

### 指令

```bash
cd Huh-Full-BarCode

# 1) 語法檢查
node --check assets/js/app.js
node --check assets/js/parse.js
node --check assets/js/qrkit.js
node --check assets/js/datamatrix.js
node --check assets/js/pdf417.js
node --check assets/js/barcode1d.js
node --check assets/js/zip.js

# 2) IIFE 作用域重複宣告檢查（抓陷阱 #3 那一類問題）
node tools/check-scope.cjs

# 3) 產生測試資料（會覆寫 tools/out/，必須在 4)～7) 之前執行）
node tools/gen-testdata.cjs tools/out

# 4) 獨立 QR 解碼 + ZIP 驗證
#    ⚠ 繁體中文 Windows 主控台預設 cp950，測試資料含 Emoji，
#      不設 PYTHONIOENCODING 會直接以 UnicodeEncodeError 崩潰。
#      PowerShell:  $env:PYTHONIOENCODING='utf-8'
#      或改用:      python -X utf8 tools/verify_qr_decode.py tools/out
python tools/verify_qr_decode.py tools/out

# 5) 獨立一維條碼解碼驗證（UPC-A / UPC-E / EAN-13 / Code 128）
python tools/verify_barcode1d.py tools/out

# 6) 用 OpenCV 的 BarcodeDetector 以真實影像解碼 UPC-A / UPC-E / EAN-13
#    （另一條獨立的解碼管線，需要 opencv-python）
python tools/verify_upc_opencv.py tools/out

# 7) Data Matrix / PDF417：結構 + Reed-Solomon 校正子 + 端到端解碼
#    （端到端那層需要 zxing-cpp；沒有它時會明確標示 SKIPPED 且不算通過）
python tools/verify_2d_decode.py tools/out

# 8) 端到端：把應用程式真正下載的 PNG 解回文字
#    （會自己啟動伺服器與無頭 Chrome，需要 Chrome + zxing-cpp + 不受限環境）
node tools/verify-rendered.cjs

# 9) 瀏覽器測試（apptest 需 http:// 才能跨 iframe 存取）
node tools/serve.cjs 8123 --download-dir tools/out/test-downloads
node tools/run-browser-tests.cjs --port 8123

# 10) 重新產生文件用截圖（可選）
node tools/run-browser-tests.cjs --port 8123 --shots docs/screenshots
```

`run-browser-tests.cjs` 會以 CDP（DevTools Protocol）驅動 Chrome，
把測試結果當**文字**取回，並用結束碼表示成敗（0 = 全部通過）。

> **為什麼不用 `chrome --headless --screenshot` 或 `--dump-dom`？**
> ① Chrome 在 Windows 是 GUI 子系統程式，stdout 無法可靠重導，`--dump-dom` 收不到東西。
> ② `--virtual-time-budget` 會與需要真實 I/O 的 API（`canvas.toBlob`、`Blob.arrayBuffer`）互卡，
> 測試會停在半途。這是實測踩到的坑。

> **沙箱（DSH）注意事項**：`run-browser-tests.cjs` 會實際寫檔到存檔資料夾並需要具名管道，
> 兩者在受限模式下都會被拒絕，**必須在不受限（danger-full-access）模式下執行**。
> 同理，某些環境下子行程（`node` / `python`）無法寫入專案資料夾（`EPERM`），
> 此時 `gen-testdata.cjs` 的輸出路徑可以改指到別的地方：`node tools/gen-testdata.cjs <可寫路徑>`。

### 目前基線（改動後請重新確認這些數字）

| 驗證 | 結果 |
| --- | --- |
| JavaScript 語法 | 0 錯誤 |
| 作用域重複宣告 | 0 重複 |
| 獨立 QR 解碼 | 10 / 10 PASS（版本 1–4、L/M/Q/H、中文、Emoji） |
| 獨立一維條碼解碼 | **1648 / 1648 PASS**（EAN-13 409 + UPC-A 407 + UPC-E 613 + Code 128 219）；20 筆不合法輸入全部被拒絕 |
| OpenCV 真實影像解碼（UPC-A／UPC-E／EAN-13） | **1429 / 1429 PASS**（EAN-13 409 + UPC-A 407 用 OpenCV；UPC-E 613 用 zxing-cpp —— OpenCV 4.13 的 BarcodeDetector 無法解 UPC-E） |
| Data Matrix / PDF417（結構＋RS＋解碼） | **26 / 31 完全通過、5 筆只通過部分檢查**（多資料區 Data Matrix 的碼字取出順序尚未實作，標為 SKIPPED；外框與端到端解碼仍通過）；結束碼 0、0 筆 FAIL |
| **端到端：應用程式下載的 PNG → 獨立解碼器** | **10 / 10 PASS**（`tools/verify-rendered.cjs`；UPC-A、UPC-E、EAN-13、Code 128、QR、Data Matrix、PDF417；含中文與 Emoji） |
| ZIP 驗證（Python `zipfile`） | PASS（CRC32、大小、SHA-256、STORE、UTF-8 檔名） |
| 瀏覽器整合測試 `apptest.html` | **358 項通過 / 0 失敗** |
| 瀏覽器單元測試 `selftest.html` | **244 項通過 / 0 失敗** |
| 合計 | **602 項通過 / 0 失敗** |

> **「端到端：應用程式下載的 PNG → 獨立解碼器」是最有說服力的一項**：
> 它讓真實瀏覽器裡的應用程式把每一種格式的條碼**真的下載成 PNG 檔**，
> 再用 zxing-cpp 把磁碟上的檔案解回文字。這條路徑涵蓋
> 編碼 → Canvas 算繪 → `toBlob` → `POST /__save` → 檔案，
> 任何一環畫錯都解不回來。
> 腳本在 `.scratch/e2e-decode.cjs`（不屬於專案，是本次驗證用的臨時工具）。

### 測試涵蓋範圍

**`selftest.html`（單元，244 項）**：`parse.js`（輸入解析、CSV 引號與跳脫、分隔符號偵測、標題判斷、
檔名處理、序號產生、UTF-8/UTF-16/Big5 解碼、`clampNumber`）、`qrkit.js`（版本自動選擇、
容量溢出、靜區運算、Canvas 實際畫素與模組矩陣抽樣比對、含文字算繪、縮放算繪、SVG 輸出與 XML 跳脫）、
**`barcode1d.js`（EAN-13／UPC-A 檢查碼與防護列、L/G 奇偶結構、三種錯誤拒絕；
UPC-E 的奇偶結構（E = EAN_G、O = EAN_L）、6/7/8 位三種輸入長度得到相同 bits、
展開與壓縮的往返；Code 128 長度與符號結構、停止符號、控制字元與非 ASCII 拒絕；
一維幾何、靜區比例、畫素抽樣、SVG 輸出）**、
**`datamatrix.js`（符號尺寸與正方形、矩陣只含 0/1 且不含靜區、L 形與時序圖案、
layout 全部欄位與公式、Canvas 抽樣比對、SVG 尺寸與 XML 轉義、容量錯誤）**、
**`pdf417.js`（rows/cols 範圍、`moduleCols = 17×cols+69`、每列起始／停止圖案、
矩陣矩形性、build 的決定性、computeLayout 保持長寬比、Canvas 抽樣比對、SVG、容量錯誤）**、
`zip.js`（CRC32 已知值、ZIP 簽章、Blob 輸出）、`canvas.toBlob` PNG 路徑。

**`apptest.html`（整合，以 iframe 驅動真實 `Huh-BarCode.html`，358 項）**：啟動與初始狀態、
輸入→編碼→繪製（含 40 個模組的畫素抽樣比對）、容量溢出處理、CSV 匯入全流程
（真實拖放事件 → 對話框 → 欄位對應 → 取代匯入）、選項連動與尺寸、
**下載管線端到端**（真實 `buildEntry` 輸出 → 獨立解析 PNG IHDR / SVG / JPG 檔頭 /
WebP RIFF 容器 → 打包 ZIP → 用獨立撰寫的 ZIP 讀取器與獨立位元運算 CRC32 驗證）、
**WebP 能力偵測**、**一維條碼整合**（切換格式、EAN-13 自動檢查碼的顯示文字、錯誤標示、
畫素抽樣、PNG/SVG 下載、切回 QR 的迴歸）、
**四種新格式整合**（UPC-A／UPC-E／Data Matrix／PDF417：切換格式 → 編碼 →
卡片 canvas 實際繪製且有深色像素 → symbol.format 正確 → PNG/SVG 下載；
PDF417 另外驗證「保持長寬比、不撐滿 options.height、模組維持正方形」）、
**切換格式的預設尺寸（本次需求核心）**：一維 ↔ 二維互換時套用 500×200／300×300、
同種類互換不重設、`applySizePreset` 直接呼叫、回復預設鈕、容錯欄位只在 QR 可用、
以及尺寸欄位與鎖頭圖示的同步、
**「下載全部」的實際路徑**（呼叫使用者真正按的 `downloadAll()`，
再從伺服器的 **`/__saved/<檔名>`** 端點把產出的檔案讀回來驗證內容：單筆為合法 PNG、
多筆為含正確成員數的合法 ZIP；涵蓋全部 7 種格式）、
**直接存檔到 Downloads**（實際 POST 寫入後再用 `/__saved/` 讀回比對內容）、
**存檔路徑的「變更…」按鈕**（有伺服器時也可見、按鈕文字正確、自選資料夾的優先權高於 Downloads、
檔案確實寫進自選資料夾、「回復預設存檔位置」會清掉 `dirHandle` 並退回伺服器路徑、
以及按鈕的顯示／隱藏條件）、
列印路徑、持久化、清除。

> 測試執行前會先快照存檔資料夾的內容，跑完只刪除「這次新增、且檔名符合本工具輸出格式」
> （`NNN-*.png/jpg/webp/svg`、`qrcodes-*.zip`、`__apptest_*`）的檔案，
> **不會動到使用者自己放在 Downloads 裡的任何東西**。
> 存檔位置以伺服器 `/__status` 回報的 `downloadDir` 為準；
> 跑測試時建議用 `--download-dir` 指到專案內的測試目錄，避免在使用者的 Downloads 留下垃圾。

### 驗證**不**涵蓋什麼（重要）

- `verify_qr_decode.py` **只支援版本 1–4**（單一 RS 區塊）。版本 >4 會被標為
  `UNSUPPORTED` 並讓驗證失敗 —— 這是刻意的，但意味著**版本 5–40 的編碼正確性沒有被獨立驗證**。
  要擴充需補上各版本的碼字總數與 RS 區塊表。
- 遮罩選擇、Reed-Solomon 錯誤更正的正確性依賴 `qrcode-generator` 本身（社群廣泛使用），
  本專案的測試只驗證「資料能被正確讀出」。
- **有損格式（JPG／WEBP）壓縮後的可掃描性完全沒有驗證**，只能人工用手機掃。
- **沒有實機掃描器測試**。Data Matrix / PDF417 都只用 zxing-cpp（軟體解碼）與
  bwip-js（逐模組比對）驗證過，**沒有用硬體掃描器或手機 App 實掃**。
  特別是 Data Matrix 144×144 的交錯順序（見 §4 陷阱 26）只有文獻依據。
- **`verify_2d_decode.py` 對「多資料區 Data Matrix」（32×32 以上）沒有實作碼字取出順序**，
  因此那 5 筆無法獨立重算 RS 校正子，會標成 `SKIPPED`。它們仍然通過
  (a) 外框結構與 (c) zxing-cpp 端到端解碼。單一資料區符號（10×10 ~ 22×22）的校正子有完整驗證。
  **要補這一塊需要把 `dm_extract_codewords()` 改成先還原 `(mw*hor) × (mh*ver)` 的資料網格
  再套 placement 反函式**（作者試過 27 組座標對應 × 兩種位元順序仍未成功，可見不是單純的偏移問題）。
- **Data Matrix 只涵蓋正方形符號**（28 種尺寸），兩款長方形（18×8、36×12）
  在 `SQUARE_ONLY` 下永遠不會被選到；另外 4 款長方形（32×8、26×12、36×16、48×16）
  只有在 `SQUARE_ONLY = false` 時才會出現，目前沒有回歸測試守住它們。
- **PDF417 的高階壓縮與 bwip-js 不完全相同**（合法的不同選擇），
  與 bwip 逐模組相同的比率約 27%（40/150）；相同幾何下的比對才是強證據。
- **Data Matrix 與 bwip-js 只有 5 筆 144×144 因交錯順序不同**，其餘都能對上。
- 列印版面（`@media print`）只能用肉眼確認，沒有自動化。
- 拖放以外的手機／觸控行為、無障礙（a11y）沒有測試。
- `opencv` 的 `BarcodeDetector` 對 1D 條碼的參數很挑（實測需要 `scale=2`、四周留白 40px
  才穩定）。`verify_upc_opencv.py` 會自行搜尋參數組合，但若某筆怎麼都解不出來，
  它會**如實列為失敗**而不是當成通過。
- **最終裁判仍然是真實掃描器**：改動任何 `computeLayout` 的尺寸或靜區邏輯後，
  請務必用手機／掃描槍實際掃描一次。

---

## 6. 已知限制與技術債

| 項目 | 說明 | 嚴重度 |
| --- | --- | --- |
| **有損格式的可掃描性未被驗證** | JPG 與 WEBP 是有損壓縮，會在 QR 模組邊緣產生振鈴假影。`quality` 數值是經驗值，**沒有實測證據**，也沒有任何自動化方式能驗證「壓縮後仍可掃描」。要驗證只能人工用手機掃。 | 中 |
| 版本 5–40 未被獨立驗證 | 見上 | 中 |
| 「瀏覽器測試無法執行」時容易被誤判為通過 | 若在無法啟動 Chrome 的環境（例如受限沙箱、子代理）只跑了語法與 Python 驗證，**就不能宣稱前端行為已被驗證**。曾有一次子代理實作了 WEBP 卻無法執行 `run-browser-tests.cjs`，它的 20 項新斷言從未跑過。**在這種情況下請明確標示「未實測」，並交由能啟動瀏覽器的環境補驗。** | 中 |
| **測了「元件」卻沒測「使用者按的那顆按鈕」** | 一維條碼上線後，「下載全部」對 EAN-13 / Code 128 完全無效。原因是 `downloadAll()` 內用 `item.qr` 判斷可下載項目（一維的結果在 `item.symbol`），而測試只驗證了 `buildEntry()`（單筆產生）就以為下載路徑沒問題。<br>**教訓：新增格式或功能時，測試要從「使用者實際操作的入口」進去**（按鈕、事件），而不是只測它內部呼叫的函式。 | 中 |
| 左欄非 QR 格式的縮圖是 `mulberry32` 產生的裝飾圖 | 不是真的編碼結果；README 有註明 | 低 |
| `previewOptions` / `downloadOptions` 已統一由 `renderOptions()` 產生 | 已修，但新增選項時仍要記得兩條路徑共用同一份 | 低 |
| `state.items` 為全部項目的陣列，數千筆時每次 `enqueueVisibleCards()` 都掃描全部 | 目前可接受（rect 讀取很快），若日後支援數萬筆需改為索引區間 | 低 |
| 沒有 `package.json` / 建置流程 | 刻意如此（零依賴）；測試全靠 `node tools/*.cjs` | 低 |
| 沒有 CHANGELOG / 專案層 LICENSE | 授權資訊在 `assets/js/vendor/LICENSE-qrcode-generator.txt` | 低 |
| `csvState` 的欄位是同一個物件事後擴充 | 已補齊宣告，但仍是隱性耦合 | 低 |

---

## 7. 如何新增功能

### (a) 新增一維條碼格式（已加過 UPC-A / UPC-E，可照抄；下一個例如 EAN-8、GS1-14）

`barcode1d.js` 已經是為此設計的：加一個編碼函式、註冊到 `ENCODERS` 即可。

1. 在 `barcode1d.js` 寫 `encodeXXX(value)`，回傳
   `{ format, bits, text, modules }`（`bits` 是 '0'/'1' 字串，不含靜區）。
   內容不合法時 `throw new Error('...')` —— 訊息會直接顯示在錯誤卡片上，請寫給使用者看。
2. 註冊到 `ENCODERS`，並在 `QUIET_ZONES` 加上該格式規範要求的左右靜區模組數。
   別忘了也 export 出去（`tools/gen-testdata.cjs` 與 selftest 會用到編碼函式與檢查碼函式）。
3. `app.js` 的 `SUPPORTED_FORMATS` 加一筆 `{ label, kind: '1d' }`，
   `FORMAT_CATALOG` 把該項目的 `thumb` 改成真實縮圖並在 `thumbMarkup()` 加一個分支。
   **不需要**改繪製、預覽、下載、ZIP 或列印的任何程式碼 —— 那些都已經按 `item.symbol` 分派。
4. `Huh-BarCode.html` 的格式按鈕會自動啟用（`renderFormatList` 依 `SUPPORTED_FORMATS` 決定）。
5. 測試：`tools/gen-testdata.cjs` 加測資（**檢查碼一律用編碼器算，不要手寫**，本專案踩過兩次）、
   `tools/verify_barcode1d.py` 加對應解碼器、`tools/selftest.html` 加單元測試、
   `tools/apptest.html` 加整合測試。
6. 更新 README 的格式表與測試數字。

### (a1b) 新增二維條碼格式（已加過 Data Matrix / PDF417，可照抄）

二維模組的契約比一維多一點，但仍然是同一個介面：

1. 新增 `assets/js/xxx.js`（ES5 IIFE，掛在 `window.XXX`），提供
   `build(text)` / `minViableSize(symbol)` / `computeLayout(symbol, opts, scale)` /
   `drawToCanvas(canvas, symbol, opts, scale)` / `renderCanvas(symbol, opts)` / `buildSvg(symbol, opts)`。
   `computeLayout` 必須回傳**與 `qrkit.js` 完全相同的欄位**
   （`W / H / totalHeight / ex / ey / showText / caption / fontSize / bandHeight`），
   `app.js` 直接使用這些欄位。
2. `symbol` 至少要含 `format`、`cols`、`rows`、`matrix`（**不含靜區**、值為 0/1）、`text`；
   建議再提供 `sizeText` 給中繼資訊列顯示。
3. **模組必須是正方形**。若符號本身不是正方形（例如 PDF417），
   `computeLayout` 要自己保持長寬比並決定畫布高度（見 `pdf417.js`），
   否則圖形會被拉伸到掃描器讀不出來。若某個格式允許長寬差異很大的符號
   （例如 Data Matrix 的長方形符號），最簡單的做法是**只產生正方形的符號**
   （見 `datamatrix.js` 的 `SQUARE_ONLY`）。
4. `app.js` 的 `SUPPORTED_FORMATS` 加一筆 `{ label, kind: '2d' }`
   （必要時加 `keepAspect: true` 讓摘要顯示「自動保持比例」）；
   `moduleFor(format)`、`encodeItem()` 與 `thumbMarkup()` 各加一個分支。
5. `Huh-BarCode.html` 檔尾加 `<script src="assets/js/xxx.js"></script>`（**必須在 `app.js` 之前**）。
6. 驗證方式比照 Data Matrix / PDF417：
   `tools/gen-testdata.cjs` 輸出模組矩陣、`tools/verify_2d_decode.py` 做
   結構 + Reed-Solomon 校正子 + 端到端解碼三層驗證。

> **最有效的除錯手段是「用獨立解碼器解回來」**。開發 Data Matrix 與 PDF417 時，
> 各自都靠 zxing-cpp 抓出好幾個肉眼絕對看不出來的錯誤
> （C40/Text 的 base-40 打包、EDIFACT 尾端碼字數、RS 交錯順序）。見 §5。

### (a2) 新增下載格式

> **WEBP 已經實作完成**，可以直接參考既有程式碼，不需要重做。
> 以下清單是根據「實際加過一次 WEBP」的經驗修正過的版本 ——
> 原本只寫「改一個地方」，但那是**低估**的：核心邏輯確實只有一處，
> 周邊（UI 選項、文案、文件、能力偵測、測試）少改一項就會不一致。

**核心（真的只有一處）**

1. [`assets/js/app.js`](assets/js/app.js) 的 `DOWNLOAD_FORMATS` 加一列。
   因為 `downloadSingle()` 與 `buildEntry()` 都只透過 `formatInfo()` / `extOf()` 查這張表，
   改這一列就同時涵蓋「單筆下載」與「批次 ZIP」兩條路徑：
   ```js
   webp: { ext: 'webp', mime: 'image/webp', quality: 0.95, label: 'WEBP' },
   ```

**周邊（容易漏掉，請逐一確認）**

2. [`Huh-BarCode.html`](Huh-BarCode.html) 的 `#optFormat` 加 `<option value="webp">`。
3. [`Huh-BarCode.html`](Huh-BarCode.html) 的 `<meta name="description">` 也要更新（很少人會想到）。
4. [`README.md`](README.md) 有**兩處**格式清單：功能表與選項說明表。
5. **能力偵測**：`canvas.toBlob()` 存在不代表支援該格式 —— 不支援時它回 `null`
   而不是丟錯。若不做偵測，**單筆只壞一筆，批次會整批失敗**。
   本專案的做法見 `detectWebpSupport()`：啟動時實際產生一個 1×1 的圖來確認，
   不支援就把選項從 `#optFormat` 移除，並在 `state.webpSupported` 留下結果。
   新增其他格式時請比照辦理。
6. `README.md` 的「瀏覽器支援」章節要註明該格式的門檻可能晚於列出的版本。
7. [`tools/apptest.html`](tools/apptest.html) 的 `stepDownload()` 加驗證。
   本專案為 WEBP 寫了一個**獨立的 RIFF 容器解析器** `webpSize()`，
   直接讀檔頭取得尺寸而不依賴影像解碼，並涵蓋 VP8（有損）／VP8L（無損）／VP8X（擴充）
   三種區塊 —— 只處理其中一種，瀏覽器改採其他編碼方式時就會誤判。
8. 更新 [`README.md`](README.md) 與本文件的測試項數與基線表。

**關於有損格式的取捨**

`jpg` 與 `webp` 都是**有損壓縮**。QR Code 是黑白高對比的幾何圖形，
有損壓縮會在模組邊緣產生振鈴（ringing）假影，**理論上可能影響可掃描性**，
而本專案**沒有任何自動化方式能驗證這件事**（見 §6）。
`quality` 數值是經驗值，**沒有實測證據支持**；若要用於實體標籤，
請以手機實際掃描確認，或直接改用 PNG／SVG（無損）。

### (b) 新增一個選項（例如旋轉角度）

1. `app.js` 的 `DEFAULT_OPTIONS` 加欄位，並在 `mergeOptions()` 加上型別／範圍檢查。
2. `qrkit.js` 的 `computeLayout()` / `drawToCanvas()` / `buildSvg()` 實作效果
   （三個都要改，否則預覽／下載／向量輸出不一致）。
3. `app.js` 的 `renderOptions()` **不用改** —— 它是預覽與下載的共用來源，
   但欄位要記得加進去。
4. `Huh-BarCode.html` 加控制項；`app.js` 的 `syncOptionsToUi()` 與 `bindOptions()` 各加一段。
5. `tools/apptest.html` 加驗證。

> **若要新增的是「尺寸／格式相關」的預設行為**，記得看 `app.js` 的
> `SIZE_PRESETS` 與 `applySizePreset()`：目前切換格式種類（1d ↔ 2d）時會套用
> 該種類的預設尺寸與長寬鎖定狀態，而同一種類內互換不會重設。

### (c) 在 QR Code 中央加 Logo（較大工程）

需要改的地方：`qrkit.js` 的 `computeLayout`（保留區幾何，要與整數邊界對齊）、
`drawToCanvas`（深色模組 `fill()` 之後）、`buildSvg`（目前只輸出 rect + 單一 path，需新增
`<image>`）；`app.js` 的 `DEFAULT_OPTIONS`、`syncOptionsToUi`、`bindOptions`、`renderOptions`、
`downloadSingle`、`buildEntry`；`Huh-BarCode.html` 控制項。

**務必注意的陷阱**：

- Logo 遮住的是**QR 的資料模組**，會降低可讀性。可遮蓋比例與容錯等級的關係需要先決定策略
  （一般建議遮蓋面積 ≤ 容錯能力，例如容錯 H 約 30%）。
- `drawImage()` 是同步的，但 `Image` 解碼是**非同步**的；需要一個「圖片就緒」狀態機，
  否則第一次繪製會拿到空白圖。
- 每一筆下載都會重建 canvas，Logo 圖片需要快取（`Image` 物件或 `ImageBitmap`）。
- **千萬不要把圖片的 data URL 存進 `state.options`**：會撐爆 `localStorage` 配額，
  而且 `persist()` 失敗時只會提示一次、設定從此不再保存。
- SVG 內嵌 base64 會讓 ZIP 檔暴增，考慮改用外部檔案或限制尺寸。
- **沒有自動化方式能驗證「加上 Logo 後仍可掃描」**，一定要人工用手機掃描確認。

### (d) 新增輸入方式

`parse.js` 是刻意不碰 DOM 的，新增解析邏輯請加在那裡，並在 `tools/selftest.html`
補上單元測試；UI 端的串接放在 `app.js`。

---

## 8. 建議的後續方向

依價值排序：

1. **擴充 `verify_qr_decode.py` 到版本 5–40**（多 RS 區塊需要去交錯）。
   目前最大的驗證盲點。
2. **多行文字標籤**：目前 `drawToCanvas` 的說明文字只有單行並以 `…` 截斷，
   實體標籤常需要兩行。
3. **`localStorage` 容量策略**：輸入很長時會超過配額，可考慮只保存選項、不保存輸入。
4. **左欄尚未實作的格式**：GS1-14、EAN-8、Aztec。EAN-8 可以照 `barcode1d.js` 的
   UPC-A 模式加（樣式表已經有了）；Aztec 需要新的編碼引擎。
   Data Matrix 的**長方形符號**（ISO 21471 的 DMRE 也一起）若要支援，
   得同時改 `datamatrix.js` 的 `SQUARE_ONLY` 與 `computeLayout`（保持長寬比）。
5. **Web Worker**：數千筆時編碼仍在主執行緒（雖然分批），可移到 Worker 進一步避免卡頓。
6. **Data Matrix 的 144×144 交錯順序**：目前照 ISO 16022 Annex G.2（由第 1 區塊開始），
   與 ZXing／libdmtx 相同；bwip-js／Zint 用的是「由第 9 區塊開始」的業界慣例。
   兩者都是合法符號且 zxing-cpp 都解得開。若實機掃描器遇到相容性問題，
   `datamatrix.js` 的 `addErrorCorrection()` 留有單一開關（`ecSlot`）可切換。

---

## 9. 環境與協作備註

### 版本控制

本專案**隨附**一個 git repo（`main` 分支，基線提交為
`baseline: QR Code 批次產生器`，之後有一次功能與文件提交）。

> ⚠ 如果你手上的是一份**不含 `.git` 的複製**（例如別人只複製了檔案），
> 那就沒有版控可言，`git status` 會直接失敗。這種情況下請先自行初始化：
> `git init -b main && git add -A && git commit -m "import"`，
> 否則後續改壞了無法回溯。

若你需要修改作者資訊：

```bash
git config user.name "你的名字"
git config user.email "你的信箱"
```

（目前是 repo 層級的佔位身分 `QR Code Studio Dev <dev@localhost>`，不是全域設定。）

`tools/out/` 已列入 `.gitignore`（可重新產生的測試輸出）；
文件用的截圖放在 `docs/screenshots/`，**有進版控**，並可用
`node tools/run-browser-tests.cjs --shots docs/screenshots` 重新產生。

### DSH 沙箱環境的注意事項

如果你在 DSH（DeepSeek Harness）的沙箱內工作，會遇到這幾件事：

1. **Chrome / Edge 無法在受限模式下啟動**。它需要建立具名管道（Mojo IPC），
   受限模式會直接拒絕，症狀是
   `FATAL:mojo\...platform_channel.cc Check failed: 存取被拒`。
   瀏覽器測試必須在**不受限（danger-full-access）**模式下執行。
2. **`tools/serve.cjs` 需要在背景持續執行**，而 `apptest.html` 因為跨 iframe 存取
   同源限制，**必須以 `http://` 開啟**（`file://` 的 iframe 屬不透明來源）。
   `Huh-BarCode.html` 本身則 `file://` 即可。
3. **子行程可能無法寫入本專案資料夾**（`node` / `python` / `pwsh` 都會 `EPERM`）。
   症狀是 `node tools/gen-testdata.cjs tools/out` 失敗，但 harness 自己的
   檔案編輯工具卻寫得進去。根因是沙箱的寫入授權是以一個 capability SID
   （`S-1-4-*`）的形式授予的，而這個資料夾在授權生效前就存在、沒有繼承到它。
   變通方式（三選一）：
   - 把輸出目錄改到可寫的位置：`node tools/gen-testdata.cjs <可寫路徑>`（**最簡單**）；
   - 用 harness 的檔案工具寫入（不適用於需要由程式產生的檔案）；
   - 用**不受限（danger-full-access）**模式執行該指令。
   讀取不受影響。
4. **`tools/serve.cjs` 的存檔位置在專案之外**（使用者的 Downloads）。
   在受限模式下，寫到工作區以外一定會被拒絕；測試時請用
   `--download-dir` 指到專案內的可寫目錄。

### 本次專案歷程中修過的環境問題（供參考）

- **工作區資料夾缺少 `WRITE_OWNER`**，導致沙箱完全無法在裡面執行任何指令
  （連 `Get-ChildItem` 都失敗，錯誤訊息是
  `SetNamedSecurityInfoW failed (Win32 5): grantWrite(...)`）。
  已用 `diagnose-windows-sandbox-acl` 修復，並保留備份與還原指令於
  `C:\DeepSeekHarness-Dev\dsh-acl-recovery\`。
- **修好之後讀取恢復，但子行程寫入仍然 `EPERM`**（見上面第 3 點）。
  這是同一個根因的另一半：沙箱的 capability SID 授權沒有傳到既有的子目錄，
  而那個授權只有沙箱自己能在工作階段開始時建立。
  因此本專案的所有驗證指令在需要寫檔時，都是以不受限模式執行。
