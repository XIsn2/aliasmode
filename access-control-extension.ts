import { mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { ProfileAccessControl } from "./types.ts";

export const accessControlExtensionDir = (userDataDir: string) =>
  join(userDataDir, "mlionix-access-control");

export interface MediaControlRuntimeConfig {
  muteAudio: boolean;
  blockVideo: boolean;
  maxKb: number;
}

export function normalizeMediaControlConfig(accessControl?: ProfileAccessControl): MediaControlRuntimeConfig {
  const maxKb =
    typeof accessControl?.blockImagesOverKb === "number" &&
    Number.isFinite(accessControl.blockImagesOverKb) &&
    accessControl.blockImagesOverKb > 0
      ? Math.round(accessControl.blockImagesOverKb)
      : 0;
  return {
    muteAudio: !!accessControl?.muteAudio,
    blockVideo: !!accessControl?.blockVideo,
    maxKb,
  };
}

/**
 * Generates, updates, or removes the per-profile MV3 extension inside `userDataDir`
 * to enforce Media Resource Control rules (`muteAudio`, `blockVideo`, `blockImagesOverKb`)
 * across every tab, including live hot-reloads via CDP when global settings change.
 */
export function syncAccessControlExtension(
  userDataDir: string,
  accessControl?: ProfileAccessControl,
  opts?: { keepLoaded?: boolean },
): string | null {
  const dir = accessControlExtensionDir(userDataDir);
  const cfg = normalizeMediaControlConfig(accessControl);
  const { muteAudio, blockVideo, maxKb } = cfg;

  if (!muteAudio && !blockVideo && maxKb <= 0 && !opts?.keepLoaded) {
    if (existsSync(dir)) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure if locked
      }
    }
    return null;
  }

  mkdirSync(dir, { recursive: true });

  const manifest: Record<string, unknown> = {
    manifest_version: 3,
    name: "MlioNix Access Control",
    version: "1.2.0",
    description: "Enforces hot-reloadable profile audio, video, and image size limits.",
    permissions: ["declarativeNetRequest", "tabs", "webRequest"],
    host_permissions: ["<all_urls>"],
    background: {
      service_worker: "background.js",
    },
    web_accessible_resources: [
      {
        resources: ["config.json"],
        matches: ["<all_urls>"],
      },
    ],
    content_scripts: [
      {
        matches: ["<all_urls>"],
        js: ["guard.js"],
        run_at: "document_start",
        all_frames: true,
      },
    ],
  };

  const backgroundJs = `(() => {
  const DEFAULT_CFG = ${JSON.stringify(cfg)};
  const ALL_RULE_IDS = [101, 102, 103, 104, 105, 106, 107, 108];
  const SESSION_RULE_BASE = 1000;
  const SESSION_RULE_CAP = 250;
  let currentCfg = { ...DEFAULT_CFG };
  const blockedImgUrls = [];

  function buildDynamicRules(c) {
    const addRules = [];
    if (c.blockVideo) {
      addRules.push({
        id: 101,
        priority: 1,
        action: { type: "block" },
        condition: { resourceTypes: ["media"] },
      });
      const patterns = ["*.mp4*", "*.webm*", "*.m3u8*", "*.mpd*", "*.flv*", "*.m4v*"];
      patterns.forEach((pattern, i) => {
        addRules.push({
          id: 102 + i,
          priority: 1,
          action: { type: "block" },
          condition: { urlFilter: pattern, resourceTypes: ["media", "xmlhttprequest", "other"] },
        });
      });
    }
    if (c.maxKb === 1) {
      addRules.push({
        id: 108,
        priority: 1,
        action: { type: "block" },
        condition: { resourceTypes: ["image"] },
      });
    }
    return addRules;
  }

  async function clearSessionImgRules() {
    blockedImgUrls.length = 0;
    try {
      const existing = await chrome.declarativeNetRequest.getSessionRules();
      const ids = existing.map((r) => r.id).filter((id) => id >= SESSION_RULE_BASE);
      if (ids.length) {
        await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
      }
    } catch {}
  }

  function rememberOversizedImage(url, tabId) {
    if (!url || currentCfg.maxKb <= 0) return;
    if (!blockedImgUrls.includes(url)) {
      if (blockedImgUrls.length >= SESSION_RULE_CAP) blockedImgUrls.shift();
      blockedImgUrls.push(url);
      const id = SESSION_RULE_BASE + blockedImgUrls.length;
      chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [id],
        addRules: [{
          id,
          priority: 2,
          action: { type: "block" },
          condition: { urlFilter: url, resourceTypes: ["image"] },
        }],
      }).catch(() => {});
    }
    if (typeof tabId === "number" && tabId >= 0) {
      chrome.tabs.sendMessage(tabId, { type: "mlionix-block-img-urls", urls: [url] }).catch(() => {});
    }
  }

  async function applyCfg(next) {
    const prevMaxKb = currentCfg.maxKb;
    currentCfg = {
      muteAudio: !!(next && next.muteAudio),
      blockVideo: !!(next && next.blockVideo),
      maxKb: next && typeof next.maxKb === "number" && next.maxKb > 0 ? Math.round(next.maxKb) : 0,
    };
    if (prevMaxKb !== currentCfg.maxKb) {
      await clearSessionImgRules();
    }
    try {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: ALL_RULE_IDS,
        addRules: buildDynamicRules(currentCfg),
      });
    } catch {}
    try {
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (typeof tab.id !== "number") continue;
        chrome.tabs.update(tab.id, { muted: currentCfg.muteAudio }).catch(() => {});
        chrome.tabs.sendMessage(tab.id, { type: "mlionix-media-config", config: currentCfg }).catch(() => {});
      }
    } catch {}
  }

  async function syncFromDisk() {
    try {
      const res = await fetch(chrome.runtime.getURL("config.json"), { cache: "no-store" });
      if (res && res.ok) {
        await applyCfg(await res.json());
        return;
      }
    } catch {}
    await applyCfg(currentCfg);
  }

  globalThis.__mlionixApplyMediaConfig = (next) => applyCfg(next);

  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      const maxBytes = currentCfg.maxKb > 0 ? currentCfg.maxKb * 1024 : 0;
      if (maxBytes <= 0 || !details.responseHeaders) return;
      for (const h of details.responseHeaders) {
        if (h.name && h.name.toLowerCase() === "content-length" && h.value) {
          const len = Number(h.value);
          if (Number.isFinite(len) && len > maxBytes) {
            rememberOversizedImage(details.url, details.tabId);
          }
          break;
        }
      }
    },
    { urls: ["<all_urls>"], types: ["image"] },
    ["responseHeaders"],
  );

  chrome.tabs.onCreated.addListener((tab) => {
    if (tab && typeof tab.id === "number" && currentCfg.muteAudio) {
      chrome.tabs.update(tab.id, { muted: true }).catch(() => {});
    }
  });
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (currentCfg.muteAudio && (changeInfo.audible || changeInfo.status === "loading")) {
      chrome.tabs.update(tabId, { muted: true }).catch(() => {});
    }
  });
  chrome.runtime.onInstalled.addListener(() => { void syncFromDisk(); });
  chrome.runtime.onStartup.addListener(() => { void syncFromDisk(); });
  void syncFromDisk();
})();`;

  const guardJs = `(() => {
  const BLANK_IMG = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  let cfg = ${JSON.stringify(cfg)};
  const blockedUrls = new Set();
  let obs = null;
  let scanTimer = null;

  function scheduleScan() {
    if (scanTimer !== null) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      applyDomState();
    }, 80);
  }

  function hasRelevantNode(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = node.tagName;
    if (cfg.blockVideo && (tag === "VIDEO" || node.querySelector?.("video"))) return true;
    if (cfg.muteAudio && (tag === "AUDIO" || tag === "VIDEO" || node.querySelector?.("audio, video"))) return true;
    if (cfg.maxKb > 0 && (tag === "IMG" || node.querySelector?.("img"))) return true;
    return false;
  }

  function ensureObserver() {
    if (obs || !document.documentElement) return;
    if (!cfg.blockVideo && cfg.maxKb <= 0 && !cfg.muteAudio) return;
    obs = new MutationObserver((muts) => {
      if (!cfg.blockVideo && cfg.maxKb <= 0 && !cfg.muteAudio) return;
      for (const m of muts) {
        for (const n of m.addedNodes) {
          if (hasRelevantNode(n)) {
            scheduleScan();
            return;
          }
        }
      }
    });
    obs.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  function applyDomState() {
    ensureObserver();
    const mute = !!cfg.muteAudio;
    document.querySelectorAll("audio, video").forEach((el) => {
      try {
        if (mute) {
          if (!el.muted) el.dataset.mlionixMuted = "1";
          el.muted = true;
        } else if (el.dataset.mlionixMuted === "1") {
          el.muted = false;
          delete el.dataset.mlionixMuted;
        }
      } catch {}
    });

    const existingStyle = document.getElementById("mlionix-block-video-style");
    if (cfg.blockVideo) {
      if (!existingStyle) {
        const style = document.createElement("style");
        style.id = "mlionix-block-video-style";
        style.textContent = "video { display: none !important; visibility: hidden !important; }";
        (document.documentElement || document.head || document).appendChild(style);
      }
      const killVideo = (el) => {
        try {
          el.pause?.();
          if (el.getAttribute("src") && !el.dataset.mlionixOrigSrc) {
            el.dataset.mlionixOrigSrc = el.getAttribute("src") || "";
          }
          if (el.hasAttribute("src")) el.removeAttribute("src");
          el.load?.();
        } catch {}
      };
      document.querySelectorAll("video").forEach(killVideo);
    } else if (existingStyle) {
      existingStyle.remove();
    }

    const maxBytes = cfg.maxKb > 0 ? cfg.maxKb * 1024 : 0;
    if (maxBytes > 0) {
      document.querySelectorAll("img").forEach((img) => {
        try {
          if (img.src === BLANK_IMG) return;
          const src = img.dataset.mlionixOrigSrc || img.currentSrc || img.src || "";
          if (!src || src.startsWith("data:")) return;
          let size = 0;
          const entries = performance.getEntriesByName(src);
          const last = entries[entries.length - 1];
          if (last) size = last.transferSize || last.encodedBodySize || 0;
          if (blockedUrls.has(src) || (img.currentSrc && blockedUrls.has(img.currentSrc)) || size > maxBytes) {
            if (size > maxBytes) blockedUrls.add(src);
            if (!img.dataset.mlionixOrigSrc) img.dataset.mlionixOrigSrc = src;
            img.src = BLANK_IMG;
            if (img.hasAttribute("srcset")) img.removeAttribute("srcset");
          }
        } catch {}
      });
      if (blockedUrls.size > 0) {
        document.querySelectorAll("[style*='background']").forEach((el) => {
          try {
            const bg = el.style?.backgroundImage || "";
            if (!bg || bg === "none") return;
            for (const url of blockedUrls) {
              if (bg.includes(url)) {
                if (!el.dataset.mlionixOrigBg) el.dataset.mlionixOrigBg = bg;
                el.style.backgroundImage = "none";
                break;
              }
            }
          } catch {}
        });
      }
    } else {
      blockedUrls.clear();
      document.querySelectorAll("img[data-mlionix-orig-src]").forEach((img) => {
        try {
          img.src = img.dataset.mlionixOrigSrc;
          delete img.dataset.mlionixOrigSrc;
        } catch {}
      });
      document.querySelectorAll("[data-mlionix-orig-bg]").forEach((el) => {
        try {
          el.style.backgroundImage = el.dataset.mlionixOrigBg;
          delete el.dataset.mlionixOrigBg;
        } catch {}
      });
    }
  }

  function setCfg(next) {
    cfg = {
      muteAudio: !!(next && next.muteAudio),
      blockVideo: !!(next && next.blockVideo),
      maxKb: next && typeof next.maxKb === "number" && next.maxKb > 0 ? Math.round(next.maxKb) : 0,
    };
    if (cfg.maxKb <= 0) blockedUrls.clear();
    applyDomState();
  }

  try {
    const po = new PerformanceObserver((list) => {
      const maxBytes = cfg.maxKb > 0 ? cfg.maxKb * 1024 : 0;
      if (maxBytes <= 0) return;
      let hit = false;
      for (const entry of list.getEntries()) {
        if (entry.initiatorType === "img" || entry.initiatorType === "css") {
          const sz = entry.transferSize || entry.encodedBodySize || 0;
          if (sz > maxBytes) {
            blockedUrls.add(entry.name);
            hit = true;
          }
        }
      }
      if (hit) applyDomState();
    });
    po.observe({ type: "resource", buffered: true });
  } catch {}

  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg) return;
      if (msg.type === "mlionix-media-config" && msg.config) setCfg(msg.config);
      if (msg.type === "mlionix-block-img-urls" && Array.isArray(msg.urls)) {
        for (const u of msg.urls) {
          if (typeof u === "string" && u) blockedUrls.add(u);
        }
        applyDomState();
      }
    });
    fetch(chrome.runtime.getURL("config.json"), { cache: "no-store" })
      .then((r) => (r && r.ok ? r.json() : null))
      .then((data) => { if (data) setCfg(data); })
      .catch(() => {});
  } catch {}

  document.addEventListener("load", (e) => {
    if (cfg.maxKb > 0 && e?.target && e.target.tagName === "IMG") applyDomState();
  }, true);
  window.addEventListener("mlionix-media-config", (e) => {
    if (e && e.detail) setCfg(e.detail);
  });
  window.addEventListener("DOMContentLoaded", applyDomState, { passive: true });
  window.addEventListener("load", applyDomState, { passive: true });
  applyDomState();
})();`;

  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(join(dir, "config.json"), JSON.stringify(cfg));
  writeFileSync(join(dir, "background.js"), backgroundJs);
  writeFileSync(join(dir, "guard.js"), guardJs);
  return dir;
}
