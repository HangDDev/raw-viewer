# Changelog

All notable changes to Raw Viewer are documented in this file.
本檔案記錄 Raw Viewer 的重要變更。

## [1.1.1] - 2026-12-02

### Added / 新增

- **狀態列常駐版本號** — 底部狀態列最右側顯示目前版本（如 `v1.1.1`），等寬數字、低對比度；點擊即可手動檢查更新，檢查期間顯示「檢查中…」，未開啟照片時同樣常駐。
- **手動檢查更新** — 點擊版本號會即時查詢 GitHub Releases：有新版直接彈出更新卡片（即使先前按過「稍後再說」也會再次出現），已是最新則以 toast 提示 `目前已是最新版本 v…`，網路異常提示 `檢查更新失敗，請稍後再試`；啟動時的靜默自動檢查維持不變、失敗不打扰。
- **Release 說明自動取自 `CHANGELOG.md`** — 建置流程依 tag 版本號截取對應的 `## [x.y.z]` 段落寫入 `release_notes.md` 並作為 Release 正文，`latest.json` 的 `notes` 同步帶入，更新卡片因此顯示真正的更新日志（找不到段落時回退 `Bug fixes and improvements.`）。

### Changed / 變更

- 已發佈的 `v1.1.0` Release 正文與 `latest.json` 的 `notes` 已補上完整 1.1.0 更新日志，仍停留在 1.0.1 的用戶下一次檢查即可看到完整功能說明。

### Tests / 測試

- 新增 `extractReleaseNotes` 的 `node:test`：段落邊界（不泄漏相鄰版本）、CRLF 檔尾段落、缺少版本時回退、heredoc delimiter 清理。

## [1.1.0] - 2026-12-02

### Added / 新增

- **焦點峰值（Focus Peaking）** — 按 `P` 以 Sobel 邊緣偵測高亮合焦區域；紅／綠／藍三色與低／中／高靈敏度（梯度門檻 `130 / 80 / 45`）可即時切換，工具列提供色點與檔位微控件，並記住上次設定。取樣長邊 2048px，全程在 Web Worker 內以 `Transferable` 零拷貝回傳遮罩。
- **雙圖同步對比模式（Split-View Compare）** — 按 `C` 將當前照片鎖為左側基準、右側自動推進到相鄰張（列表末尾則改用上一張）；兩側共享同一份**感測器像素倍率**與歸一化平移，同尺寸照片達 1:1 像素級對齊，異尺寸仍保持相同相對構圖。支援同步／獨立開關、`Shift+C` 互換左右、分隔條「設為基準」，左右各自獨立的星等與色標，以及焦點面板鍵盤歸屬（`1–5`、`6–9`、`X` 作用於焦點側）。
- **分通道高光溢出警告** — 除原本「三通道同時 ≥253」的純白死白（高亮品紅）與「三通道 ≤2」的死黑外，新增雙通道偏色（黃／品紅／青）與**單通道 ≥253**（紅橙／黃綠／亮藍）標記；直方圖面板同時顯示高光溢出、陰影溢出與任一通道溢出百分比。
- **Worker 像素兜底** — 當 WebView2 無法對 `preview://` 執行 `fetch()` 時，Worker 改為請求主執行緒提供已解碼像素（blob URL → 已解碼 `<img>` 兩段式），徹底消除部分環境下直方圖／遮罩報錯的問題。

### Fixed / 修正

- **快門速度顯示 `0.0s`** — 相機常以非單位分子有理數記錄快門（`10/2500`、`10/40000`），先前僅在 `num == 1` 時轉為分數、其餘一律取一位小數，導致所有快於 0.05s 的快門顯示為 `0.0s`。現在改為先換算秒數：`≥1s` 顯示 `2s`／`1.3s`、`0.3–1s` 顯示 `0.4s`／`0.5s`、`<0.3s` 一律以倒數四捨五入輸出 `1/250s`、`1/4000s`。
- 分析 Worker 舊回覆改為同時釋放遮罩與峰值兩張點陣圖，換圖或關閉疊加層時不再殘留上一張的輪廓。

### Changed / 變更

- **發佈工作流程僅建置 Windows x64** — `.github/workflows/release.yml` 保留 `windows-latest` (x86_64-pc-windows-msvc)，採用 `tauri-apps/tauri-action@v1`、`uploadUpdaterJson`、`updaterJsonPreferNsis`，更新檔以 NSIS 安裝（免提權）；macOS 目標已移出矩陣。
- 檢視器拆出可複用的 `PhotoCanvas` 與 `usePhotoPreview`（fast→full 管線），單圖與對比模式共用同一套渲染與分析流程。
- `useZoomPan` 內部改為單一寫入路徑，並新增可選的共享視圖控制器與共同 fit 倍率；單圖行為維持不變。

### Tests / 測試

- Rust：`cargo test --lib` 63 項（新增快門格式化的非單位分子案例）。
- 前端：`npm test` 58 項（新增 `zoomSync` 7 項、`viewToggleState` 5 項，以及焦點峰值／分通道溢出的演算法測試）。

## [1.0.1] - 2026-11-xx

- 首個可自動更新的發佈版本：Tauri updater + GitHub Releases（`latest.json`、簽名下載）、Windows 專屬建置工作流程。
- 檢視面板、EXIF 拍攝參數、膠片條折疊手柄等介面精修。

## [1.0.0] - 2026-11-xx

- 首個公開版本：雙級預覽渲染、RVTH2 磁碟快取、無損 XMP sidecar 寫入、隔離與復原、布林篩選表達式、虛擬膠片條、直方圖與溢出遮罩。
