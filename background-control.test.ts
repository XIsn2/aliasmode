import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Launcher } from "./launcher.ts";
import { ProfileStore } from "./store.ts";
import { parseExport } from "./parse.ts";

const SAMPLE = `id=bg000001
name=bg-test
group=g
cookie=[]
proxytype=noproxy
proxy=
ua=Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0.0.0 Safari/537.36
resolution=1680*1050
******************`;

describe("AI background control", () => {
  test("buildArgs adds --disable-backgrounding-occluded-windows only for headful background sessions", () => {
    const dir = mkdtempSync(join(tmpdir(), "mlionix-bg-args-"));
    try {
      const store = new ProfileStore(join(dir, "db.sqlite"));
      const [profile] = parseExport(SAMPLE).profiles;
      store.upsertProfile(profile!);
      const launcher = new Launcher({
        store,
        dataRoot: dir,
        unsafeDisableIdentityGates: true,
        hostPlatform: "win32",
      });

      const normalArgs = launcher.buildArgs(profile!, 9222, join(dir, "u1"), [], undefined, false, false, undefined, false, false, false);
      expect(normalArgs).not.toContain("--disable-backgrounding-occluded-windows");
      expect(normalArgs).not.toContain("--disable-renderer-backgrounding");
      expect(normalArgs).not.toContain("--mlionix-start-minimized");

      const bgArgs = launcher.buildArgs(profile!, 9222, join(dir, "u1"), [], undefined, false, false, undefined, false, false, true);
      expect(bgArgs).toContain("--disable-renderer-backgrounding");
      expect(bgArgs).toContain("--disable-backgrounding-occluded-windows");
      expect(bgArgs).toContain("--mlionix-start-minimized");

      const headlessBgArgs = launcher.buildArgs(profile!, 9222, join(dir, "u1"), [], undefined, true, false, undefined, false, false, true);
      expect(headlessBgArgs).toContain("--disable-renderer-backgrounding");
      expect(headlessBgArgs).not.toContain("--disable-backgrounding-occluded-windows");
      expect(headlessBgArgs).not.toContain("--mlionix-start-minimized");

      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("store persists LaunchInfo.background flag", () => {
    const dir = mkdtempSync(join(tmpdir(), "mlionix-bg-store-"));
    try {
      const store = new ProfileStore(join(dir, "db.sqlite"));
      const [profile] = parseExport(SAMPLE).profiles;
      store.upsertProfile(profile!);
      store.recordLaunch({
        profileId: profile!.id,
        pid: 12345,
        debugPort: 9333,
        ws: "ws://127.0.0.1:9333/devtools/browser/test",
        startedAt: Date.now(),
        headless: false,
        background: true,
      });
      const loaded = store.getLaunch(profile!.id);
      expect(loaded?.background).toBe(true);
      expect(loaded?.headless).toBe(false);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
