import { mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { ProfileAccessControl } from "./types.ts";
import {
  DEFAULT_SIMULATED_PASTE_SETTINGS,
  parseSimulatedPasteSettings,
  type SimulatedPasteSettings,
} from "./settings-presets.ts";

export const accessControlExtensionDir = (userDataDir: string) =>
  join(userDataDir, "mlionix-access-control");

export interface MediaControlRuntimeConfig {
  muteAudio: boolean;
  blockVideo: boolean;
  maxKb: number;
  simulatedPaste: SimulatedPasteSettings;
}

export function normalizeMediaControlConfig(
  accessControl?: ProfileAccessControl,
  simulatedPaste?: SimulatedPasteSettings,
): MediaControlRuntimeConfig {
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
    simulatedPaste: simulatedPaste ? parseSimulatedPasteSettings(simulatedPaste) : { ...DEFAULT_SIMULATED_PASTE_SETTINGS },
  };
}

/**
 * Generates, updates, or removes the per-profile MV3 extension inside `userDataDir`
 * to enforce Media Resource Control rules (`muteAudio`, `blockVideo`, `blockImagesOverKb`)
 * and Simulated Paste (`contextMenus` + `Ctrl+Shift+Y` + offscreen clipboard reader)
 * across every tab, including live hot-reloads via CDP when global settings change.
 */
export function syncAccessControlExtension(
  userDataDir: string,
  accessControl?: ProfileAccessControl,
  opts?: { keepLoaded?: boolean; simulatedPaste?: SimulatedPasteSettings },
): string | null {
  const dir = accessControlExtensionDir(userDataDir);
  const cfg = normalizeMediaControlConfig(accessControl, opts?.simulatedPaste);
  const { muteAudio, blockVideo, maxKb, simulatedPaste } = cfg;

  if (!muteAudio && !blockVideo && maxKb <= 0 && !simulatedPaste.enabled && !opts?.keepLoaded) {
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
    version: "1.3.0",
    description: "Enforces hot-reloadable profile media limits and simulated paste.",
    permissions: ["declarativeNetRequest", "tabs", "webRequest", "contextMenus", "clipboardRead", "offscreen"],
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

  const offscreenHtml = `<!doctype html>
<html>
  <head><meta charset="utf-8" /></head>
  <body>
    <textarea id="mlionix-clip-reader"></textarea>
    <script src="offscreen.js"></script>
  </body>
</html>`;

  const offscreenJs = `chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== "mlionix-offscreen-read-clipboard") return false;
  try {
    const ta = document.getElementById("mlionix-clip-reader");
    ta.value = "";
    ta.focus();
    document.execCommand("paste");
    sendResponse({ ok: true, text: typeof ta.value === "string" ? ta.value : "" });
  } catch (err) {
    sendResponse({ ok: false, error: String(err) });
  }
  return true;
});`;

  const backgroundJs = `(() => {
  const DEFAULT_CFG = ${JSON.stringify(cfg)};
  const ALL_RULE_IDS = [101, 102, 103, 104, 105, 106, 107, 108];
  const SESSION_RULE_BASE = 1000;
  const SESSION_RULE_CAP = 250;
  const MENU_ID = "mlionix-sim-paste";
  let currentCfg = {
    ...DEFAULT_CFG,
    simulatedPaste: { ...DEFAULT_CFG.simulatedPaste },
  };
  const blockedImgUrls = [];

  function normalizePaste(raw) {
    const minRaw = raw && typeof raw.minDelayMs === "number" && Number.isFinite(raw.minDelayMs)
      ? Math.max(0, Math.min(10000, Math.round(raw.minDelayMs)))
      : 50;
    const maxRaw = raw && typeof raw.maxDelayMs === "number" && Number.isFinite(raw.maxDelayMs)
      ? Math.max(0, Math.min(10000, Math.round(raw.maxDelayMs)))
      : 200;
    return {
      enabled: !!(raw && raw.enabled),
      minDelayMs: minRaw,
      maxDelayMs: Math.max(minRaw, maxRaw),
    };
  }

  function syncContextMenu() {
    const enabled = !!(currentCfg.simulatedPaste && currentCfg.simulatedPaste.enabled);
    try {
      chrome.contextMenus.update(MENU_ID, {
        title: "粘贴仿真 (Ctrl+Shift+Y)",
        contexts: ["editable"],
        visible: enabled,
        enabled,
      }, () => {
        if (chrome.runtime.lastError) {
          chrome.contextMenus.create({
            id: MENU_ID,
            title: "粘贴仿真 (Ctrl+Shift+Y)",
            contexts: ["editable"],
            visible: enabled,
            enabled,
          }, () => { void chrome.runtime.lastError; });
        }
      });
    } catch {}
  }

  async function readClipboardText() {
    try {
      if (chrome.offscreen) {
        const offscreenUrl = chrome.runtime.getURL("offscreen.html");
        let hasDoc = false;
        if (typeof chrome.offscreen.hasDocument === "function") {
          hasDoc = await chrome.offscreen.hasDocument().catch(() => false);
        }
        if (!hasDoc) {
          await chrome.offscreen.createDocument({
            url: offscreenUrl,
            reasons: ["CLIPBOARD"],
            justification: "Read clipboard text for character-by-character simulated input.",
          }).catch(() => {});
        }
        const resp = await chrome.runtime.sendMessage({ type: "mlionix-offscreen-read-clipboard" });
        if (resp && resp.ok && typeof resp.text === "string") {
          return { ok: true, text: resp.text };
        }
      }
    } catch (err) {
      return { ok: false, error: String(err) };
    }
    return { ok: false, error: "clipboard_unavailable" };
  }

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
      simulatedPaste: normalizePaste(next && next.simulatedPaste ? next.simulatedPaste : currentCfg.simulatedPaste),
    };
    syncContextMenu();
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

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU_ID || !tab || typeof tab.id !== "number") return;
    if (!currentCfg.simulatedPaste || !currentCfg.simulatedPaste.enabled) return;
    void (async () => {
      const clip = await readClipboardText();
      const frameOpts = typeof info.frameId === "number" ? { frameId: info.frameId } : undefined;
      chrome.tabs.sendMessage(tab.id, {
        type: "mlionix-do-simulated-paste",
        text: clip.ok ? clip.text : null,
        needPageFallback: !clip.ok,
        config: currentCfg.simulatedPaste,
      }, frameOpts).catch(() => {});
    })();
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== "mlionix-request-simulated-paste") return false;
    if (!currentCfg.simulatedPaste || !currentCfg.simulatedPaste.enabled) {
      sendResponse({ ok: false, disabled: true });
      return false;
    }
    void readClipboardText().then((res) => {
      sendResponse({ ...res, config: currentCfg.simulatedPaste });
    });
    return true;
  });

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
  const NON_TEXT_INPUT_TYPES = new Set([
    "button", "submit", "reset", "checkbox", "radio", "file", "hidden", "range", "color", "image",
  ]);
  let cfg = ${JSON.stringify(cfg)};
  const blockedUrls = new Set();
  let obs = null;
  let scanTimer = null;
  let lastContextTarget = null;
  let pasteRunId = 0;

  function deepActiveElement() {
    let cur = document.activeElement;
    while (cur && cur.shadowRoot && cur.shadowRoot.activeElement) {
      cur = cur.shadowRoot.activeElement;
    }
    return cur;
  }

  function resolveEditableTarget(node) {
    let cur = node;
    if (cur && cur.nodeType === 3) cur = cur.parentElement;
    if (!cur || cur.nodeType !== 1) return null;
    if (cur.tagName === "TEXTAREA") {
      return (!cur.disabled && !cur.readOnly) ? cur : null;
    }
    if (cur.tagName === "INPUT") {
      const type = String(cur.type || "text").toLowerCase();
      if (NON_TEXT_INPUT_TYPES.has(type)) return null;
      return (!cur.disabled && !cur.readOnly) ? cur : null;
    }
    if (cur.isContentEditable) {
      let host = cur;
      while (host.parentElement && host.parentElement.isContentEditable) {
        host = host.parentElement;
      }
      return host;
    }
    const editableAncestor = cur.closest ? cur.closest("[contenteditable]") : null;
    if (editableAncestor && editableAncestor.isContentEditable) return editableAncestor;
    return null;
  }

  function dispatchKeyEvent(el, type, ch) {
    const isEnter = ch === "\\n";
    const key = isEnter ? "Enter" : ch;
    const code = isEnter ? "Enter" : "";
    const keyCode = isEnter ? 13 : ch.charCodeAt(0);
    try {
      el.dispatchEvent(new KeyboardEvent(type, {
        key,
        code,
        keyCode,
        which: keyCode,
        bubbles: true,
        cancelable: true,
        composed: true,
      }));
    } catch {}
  }

  function setNativeInputValue(el, nextValue) {
    const proto = el.tagName === "TEXTAREA"
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && typeof desc.set === "function") {
      desc.set.call(el, nextValue);
    } else {
      el.value = nextValue;
    }
  }

  function insertCharIntoContentEditable(el, ch) {
    const isEnter = ch === "\\n";
    let inserted = false;
    try {
      if (isEnter) {
        inserted = document.execCommand("insertLineBreak", false) || document.execCommand("insertParagraph", false);
      } else {
        inserted = document.execCommand("insertText", false, ch);
      }
    } catch {
      inserted = false;
    }
    if (inserted) return;

    try {
      const inputType = isEnter ? "insertLineBreak" : "insertText";
      const beforeEv = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType,
        data: isEnter ? null : ch,
      });
      el.dispatchEvent(beforeEv);
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const node = isEnter ? document.createElement("br") : document.createTextNode(ch);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        el.appendChild(isEnter ? document.createElement("br") : document.createTextNode(ch));
      }
      el.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        composed: true,
        isComposing: false,
        inputType,
        data: isEnter ? null : ch,
      }));
    } catch {}
  }

  function insertCharIntoField(el, ch) {
    const isEnter = ch === "\\n";
    const inputType = isEnter ? "insertLineBreak" : "insertText";
    const data = isEnter ? null : ch;
    let start = null;
    let end = null;
    try {
      if (typeof el.selectionStart === "number" && typeof el.selectionEnd === "number") {
        start = el.selectionStart;
        end = el.selectionEnd;
      }
    } catch {}

    let beforeCancelled = false;
    try {
      const beforeEv = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType,
        data,
      });
      beforeCancelled = !el.dispatchEvent(beforeEv);
    } catch {}

    if (!beforeCancelled) {
      const cur = typeof el.value === "string" ? el.value : "";
      const next = start !== null && end !== null
        ? cur.slice(0, start) + ch + cur.slice(end)
        : cur + ch;
      setNativeInputValue(el, next);
      if (start !== null) {
        try {
          el.setSelectionRange(start + ch.length, start + ch.length);
        } catch {}
      }
    }

    try {
      el.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        composed: true,
        isComposing: false,
        inputType,
        data,
      }));
    } catch {
      try { el.dispatchEvent(new Event("input", { bubbles: true })); } catch {}
    }
  }

  async function typeSimulatedText(el, rawText, spCfg) {
    if (!el || !el.isConnected || typeof rawText !== "string" || !rawText.length) return;
    const myRunId = ++pasteRunId;
    const minMs = spCfg && typeof spCfg.minDelayMs === "number" && Number.isFinite(spCfg.minDelayMs)
      ? Math.max(0, Math.round(spCfg.minDelayMs))
      : 50;
    const maxRaw = spCfg && typeof spCfg.maxDelayMs === "number" && Number.isFinite(spCfg.maxDelayMs)
      ? Math.max(0, Math.round(spCfg.maxDelayMs))
      : 200;
    const maxMs = Math.max(minMs, maxRaw);
    const chars = Array.from(rawText.replace(/\\r\\n?/g, "\\n"));

    try {
      if (deepActiveElement() !== el) el.focus?.();
    } catch {}

    for (const ch of chars) {
      if (myRunId !== pasteRunId || !el.isConnected) return;
      const delay = minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
      if (delay > 0) {
        await new Promise((r) => setTimeout(r, delay));
        if (myRunId !== pasteRunId || !el.isConnected) return;
      }
      try {
        if (deepActiveElement() !== el && !el.contains?.(deepActiveElement())) el.focus?.();
      } catch {}

      dispatchKeyEvent(el, "keydown", ch);
      if (el.isContentEditable) {
        insertCharIntoContentEditable(el, ch);
      } else {
        insertCharIntoField(el, ch);
      }
      dispatchKeyEvent(el, "keyup", ch);
    }

    if (myRunId === pasteRunId && el.isConnected && !el.isContentEditable) {
      try { el.dispatchEvent(new Event("change", { bubbles: true })); } catch {}
    }
  }

  async function triggerSimulatedPaste(target, presetText, spCfg) {
    if (!target) return;
    let text = typeof presetText === "string" ? presetText : null;
    if (text === null) {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
          text = await navigator.clipboard.readText();
        }
      } catch {}
    }
    if (typeof text !== "string" || !text.length) return;
    await typeSimulatedText(target, text, spCfg || cfg.simulatedPaste);
  }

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
      simulatedPaste: next && next.simulatedPaste ? next.simulatedPaste : cfg.simulatedPaste,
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
      if (msg.type === "mlionix-do-simulated-paste") {
        const spCfg = msg.config || cfg.simulatedPaste;
        if (!spCfg || !spCfg.enabled) return;
        const target = resolveEditableTarget(lastContextTarget) || resolveEditableTarget(deepActiveElement());
        if (target) void triggerSimulatedPaste(target, msg.text, spCfg);
      }
    });
    fetch(chrome.runtime.getURL("config.json"), { cache: "no-store" })
      .then((r) => (r && r.ok ? r.json() : null))
      .then((data) => { if (data) setCfg(data); })
      .catch(() => {});
  } catch {}

  document.addEventListener("contextmenu", (e) => {
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    const candidate = path[0] || e.target;
    lastContextTarget = resolveEditableTarget(candidate);
  }, true);

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      pasteRunId++;
      return;
    }
    if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return;
    if (e.code !== "KeyY" && String(e.key || "").toLowerCase() !== "y") return;
    if (!cfg.simulatedPaste || !cfg.simulatedPaste.enabled) return;
    const target = resolveEditableTarget(deepActiveElement());
    if (!target) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      chrome.runtime.sendMessage({ type: "mlionix-request-simulated-paste" }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          void triggerSimulatedPaste(target, null, cfg.simulatedPaste);
          return;
        }
        void triggerSimulatedPaste(target, resp.text, resp.config || cfg.simulatedPaste);
      });
    } catch {
      void triggerSimulatedPaste(target, null, cfg.simulatedPaste);
    }
  }, true);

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
  writeFileSync(join(dir, "offscreen.html"), offscreenHtml);
  writeFileSync(join(dir, "offscreen.js"), offscreenJs);
  writeFileSync(join(dir, "background.js"), backgroundJs);
  writeFileSync(join(dir, "guard.js"), guardJs);
  return dir;
}
