import { describe, expect, test } from "bun:test";
import enUS from "./web/locales/en-US.json";
import zhCN from "./web/locales/zh-CN.json";
import ruRU from "./web/locales/ru-RU.json";
import { translate } from "./web/i18n.tsx";

describe("Phase 3D: i18n locale key alignment", () => {
  const en = enUS as Record<string, string>;
  const zh = zhCN as Record<string, string>;
  const ru = ruRU as Record<string, string>;

  test("en-US covers 100% of zh-CN keys", () => {
    const missing = Object.keys(zh).filter((k) => !Object.prototype.hasOwnProperty.call(en, k));
    expect(missing).toEqual([]);
    expect(en["language.nativeName"]).toBe("English");
    expect(zh["language.nativeName"]).toBe("简体中文");
  });

  test("new Phase 2C/3A/3B UI keys translate cleanly across en-US, zh-CN, and ru-RU", () => {
    const tables = { "en-US": en, "zh-CN": zh, "ru-RU": ru };
    expect(translate(tables, "zh-CN", "Synchronizer")).toBe("同步器");
    expect(translate(tables, "en-US", "Synchronizer")).toBe("Synchronizer");
    expect(translate(tables, "ru-RU", "Synchronizer")).toBe("Синхронизатор");
    expect(translate(tables, "zh-CN", "Multi-Window Synchronizer Console")).toBe("多窗口同步器控制台");
    expect(translate(tables, "zh-CN", "External MCP Server Registry (stdio / SSE)")).toBe("外部 MCP Server 注册表（stdio / SSE）");
    expect(translate(tables, "zh-CN", "Confirm Action")).toBe("请确认操作");
  });
});
