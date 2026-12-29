/**
 * Stage 4 (B8 Preset Switching Linkage & B3 Magnet Snap)
 * Single source of truth for fingerprint hardware presets and magnet-snap resolution slider.
 */

export interface FingerprintPreset {
  id: string;
  labelKey: string;
  screen: string;
  platformOs: "windows" | "macos" | "linux";
  cores: string;
  deviceMemory: string;
}

export const FINGERPRINT_PRESETS: readonly FingerprintPreset[] = [
  {
    id: "win11_1080p",
    labelKey: "Win11 Desktop (1080p)",
    screen: "1920x1080",
    platformOs: "windows",
    cores: "8",
    deviceMemory: "16",
  },
  {
    id: "macbook_1440p",
    labelKey: "MacBook Pro (1440x900)",
    screen: "1440x900",
    platformOs: "macos",
    cores: "8",
    deviceMemory: "16",
  },
  {
    id: "workstation_2k",
    labelKey: "2K Workstation (2560x1440)",
    screen: "2560x1440",
    platformOs: "windows",
    cores: "16",
    deviceMemory: "32",
  },
  {
    id: "compact_laptop",
    labelKey: "Compact Laptop (1366x768)",
    screen: "1366x768",
    platformOs: "windows",
    cores: "4",
    deviceMemory: "8",
  },
];

export interface FingerprintStateSnapshot {
  screen: string;
  platformOs: string;
  cores?: string;
  deviceMemory?: string;
  hasCoresControl?: boolean;
  hasMemoryControl?: boolean;
}

/**
 * Returns the exact matching preset ID when every active controlled field matches the preset,
 * or null if values are automatic/custom/deviated.
 */
export function matchFingerprintPreset(state: FingerprintStateSnapshot): string | null {
  const normScreen = state.screen.trim().toLowerCase();
  const normOs = state.platformOs.trim().toLowerCase();
  const normCores = (state.cores ?? "").trim();
  const normMem = (state.deviceMemory ?? "").trim();

  for (const preset of FINGERPRINT_PRESETS) {
    if (normScreen !== preset.screen.toLowerCase()) continue;
    if (normOs !== preset.platformOs) continue;
    if (state.hasCoresControl && normCores !== preset.cores) continue;
    if (state.hasMemoryControl && normMem !== preset.deviceMemory) continue;
    return preset.id;
  }
  return null;
}

/**
 * Magnet Snap (B3) constants:
 * - MAGNET_WIDTH_STOPS: common desktop viewport widths (px).
 * - MAGNET_SNAP_THRESHOLD (40px): when dragging freely and moving within ±40px of a stop,
 *   the slider snaps magnetically to that stop.
 * - MAGNET_ESCAPE_DISTANCE (56px): once snapped to a stop, the handle resists small jitter
 *   and detaches once raw pointer value moves more than 56px away from the snapped stop,
 *   allowing arbitrary fine-tuned values across the full 1024..2560px range.
 */
export const MAGNET_WIDTH_MIN = 1024;
export const MAGNET_WIDTH_MAX = 2560;
export const MAGNET_WIDTH_STOPS: readonly number[] = [1280, 1366, 1440, 1600, 1920, 2560];
export const MAGNET_SNAP_THRESHOLD = 40;
export const MAGNET_ESCAPE_DISTANCE = 56;

const STOP_HEIGHT_MAP: Record<number, number> = {
  1280: 720,
  1366: 768,
  1440: 900,
  1600: 900,
  1920: 1080,
  2560: 1440,
};

export interface MagnetSnapResult {
  value: number;
  snappedStop: number | null;
}

export function applyMagnetSnap(rawValue: number, lockedStop: number | null): MagnetSnapResult {
  const clamped = Math.max(MAGNET_WIDTH_MIN, Math.min(MAGNET_WIDTH_MAX, Math.round(rawValue)));

  if (lockedStop !== null) {
    if (Math.abs(clamped - lockedStop) <= MAGNET_ESCAPE_DISTANCE) {
      return { value: lockedStop, snappedStop: lockedStop };
    }
    for (const stop of MAGNET_WIDTH_STOPS) {
      if (stop !== lockedStop && Math.abs(clamped - stop) <= MAGNET_SNAP_THRESHOLD) {
        return { value: stop, snappedStop: stop };
      }
    }
    return { value: clamped, snappedStop: null };
  }

  let nearest: number | null = null;
  let nearestDist = Infinity;
  for (const stop of MAGNET_WIDTH_STOPS) {
    const d = Math.abs(clamped - stop);
    if (d <= MAGNET_SNAP_THRESHOLD && d < nearestDist) {
      nearest = stop;
      nearestDist = d;
    }
  }
  if (nearest !== null) {
    return { value: nearest, snappedStop: nearest };
  }
  return { value: clamped, snappedStop: null };
}

export function parseScreenDimensions(screen: string): { width: number; height: number } | null {
  const match = screen.trim().match(/^(\d{3,4})\s*[xX×]\s*(\d{3,4})$/);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 320 || height < 240) return null;
  return { width, height };
}

export function formatResolutionForWidth(width: number, currentScreen: string): string {
  const clampedW = Math.max(MAGNET_WIDTH_MIN, Math.min(MAGNET_WIDTH_MAX, Math.round(width)));
  if (STOP_HEIGHT_MAP[clampedW]) {
    return `${clampedW}x${STOP_HEIGHT_MAP[clampedW]}`;
  }
  const parsed = parseScreenDimensions(currentScreen);
  const ratio = parsed && parsed.width > 0 ? parsed.height / parsed.width : 9 / 16;
  const clampedRatio = Math.max(0.5, Math.min(0.8, ratio));
  const height = Math.round((clampedW * clampedRatio) / 2) * 2;
  return `${clampedW}x${height}`;
}
