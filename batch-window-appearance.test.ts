import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProfileStore } from "./store.ts";
import { handleUiRequest } from "./ui.ts";
import type { Launcher } from "./launcher.ts";
import type { Profile } from "./types.ts";

// NOTE: parse.ts is deliberately NOT imported here. Loading it pulls in the
// whole sidecar dependency tree (firefox-config, camoufox-js, ...), which the
// local test scratch cannot resolve. The parser is a 3-way equality check, so
// its exact source is asserted below instead; `tsc --noEmit` on the repo
// already typechecks the parser and every call site.
const root = import.meta.dir;
const read = (p: string) => readFileSync(join(root, p), "utf8").replaceAll("\r\n", "\n");
const app = ["web/app.tsx", "web/components/app-icons.tsx", "web/components/roster-editors.tsx", "web/components/fingerprint-settings.tsx"].map(read).join("\n");
const modals = read("web/batch-edit-modals.tsx");
const api = read("web/api.ts");
const ui = read("ui.ts");
const launcher = read("launcher.ts");
const types = read("types.ts");
const parse = read("parse.ts");
const zhCN = JSON.parse(read("web/locales/zh-CN.json")) as Record<string, string>;

test("window appearance parser accepts only system/light/dark", () => {
  expect(parse).toContain('export function parseStrictWindowAppearance(value: unknown): "system" | "light" | "dark" {');
  expect(parse).toContain('if (value !== "system" && value !== "light" && value !== "dark") {');
  expect(parse).toContain('throw new Error("invalid window appearance: expected system, light, or dark");');
});

test("batch edit menu offers window appearance after operating system", () => {
  expect(app).toContain('{t("Window appearance")}');
  expect(app.indexOf('setBatchEditModal("window_appearance")')).toBeGreaterThan(
    app.indexOf('setBatchEditModal("os")'),
  );
});

test("batch edit modal collects the three appearance choices", () => {
  expect(modals).toContain('"window_appearance"');
  expect(modals).toContain('window_appearance: "修改窗口外观"');
  expect(modals).toContain('{ kind: "window_appearance", windowAppearance }');
  expect(modals).toContain("跟随系统");
  expect(modals).toContain("已批量修改窗口外观，重启对应环境后生效");
  expect(modals).toContain("仅 Chromium 内核环境生效");
});

test("batch update API and handler persist window appearance per profile", () => {
  expect(api).toContain('{ kind: "window_appearance"; windowAppearance: "system" | "light" | "dark" }');
  expect(ui).toContain('kind === "window_appearance"');
  expect(ui).toContain("parseStrictWindowAppearance(action.windowAppearance)");
  expect(ui).toContain("p.windowAppearance = windowAppearance;");
  expect(types).toContain('windowAppearance?: "system" | "light" | "dark";');
});

test("launcher writes the Chromium color scheme pref at launch", () => {
  expect(launcher).toContain('windowAppearance?: "system" | "light" | "dark";');
  expect(launcher).toContain('const colorScheme = opts.windowAppearance === "dark" ? 2 : opts.windowAppearance === "light" ? 1 : 0;');
  expect(launcher).toContain("color_scheme: colorScheme,");
  expect(launcher).toContain("color_scheme2: colorScheme,");
  expect(launcher).toContain("hasAppearancePref");
});

test("window appearance label is translated", () => {
  expect(zhCN["Window appearance"]).toBe("窗口外观");
});

test("fingerprint batch modal renders timezone and language directly without add button", () => {
  expect(modals).not.toContain("+ 添加修改项");
  expect(modals).not.toContain("移除时区修改项");
  expect(modals).not.toContain("移除语言修改项");
  expect(modals).not.toContain("fpHasTz");
  expect(modals).not.toContain("fpHasLang");
  expect(modals).toContain("<span>时区</span>");
  expect(modals).toContain("<span>语言</span>");
  expect(modals).toContain('kind: "fingerprint_params"');
  expect(modals).toContain("timezone: { mode: fpTzMode, value: fpTzValue }");
});

test("batch fingerprint_params IP-match saves 60+ proxied profiles instantly without blocking GeoIP fetch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mlionix-fp-batch-"));
  const store = new ProfileStore(join(dir, "test.sqlite"));
  try {
    const ids: string[] = [];
    for (let i = 1; i <= 60; i++) {
      const id = `fp_${i}`;
      ids.push(id);
      const profile: Profile = {
        id,
        accId: "",
        name: `Env ${i}`,
        group: "",
        platform: "",
        username: "",
        password: "",
        twofa: "",
        proxy: { type: "http", host: "127.0.0.1", port: String(10000 + i), user: "u", pass: "p" },
        ua: "",
        timezone: "America/New_York",
        timezoneManual: true,
        locale: "en-US",
        localeManual: true,
        screenWidth: 1920,
        screenHeight: 1080,
        fingerprintSeed: i,
        cookies: [],
        seeded: false,
      };
      store.upsertProfile(profile);
    }
    store.setProxyCheckStatus("fp_1", { status: "working", country: "JP", ip: "1.2.3.4", checkedAt: Date.now() });

    let fetchCalls = 0;
    const mockLauncher = { running: () => new Set<string>() } as unknown as Launcher;
    const t0 = performance.now();
    const res = await handleUiRequest(
      new Request("http://127.0.0.1:58221/ui/api/profiles/batch-update", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ids,
          action: {
            kind: "fingerprint_params",
            timezone: { mode: "ip" },
            locale: { mode: "ip" },
          },
        }),
      }),
      mockLauncher,
      store,
      null,
      {
        timezoneFetch: async () => {
          fetchCalls++;
          throw new Error("Should not call timezoneFetch during batch save");
        },
      },
    );
    const elapsedMs = performance.now() - t0;
    const body = (await res!.json()) as { ok?: boolean; updated?: number };

    expect(body.ok).toBe(true);
    expect(body.updated).toBe(60);
    expect(fetchCalls).toBe(0);
    expect(elapsedMs).toBeLessThan(500);

    const p1 = store.getProfile("fp_1")!;
    expect(p1.timezoneManual).toBeUndefined();
    expect(p1.localeManual).toBeUndefined();
    expect(p1.locale).toBe("ja-JP");

    const p2 = store.getProfile("fp_2")!;
    expect(p2.timezoneManual).toBeUndefined();
    expect(p2.localeManual).toBeUndefined();
    expect(p2.locale).toBe("en-US");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
