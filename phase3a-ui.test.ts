import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatHashRoute, parseHashRoute } from "./web/hooks/use-hash-route.ts";
import {
  alertDialog,
  confirmDialog,
  getActiveDialogRequest,
  resolveActiveDialog,
} from "./web/components/confirm-dialog.tsx";

describe("Phase 3A: Hash Routing & Unified ConfirmDialog", () => {
  test("parses and formats hash routes with query parameters", () => {
    expect(parseHashRoute("")).toEqual({ view: null, params: {} });
    expect(parseHashRoute("#/profiles")).toEqual({ view: "profiles", params: {} });
    expect(parseHashRoute("#/agent?tab=developer")).toEqual({
      view: "agent",
      params: { tab: "developer" },
    });
    expect(parseHashRoute("#/agent?tab=plans")).toEqual({
      view: "agent",
      params: { tab: "plans" },
    });
    expect(parseHashRoute("#/settings?section=settings-account")).toEqual({
      view: "settings",
      params: { section: "settings-account" },
    });
    expect(parseHashRoute("#/unknown-page?x=1")).toEqual({
      view: null,
      params: { x: "1" },
    });

    expect(formatHashRoute("profiles")).toBe("#/profiles");
    expect(formatHashRoute("agent", { tab: "ai-connect", empty: "" })).toBe("#/agent?tab=ai-connect");
  });

  test("falls back safely when no ConfirmDialogHost is mounted", async () => {
    const origConfirm = globalThis.confirm;
    const origAlert = globalThis.alert;
    let alerted = "";
    try {
      (globalThis as unknown as { confirm: (m?: string) => boolean }).confirm = () => true;
      (globalThis as unknown as { alert: (m?: string) => void }).alert = (m?: string) => {
        alerted = String(m ?? "");
      };
      expect(await confirmDialog("Delete test?")).toBe(true);
      await alertDialog("Imported 3 profiles");
      expect(alerted).toBe("Imported 3 profiles");
      expect(getActiveDialogRequest()).toBeNull();
      resolveActiveDialog(false); // no-op when empty
    } finally {
      (globalThis as unknown as { confirm: typeof origConfirm }).confirm = origConfirm;
      (globalThis as unknown as { alert: typeof origAlert }).alert = origAlert;
    }
  });

  test("production web views contain zero native window.confirm or window.alert calls", () => {
    const webDir = join(import.meta.dir, "web");
    const prodFiles = [
      "app.tsx",
      "agent.tsx",
      "agent-channels.tsx",
      "extensions.tsx",
      "scripts.tsx",
      "trash.tsx",
    ];
    for (const fn of prodFiles) {
      const content = readFileSync(join(webDir, fn), "utf8");
      const matches = content.match(/\b(?:window\.)?(?:confirm|alert)\s*\(/g) ?? [];
      expect(matches).toEqual([]);
    }
  });
});
