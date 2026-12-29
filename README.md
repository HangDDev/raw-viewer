# Raw Viewer

**快速的 RAW 選片檢視器** ｜ A fast RAW culling viewer built with Tauri v2 + React + TypeScript

[繁體中文](#繁體中文) ｜ [English](#english)

---

## 繁體中文

### 專案簡介

Raw Viewer 是一套為**專業選片流程**設計的桌面 RAW 瀏覽器。它不做修圖，只把「開圖 → 判斷 → 標記 / 隔離」這件事做到極快：直接從 RAW 容器抽出內嵌預覽，透過雙級渲染與磁碟快取讓 61MP 的照片在數十毫秒內出現；星等與顏色標籤以無損 splice 寫入 XMP sidecar，**原始 RAW 檔永遠不被修改**。

### 下載與安裝

**Windows 64 位元**使用者只要下載最新版的 `raw-viewer_x.x.x_x64-setup.exe`，雙擊就能安裝：

👉 **[下載最新版本](https://github.com/HangDDev/raw-viewer/releases/latest)**

- 安裝採 **per-user** 方式，不需要管理員權限，也不會更動系統目錄。
- 首次執行若出現 Windows SmartScreen 提示，點「**其他資訊 → 仍要執行**」即可；原因是安裝檔尚未購買程式碼簽章憑證，並非檔案有問題。
- 程式內建自動更新：啟動後在背景檢查新版本，發現新版本會在狀態列右下角顯示「有新版」按鈕（不中斷選片），點擊即可查看更新說明並安裝；無新版本時點擊版本號可隨時手動檢查，安裝完成會自動重新啟動。
- 系統需求：Windows 10 / 11（64 位元）＋ WebView2（Windows 10 若缺少元件，安裝程式會自動補上）。
- macOS / Linux 目前**沒有**預先編譯的安裝檔，請參考下方「本地開發」自行建置。

### 核心特性

- **雙級渲染（fast / full）** — 內嵌預覽 ≥ 目標長邊時直接取用，否則以 `fast_image_resize` 降採樣（開發模式下 61MP 約 52ms）。快速層永遠先畫，原圖在背景升級後才替換；縮放座標以感測器像素為基準，換層時畫面不會位移。
- **RVTH2 磁碟快取** — 記憶體（100 筆 / 32MB）+ 磁碟 LRU（512MB）雙層，快取檔以 42 bytes 表頭記錄方向、感測器尺寸、EXIF 拍攝參數與 JPEG 本體；縮圖以單一 binary IPC frame 批次回傳（`[u32 jsonLen][json][jpegs…]`），避開 WebView 的連線數上限。
- **無損 XMP 寫入** — 以 `roxmltree` 取得節點位元組區間後做 byte-splice，保留 `crs:`、`dc:subject`、未知命名空間、`xpacket` 與 padding；解析失敗即拒絕寫入，寫入採原子改名。
- **高光 / 陰影溢出警告** — `J` 開啟疊加遮罩（與照片共用同一個 CSS transform，縮放平移零位移誤差）。判定分級：三通道同時 ≥253 為純白死白（高亮品紅）、雙通道偏色（黃／品紅／青）、**單通道 ≥253 也獨立標記**（紅橙／黃綠／亮藍），三通道 ≤2 為死黑；側欄直方圖同時顯示高光溢出、陰影溢出與任一通道溢出百分比。
- **峰值對焦（Focus Peaking）** — `P` 以 Sobel 邊緣偵測高亮合焦區域，紅／綠／藍三色與低／中／高靈敏度即時切換（`45 / 80 / 130` 梯度門檻），取樣長邊 2048px、僅在 Worker 內運算。
- **虛擬膠片條** — 只渲染視窗內可見的縮圖，數千張也能流暢滾動；當前照片以 2px 純白邊框標示，底部中央膠囊手柄可折疊。
- **隔離與復原** — 同磁碟區 `fs::rename` 搬移到 `_Rejected/`（含 sidecar，5 次重試以避開 Windows 檔案鎖），支援多層 undo stack；位於隔離目錄時會自動停用隔離動作。
- **布林篩選表達式** — 零依賴遞迴下降解析器（`NOT > AND > OR`），星等／顏色按鈕支援 `Shift` 連選並按需顯示群組連接切換；進階條件輸入框預設收折（按 `/` 或點「進階」展開），支援中英文條件（例如 `>= 4 且 紅色`、`未評 或 無色`、`非藍色`）與錯誤定位。
- **雙圖同步對比（Split-View）** — `C` 以當前照片為左側基準、自動把右側推進到下一張（末尾則改用上一張），兩側共享**同一份感測器像素倍率**與歸一化平移，同尺寸照片達 1:1 像素對齊；焦點側以頂部亮條與「焦點」標籤標示，支援 `\` 切換左右焦點、同步開關、`Shift+C` 互換、頂部中央控制列「設為基準」，以及左右外角獨立星等／色標與鍵盤歸屬；中央分隔條支援滑鼠拖曳與鍵盤調整比例（15%–85%），雙擊或按 `Enter` 回復 50/50。
- **CR3 全解析度預覽** — 除了 ~1620×1080 的 `PRVW`，還會沿著 Canon 的媒體軌道（`CCTP`／`CCDT` → `stbl` 取樣表）取出真正的全解析度 JPEG，100% 檢視就是 1:1 像素；少數機身把該軌道存成 HEIF／HDR PQ 時會自動退回 `PRVW`，不會出現黑畫面。
- **真 RAW 感測器直方圖（按 `R` 鍵）** — 需要時才解出感測器原始馬賽克（45MP 約 0.4–1.5 秒），以線性 1024 bin 呈現三通道分布、實測高光溢出比例與「0.1% 像素觸白前還能再加多少 EV」；EV 補償滑桿全部在前端換算，拖曳即時反應、雙擊歸零。分析結果快取最近 4 張，關閉時對翻頁速度毫無影響。
- **一鍵送修** — 工具列右側的送修按鈕會自動辨識已安裝的 Lightroom Classic、Photoshop、Capture One、DxO PhotoLab（Windows 登錄檔 `App Paths` 加上常見安裝目錄），主按鈕直接顯示送出張數與目標程式（如「送修 12 張 · LrC」），避免盲目整批搬移。下拉選單可切換「目前篩選結果」（預設）、「全部未隔離照片」或「目前照片」，也能用「選擇其他程式 (.exe)…」指定可攜版或其他軟體；送出前會先等所有星等與色標寫入 XMP。
- **Lightroom 只匯入這次送出的照片** — 交給 Lightroom Classic 時，這批照片（連同同名 `.xmp`）會先瞬移到同資料夾的 `_Selected` 子資料夾再開啟，匯入視窗因此只列出這次的選片；修完或誤按時，可在送修選單或空目錄恢復畫面一鍵「還原 `_Selected` 照片回原資料夾」。Photoshop、Capture One、DxO PhotoLab 這類支援多檔參數的軟體則直接收到完整清單，不會移動任何檔案。
- **快捷鍵速查表（按 `?` 鍵）** — 暗色卡片一次列清楚 4 組按鍵（瀏覽與縮放、篩選與評級、專業檢視、送修與介面），按 `?` 或 `Esc` 關閉；狀態列右下角也有一個低調的 `?` 按鈕。
- **檢視側欄** — 預設收合以保留最大看圖畫面（按 `H` / `I` 隨時展開），包含直方圖（2× 背板解析度）、EXIF 拍攝參數（快門／光圈／ISO／焦距／尺寸）與目前標記。
- **自動更新** — 啟動後靜默檢查 GitHub Releases，有新版本時僅在狀態列右側顯示低調的「有新版」按鈕，不中斷選片流程；點擊後才開啟排版清楚的更新說明卡片並於安裝完成後自動重啟。離線或連不上 GitHub 時完全靜默；點擊版本號可隨時手動檢查更新，Release 正文與更新卡片說明皆自動取自 `CHANGELOG.md`。

### 支援格式

`ARW`、`CR2`、`CR3`、`NEF`、`DNG`、`RAF` 與 `JPG`（含 `.jpeg`）。
預覽抽取為自製輕量容器解析（TIFF IFD 走訪含 BigTIFF / SubIFD、CR3 ISO-BMFF `PRVW` box 與 `CCTP`／`CCDT` 全解析度軌道、RAF 表頭位移、JPEG SOF 解析）。翻頁流程不做 RAW demosaic；只有按下 `R` 開啟感測器分析時才會解碼原始馬賽克。

### 快捷鍵

| 按鍵 | 動作 |
| --- | --- |
| `←` / `→` | 上一張 / 下一張 |
| `Home` / `End` | 第一張 / 最後一張 |
| `1` – `5` | 設定星等 |
| `0` | 清除星等 |
| `6` `7` `8` `9` | 紅 / 黃 / 綠 / 藍標籤 |
| `` ` `` | 清除顏色標籤 |
| `X` / `Delete` / `Backspace` | 隔離目前照片到 `_Rejected/` |
| `Ctrl` + `Z` | 復原上一次隔離 |
| `/` | 展開進階篩選條件表達式（支援中英文條件） |
| `Esc` | 重設篩選（更新卡片或速查表顯示時為關閉視窗；對比模式中為退出對比） |
| `C` | 開啟 / 關閉雙圖同步對比 |
| `Shift` + `C` | 對比模式中互換左右基準圖 |
| `\` | 對比模式中切換左右焦點 |
| `O` | 開啟資料夾 |
| `H` | 展開 / 收合右側檢視面板 |
| `I` | 展開 / 收合右側檢視面板（與 `H` 相同） |
| `J` | 高光溢出 / 陰影溢出警告 |
| `P` | 峰值對焦（紅／綠／藍與低／中／高可切換） |
| `R` | 真 RAW 感測器直方圖與 EV 補償（雙擊滑桿歸零） |
| `?` | 快捷鍵速查表（按 `?` 或 `Esc` 關閉） |
| 送修 ▾（工具列） | 送到修圖軟體：目前篩選結果／全部未隔離照片／目前照片（Lightroom 會經 `_Selected` 中轉） |
| `F` | 展開 / 收合膠片條 |
| `Z` | Fit ↔ 100%（檢視區） |
| 滾輪 / 拖曳 / 雙擊 | 以游標為中心縮放 / 平移 / 切換 Fit 與 100% |
| `Shift` + 點擊芯片 | 連選範圍 |

### 系統需求

- Node.js 20+、Rust 1.80+（`edition = 2024`）
- Windows 10 / 11（64 位元，WebView2）
- 目前僅提供 **Windows x64** 的預先編譯安裝檔，並在 Windows 11 + WebView2 實機驗證；macOS / Linux 需自行建置（程式本體跨平台，但修圖軟體偵測僅支援 Windows）

### 本地開發

```bash
npm install            # 安裝前端依賴
npm run tauri dev      # 開發模式：Vite (1420) + Rust 熱重載
```

打包發佈版（安裝檔輸出於 `src-tauri/target/release/bundle`）：

```bash
# createUpdaterArtifacts 已開啟，本機打包必須提供簽名私鑰（可給檔案路徑）
$env:TAURI_SIGNING_PRIVATE_KEY = "$env:USERPROFILE\.tauri\raw-viewer.key"
npm run tauri build
```

### 自動更新與發佈

應用程式啟動約 2.5 秒後會靜默讀取 `https://github.com/HangDDev/raw-viewer/releases/latest/download/latest.json`，發現新版本時在狀態列右下角顯示「有新版」按鈕而不打擾看圖；點擊後才開啟更新卡片（版本號、排版後的更新說明、下載進度），按下「立即更新」才會下載、驗簽、安裝並自動重啟，「稍後再說」則收起視窗保留提示按鈕。離線、GitHub 無法連線或尚未發佈 Release 時完全靜默。

發佈新版本（GitHub Actions 會自動編譯並建立 Release）：

```bash
# 1. 同步提升三處版本號：package.json / src-tauri/Cargo.toml / src-tauri/tauri.conf.json
# 2. 提交後打標籤推送，工作流程即被觸發
git commit -am "chore: release v1.0.1"
git tag -a v1.0.1 -m "Raw Viewer v1.0.1"
git push origin main --tags
```

`.github/workflows/release.yml` 會用 `tauri-apps/tauri-action@v1` 在 `windows-latest`（x64）建置（目前發佈矩陣只有 Windows x64），並上傳 NSIS 安裝檔、`.sig` 簽章與 `latest.json`（`releaseDraft: false`、`uploadUpdaterJson: true`、偏好 NSIS 安裝檔以便免提權更新）。

倉庫需要設定以下 Secrets（`Settings → Secrets and variables → Actions`）：

| Secret | 內容 |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | `~/.tauri/raw-viewer.key` 的完整內容（含 `untrusted comment:` 首行） |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 金鑰密碼；若為無密碼金鑰可留空或不建立 |

> 私鑰遺失即無法再簽署更新，已安裝的使用者將無法自動升級，請務必離線備份 `raw-viewer.key`。

### 測試與檢查

```bash
cd src-tauri
cargo test --lib              # Rust 單元測試
cargo clippy --all-targets    # Rust lint

cd ..
npm test                      # 前端 node:test（篩選器、分析數學、虛擬滾動、路徑判斷）
npx tsc --noEmit              # TypeScript 型別檢查
npm run build                 # 前端 production build
```

### 專案結構

```
raw-viewer/
├─ src/                       React 19 前端
│  ├─ components/             Viewer / Filmstrip / HistogramPanel / FilterBar / ExifCard …
│  ├─ hooks/                  預載、縮放平移、像素分析、篩選、面板開關
│  ├─ analysisWorker.ts       OffscreenCanvas 直方圖與溢出遮罩（Web Worker）
│  ├─ filterParser.ts         布林表達式解析器（含 node:test）
│  ├─ virtualWindow.ts        虛擬滾動視窗計算（含 node:test）
│  ├─ editorChoice.ts         送修目標選擇與精選片名單（含 node:test）
│  └─ api.ts                  Tauri IPC 封裝
├─ src-tauri/
│  ├─ src/preview/            TIFF / CR3 / RAF / JPEG 預覽抽取、EXIF、縮放
│  ├─ src/editors.rs          修圖軟體偵測（登錄檔 App Paths + 安裝目錄）與啟動
│  ├─ src/raw_analysis.rs     真 RAW 感測器取樣（線性直方圖）
│  ├─ src/thumb_cache.rs      RVTH2 記憶體 + 磁碟快取
│  ├─ src/scheduler.rs        固定 2 工作緒池、世代失效、背景暖機
│  ├─ src/xmp.rs              sidecar 無損 splice 寫入
│  ├─ src/reject.rs           `_Rejected/` 隔離與復原
│  ├─ examples/probe.rs       容器預覽診斷（`cargo run --example probe -- <file>`）
│  └─ tauri.conf.json         視窗、bundle 與 CSP 設定
└─ README.md
```

### 已知限制

- 溢出遮罩長邊上限 4096px（61MP 照片在 100% 檢視時約 1.46× 降採樣）。
- 部分 WebView2 版本的 Worker 無法讀取 `preview://`，此時直方圖會顯示錯誤（尚未實作 blob fallback）。
- 隔離的 undo stack 僅存於記憶體，關閉程式後清空。
- 縮圖磁碟格式為 `RVTH2`；從更早版本升級時舊快取會自動失效並重建一次。
- 不做 RAW 轉檔與修圖：感測器分析只用於直方圖判讀，不會輸出經去馬賽克處理的影像，也沒有鏡頭校正或色彩管理。
- 送修到 Lightroom Classic 採 `_Selected` 中轉：送出期間照片會暫時離開原資料夾（清單會自動重新整理），修完請用送修選單的「還原 `_Selected` 照片回原資料夾」搬回；其他軟體直接開啟檔案，不會移動任何東西。

### 授權

本專案以 **GNU 較寬鬆通用公眾授權條款 2.1 版或更新版本（LGPL-2.1-or-later）** 釋出，完整條文請見專案根目錄的 [`LICENSE`](./LICENSE)。

真 RAW 感測器分析使用了同為 LGPL-2.1 的 `rawler` 解碼引擎，因此本專案採用相容的 LGPL 授權；若你要再散布修改後的版本，請一併遵守 `rawler` 的授權要求。

---

## English

### What it is

Raw Viewer is a desktop RAW browser built for **fast culling**, not editing. It pulls the embedded preview straight out of the RAW container, renders it through a two-tier pipeline with disk caching (61 MP previews in tens of milliseconds), and writes ratings / colour labels into XMP sidecars with lossless byte splices — **the RAW file itself is never modified**.

### Download & Install

On **Windows 64-bit** just grab the latest `raw-viewer_x.x.x_x64-setup.exe` and double-click it:

👉 **[Download the latest release](https://github.com/HangDDev/raw-viewer/releases/latest)**

- The installer is **per-user**, so no administrator rights are needed and nothing outside your profile is touched.
- If SmartScreen warns you on first launch, choose **More info → Run anyway**; the installer simply is not code-signed yet.
- Updates are built in: a quiet background check shows a subtle "new version" badge in the status bar without interrupting culling; clicking it opens the release notes card and installs + relaunches on demand. Clicking the version badge checks manually.
- Requirements: Windows 10 / 11 (64-bit) with WebView2, which the installer adds automatically on Windows 10.
- macOS / Linux have **no** prebuilt installers yet; build from source with the steps below.

### Highlights

- **Two-tier rendering** — reuse an embedded preview when it is large enough, otherwise downsample with `fast_image_resize` (~52 ms for 61 MP in dev builds). The fast tier paints immediately and is upgraded in the background; zoom is expressed in sensor pixels, so a tier swap never moves the picture.
- **RVTH2 disk cache** — RAM (100 entries / 32 MB) plus a 512 MB on-disk LRU. A 42-byte header stores orientation, sensor size, EXIF shooting data and the JPEG payload; thumbnails travel as one binary IPC frame (`[u32 jsonLen][json][jpegs…]`) to bypass the WebView connection limit.
- **Lossless XMP writes** — `roxmltree` yields byte ranges that are spliced in place, preserving `crs:`, `dc:subject`, unknown namespaces, the `xpacket` wrapper and padding. A parse failure refuses the write; writes are atomic renames.
- **Highlight / shadow clipping warning** — `J` toggles an overlay that shares the photo's CSS transform (zoom and pan stay pixel-aligned). Pure white (all channels ≥ 253), two channel mixes (yellow / magenta / cyan) and **single channel highlights** each get their own colour, crushed shadows stay blue, and the sidebar reports all three percentages.
- **Focus peaking** — `P` lights up in-focus detail with a Sobel edge pass; red / green / blue and low / medium / high sensitivity switch instantly (thresholds `130 / 80 / 45`), sampled at a 2048 px long edge inside the worker.
- **Virtual filmstrip** — only visible thumbnails are mounted, so thousands of frames scroll smoothly. The current frame gets a 2 px white border and a centred capsule handle collapses the strip.
- **Reject and undo** — same-volume `fs::rename` into `_Rejected/` (sidecar travels along, 5 retries for Windows file locks), multi-level undo stack, and the action disables itself inside the reject folder.
- **Boolean filter expressions** — zero-dependency recursive-descent parser (`NOT > AND > OR`) supporting both English and Chinese aliases (e.g. `>= 4 且 紅色`), kept in sync with the rating / colour chips and disclosed on demand with `/`.
- **Split-view comparison** — `C` locks the current photo as the left anchor and advances the right pane to the next frame (or the previous one at the end of the list). Both panes share one sensor-space magnification and a normalised pan, giving 1:1 pixel alignment for equally sized photos, with clear focus indicators, `\` focus switching, top-centre controls (sync toggle, `Shift+C` swap, "set anchor") and outer-corner per-pane rating / colour labels. The divider is draggable and keyboard-adjustable (15 %–85 %); double-click or `Enter` restores 50/50.
- **CR3 full-resolution preview** — beyond the ~1620×1080 `PRVW` box the Canon media track (`CCTP` / `CCDT` → `stbl` sample table) is followed to its full-resolution JPEG, so the 100 % view is real 1:1 pixels; bodies that store HEIF / HDR PQ on that track silently fall back to `PRVW`.
- **True RAW sensor histogram (`R`)** — decodes the sensor mosaic only when asked (0.4–1.5 s for 45 MP) and reports 1024 linear bins per channel, the measured clipping share and the "0.1 % of pixels reach white" headroom in EV. The EV compensation slider is pure frontend math, so dragging it is instant and double-click resets it; the last four analyses stay cached and normal browsing never pays for a decode.
- **One-click send to editor** — the toolbar button detects installed Lightroom Classic, Photoshop, Capture One and DxO PhotoLab (Windows `App Paths` registry keys plus the usual install folders), remembers your choice, and displays the exact batch count and target (`送修 12 張 · LrC`). The caret switches between "filtered results" (default), "all kept photos" and "current photo", and "choose another program (.exe)…" points at a portable build. Every pending star / colour write is flushed to XMP first.
- **Lightroom only imports this batch** — Lightroom Classic receives a staged `_Selected` subfolder (photos plus their sidecars), so its import dialog lists exactly the photos you sent; "restore `_Selected`" in the menu (or directly on the empty-folder recovery view) moves them back. Photoshop / Capture One / DxO get the plain file list and nothing is moved.
- **Keyboard cheat sheet (`?`)** — one graphite card lists the four groups (browse & zoom, filter & rate, pro inspection, send & interface); `?` or `Esc` closes it, and the status bar carries a quiet `?` button.
- **Inspector sidebar** — collapsed by default for maximum photo area (`H` / `I` to toggle); hosts the 2× histogram, EXIF shooting parameters (shutter, aperture, ISO, focal length, sensor size) and active marks.
- **In-app updater** — a silent check against GitHub Releases surfaces a quiet status-bar badge when a signed release is available; clicking it opens the formatted release-notes card and installing relaunches the app. Offline machines are never interrupted. Release bodies and update card notes come straight from `CHANGELOG.md`.

### Supported formats

`ARW`, `CR2`, `CR3`, `NEF`, `DNG`, `RAF` and `JPG` (including `.jpeg`). Preview extraction uses hand-written container parsers (TIFF IFD walk including BigTIFF / SubIFDs, CR3 ISO-BMFF `PRVW` boxes, RAF header offsets, JPEG SOF parsing) — no RAW demosaic.

### Shortcuts

Arrows / `Home` / `End` navigate · `1`–`5` rating · `0` clear rating · `6`–`9` colour labels · `` ` `` clear label · `X` / `Delete` reject · `Ctrl+Z` undo · `/` advanced filter · `Esc` reset filter / leave compare · `C` toggle split-view · `Shift+C` swap panes · `\` switch compare focus · `O` open folder · `I` / `H` inspector · `J` clipping · `P` focus peaking · `R` true RAW sensor histogram with EV compensation · `?` keyboard cheat sheet · `F` filmstrip · `Z` fit ↔ 100 % · wheel / drag / double-click to zoom-pan · `Shift` + chip click for ranges.

### Requirements and development

- Node.js 20+, Rust 1.80+ (`edition = 2024`), WebView2.
- Prebuilt installers are **Windows x64 only**, verified on Windows 11 + WebView2; macOS / Linux build from source (editor detection is Windows-only).

```bash
npm install
npm run tauri dev            # Vite dev server + Rust hot reload
npm run tauri build          # platform bundles in src-tauri/target/release/bundle

cd src-tauri && cargo test --lib && cargo clippy --all-targets && cd ..
npm test && npx tsc --noEmit && npm run build
```

### Updates and releases

The app quietly reads `https://github.com/HangDDev/raw-viewer/releases/latest/download/latest.json` a couple of seconds after startup, surfaces a subtle status-bar badge when a signed release exists, and opens the formatted update card + installs and relaunches only when clicked. Offline machines and empty release lists stay silent.

Push a `v*` tag to build and publish: `.github/workflows/release.yml` runs `tauri-apps/tauri-action@v1` on Windows x64 (the current matrix ships Windows only) and uploads the NSIS installer, `.sig` signatures and `latest.json` to a published release.

Repository secrets (`Settings → Secrets and variables → Actions`):

| Secret | Value |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | full contents of `~/.tauri/raw-viewer.key` (including the `untrusted comment:` line) |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | key password, or empty for a passwordless key |

Because `bundle.createUpdaterArtifacts` is enabled, a local `npm run tauri build` also needs `TAURI_SIGNING_PRIVATE_KEY` set. Keep an offline backup of the private key — losing it ends the update chain for every installed copy.

### Known limitations

- The clipping mask is capped at 4096 px on the long edge (~1.46× downsample on 61 MP at 100 %).
- On some WebView2 builds the Web Worker cannot read `preview://`; the histogram then reports an error (blob fallback not implemented yet).
- The reject undo stack lives in memory only.
- Thumbnail disk entries use the `RVTH2` format — older caches are invalidated and rebuilt once after upgrading.
- No RAW conversion or editing: the sensor analysis only feeds the histogram, no demosaiced image is produced, and there is no lens correction or colour management.
- Lightroom Classic sends go through a `_Selected` staging folder: those photos leave the folder (the list refreshes) until you pick "restore `_Selected`" in the send menu.

### License

Released under the **GNU Lesser General Public License v2.1 or later (LGPL-2.1-or-later)**;
the full text lives in [`LICENSE`](./LICENSE).

The on-demand sensor analysis links against the LGPL-2.1 `rawler` decoder, which is why the
project adopted a compatible license. Redistributing a modified build means honouring
`rawler`'s license as well.




