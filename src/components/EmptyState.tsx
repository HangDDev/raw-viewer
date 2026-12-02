interface EmptyStateProps {
  isScanning: boolean;
  error: string | null;
  onOpenFolder: () => void;
}

export function EmptyState({ isScanning, error, onOpenFolder }: EmptyStateProps) {
  return (
    <div className="empty-state">
      <h1 className="empty-state__title">Raw Viewer</h1>
      <p className="empty-state__description">選擇一個包含 RAW 或 JPG 的資料夾，即可開始高速看圖與選片。</p>

      <button type="button" className="button button--primary" onClick={onOpenFolder} disabled={isScanning}>
        {isScanning ? "掃描中…" : "開啟資料夾"}
      </button>

      <p className="empty-state__formats">ARW · CR2 · CR3 · NEF · RAF · DNG · JPG</p>
      <p className="empty-state__shortcuts">← → 切換照片　Z 切換 100%　滾輪縮放　拖曳平移　雙擊切換</p>

      {error ? <p className="empty-state__error">{error}</p> : null}
    </div>
  );
}
