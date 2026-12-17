import { describe, expect, test } from "bun:test";
import { parseHashRoute, formatHashRoute } from "./web/hooks/use-hash-route.ts";
import { detectHotkeyConflicts } from "./web/pages/sync/sync-console.tsx";

describe("Phase 3B: Synchronizer React Console routing & hotkey conflict guard", () => {
  test("parses and formats #/sync routes with tab query params", () => {
    expect(parseHashRoute("#/sync")).toEqual({ view: "sync", params: {} });
    expect(parseHashRoute("#/sync?tab=settings")).toEqual({
      view: "sync",
      params: { tab: "settings" },
    });
    expect(parseHashRoute("#/sync?tab=events")).toEqual({
      view: "sync",
      params: { tab: "events" },
    });
    expect(formatHashRoute("sync", { tab: "batch-input" })).toBe("#/sync?tab=batch-input");
  });

  test("detects duplicate hotkey bindings case-insensitively while ignoring blanks", () => {
    expect(
      detectHotkeyConflicts({
        startPause: "Ctrl+Alt+S",
        stopSync: "Ctrl+Alt+X",
        toggleBar: "Ctrl+Alt+B",
        showWindows: "Ctrl+Alt+W",
      }),
    ).toEqual([]);

    const conflicts = detectHotkeyConflicts({
      startPause: "Ctrl+Alt+S",
      stopSync: "ctrl+alt+s",
      toggleBar: "",
      showWindows: "",
    });
    expect(conflicts.length).toBe(1);
    expect(conflicts[0]).toContain("ctrl+alt+s");
  });
});
