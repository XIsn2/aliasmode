import { useState } from "react";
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    if (!localComputer) {
      setError(t("Cloud cache is not available in local mode."));
      return;
    }
    if (!Object.values(types).some(Boolean)) {
      setError(t("Select at least one cache type."));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await clearProfilesCache(profiles.map((profile) => profile.id), types);
      const cleared = Object.values(result.results).filter(Boolean).length;
      onDone(t("Cleared cache for {count} profile(s).", { count: String(cleared) }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setBusy(false);
    }
  };

  return (
    <div className={exiting ? "modal-backdrop is-exiting" : "modal-backdrop"}>
      <div className="modal clear-cache-modal" role="dialog" aria-modal="true" aria-labelledby="clear-cache-title">
        <div className="modal-head" id="clear-cache-title">
          {t("Clear profile cache")}
          <button type="button" className="modal-close" aria-label={t("Cancel")} onClick={onClose}>×</button>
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
          <button type="button" className="btn primary" onClick={() => void confirm()} disabled={busy}>
            {busy ? t("Processing…") : t("Confirm")}
          </button>
        </div>
      </div>
    </div>
  );
}
