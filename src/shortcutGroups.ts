/**
 * Content of the `?` cheat sheet.
 *
 * Kept as plain data so the modal only renders, and so a test can guarantee the
 * four groups stay complete while shortcuts are added.
 */

export interface ShortcutItem {
  /** Keys as displayed, e.g. `← / →` or `I / H`. */
  keys: string;
  /** What the shortcut does. */
  label: string;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "瀏覽與縮放",
    items: [
      { keys: "← / →", label: "上一張 / 下一張" },
      { keys: "Home / End", label: "第一張 / 最後一張" },
      { keys: "滾輪", label: "以游標為中心縮放" },
      { keys: "拖曳", label: "平移畫面" },
      { keys: "Z", label: "在 100% 與適應視窗之間切換" },
      { keys: "雙擊", label: "在 100% 與適應視窗之間切換" },
    ],
  },
  {
    title: "篩選與評級",
    items: [
      { keys: "1 – 5", label: "設定星等" },
      { keys: "0", label: "清除星等" },
      { keys: "6 – 9", label: "紅 / 黃 / 綠 / 藍色標" },
      { keys: "`", label: "清除色標" },
      { keys: "X / Delete / Backspace", label: "隔離目前照片並移到 _Rejected" },
      { keys: "Ctrl + Z", label: "復原上一次隔離" },
      { keys: "/", label: "展開進階篩選條件表達式" },
      { keys: "Esc", label: "退出對比或重設篩選" },
      { keys: "Shift + 點擊", label: "連續選取篩選項目" },
    ],
  },
  {
    title: "專業檢視",
    items: [
      { keys: "P", label: "峰值對焦（紅 / 綠 / 藍與靈敏度可切換）" },
      { keys: "J", label: "高光 / 陰影溢出警告" },
      { keys: "R", label: "真 RAW 感測器直方圖與 EV 補償" },
      { keys: "C", label: "雙圖同步對比（Shift + C 互換左右 · \\ 切焦點）" },
      { keys: "F", label: "展開 / 收合膠片條" },
      { keys: "I / H", label: "展開 / 收合檢視側欄" },
    ],
  },
  {
    title: "送修與介面",
    items: [
      { keys: "送修 ▾", label: "交給 Lightroom、Photoshop 等修圖軟體" },
      { keys: "O", label: "開啟資料夾" },
      { keys: "?", label: "開啟 / 關閉這張速查表" },
      { keys: "Esc", label: "關閉面板或速查表" },
    ],
  },
];
