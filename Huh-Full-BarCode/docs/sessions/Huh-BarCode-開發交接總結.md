# Huh-BarCode — 開發交接總結（兩個 Session 合併索引）

> ⚠ **本文件是「補充索引」，不是主要接手文件。** 主要接手文件就在專案根目錄：
>
> | 文件 | 用途 |
> |---|---|
> | `接手開發用.md` | 環境、路徑、DSH 知識、搬移紀錄、待辦 |
> | `DEVELOPMENT.md` | 架構、設計決策、已修陷阱、驗證基線、技術債、後續方向 |
> | `README.md` | 使用者功能全貌 |
>
> 本文件只負責一件事：**把兩個 DSH session 對應到這個專案**，並記錄 session 層面的事實。

---

## 1. 專案位置（已更正）

| 用途 | 路徑 |
|---|---|
| **目前位置（正確）** | `C:\Users\user\Documents\deepseek-harness\Auto-Project\Huh-Full-BarCode` |
| 舊位置（已失效，勿用） | `C:\DeepSeekHarness-Dev\Racks-Num-2D\Huh-Full-BarCode`（2026-11-18 已搬走） |

> 專案是 Git repo；條碼輸出預設到 `%USERPROFILE%\Downloads`；驗證用的 `zxingcpp 3.1.1` 放在**專案父層**的 `.pydeps`（`Auto-Project\.pydeps`）。

---

## 2. 專案資料夾實際內容（本總結已核對）

### 2.1 檔案結構

```
Huh-Full-BarCode/
├── 啟動.bat                     雙擊啟動（開瀏覽器、自動建存檔資料夾）
├── Huh-BarCode.html             主頁面（#demo 可看示範）
├── README.md                    使用說明
├── DEVELOPMENT.md               開發者接手文件（架構/決策/陷阱/驗證/待辦）
├── 接手開發用.md                 環境/路徑/DSH 知識/搬移紀錄/待辦
├── .gitignore
├── assets/
│   ├── css/styles.css
│   └── js/
│       ├── vendor/qrcode-generator.js   QR 編碼引擎（MIT，已內嵌）
│       ├── parse.js                     輸入解析 / CSV / 編碼偵測
│       ├── qrkit.js                     QR 產生與繪製
│       ├── datamatrix.js                Data Matrix ECC200
│       ├── pdf417.js                    PDF417
│       ├── barcode1d.js                 UPC-A / UPC-E / EAN-13 / Code 128
│       ├── zip.js                       ZIP 打包（自製，STORE）
│       └── app.js                       介面邏輯與事件綁定
├── samples/demo.csv              範例 CSV（中文、Emoji、引號欄位等）
├── docs/
│   ├── screenshots/              app*.png、selftest.png、apptest.png（可重新產生）
│   └── sessions/                 本文件所在
└── tools/
    ├── serve.cjs                 本機伺服器（+ /__status、/__save、/__saved/）
    ├── run-browser-tests.cjs     以 CDP 跑瀏覽器測試
    ├── check-scope.cjs           IIFE 作用域重複宣告檢查
    ├── selftest.html             瀏覽器單元測試（244 項）
    ├── apptest.html              瀏覽器整合測試（358 項）
    ├── gen-testdata.cjs          產生測試資料
    ├── verify_qr_decode.py       獨立 QR 解碼驗證
    ├── verify_barcode1d.py       獨立一維解碼驗證
    ├── verify_upc_opencv.py      OpenCV 真實影像解碼 UPC/EAN
    ├── verify_2d_decode.py       獨立 Data Matrix/PDF417 結構+RS+解碼
    ├── verify-rendered.cjs       端到端：下載的 PNG → zxing-cpp 解回文字
    └── out/                      測試輸出（未進版控，可重新產生）
```

另有 `FL-Label.doc`、`FL-Label-Ally-Sample.doc`（業務樣本標籤檔，非程式碼）。

### 2.2 條碼格式

**已實作（7 種）**：QR Code、Data Matrix、PDF417、UPC-A、UPC-E、EAN-13、Code 128。
**保留版面但未實作（3 種）**：GS1-14、EAN-8、Aztec。

### 2.3 關鍵事實（摘自專案文件）

- 純前端、零執行期依賴、無 npm/建置；全部 `<script>` 載入（非 ES 模組），`file://` 也可開。
- 切換格式自動套用預設尺寸：**1D → 500×200、2D → 300×300**；**PDF417 保持長寬比**（高度由寬度決定）。
- 存檔優先序：**自選資料夾（「變更…」按鈕）→ 伺服器直寫 Downloads → 瀏覽器下載**。
- 驗證基線（`DEVELOPMENT.md` §5）：瀏覽器測試 **602**（apptest 358 + selftest 244）、一維 **1648/1648**、OpenCV **1429/1429**、2D **26/31**（5 筆 SKIPPED）、端到端 **10/10**。
- 維修聯絡：Wilson Ho — 62080195。

---

## 3. 兩個 session 的身分

| | Session A | Session B |
|---|---|---|
| session id | `session-02631cba-c752-4647-989b-6ae6bf7377d4` | `session-03b708ad-0d6b-4b26-9ed9-b05e26f65921` |
| 建立 | 2026-10-16 | 2026-11-22 |
| 標題 | 「Huh-BarCode 條碼功能改進」 | 「條碼功能改進(1)」→「條碼增加2D功能」 |

**關係**：兩段開頭貼的是**完全相同**的需求（新增 Data Matrix/PDF417/UPC-A/UPC-E＋1D/2D 尺寸預設＋啟動.bat 下載路徑），是**同一個專案的前後兩段**，因跨機同步與 session 修復而拆開。

**重要提醒**：子代理（PDF417、Data Matrix、瀏覽器測試、2D 驗證器）的完整報告在**兩段重複出現**，是拆開時的回放殘留，**不是兩份獨立工作**，接手時不要被重複內容誤導。

---

## 4. 接手時的正確閱讀順序

1. `接手開發用.md` — 先讀，搞懂環境與路徑（尤其「`.pydeps` 在父層」）。
2. `DEVELOPMENT.md` — 架構（§2）、設計決策（§3）、陷阱（§4）、驗證基線（§5）、技術債（§6）、後續方向（§8）。
3. `README.md` — 功能全貌與使用者視角。

---

## 5. Session 層面的備註（專案文件未單獨標明的部分）

1. **Session B 後半轉向 DSH 基建**，與本專案無關：delete conversation UI、`dsh-plugin-compat-sync`、`.stignore` 衝突檔、跨機同步。這些另有 `default-workspace` 的 session（`session-341db1a9`、`session-aba42888`）與工作區 `Tailscale-Syncthing-對照清單.md` 紀錄。
2. 開發過程中的子代理驗證數字（136/136、385/385、313、116 等）與「尚未被驗證覆蓋」清單，在定稿後已由 `DEVELOPMENT.md` §5「驗證不涵蓋什麼」與 §6「已知限制與技術債」吸收整理，故不重複。
3. 兩個 session 的完整歷程摘錄（含子代理報告全文）在 `default-workspace\tools\out\huh-barcode-extract.txt`，需要考古時可查。

---

## 6. 產生紀錄

- 本總結由 DSH root agent 於 2026-11-28 產生。
- 參考來源：兩個 session 日誌 ＋ 專案資料夾 `Huh-Full-BarCode` 內的 `接手開發用.md` / `DEVELOPMENT.md` / `README.md` 及實際檔案結構。
- 本檔存放於專案 `docs/sessions/`（對應 `接手開發用.md` §8 待辦「匯出舊對話永久保存」）。
