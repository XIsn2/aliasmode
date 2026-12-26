import { useTranslation } from "../i18n.tsx";

export const AUTOMATIC_FINGERPRINT_FIELDS = [
  ["User agent", "Automatic"],
  ["Browser version", "Automatic · latest installed"],
  ["GPU", "Automatic"],
  ["CPU", "Automatic"],
  ["RAM", "Automatic"],
  ["Fingerprint seed", "Automatic · unique and stable"],
  ["Timezone", "Stored · set from the proxy automatically"],
  ["Canvas / WebGL / audio", "Automatic"],
  ["WebRTC", "Automatic · proxy-aware"],
] as const;

// A template literal, so the translation key holds the same line breaks as the source.
export const FINGERPRINT_EDIT_WARNING = `These settings work together. Changing them can create an inconsistent fingerprint, make your browser easier to detect, or trigger account verification. We recommend automatic settings. Custom changes are your responsibility.

Save fingerprint changes?`;

export const CLOAKBROWSER_NOTE = "CloakBrowser profiles on one computer can be linked to each other. Use MlioNix Chromium or MlioNix Firefox for separate identities.";

export function browserLabel(engine: "chromium" | "firefox", chromiumRuntime?: string): string {
  if (engine === "firefox") return "MlioNix Firefox";
  return chromiumRuntime ? "MlioNix Chromium" : "CloakBrowser";
}

export function FingerprintSettings({
  engine,
  chromiumRuntime,
  screen,
  onScreenChange,
  platformOs,
  onPlatformOsChange,
  timezone,
  onTimezoneChange,
  locale,
  onLocaleChange,
  cores,
  onCoresChange,
  deviceMemory,
  onDeviceMemoryChange,
  doNotTrack,
  onDoNotTrackChange,
  tlsCipherBlacklist,
  onTlsCipherBlacklistChange,
  geolocationMode,
  onGeolocationModeChange,
  geolocationCoords,
  onGeolocationCoordsChange,
  portScanProtection,
  onPortScanProtectionChange,
  closedLoopbackPorts,
  onClosedLoopbackPortsChange,
  seed,
  onSeedChange,
  disabled = false,
  onUndo,
  hardware,
}: {
  engine: "chromium" | "firefox";
  chromiumRuntime?: string;
  screen: string;
  onScreenChange: (value: string) => void;
  platformOs: string;
  onPlatformOsChange?: (value: string) => void;
  timezone?: string;
  onTimezoneChange?: (value: string) => void;
  locale?: string;
  onLocaleChange?: (value: string) => void;
  cores?: string;
  onCoresChange?: (value: string) => void;
  deviceMemory?: string;
  onDeviceMemoryChange?: (value: string) => void;
  doNotTrack?: string;
  onDoNotTrackChange?: (value: string) => void;
  tlsCipherBlacklist?: string;
  onTlsCipherBlacklistChange?: (value: string) => void;
  geolocationMode?: string;
  onGeolocationModeChange?: (value: string) => void;
  geolocationCoords?: string;
  onGeolocationCoordsChange?: (value: string) => void;
  portScanProtection?: string;
  onPortScanProtectionChange?: (value: string) => void;
  closedLoopbackPorts?: string;
  onClosedLoopbackPortsChange?: (value: string) => void;
  seed?: string;
  onSeedChange?: (value: string) => void;
  disabled?: boolean;
  onUndo?: () => void;
  hardware?: { gpu?: string; cores?: number };
}) {
  const { t } = useTranslation();
  return (
    <details className="fingerprint-settings">
      <summary>
        <span>{t("Fingerprint settings")}</span>
        <span className="automatic-badge">{onTimezoneChange ? t("Advanced") : t("Automatic")}</span>
      </summary>
      <div className="fingerprint-grid">
        <label className="fld">
          <span>{t("Browser")}</span>
          <input value={browserLabel(engine, chromiumRuntime)} readOnly tabIndex={-1} className="ro" />
        </label>
        <label className="fld">
          <span>Screen</span>
          <input value={screen} disabled={disabled} placeholder={t("Automatic · e.g. 1920x1080")} onChange={(event) => onScreenChange(event.target.value)} />
        </label>
        <label className="fld">
          <span>{t("Operating system")}</span>
          {onPlatformOsChange ? (
            <select value={platformOs} disabled={disabled} onChange={(event) => onPlatformOsChange(event.target.value)}>
              <option value="">{t("Automatic — match this computer")}</option>
              <option value="windows">Windows</option>
              <option value="macos">macOS</option>
              <option value="linux">Linux</option>
            </select>
          ) : (
            <input value={{ windows: "Windows", macos: "macOS", linux: "Linux" }[platformOs] ?? "Automatic"} readOnly tabIndex={-1} className="ro" />
          )}
        </label>
        {onTimezoneChange && (
          <label className="fld">
            <span>{t("Timezone")}</span>
            <input value={timezone ?? ""} disabled={disabled} placeholder={t("Automatic · e.g. Europe/Paris")} onChange={(event) => onTimezoneChange(event.target.value)} />
          </label>
        )}
        {onLocaleChange && (
          <label className="fld">
            <span>{t("Language")}</span>
            <input value={locale ?? ""} disabled={disabled} placeholder={t("Automatic · e.g. en-US")} onChange={(event) => onLocaleChange(event.target.value)} />
          </label>
        )}
        {onCoresChange && (
          <label className="fld">
            <span>{t("CPU")}</span>
            <input value={cores ?? ""} disabled={disabled} inputMode="numeric" placeholder={hardware?.cores ? t("Automatic · {n} cores", { n: hardware.cores }) : t("Automatic · e.g. 8")} onChange={(event) => onCoresChange(event.target.value)} />
          </label>
        )}
        {onDeviceMemoryChange && (
          <label className="fld">
            <span>{t("Memory")}</span>
            <select value={deviceMemory ?? ""} disabled={disabled} onChange={(event) => onDeviceMemoryChange(event.target.value)}>
              <option value="">{t("Automatic")}</option>
              {[2, 4, 8, 16, 32].map((gb) => (
                <option key={gb} value={String(gb)}>{gb} GB</option>
              ))}
            </select>
          </label>
        )}
        {onDoNotTrackChange && (
          <label className="fld">
            <span>Do Not Track (DNT)</span>
            <select value={doNotTrack ?? ""} disabled={disabled} onChange={(event) => onDoNotTrackChange(event.target.value)}>
              <option value="">{t("Automatic")} (Off)</option>
              <option value="on">On (DNT: 1)</option>
            </select>
          </label>
        )}
        {onGeolocationModeChange && (
          <label className="fld">
            <span>Geolocation</span>
            <select value={geolocationMode ?? ""} disabled={disabled} onChange={(event) => onGeolocationModeChange(event.target.value)}>
              <option value="">Prompt (Default)</option>
              <option value="block">Block</option>
              <option value="allow">Custom Coords (159+)</option>
            </select>
          </label>
        )}
        {onGeolocationCoordsChange && geolocationMode !== "block" && (
          <label className="fld">
            <span>Geolocation Coords (159+)</span>
            <input value={geolocationCoords ?? ""} disabled={disabled} placeholder="e.g. 35.6762,139.6503" onChange={(event) => onGeolocationCoordsChange(event.target.value)} />
          </label>
        )}
        {onTlsCipherBlacklistChange && (
          <label className="fld">
            <span>TLS Cipher Blacklist</span>
            <input value={tlsCipherBlacklist ?? ""} disabled={disabled} placeholder="Default · e.g. 0x0001,0x0002" onChange={(event) => onTlsCipherBlacklistChange(event.target.value)} />
          </label>
        )}
        {onPortScanProtectionChange && (
          <label className="fld">
            <span>Port Scan Protection (159+)</span>
            <select value={portScanProtection ?? ""} disabled={disabled} onChange={(event) => onPortScanProtectionChange(event.target.value)}>
              <option value="">Off (Default)</option>
              <option value="on">On (Block common loopback ports)</option>
            </select>
          </label>
        )}
        {onClosedLoopbackPortsChange && portScanProtection === "on" && (
          <label className="fld">
            <span>Closed Loopback Ports</span>
            <input value={closedLoopbackPorts ?? ""} disabled={disabled} placeholder="Default · 22,135,139,445,3306,3389,5900,6379" onChange={(event) => onClosedLoopbackPortsChange(event.target.value)} />
          </label>
        )}
        {onSeedChange && (
          <label className="fld">
            <span>{t("Fingerprint seed")}</span>
            <input value={seed ?? ""} disabled={disabled} inputMode="numeric" onChange={(event) => onSeedChange(event.target.value)} />
          </label>
        )}
        {AUTOMATIC_FINGERPRINT_FIELDS.filter(([label]) => !(
          (label === "Timezone" && onTimezoneChange) || (label === "CPU" && onCoresChange) || (label === "Fingerprint seed" && onSeedChange)
        )).map(([label, value]) => {
          // A stored value is the same on every computer that opens the profile.
          const stored = label === "GPU" ? hardware?.gpu : label === "CPU" && hardware?.cores ? `${hardware.cores} cores` : undefined;
          return (
            <label className="fld" key={label}>
              <span>{t(label)}</span>
              <input value={stored ? `Stored · ${stored}` : t(value)} title={stored} readOnly tabIndex={-1} className="ro" />
            </label>
          );
        })}
        <div className="hint">{t("We recommend keeping every setting automatic. Custom values can make the browser look inconsistent, easier to detect, and can trigger account checks.")}</div>
        <div className="hint">{onTimezoneChange
          ? `${t("Leave a field blank to keep it automatic. A timezone you type stays when the proxy changes.")}${chromiumRuntime && cores ? ` ${t("MlioNix Chromium shows at most the processor count of the computer it runs on.")}` : ""}`
          : engine === "firefox"
            ? t("MlioNix Firefox uses its native profile. Automation connects through Playwright instead of CDP, and add-ons come from addons.mozilla.org.")
            : t("The browser keeps the locked values coordinated. Screen and operating system are the only fingerprint settings you can override.")}</div>
        {onUndo && <button type="button" className="btn ghost" disabled={disabled} onClick={onUndo}>{t("Undo fingerprint edits")}</button>}
      </div>
    </details>
  );
}
