import { describe, expect, test } from "bun:test";
import { DEFAULT_SYNC_CONFIG, mergeValidatedSyncConfig, parseStoredSyncConfig } from "./window-sync.ts";

describe("MoreLogin-aligned Win32 input backend config", () => {
  test("defaults to the Hybrid (A + small B) mode with wheel merge, calibration and Ctrl+C/X suppression", () => {
    expect(DEFAULT_SYNC_CONFIG.inputMode).toBe("Hybrid");
    expect(DEFAULT_SYNC_CONFIG.useWin32Input).toBe(true);
    expect(DEFAULT_SYNC_CONFIG.enableWheelMerge).toBe(true);
    expect(DEFAULT_SYNC_CONFIG.wheelMergeTimeoutMs).toBe(20);
    expect(DEFAULT_SYNC_CONFIG.suppressCtrlCX).toBe(true);
    expect(DEFAULT_SYNC_CONFIG.enableScrollCombination).toBe(true);
    expect(DEFAULT_SYNC_CONFIG.enableWheelCalibration).toBe(true);
    expect(DEFAULT_SYNC_CONFIG.wheelCalibrationDelayMs).toBe(180);
    expect(DEFAULT_SYNC_CONFIG.wheelCalibrationTolerancePx).toBe(2.0);
  });

  test("mergeValidatedSyncConfig accepts and clamps new fields, including the three input modes", () => {
    const cdp = mergeValidatedSyncConfig(DEFAULT_SYNC_CONFIG, { inputMode: "Cdp" });
    expect(cdp.inputMode).toBe("Cdp");
    expect(cdp.useWin32Input).toBe(false);

    const full = mergeValidatedSyncConfig(DEFAULT_SYNC_CONFIG, { inputMode: "Win32" });
    expect(full.inputMode).toBe("Win32");
    expect(full.useWin32Input).toBe(true);

    const hybrid = mergeValidatedSyncConfig(DEFAULT_SYNC_CONFIG, { inputMode: "Hybrid" });
    expect(hybrid.inputMode).toBe("Hybrid");
    expect(hybrid.useWin32Input).toBe(true);

    // Legacy boolean patch keeps working and maps to full Win32 / CDP.
    expect(mergeValidatedSyncConfig(DEFAULT_SYNC_CONFIG, { useWin32Input: true }).inputMode).toBe("Win32");
    expect(mergeValidatedSyncConfig(DEFAULT_SYNC_CONFIG, { useWin32Input: false }).inputMode).toBe("Cdp");

    const tuned = mergeValidatedSyncConfig(DEFAULT_SYNC_CONFIG, {
      enableWheelMerge: false,
      wheelMergeTimeoutMs: 9999,
      suppressCtrlCX: false,
      enableScrollCombination: false,
      enableWheelCalibration: false,
      wheelCalibrationDelayMs: 5,
      wheelCalibrationTolerancePx: 999,
    });
    expect(tuned.enableWheelMerge).toBe(false);
    expect(tuned.wheelMergeTimeoutMs).toBe(500);
    expect(tuned.suppressCtrlCX).toBe(false);
    expect(tuned.enableScrollCombination).toBe(false);
    expect(tuned.enableWheelCalibration).toBe(false);
    expect(tuned.wheelCalibrationDelayMs).toBe(30);
    expect(tuned.wheelCalibrationTolerancePx).toBe(200);

    expect(() => mergeValidatedSyncConfig(DEFAULT_SYNC_CONFIG, { inputMode: "Magic" })).toThrow();
    expect(() => mergeValidatedSyncConfig(DEFAULT_SYNC_CONFIG, { useWin32Input: "yes" })).toThrow();
    expect(() => mergeValidatedSyncConfig(DEFAULT_SYNC_CONFIG, { wheelCalibrationDelayMs: "180" })).toThrow();
  });

  test("parseStoredSyncConfig restores persisted fields and keeps Hybrid defaults for older configs", () => {
    const restored = parseStoredSyncConfig(JSON.stringify({
      syncKeyboard: true,
      inputMode: "Win32",
      enableWheelMerge: true,
      wheelMergeTimeoutMs: 35,
      suppressCtrlCX: false,
      enableScrollCombination: true,
      enableWheelCalibration: true,
      wheelCalibrationDelayMs: 260,
      wheelCalibrationTolerancePx: 6.5,
    }));
    expect(restored.inputMode).toBe("Win32");
    expect(restored.useWin32Input).toBe(true);
    expect(restored.wheelMergeTimeoutMs).toBe(35);
    expect(restored.suppressCtrlCX).toBe(false);
    expect(restored.wheelCalibrationDelayMs).toBe(260);
    expect(restored.wheelCalibrationTolerancePx).toBe(6.5);

    const legacyBool = parseStoredSyncConfig(JSON.stringify({ useWin32Input: false }));
    expect(legacyBool.inputMode).toBe("Cdp");

    const legacy = parseStoredSyncConfig(JSON.stringify({ syncKeyboard: true }));
    expect(legacy.inputMode).toBe("Hybrid");
    expect(legacy.wheelMergeTimeoutMs).toBe(20);
    expect(legacy.wheelCalibrationDelayMs).toBe(180);
  });
});
