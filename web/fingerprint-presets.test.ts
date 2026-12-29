import { describe, expect, test } from "bun:test";
import {
  FINGERPRINT_PRESETS,
  MAGNET_ESCAPE_DISTANCE,
  MAGNET_SNAP_THRESHOLD,
  applyMagnetSnap,
  formatResolutionForWidth,
  matchFingerprintPreset,
} from "./fingerprint-presets";

describe("fingerprint-presets (Stage 4 B8 & B3)", () => {
  test("matchFingerprintPreset matches exact preset and clears on manual deviation", () => {
    const win11 = FINGERPRINT_PRESETS[0]!;
    expect(
      matchFingerprintPreset({
        screen: win11.screen,
        platformOs: win11.platformOs,
        cores: win11.cores,
        deviceMemory: win11.deviceMemory,
        hasCoresControl: true,
        hasMemoryControl: true,
      }),
    ).toBe("win11_1080p");

    expect(
      matchFingerprintPreset({
        screen: "1900x1080",
        platformOs: win11.platformOs,
        cores: win11.cores,
        deviceMemory: win11.deviceMemory,
        hasCoresControl: true,
        hasMemoryControl: true,
      }),
    ).toBeNull();

    expect(
      matchFingerprintPreset({
        screen: win11.screen,
        platformOs: win11.platformOs,
        cores: "12",
        deviceMemory: win11.deviceMemory,
        hasCoresControl: true,
        hasMemoryControl: true,
      }),
    ).toBeNull();
  });

  test("applyMagnetSnap snaps within threshold and escapes beyond escape distance", () => {
    const snapped = applyMagnetSnap(1920 - MAGNET_SNAP_THRESHOLD, null);
    expect(snapped).toEqual({ value: 1920, snappedStop: 1920 });

    const held = applyMagnetSnap(1920 - 50, 1920);
    expect(held).toEqual({ value: 1920, snappedStop: 1920 });

    const escaped = applyMagnetSnap(1920 - MAGNET_ESCAPE_DISTANCE - 4, 1920);
    expect(escaped).toEqual({ value: 1920 - MAGNET_ESCAPE_DISTANCE - 4, snappedStop: null });
  });

  test("formatResolutionForWidth formats standard stops and preserves aspect ratio for arbitrary widths", () => {
    expect(formatResolutionForWidth(1920, "")).toBe("1920x1080");
    expect(formatResolutionForWidth(1440, "")).toBe("1440x900");
    expect(formatResolutionForWidth(1750, "1920x1080")).toBe("1750x984");
  });
});
