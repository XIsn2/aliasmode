import { createPortal } from "react-dom";
import type {
  CacheBackupEntry,
  CacheDirInspection,
  CacheMigrationJobState,
  CacheMigrationMode,
  RepairCacheResponse,
} from "../api.ts";

function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function phaseLabel(phase: CacheMigrationJobState["phase"]): string {
  switch (phase) {
    case "closing_browsers": return "正在安全关闭运行中的环境…";
    case "scanning": return "正在扫描源目录与插件/钱包文件…";
    case "copying": return "正在并发无损复制并逐文件校验…";
    case "verifying": return "正在执行关键资产（插件/钱包/登录态）SHA-256 校验…";
    case "switching": return "正在备份旧目录并原子切换路径…";
    case "rolling_back": return "正在安全回滚，确保原数据不受影响…";
    case "completed": return "已完成并全部通过完整性校验";
    case "failed": return "执行失败（已安全回滚）";
    case "cancelled": return "已取消（已安全回滚）";
    default: return "准备就绪";
  }
}

function MigrationProgressView({
  job,
  onCancelJob,
}: {
  job: CacheMigrationJobState;
  onCancelJob: () => void;
}) {
  const pct = Math.max(0, Math.min(100, job.percent || 0));
  const speedStr = job.speedBytesPerSec > 0 ? `${formatBytesHuman(job.speedBytesPerSec)}/s` : "计算中…";
  return (
    <div className="cache-progress-box">
      <div className="cache-progress-top">
        <strong>{phaseLabel(job.phase)}</strong>
        <span className="cache-progress-pct">{pct}%</span>
      </div>
      <div className="cache-progress-track">
        <div className="cache-progress-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="cache-progress-meta">
        <span>
          文件：{job.copiedFiles.toLocaleString()} / {job.totalFiles.toLocaleString()}
          {job.skippedFiles > 0 ? `（跳过可重建缓存 ${job.skippedFiles.toLocaleString()} 个）` : ""}
        </span>
        <span>
          容量：{formatBytesHuman(job.copiedBytes)} / {formatBytesHuman(job.totalBytes)}
        </span>
        <span>速度：{speedStr}</span>
        {job.currentProfile && <span>当前环境：{job.currentProfile}</span>}
      </div>
      <div className="cache-progress-foot">
        <span className="cache-progress-tip">迁移期间请勿强制结束客户端，如需中止可点击「取消并回滚」。</span>
        <button
          type="button"
          className="btn ghost sm"
          disabled={job.phase === "rolling_back" || job.phase === "switching"}
          onClick={onCancelJob}
        >
          {job.phase === "rolling_back" ? "正在回滚…" : "取消并回滚"}
        </button>
      </div>
    </div>
  );
}

function MigrationReportView({
  job,
  onClose,
  onRestart,
}: {
  job: CacheMigrationJobState;
  onClose: () => void;
  onRestart: () => void;
}) {
  const res = job.result!;
  const isSwitch = res.mode === "switch_only";
  const isRestore = res.mode === "restore_backup";
  return (
    <>
      <div className="cache-modal-body">
        <div className="cache-report-banner">
          <strong>
            {isSwitch
              ? "已直接切换保存目录（原目录完整保留）"
              : isRestore
                ? "备份已无损恢复并完成完整性校验"
                : "环境数据已无损迁移并完成完整性校验"}
          </strong>
        </div>
        <div className="cache-report-grid">
          <div className="cache-report-stat">
            <span>校验通过环境数</span>
            <strong>{res.assetSummary.verifiedProfiles}</strong>
          </div>
          <div className="cache-report-stat">
            <span>含插件/钱包数据环境</span>
            <strong className="is-ok">{res.assetSummary.profilesWithExtensionData}</strong>
          </div>
          <div className="cache-report-stat">
            <span>{isSwitch ? "扫描文件总数" : "迁移文件 / 容量"}</span>
            <strong>
              {isSwitch
                ? res.assetSummary.verifiedAssetFiles.toLocaleString()
                : `${res.migratedFiles.toLocaleString()} / ${formatBytesHuman(res.migratedBytes)}`}
            </strong>
          </div>
          <div className="cache-report-stat">
            <span>SHA-256 抽检文件</span>
            <strong>{res.assetSummary.sha256CheckedFiles.toLocaleString()}</strong>
          </div>
        </div>
        <div className="cache-modal-path-box">
          <span className="cache-modal-path-label">当前生效目录：</span>
          <strong className="cache-modal-path-val" title={res.currentDir}>{res.currentDir}</strong>
        </div>
        {res.oldDirBackup && (
          <div className="cache-modal-path-box">
            <span className="cache-modal-path-label">{isRestore ? "恢复前目录已归档备份至：" : "原目录安全备份（可在「历史备份」中一键删除释放空间）："}</span>
            <strong className="cache-modal-path-val" title={res.oldDirBackup}>{res.oldDirBackup}</strong>
          </div>
        )}
        {res.skippedCacheFiles > 0 && (
          <p className="cache-modal-desc">
            已跳过可重建网页缓存 {res.skippedCacheFiles.toLocaleString()} 个文件（约 {formatBytesHuman(res.skippedCacheBytes)}），所有插件、钱包与登录态均已 100% 保留。
          </p>
        )}
        <p className="cache-modal-desc">
          请点击「立即重启客户端」以让新路径在全部后台进程中完全生效。
        </p>
      </div>
      <div className="cache-modal-foot">
        <button type="button" className="btn ghost sm" onClick={onClose}>稍后重启</button>
        <button type="button" className="btn primary sm" onClick={onRestart}>立即重启客户端</button>
      </div>
    </>
  );
}

export function CacheDirConfirmModal({
  open,
  inspecting,
  inspection,
  oldDir,
  newDir,
  mode,
  skipRebuildableCaches,
  closeRunning,
  job,
  onModeChange,
  onToggleSkipCaches,
  onToggleCloseRunning,
  onOpenOldDir,
  onCancel,
  onConfirm,
  onCancelJob,
  onRestart,
}: {
  open: boolean;
  inspecting: boolean;
  inspection: CacheDirInspection | null;
  oldDir: string;
  newDir: string;
  mode: CacheMigrationMode;
  skipRebuildableCaches: boolean;
  closeRunning: boolean;
  job: CacheMigrationJobState | null;
  onModeChange: (mode: CacheMigrationMode) => void;
  onToggleSkipCaches: (val: boolean) => void;
  onToggleCloseRunning: (val: boolean) => void;
  onOpenOldDir: () => void;
  onCancel: () => void;
  onConfirm: () => void;
  onCancelJob: () => void;
  onRestart: () => void;
}) {
  if (!open) return null;
  const isJobActive = Boolean(job && job.active);
  const isJobDone = Boolean(job && job.phase === "completed" && job.result);
  const isJobFailed = Boolean(job && (job.phase === "failed" || job.phase === "cancelled"));
  const hasRunning = Boolean(inspection && (inspection.runningProfileCount > 0 || inspection.runningTempEnvCount > 0));
  const blockedByError = Boolean(inspection?.error && !inspection.canMigrate && !inspection.canSwitchDirect);
  const canProceed = !inspecting && !blockedByError && (!hasRunning || closeRunning) && (
    (mode === "migrate" && Boolean(inspection?.canMigrate)) ||
    (mode === "switch_only" && Boolean(inspection?.canSwitchDirect))
  );

  return createPortal(
    <div
      className="cache-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="变更环境数据与缓存保存目录"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isJobActive) onCancel();
      }}
    >
      <div className="cache-modal-card cache-modal-card-wide">
        <div className="cache-modal-head">
          <h3>变更环境数据与缓存保存目录</h3>
          <button type="button" className="cache-modal-x" disabled={isJobActive} onClick={onCancel} aria-label="关闭">×</button>
        </div>

        {isJobDone && job ? (
          <MigrationReportView job={job} onClose={onCancel} onRestart={onRestart} />
        ) : isJobActive && job ? (
          <div className="cache-modal-body">
            <MigrationProgressView job={job} onCancelJob={onCancelJob} />
          </div>
        ) : (
          <>
            <div className="cache-modal-body">
              <div className="cache-modal-path-box">
                <span className="cache-modal-path-label">当前目录：</span>
                <strong className="cache-modal-path-val" title={oldDir}>{oldDir || "（默认目录）"}</strong>
              </div>
              <div className="cache-modal-path-box">
                <span className="cache-modal-path-label">目标目录：</span>
                <strong className="cache-modal-path-val" title={newDir}>{newDir}</strong>
              </div>

              {inspecting ? (
                <div className="cache-preflight-box">正在预检目标目录权限、磁盘空间与源环境插件数据规模…</div>
              ) : inspection ? (
                <div className="cache-preflight-box">
                  <div className="cache-report-grid">
                    <div className="cache-report-stat">
                      <span>源目录环境数</span>
                      <strong>{inspection.sourceProfileCount}（含插件 {inspection.sourceExtensionProfileCount}）</strong>
                    </div>
                    <div className="cache-report-stat">
                      <span>源数据总大小</span>
                      <strong>{formatBytesHuman(inspection.sourceBytes)}</strong>
                    </div>
                    <div className="cache-report-stat">
                      <span>目标盘可用空间</span>
                      <strong>{inspection.targetFreeBytes !== null ? formatBytesHuman(inspection.targetFreeBytes) : "未知"}</strong>
                    </div>
                    <div className="cache-report-stat">
                      <span>目标目录状态</span>
                      <strong>{inspection.isEmpty ? "空目录（支持无损迁移）" : inspection.looksLikeProfileRoot ? `已有 ${inspection.targetProfileCount} 个环境` : "非空"}</strong>
                    </div>
                  </div>

                  {inspection.canSwitchDirect && (
                    <div className="cache-mode-choice">
                      <label className="settings-cache-auto-check">
                        <input
                          type="radio"
                          name="cacheDirMode"
                          checked={mode === "switch_only"}
                          onChange={() => onModeChange("switch_only")}
                        />
                        <span>直接切换指向该已有目录（不覆盖、不删除原目录，含插件数据 {inspection.targetExtensionProfileCount} 个环境）</span>
                      </label>
                    </div>
                  )}

                  {inspection.canMigrate && (
                    <label className="settings-cache-auto-check" style={{ marginTop: 8 }}>
                      <input
                        type="checkbox"
                        checked={skipRebuildableCaches}
                        onChange={(e) => onToggleSkipCaches(e.target.checked)}
                      />
                      <span>
                        迁移时跳过可重建网页缓存（仅跳 Cache/GPUCache/Crashpad
                        {inspection.sourceSkippableCacheBytes > 0 ? `，可省约 ${formatBytesHuman(inspection.sourceSkippableCacheBytes)}` : ""}
                        ，绝不碰任何插件/钱包/登录态）
                      </span>
                    </label>
                  )}

                  {hasRunning && (
                    <label className="settings-cache-auto-check cache-running-check">
                      <input
                        type="checkbox"
                        checked={closeRunning}
                        onChange={(e) => onToggleCloseRunning(e.target.checked)}
                      />
                      <span>
                        一键安全关闭全部运行中环境（主环境 {inspection.runningProfileCount} 个 + 临时环境 {inspection.runningTempEnvCount} 个）并继续
                      </span>
                    </label>
                  )}

                  {inspection.warnings.map((w, i) => (
                    <div key={i} className="cache-modal-warn"><p style={{ margin: 0 }}>{w}</p></div>
                  ))}
                  {blockedByError && inspection.error && (
                    <div className="cache-repair-row"><span>{inspection.error}</span></div>
                  )}
                </div>
              ) : null}

              {isJobFailed && job?.error && (
                <div className="cache-repair-row"><span>{job.error}</span></div>
              )}

              {oldDir && (
                <div>
                  <button type="button" className="cache-modal-link-btn" onClick={onOpenOldDir}>
                    打开当前目录
                  </button>
                </div>
              )}
            </div>
            <div className="cache-modal-foot">
              <button type="button" className="btn ghost sm" onClick={onCancel}>取消</button>
              <button type="button" className="btn primary sm" disabled={!canProceed} onClick={onConfirm}>
                {mode === "switch_only" ? "直接切换指向" : "确定无损迁移"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function RestoreBackupModal({
  open,
  backup,
  currentDir,
  skipRebuildableCaches,
  closeRunning,
  job,
  onToggleSkipCaches,
  onToggleCloseRunning,
  onCancel,
  onConfirm,
  onCancelJob,
  onRestart,
}: {
  open: boolean;
  backup: CacheBackupEntry | null;
  currentDir: string;
  skipRebuildableCaches: boolean;
  closeRunning: boolean;
  job: CacheMigrationJobState | null;
  onToggleSkipCaches: (val: boolean) => void;
  onToggleCloseRunning: (val: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
  onCancelJob: () => void;
  onRestart: () => void;
}) {
  if (!open || !backup) return null;
  const isJobActive = Boolean(job && job.active);
  const isJobDone = Boolean(job && job.phase === "completed" && job.result);
  const isJobFailed = Boolean(job && (job.phase === "failed" || job.phase === "cancelled"));

  return createPortal(
    <div
      className="cache-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="从历史备份恢复环境数据"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isJobActive) onCancel();
      }}
    >
      <div className="cache-modal-card cache-modal-card-wide">
        <div className="cache-modal-head">
          <h3>从历史备份恢复环境数据</h3>
          <button type="button" className="cache-modal-x" disabled={isJobActive} onClick={onCancel} aria-label="关闭">×</button>
        </div>

        {isJobDone && job ? (
          <MigrationReportView job={job} onClose={onCancel} onRestart={onRestart} />
        ) : isJobActive && job ? (
          <div className="cache-modal-body">
            <MigrationProgressView job={job} onCancelJob={onCancelJob} />
          </div>
        ) : (
          <>
            <div className="cache-modal-body">
              <div className="cache-modal-path-box">
                <span className="cache-modal-path-label">备份来源（保留原备份不被删除）：</span>
                <strong className="cache-modal-path-val" title={backup.path}>{backup.path}</strong>
              </div>
              <div className="cache-modal-path-box">
                <span className="cache-modal-path-label">恢复目标（当前内容会自动归档为 <code>.pre-restore.&lt;时间戳&gt;</code>）：</span>
                <strong className="cache-modal-path-val" title={currentDir}>{currentDir}</strong>
              </div>
              <div className="cache-report-grid">
                <div className="cache-report-stat">
                  <span>备份环境数量</span>
                  <strong>{backup.profileCount}</strong>
                </div>
                <div className="cache-report-stat">
                  <span>含插件/钱包数据环境</span>
                  <strong className="is-ok">{backup.extensionProfileCount}</strong>
                </div>
                <div className="cache-report-stat">
                  <span>备份总大小</span>
                  <strong>{formatBytesHuman(backup.totalBytes)}</strong>
                </div>
              </div>
              <label className="settings-cache-auto-check">
                <input
                  type="checkbox"
                  checked={skipRebuildableCaches}
                  onChange={(e) => onToggleSkipCaches(e.target.checked)}
                />
                <span>跳过可重建网页缓存（仅跳 Cache/GPUCache/Crashpad，绝不碰任何插件/钱包/登录态）</span>
              </label>
              <label className="settings-cache-auto-check">
                <input
                  type="checkbox"
                  checked={closeRunning}
                  onChange={(e) => onToggleCloseRunning(e.target.checked)}
                />
                <span>若存在运行中的环境，自动安全关闭全部环境（含临时环境）后再恢复</span>
              </label>
              <div className="cache-modal-warn">
                <p style={{ margin: 0 }}>
                  恢复过程采用「先归档当前目录 → 并发复制备份 → 逐文件大小与关键资产 SHA-256 校验」方案；若中途取消或失败，将自动把归档目录还原回原位。
                </p>
              </div>
              {isJobFailed && job?.error && (
                <div className="cache-repair-row"><span>{job.error}</span></div>
              )}
            </div>
            <div className="cache-modal-foot">
              <button type="button" className="btn ghost sm" onClick={onCancel}>取消</button>
              <button type="button" className="btn primary sm" onClick={onConfirm}>确定无损恢复</button>
            </div>
          </>
        )}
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
            清理缓存数据文件不会影响到个人下载的文件内容，只会清理用户在浏览网页时所产生的缓存数据（网页缓存图片、浏览器访问产生的缓存文件及其他临时缓存文件），不会触碰任何浏览器插件、钱包与登录态。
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
  const hs = result.healthSummary;
  return createPortal(
    <div
      className="cache-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="数据修复与体检结果"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="cache-modal-card">
        <div className="cache-modal-head">
          <h3>数据修复与体检结果</h3>
          <button type="button" className="cache-modal-x" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <div className="cache-modal-body">
          <div className="cache-repair-summary">
            <span>修复成功环境数：<strong className="is-ok">{succeeded}</strong></span>
            <span>修复失败环境数：<strong className="is-fail">{failed}</strong></span>
          </div>
          {hs && (
            <div className="cache-report-grid">
              <div className="cache-report-stat">
                <span>已体检环境</span>
                <strong>{hs.inspectedProfiles}</strong>
              </div>
              <div className="cache-report-stat">
                <span>含插件/钱包数据</span>
                <strong className="is-ok">{hs.profilesWithExtensionData}</strong>
              </div>
              <div className="cache-report-stat">
                <span>修复损坏配置</span>
                <strong>{hs.repairedPrefs}</strong>
              </div>
              <div className="cache-report-stat">
                <span>清理残留锁</span>
                <strong>{hs.cleanedLocks}</strong>
              </div>
            </div>
          )}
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
