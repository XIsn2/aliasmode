import { useEffect, useState } from "react";
import { clearProfilesCache, type ClearCacheTypes } from "./api.ts";
import { useTranslation } from "./i18n.tsx";

export interface ClearCacheProfile {
  id: string;
  name: string;
  no: string;
  platform: string;
  group: string;
  proxy: string;
}

const TYPE_OPTIONS: Array<{ key: keyof ClearCacheTypes; label: string }> = [
  { key: "localStorage", label: "Local storage" },
  { key: "indexedDB", label: "IndexedDB" },
  { key: "extensions", label: "Extensions" },
  { key: "extensionData", label: "Extension data" },
  { key: "cookie", label: "Cookies" },
];

export function ClearCacheModal({ profiles, exiting, onClose, onDone }: {
  profiles: ClearCacheProfile[];
  /** Phase 2 exit: true while the closing animation plays. */
  exiting?: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { t } = useTranslation();
  const [localComputer, setLocalComputer] = useState(true);
  const [types, setTypes] = useState<Required<ClearCacheTypes>>({
    localStorage: true,
    indexedDB: false,
    extensions: false,
    extensionData: false,
    cookie: false,
  });
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!confirmOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        setConfirmOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmOpen, busy]);

  const requestConfirm = () => {
    if (!localComputer) {
      setError(t("Cloud cache is not available in local mode."));
      return;
    }
    if (!Object.values(types).some(Boolean)) {
      setError(t("Select at least one cache type."));
      return;
    }
    setError(null);
    setConfirmOpen(true);
  };

  const executeClear = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await clearProfilesCache(profiles.map((profile) => profile.id), types);
      const cleared = Object.values(result.results).filter(Boolean).length;
      setConfirmOpen(false);
      onDone(t("Cleared cache for {count} profile(s).", { count: String(cleared) }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setConfirmOpen(false);
      setBusy(false);
    }
  };

  return (
    <div className={exiting ? "modal-backdrop is-exiting" : "modal-backdrop"}>
      <div className="modal clear-cache-modal" role="dialog" aria-modal="true" aria-labelledby="clear-cache-title">
        <div className="modal-head" id="clear-cache-title">
          {t("Clear profile cache")}
          <button type="button" className="modal-close" aria-label={t("Cancel")} onClick={onClose} disabled={busy}>×</button>
        </div>
        <div className="modal-body">
          <p className="hint">{t("Open browsers are skipped until they close.")}</p>
          <fieldset className="clear-cache-group">
            <legend>{t("Location")}</legend>
            <label className="extchk">
              <input type="checkbox" checked={localComputer} onChange={(event) => setLocalComputer(event.target.checked)} />
              <span>{t("This computer")}</span>
            </label>
            <label className="extchk">
              <input type="checkbox" checked={false} disabled />
              <span>{t("Cloud")} <span className="muted">· {t("Cloud cache is not available in local mode.")}</span></span>
            </label>
          </fieldset>
          <fieldset className="clear-cache-group">
            <legend>{t("Cache types")}</legend>
            {TYPE_OPTIONS.map((option) => (
              <label key={option.key} className="extchk">
                <input
                  type="checkbox"
                  checked={types[option.key]}
                  onChange={() => setTypes((prev) => ({ ...prev, [option.key]: !prev[option.key] }))}
                />
                <span>{t(option.label)}</span>
              </label>
            ))}
          </fieldset>
          <div className="clear-cache-preview">
            <div className="clear-cache-preview-head">{t("Affected profiles")}</div>
            <table>
              <thead>
                <tr>
                  <th>{t("No.")}</th>
                  <th>{t("Platform")}</th>
                  <th>{t("Group")}</th>
                  <th>{t("Proxy")}</th>
                </tr>
              </thead>
              <tbody>
                {profiles.map((profile) => (
                  <tr key={profile.id}>
                    <td>{profile.no}</td>
                    <td>{profile.platform}</td>
                    <td>{profile.group}</td>
                    <td title={profile.proxy}>{profile.proxy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {error && <div className="modal-err" role="alert">{error}</div>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{t("Cancel")}</button>
          <button type="button" className="btn primary" onClick={requestConfirm} disabled={busy}>
            {busy ? t("Processing…") : t("Confirm")}
          </button>
        </div>
      </div>

      {confirmOpen && (
        <div className="modal-backdrop confirm-backdrop" onClick={() => { if (!busy) setConfirmOpen(false); }}>
          <div
            className="modal confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="clear-cache-confirm-title"
            aria-describedby="clear-cache-confirm-desc"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head" id="clear-cache-confirm-title">
              <span className="confirm-warn-icon" aria-hidden="true">
                <svg className="icon" viewBox="0 0 24 24">
                  <path d="M10.3 4.2L2.8 17a2 2 0 001.7 3h15a2 2 0 001.7-3L13.7 4.2a2 2 0 00-3.4 0z" />
                  <path d="M12 9.5v4M12 17v.3" />
                </svg>
              </span>
              {t("Confirm deletion")}
              <button
                type="button"
                className="modal-close"
                aria-label={t("Cancel")}
                disabled={busy}
                onClick={() => setConfirmOpen(false)}
              >×</button>
            </div>
            <div className="modal-body">
              <p className="confirm-message" id="clear-cache-confirm-desc">
                {t("Deleted historical data cannot be recovered. Are you sure you want to delete it?")}
              </p>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setConfirmOpen(false)} disabled={busy}>
                {t("Cancel")}
              </button>
              <button type="button" className="btn solid-danger" onClick={() => void executeClear()} disabled={busy}>
                {busy ? t("Processing…") : t("Confirm delete")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
