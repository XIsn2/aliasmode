import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Profile } from "./types.ts";

/**
 * Deterministic MV3 extension ID derived from PROFILE_CARD_PUBLIC_KEY_B64.
 * Keeping a fixed ID ensures restored sessions always resolve Tab 0 cleanly
 * across restarts and profile folder paths, with zero sidecar port dependency.
 */
export const PROFILE_CARD_EXTENSION_ID = "bjdlgjbidlpbjgnpdchafhpmggfffjfi";
export const PROFILE_CARD_URL = `chrome-extension://${PROFILE_CARD_EXTENSION_ID}/card.html`;

const PROFILE_CARD_PUBLIC_KEY_B64 =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvnyCfuX9DSrQpn89hnXRJt1n66LONK7WjuGV6BQY+hik4ftY8+Lb015i59e+dVIj0klT9yMcK4NIzZZz4AhUMjtCqTxPt54llI2wTPw0SAJFAXVbNVIrDjwguIGdfiWw1cT7tdlqr6J8xNLBnRvY8DTgkq36U26B+92y3NRx7GIDkIqZkNdaVi/B2qcy21Pp9XvvsnyKqFyUHAJbYhetW5Hp1hl6nQkw/sbB+pEOvGL7rVtRJEp0HNGogBgmgtxeLfctJt50D0J0SxW+PQYSpz8CwYzhp2mOln21sV+YBoy+8SdrAOhpVgSUhNAZhjtoou6ylb5DuAld96f8s8KnqQIDAQAB";

/** 48x48 MlioNix brand PNG icon for Tab 0 favicon and Omnibox extension chip. */
const MLIONIX_ICON_48_B64 =
  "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";

export type ProfileLabelMode = "name" | "number";

export function parseProfileLabelMode(raw: unknown): ProfileLabelMode {
  return raw === "number" ? "number" : "name";
}

/**
 * Resolves the compact operator-facing label shown in Tab 0, the Omnibox
 * extension pill, and the profile identity page.
 * Defaults to the profile name (`mode === "name"`), or the profile number when
 * the operator chooses `mode === "number"`.
 */
export function resolveProfileDisplayLabel(
  name: string | undefined,
  displayNo: string | number | null | undefined,
  mode: ProfileLabelMode = "name",
): string {
  const cleanName = (name ?? "").trim();
  const cleanNo = displayNo != null ? String(displayNo).trim() : "";
  if (mode === "number") return cleanNo || cleanName || "MlioNix";
  return cleanName || cleanNo || "MlioNix";
}

export const profileCardExtensionDir = (userDataDir: string) =>
  join(userDataDir, "mlionix-profile-card");

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Generates or updates a zero-content-script MV3 extension inside `userDataDir`
 * that pins a MoreLogin-style identity tab (`[MlioNix Icon] <label>`) at Tab 0
 * and renders `<label>` natively in Chromium's Omnibox left extension chip.
 */
export function syncProfileCardExtension(
  userDataDir: string,
  profile: Profile,
  displayNo: string | number | null | undefined,
  mode: ProfileLabelMode = "name",
): string {
  const dir = profileCardExtensionDir(userDataDir);
  mkdirSync(dir, { recursive: true });

  const label = resolveProfileDisplayLabel(profile.name, displayNo, mode);
  const noText = displayNo != null && String(displayNo).trim() ? String(displayNo).trim() : "—";
  const nameText = (profile.name ?? "").trim() || "—";
  const proxyText = profile.proxy
    ? `${profile.proxy.type}://${profile.proxy.host}:${profile.proxy.port}`
    : "直连 / 未配置";
  const browserText = profile.engine === "firefox"
    ? "MlioNix Firefox"
    : profile.chromiumRuntime
      ? "MlioNix Chromium"
      : "CloakBrowser";
  const launchId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const iconPath = join(dir, "icon.png");
  if (!existsSync(iconPath)) {
    writeFileSync(iconPath, Buffer.from(MLIONIX_ICON_48_B64, "base64"));
  }

  const manifest = {
    manifest_version: 3,
    name: label,
    short_name: label,
    version: "1.0.0",
    description: "MlioNix profile identity tab.",
    key: PROFILE_CARD_PUBLIC_KEY_B64,
    permissions: ["tabs", "storage"],
    background: {
      service_worker: "bg.js",
    },
    icons: {
      "16": "icon.png",
      "32": "icon.png",
      "48": "icon.png",
      "128": "icon.png",
    },
  };

  const bgJs = `const LAUNCH_ID = ${JSON.stringify(launchId)};
const CARD_URL = chrome.runtime.getURL("card.html");
const BLANK_URLS = new Set([
  "",
  "about:blank",
  "chrome://newtab/",
  "chrome://newtab",
  "chrome://new-tab-page/",
  "chrome://ungoogled-first-run/",
]);

let inFlight = false;

async function ensureProfileCardTab() {
  if (inFlight) return;
  inFlight = true;
  try {
    try {
      const stored = await chrome.storage.session.get("launchId");
      if (stored && stored.launchId === LAUNCH_ID) return;
      await chrome.storage.session.set({ launchId: LAUNCH_ID });
    } catch {}

    const tabs = await chrome.tabs.query({ windowType: "normal" });
    if (!tabs || tabs.length === 0) return;

    const winId = tabs[0].windowId;
    const winTabs = tabs.filter((t) => t.windowId === winId);
    const existing = winTabs.find((t) => {
      const u = t.pendingUrl || t.url || "";
      return u === CARD_URL || u.startsWith(CARD_URL + "?") || u.startsWith(CARD_URL + "#");
    });

    if (existing && existing.id != null) {
      if (existing.index !== 0) {
        await chrome.tabs.move(existing.id, { index: 0 }).catch(() => {});
      }
      return;
    }

    if (winTabs.length === 1) {
      const only = winTabs[0];
      const u = (only.pendingUrl || only.url || "").toLowerCase();
      if (BLANK_URLS.has(u) && only.id != null) {
        await chrome.tabs.update(only.id, { url: CARD_URL });
        return;
      }
    }

    await chrome.tabs.create({ windowId: winId, url: CARD_URL, index: 0, active: false });
  } catch {
    // Best-effort: never interfere with normal browsing.
  } finally {
    inFlight = false;
  }
}

chrome.runtime.onStartup.addListener(() => { void ensureProfileCardTab(); });
chrome.runtime.onInstalled.addListener(() => { void ensureProfileCardTab(); });
setTimeout(() => { void ensureProfileCardTab(); }, 180);
`;

  const cardHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(label)}</title>
  <link rel="icon" type="image/png" href="icon.png" />
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
      background: linear-gradient(180deg, #f3f7ff 0%, #f8fafc 46%, #ffffff 100%);
      color: #1d2129;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 28px 18px;
    }
    .shell {
      width: 100%;
      max-width: 620px;
      background: #ffffff;
      border: 1px solid #e5ebf5;
      border-radius: 16px;
      box-shadow: 0 12px 36px rgba(37, 99, 235, 0.08);
      overflow: hidden;
    }
    .head {
      display: flex;
      align-items: center;
      gap: 14px;
      padding: 20px 24px;
      background: linear-gradient(135deg, #eef4ff 0%, #f7faff 100%);
      border-bottom: 1px solid #e6edf8;
    }
    .head img {
      width: 40px;
      height: 40px;
      border-radius: 10px;
      box-shadow: 0 4px 12px rgba(37, 99, 235, 0.16);
      flex: 0 0 auto;
    }
    .title-wrap { min-width: 0; flex: 1; }
    .badge-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    h1 {
      margin: 0;
      font-size: 20px;
      font-weight: 700;
      color: #111827;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      padding: 2px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: #dbeafe;
      color: #1d4ed8;
    }
    .sub {
      margin-top: 4px;
      font-size: 12.5px;
      color: #64748b;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 1px;
      background: #eef2f7;
    }
    .cell {
      background: #ffffff;
      padding: 14px 20px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .cell.full { grid-column: 1 / -1; }
    .k { font-size: 11.5px; color: #86909c; }
    .v {
      font-size: 13.5px;
      font-weight: 600;
      color: #1d2129;
      word-break: break-all;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
  </style>
</head>
<body>
  <main class="shell">
    <header class="head">
      <img src="icon.png" alt="MlioNix" />
      <div class="title-wrap">
        <div class="badge-row">
          <h1>${escapeHtml(label)}</h1>
          <span class="pill">MlioNix</span>
        </div>
        <div class="sub">${escapeHtml(browserText)} · 当前显示模式：${mode === "number" ? "编号" : "环境名"}</div>
      </div>
    </header>
    <section class="grid">
      <div class="cell"><span class="k">环境名称</span><span class="v">${escapeHtml(nameText)}</span></div>
      <div class="cell"><span class="k">环境编号</span><span class="v mono">${escapeHtml(noText)}</span></div>
      <div class="cell"><span class="k">分组</span><span class="v">${escapeHtml(profile.group || "—")}</span></div>
      <div class="cell"><span class="k">平台</span><span class="v">${escapeHtml(profile.platform || "—")}</span></div>
      <div class="cell"><span class="k">时区</span><span class="v mono">${escapeHtml(profile.timezone || "—")}</span></div>
      <div class="cell"><span class="k">语言</span><span class="v mono">${escapeHtml(profile.locale || "—")}</span></div>
      <div class="cell full"><span class="k">代理信息</span><span class="v mono">${escapeHtml(proxyText)}</span></div>
      ${profile.notes ? `<div class="cell full"><span class="k">备注</span><span class="v">${escapeHtml(profile.notes)}</span></div>` : ""}
    </section>
  </main>
</body>
</html>
`;

  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(join(dir, "bg.js"), bgJs);
  writeFileSync(join(dir, "card.html"), cardHtml);
  return dir;
}
