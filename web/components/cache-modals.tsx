import { createPortal } from "react-dom";
import type { RepairCacheResponse } from "../api.ts";

export function CacheDirConfirmModal({
  open,
  oldDir,
  newDir,
  isCloudSync,
  busy,
  onOpenOldDir,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  oldDir: string;
  newDir: string;
  isCloudSync: boolean;
  busy: boolean;
  onOpenOldDir: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!open) return null;
  return createPortal(
    <div
      className="cache-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="变更临时文件缓存位置"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="cache-modal-card">
        <div className="cache-modal-head">
          <h3>变更临时文件缓存位置</h3>
          <button type="button" className="cache-modal-x" disabled={busy} onClick={onCancel} aria-label="关闭">×</button>
        </div>
        <div className="cache-modal-body">
          <p className="cache-modal-lead">
            点击「确定」将变更缓存目录，旧缓存目录会自动重命名备份为 <code>&lt;原目录&gt;.&lt;时间戳&gt;</code>，并自动关闭所有浏览器重启客户端。
          </p>
          <div className="cache-modal-path-box">
            <span className="cache-modal-path-label">缓存目录将修改为：</span>
            <strong className="cache-modal-path-val" title={newDir}>{newDir}</strong>
          </div>
          {!isCloudSync && (
            <div className="cache-modal-warn">
              <p>
                数据同步未开启，变更后网站及插件的登录状态可能会失效，可手动复制旧缓存文件至新目录。
              </p>
              {oldDir && (
                <button type="button" className="cache-modal-link-btn" onClick={onOpenOldDir}>
                  打开旧缓存目录
                </button>
              )}
            </div>
          )}
        </div>
        <div className="cache-modal-foot">
          <button type="button" className="btn ghost sm" disabled={busy} onClick={onCancel}>取消</button>
          <button type="button" className="btn primary sm" disabled={busy} onClick={onConfirm}>
            {busy ? "正在变更并备份…" : "确定"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function CleanCacheConfirmModal({
  open,
  totalMb,
  busy,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  totalMb: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!open) return null;
  return createPortal(
    <div
      className="cache-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="个人缓存文件清理"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="cache-modal-card">
        <div className="cache-modal-head">
          <h3>个人缓存文件清理</h3>
          <button type="button" className="cache-modal-x" disabled={busy} onClick={onCancel} aria-label="关闭">×</button>
        </div>
        <div className="cache-modal-body">
          <div className="cache-modal-metric">
            您的个人文件夹占用 <strong>{totalMb} MB</strong>，快清理一下吧
          </div>
          <p className="cache-modal-desc">
            清理缓存数据文件不会影响到个人下载的文件内容，只会清理用户在浏览网页时所产生的缓存数据（网页缓存图片、浏览器访问产生的缓存文件及其他临时缓存文件）。
          </p>
          <p className="cache-modal-danger-note">
            清除后的数据将无法恢复。确定要清除这些缓存数据吗？
          </p>
        </div>
        <div className="cache-modal-foot">
          <button type="button" className="btn ghost sm" disabled={busy} onClick={onCancel}>取消</button>
          <button type="button" className="btn primary sm" disabled={busy} onClick={onConfirm}>
            {busy ? "正在清理中…" : "立即清理"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function RepairResultModal({
  result,
  onClose,
  onRestart,
}: {
  result: RepairCacheResponse | null;
  onClose: () => void;
  onRestart: () => void;
}) {
  if (!result) return null;
  const succeeded = result.succeeded ?? 0;
  const failed = result.failed ?? 0;
  const failedItems = (result.items ?? []).filter((i) => i.status === "failed");
  return createPortal(
    <div
      className="cache-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="数据修复结果"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="cache-modal-card">
        <div className="cache-modal-head">
          <h3>数据修复结果</h3>
          <button type="button" className="cache-modal-x" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <div className="cache-modal-body">
          <div className="cache-repair-summary">
            <span>修复成功环境数：<strong className="is-ok">{succeeded}</strong></span>
            <span>修复失败环境数：<strong className="is-fail">{failed}</strong></span>
          </div>
          {failedItems.length > 0 && (
            <div className="cache-repair-list">
              {failedItems.map((item) => (
                <div key={item.oldName} className="cache-repair-row" title={item.error ?? ""}>
                  <code>{item.oldName}</code>
                  <span>{item.error || "修复失败"}</span>
                </div>
              ))}
            </div>
          )}
          <p className="cache-modal-desc">
            如需继续修复，请重启客户端后再试，或检查对应旧目录的环境 ID 是否仍存在于当前工作区。
          </p>
        </div>
        <div className="cache-modal-foot">
          <button type="button" className="btn ghost sm" onClick={onClose}>关闭</button>
          <button type="button" className="btn primary sm" onClick={onRestart}>重启客户端</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
