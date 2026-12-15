import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUILTIN_CHROMIUM_KERNEL_ID,
  compareKernelVersionDesc,
  deleteInstalledChromiumKernel,
  findPreferredLocalBuiltinKernel,
  listChromiumKernels,
  resolveChromiumKernel,
  scanLocalChromiumKernels,
  syncUaChromiumMajor,
} from "./chromium-kernels.ts";
import { ProfileStore } from "./store.ts";

describe("chromium-kernels multi-version registry & UA smart-matching", () => {
  test("sorts newer Chromium versions above older ones (descending)", () => {
    const sorted = [
      { id: "153.0.1.1-a", major: 153, version: "153.0.1.1" },
      { id: "156.0.9000.12-mlionix.1", major: 156, version: "156.0.9000.12" },
      { id: "155.0.8059.85-mlionix.5", major: 155, version: "155.0.8059.85" },
      { id: "156.0.9000.5-mlionix.1", major: 156, version: "156.0.9000.5" },
    ].sort(compareKernelVersionDesc);

    expect(sorted.map((k) => k.version)).toEqual([
      "156.0.9000.12",
      "156.0.9000.5",
      "155.0.8059.85",
      "153.0.1.1",
    ]);
  });

  test("syncUaChromiumMajor updates Chrome/<version> while preserving empty UA", () => {
    expect(syncUaChromiumMajor("", 156, "156.0.9000.12")).toBe("");
    const ua155 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.8059.85 Safari/537.36";
    expect(syncUaChromiumMajor(ua155, 156, "156.0.9000.12")).toBe(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.9000.12 Safari/537.36",
    );
    expect(syncUaChromiumMajor(ua155, 157)).toBe(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36",
    );
  });

  test("scans local multi-version runtimes, sorts newest-first, and guards deletion", () => {
    const root = mkdtempSync(join(tmpdir(), "mlionix-kernels-"));
    const dbPath = join(root, "store.sqlite");
    const runtimesDir = join(root, "runtimes");
    const store = new ProfileStore(dbPath);
    try {
      const dir155 = join(runtimesDir, `chromium-${BUILTIN_CHROMIUM_KERNEL_ID}`);
      const dir156 = join(runtimesDir, "chromium-156.0.9001.10-mlionix.1");
      mkdirSync(dir155, { recursive: true });
      mkdirSync(dir156, { recursive: true });
      writeFileSync(join(dir155, "chrome.exe"), "fake-155");
      writeFileSync(join(dir156, "chrome.exe"), "fake-156");

      const scanned = scanLocalChromiumKernels(runtimesDir, "win32");
      expect(scanned.length).toBe(2);

      const snap = listChromiumKernels(store, runtimesDir, "win32");
      expect(snap.kernels[0]?.major).toBe(156);
      expect(snap.kernels[0]?.isLatest).toBe(true);
      expect(snap.kernels[1]?.major).toBe(155);
      expect(snap.kernels[1]?.installed).toBe(true);

      expect(resolveChromiumKernel(store, runtimesDir, "155", "win32").id).toBe(BUILTIN_CHROMIUM_KERNEL_ID);
      expect(resolveChromiumKernel(store, runtimesDir, "155.0.8059.85-mlionix.5", "win32").id).toBe(BUILTIN_CHROMIUM_KERNEL_ID);
      expect(resolveChromiumKernel(store, runtimesDir, "156", "win32").major).toBe(156);

      // Cannot delete a running kernel
      expect(() =>
        deleteInstalledChromiumKernel(store, runtimesDir, BUILTIN_CHROMIUM_KERNEL_ID, [join(dir155, "chrome.exe")], "win32"),
      ).toThrow();

      // Can delete an idle older kernel when another installed kernel exists
      deleteInstalledChromiumKernel(store, runtimesDir, BUILTIN_CHROMIUM_KERNEL_ID, [], "win32");
      const afterDel = listChromiumKernels(store, runtimesDir, "win32");
      expect(afterDel.kernels.find((k) => k.id === BUILTIN_CHROMIUM_KERNEL_ID)?.installed).toBe(false);

      // Cannot delete the last remaining installed kernel
      expect(() =>
        deleteInstalledChromiumKernel(store, runtimesDir, "156.0.9001.10-mlionix.1", [], "win32"),
      ).toThrow();
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("findPreferredLocalBuiltinKernel prefers locally compiled 155 builds newer than .5 and listChromiumKernels merges them", () => {
    const root = mkdtempSync(join(tmpdir(), "mlionix-local-155-"));
    const store = new ProfileStore(join(root, "store.sqlite"));
    const runtimesDir = join(root, "runtimes");
    try {
      const dir5 = join(runtimesDir, "chromium-155.0.8059.85-mlionix.5");
      mkdirSync(dir5, { recursive: true });
      writeFileSync(join(dir5, "chrome.exe"), "pinned-5");
      expect(findPreferredLocalBuiltinKernel(runtimesDir, "win32")).toBeNull();

      const dir6 = join(runtimesDir, "chromium-155.0.8059.85-mlionix.6");
      mkdirSync(dir6, { recursive: true });
      writeFileSync(join(dir6, "chrome.exe"), "local-6");
      const preferred6 = findPreferredLocalBuiltinKernel(runtimesDir, "win32");
      expect(preferred6?.id).toBe("155.0.8059.85-mlionix.6");

      const snap = listChromiumKernels(store, runtimesDir, "win32");
      const list155 = snap.kernels.filter((k) => k.major === 155);
      expect(list155.length).toBe(1);
      expect(list155[0]?.id).toBe(BUILTIN_CHROMIUM_KERNEL_ID);
      expect(list155[0]?.dir).toBe("chromium-155.0.8059.85-mlionix.6");
      expect(list155[0]?.installed).toBe(true);
      expect(resolveChromiumKernel(store, runtimesDir, "155.0.8059.85-mlionix.6", "win32").dir).toBe("chromium-155.0.8059.85-mlionix.6");
      expect(resolveChromiumKernel(store, runtimesDir, "155", "win32").dir).toBe("chromium-155.0.8059.85-mlionix.6");

      const dir7 = join(runtimesDir, "chromium-155.0.8059.85-mlionix.7");
      mkdirSync(dir7, { recursive: true });
      writeFileSync(join(dir7, "chrome.exe"), "local-7");
      const preferred7 = findPreferredLocalBuiltinKernel(runtimesDir, "win32");
      expect(preferred7?.id).toBe("155.0.8059.85-mlionix.7");
      expect(listChromiumKernels(store, runtimesDir, "win32").kernels.filter((k) => k.major === 155).length).toBe(1);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
