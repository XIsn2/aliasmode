import { expect, test } from "bun:test";
import { readThemeChoice, themeCookie } from "./theme.ts";

test("theme cookie survives loopback port changes and wins over local storage", () => {
  expect(readThemeChoice("other=value; aliasmode.shell.theme=dark", "light")).toBe("dark");
  expect(readThemeChoice("aliasmode.shell.theme=system", "light")).toBe("system");
  expect(readThemeChoice("aliasmode.shell.theme=light", "dark")).toBe("light");
  expect(readThemeChoice("aliasmode.shell.theme=pure-snow", "light")).toBe("pure-snow");
  expect(readThemeChoice("aliasmode.shell.theme=nord-night", "light")).toBe("nord-night");
  expect(readThemeChoice("aliasmode.shell.theme=sage-zen", "dark")).toBe("sage-zen");
  expect(readThemeChoice("aliasmode.shell.theme=oled-black", "light")).toBe("oled-black");
  expect(readThemeChoice("aliasmode.shell.theme=linear-dark", "light")).toBe("linear-dark");
  expect(readThemeChoice("aliasmode.shell.theme=linear-light", "dark")).toBe("linear-light");
  expect(readThemeChoice("aliasmode.shell.theme=soft-dark", "light")).toBe("soft-dark");
  expect(readThemeChoice("aliasmode.shell.theme=midnight", "light")).toBe("midnight");
});

test("theme selection falls back safely when the cookie is absent or invalid", () => {
  expect(readThemeChoice("", "dark")).toBe("dark");
  expect(readThemeChoice("aliasmode.shell.theme=invalid", "system")).toBe("system");
  // Fresh install / invalid stored value falls back to Linear Dark (the
  // design-token doc's recommended default), not the old light theme.
  expect(readThemeChoice("aliasmode.shell.theme=invalid", "invalid")).toBe("linear-dark");
  expect(readThemeChoice("", null)).toBe("linear-dark");
});

test("theme cookie is host-only, persistent, and valid on the loopback HTTP origin", () => {
  expect(themeCookie("dark")).toBe(
    "aliasmode.shell.theme=dark; Path=/; Max-Age=31536000; SameSite=Strict",
  );
  expect(themeCookie("dark")).not.toContain("Domain=");
  expect(themeCookie("dark")).not.toContain("Secure");
});
