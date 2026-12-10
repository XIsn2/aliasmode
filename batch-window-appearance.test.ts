import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// NOTE: parse.ts is deliberately NOT imported here. Loading it pulls in the
// whole sidecar dependency tree (firefox-config, camoufox-js, ...), which the
// local test scratch cannot resolve. The parser is a 3-way equality check, so
// its exact source is asserted below instead; `tsc --noEmit` on the repo
// already typechecks the parser and every call site.
const root = import.meta.dir;
const read = (p: string) => readFileSync(join(root, p), "utf8").replaceAll("\r\n", "\n");
const app = read("web/app.tsx");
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
