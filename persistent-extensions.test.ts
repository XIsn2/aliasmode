import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeChromiumExtensionIdFromKey } from "./extensions.ts";
import {
  canonicalChromiumJson,
  computeChromiumPrefMac,
  computeChromiumSuperMac,
  syncPersistentChromiumExtensions,
} from "./persistent-extensions.ts";

// Deterministic dummy RSA-style base64 key for testing
const TEST_KEY_B64 = Buffer.from("mlionix-test-extension-public-key-0001").toString("base64");
const TEST_EXT_ID = computeChromiumExtensionIdFromKey(TEST_KEY_B64);

describe("persistent-extensions", () => {
  test("canonicalChromiumJson sorts keys, prunes empty objects/arrays, and escapes <", () => {
    const out = canonicalChromiumJson({
      z: 1,
      emptyObj: {},
      emptyArr: [],
      a: { d: "<all_urls>", b: [1, 2], nestedEmpty: { x: [] } },
    });
    expect(out).toBe('{"a":{"b":[1,2],"d":"\\u003Call_urls>"},"z":1}');
  });

  test("syncPersistentChromiumExtensions creates junction/symlink, signs Secure Preferences, preserves install_time, and cleans up on unassign", () => {
    const root = mkdtempSync(join(tmpdir(), "mlionix-persist-ext-"));
    try {
      const extSrc = join(root, "ext-store", TEST_EXT_ID);
      const localDevSrc = join(root, "ext-store", "local-unkeyed");
      const profileDir = join(root, "profile-1");
      mkdirSync(extSrc, { recursive: true });
      mkdirSync(localDevSrc, { recursive: true });
      mkdirSync(profileDir, { recursive: true });

      writeFileSync(
        join(extSrc, "manifest.json"),
        JSON.stringify({
          manifest_version: 3,
          name: "OKX Wallet Test",
          version: "4.27.12",
          key: TEST_KEY_B64,
          permissions: ["storage", "tabs"],
          host_permissions: ["<all_urls>"],
        }),
      );
      writeFileSync(
        join(localDevSrc, "manifest.json"),
        JSON.stringify({ manifest_version: 3, name: "Local Dev", version: "1.0.0" }),
      );

      const testDeviceId = "S-1-5-21-111111111-222222222-333333333";

      // First sync: installs keyed extension persistently, keeps unkeyed extension on --load-extension
      const res1 = syncPersistentChromiumExtensions({
        userDataDir: profileDir,
        extensions: [
          { id: TEST_EXT_ID, loadDir: extSrc, chromiumId: TEST_EXT_ID, version: "4.27.12" },
          { id: "local-dev", loadDir: localDevSrc, version: "1.0.0" },
        ],
        deviceId: testDeviceId,
      });

      expect(res1.persistentIds).toEqual([TEST_EXT_ID]);
      expect(res1.fallbackCommandLineDirs).toEqual([localDevSrc]);

      const linkedDir = join(profileDir, "Default", "Extensions", TEST_EXT_ID, "4.27.12_0");
      expect(existsSync(join(linkedDir, "manifest.json"))).toBe(true);
      expect(lstatSync(linkedDir).isSymbolicLink()).toBe(true);

      const secPath = join(profileDir, "Default", "Secure Preferences");
      const sec1 = JSON.parse(readFileSync(secPath, "utf8"));
      const entry1 = sec1.extensions.settings[TEST_EXT_ID];
      expect(entry1.location).toBe(1);
      expect(entry1.from_webstore).toBe(true);
      expect(entry1.state).toBe(1);
      expect(sec1.protection.macs.extensions.settings[TEST_EXT_ID]).toBe(
        computeChromiumPrefMac(testDeviceId, `extensions.settings.${TEST_EXT_ID}`, entry1),
      );
      expect(sec1.protection.super_mac).toBe(
        computeChromiumSuperMac(testDeviceId, sec1.protection.macs),
      );

      // Second sync: idempotent, preserves install_time so Chromium never re-fires onInstalled
      const res2 = syncPersistentChromiumExtensions({
        userDataDir: profileDir,
        extensions: [{ id: TEST_EXT_ID, loadDir: extSrc, chromiumId: TEST_EXT_ID, version: "4.27.12" }],
        deviceId: testDeviceId,
      });
      expect(res2.persistentIds).toEqual([TEST_EXT_ID]);
      const sec2 = JSON.parse(readFileSync(secPath, "utf8"));
      expect(sec2.extensions.settings[TEST_EXT_ID].install_time).toBe(entry1.install_time);

      // Third sync: unassigning removes junction and Secure Preferences entry
      const res3 = syncPersistentChromiumExtensions({
        userDataDir: profileDir,
        extensions: [],
        deviceId: testDeviceId,
      });
      expect(res3.persistentIds).toEqual([]);
      expect(existsSync(join(profileDir, "Default", "Extensions", TEST_EXT_ID))).toBe(false);
      const sec3 = JSON.parse(readFileSync(secPath, "utf8"));
      expect(sec3.extensions.settings[TEST_EXT_ID]).toBeUndefined();
      expect(sec3.protection.macs.extensions.settings[TEST_EXT_ID]).toBeUndefined();
      expect(sec3.protection.super_mac).toBe(
        computeChromiumSuperMac(testDeviceId, sec3.protection.macs),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
