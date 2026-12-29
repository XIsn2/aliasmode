import { useMemo, useRef, useState } from "react";
import {
  FINGERPRINT_PRESETS,
  MAGNET_ESCAPE_DISTANCE,
  MAGNET_SNAP_THRESHOLD,
  MAGNET_WIDTH_MAX,
  MAGNET_WIDTH_MIN,
  MAGNET_WIDTH_STOPS,
  applyMagnetSnap,
  formatResolutionForWidth,
  matchFingerprintPreset,
  parseScreenDimensions,
  type FingerprintPreset,
} from "../fingerprint-presets";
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
  const [lastPresetId, setLastPresetId] = useState<string | null>(null);
  const lockedStopRef = useRef<number | null>(null);
  const [snappedStop, setSnappedStop] = useState<number | null>(null);

  const activePresetId = useMemo(
    () =>
      matchFingerprintPreset({
        screen,
        platformOs,
        cores,
        deviceMemory,
        hasCoresControl: Boolean(onCoresChange),
        hasMemoryControl: Boolean(onDeviceMemoryChange),
      }),
    [screen, platformOs, cores, deviceMemory, onCoresChange, onDeviceMemoryChange],
  );

  const hasCustomValues = Boolean(
    screen.trim() ||
    platformOs.trim() ||
    (onCoresChange && (cores ?? "").trim()) ||
    (onDeviceMemoryChange && (deviceMemory ?? "").trim()),
  );
  const isDeviated = !activePresetId && (lastPresetId !== null || hasCustomValues);

  const applyPreset = (preset: FingerprintPreset) => {
    setLastPresetId(preset.id);
    onScreenChange(preset.screen);
    onPlatformOsChange?.(preset.platformOs);
    onCoresChange?.(preset.cores);
    onDeviceMemoryChange?.(preset.deviceMemory);
    const parsed = parseScreenDimensions(preset.screen);
    const stop = parsed && MAGNET_WIDTH_STOPS.includes(parsed.width) ? parsed.width : null;
    lockedStopRef.current = stop;
    setSnappedStop(stop);
  };

  const resetToAutomatic = () => {
    setLastPresetId(null);
    lockedStopRef.current = null;
    setSnappedStop(null);
    onScreenChange("");
    onPlatformOsChange?.("");
    onCoresChange?.("");
    onDeviceMemoryChange?.("");
  };

  const parsedScreen = useMemo(() => parseScreenDimensions(screen), [screen]);
  const sliderWidth = parsedScreen
    ? Math.max(MAGNET_WIDTH_MIN, Math.min(MAGNET_WIDTH_MAX, parsedScreen.width))
    : 1920;

  return (
    <details className="fingerprint-settings">
      <summary>
        <span>{t("Fingerprint settings")}</span>
        <span className="automatic-badge">{onTimezoneChange ? t("Advanced") : t("Automatic")}</span>
      </summary>
      <div className="fp-preset-bar">
        <div className="fp-preset-head">
          <span className="fp-preset-title">{t("Hardware presets")}</span>
          {isDeviated ? (
            <span className="fp-preset-status is-deviated">{t("Modified from preset")}</span>
          ) : activePresetId ? (
            <span className="fp-preset-status is-synced">{t("Synced with preset")}</span>
          ) : (
            <span className="fp-preset-status">{t("Automatic")}</span>
          )}
        </div>
        <div className="fp-preset-pills" role="group" aria-label={t("Hardware presets")}>
          {FINGERPRINT_PRESETS.map((preset) => {
            const active = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                className={`fp-preset-pill${active ? " is-active" : ""}`}
                aria-pressed={active}
                onClick={() => applyPreset(preset)}
              >
                {t(preset.labelKey)}
              </button>
            );
          })}
          {hasCustomValues && (
            <button
              type="button"
              disabled={disabled}
              className="fp-preset-pill is-reset"
              onClick={resetToAutomatic}
            >
              {t("Reset automatic")}
            </button>
          )}
        </div>
      </div>
      <div className="fingerprint-grid">
        <label className="fld">
          <span>{t("Browser")}</span>
          <input value={browserLabel(engine, chromiumRuntime)} readOnly tabIndex={-1} className="ro" />
        </label>
        <label className="fld">
          <span>Screen</span>
          <input
            value={screen}
            disabled={disabled}
            placeholder={t("Automatic · e.g. 1920x1080")}
            onChange={(event) => {
              lockedStopRef.current = null;
              setSnappedStop(null);
              onScreenChange(event.target.value);
            }}
          />
        </label>
        <div className="fld fp-magnet-wrap">
          <div className="fp-magnet-head">
            <span>{t("Resolution width (Magnet snap)")}</span>
            <span className={`fp-magnet-readout${snappedStop !== null ? " is-snapped" : ""}`}>
              {screen.trim() || t("Automatic")}
              {snappedStop !== null && <em> · {t("Snapped")}</em>}
            </span>
          </div>
          <input
            type="range"
            className="fp-magnet-slider"
            min={MAGNET_WIDTH_MIN}
            max={MAGNET_WIDTH_MAX}
            step={2}
            disabled={disabled}
            value={sliderWidth}
            aria-label={t("Resolution width (Magnet snap)")}
            onChange={(event) => {
              const raw = Number(event.target.value);
              const { value, snappedStop: nextStop } = applyMagnetSnap(raw, lockedStopRef.current);
              lockedStopRef.current = nextStop;
              setSnappedStop(nextStop);
              onScreenChange(formatResolutionForWidth(value, screen));
            }}
          />
          <div className="fp-magnet-ticks">
            {MAGNET_WIDTH_STOPS.map((stop) => {
              const pct = ((stop - MAGNET_WIDTH_MIN) / (MAGNET_WIDTH_MAX - MAGNET_WIDTH_MIN)) * 100;
              const isCurrent = parsedScreen?.width === stop;
              return (
                <button
                  key={stop}
                  type="button"
                  disabled={disabled}
                  className={`fp-magnet-tick${isCurrent ? " is-active" : ""}`}
                  style={{ left: `${pct}%` }}
                  onClick={() => {
                    lockedStopRef.current = stop;
                    setSnappedStop(stop);
                    onScreenChange(formatResolutionForWidth(stop, screen));
                  }}
                >
                  {stop}
                </button>
              );
            })}
          </div>
          <small className="fp-magnet-hint">
            {t("Snaps within ±{snap}px of standard widths; drag past {escape}px to fine-tune freely.", {
              snap: MAGNET_SNAP_THRESHOLD,
              escape: MAGNET_ESCAPE_DISTANCE,
            })}
          </small>
        </div>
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
