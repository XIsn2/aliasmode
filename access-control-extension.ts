import { mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { ProfileAccessControl } from "./types.ts";

export const accessControlExtensionDir = (userDataDir: string) =>
  join(userDataDir, "mlionix-access-control");

/**
 * Generates or removes a lightweight per-profile MV3 extension inside `userDataDir`
 * to enforce Access Control rules (`blockVideo`, `blockImagesOverKb`) across every tab.
 * Returns the extension directory path when active, or null when no extension rules are needed.
 */
export function syncAccessControlExtension(
  userDataDir: string,
  accessControl?: ProfileAccessControl,
): string | null {
  const dir = accessControlExtensionDir(userDataDir);
  const blockVideo = !!accessControl?.blockVideo;
  const maxKb =
    typeof accessControl?.blockImagesOverKb === "number" &&
    Number.isFinite(accessControl.blockImagesOverKb) &&
    accessControl.blockImagesOverKb > 0
      ? Math.round(accessControl.blockImagesOverKb)
      : 0;

  if (!blockVideo && maxKb <= 0) {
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

  const rules: Array<Record<string, unknown>> = [];
  let nextRuleId = 1;
  if (blockVideo) {
    rules.push({
      id: nextRuleId++,
      priority: 1,
      action: { type: "block" },
      condition: { resourceTypes: ["media"] },
    });
    for (const pattern of ["*.mp4*", "*.webm*", "*.m3u8*", "*.mpd*", "*.flv*", "*.m4v*"]) {
      rules.push({
        id: nextRuleId++,
        priority: 1,
        action: { type: "block" },
        condition: { urlFilter: pattern, resourceTypes: ["media", "xmlhttprequest", "other"] },
      });
    }
  }
  if (maxKb === 1) {
    // Ultra-low 1KB threshold effectively blocks network image loads directly at network layer.
    rules.push({
      id: nextRuleId++,
      priority: 1,
      action: { type: "block" },
      condition: { resourceTypes: ["image"] },
    });
  }

  const manifest: Record<string, unknown> = {
    manifest_version: 3,
    name: "MlioNix Access Control",
    version: "1.0.0",
    description: "Enforces profile media and image size limits.",
    permissions: rules.length ? ["declarativeNetRequest"] : [],
    ...(rules.length
      ? {
          declarative_net_request: {
            rule_resources: [{ id: "ac_rules", enabled: true, path: "rules.json" }],
          },
        }
      : {}),
    content_scripts: [
      {
        matches: ["<all_urls>"],
        js: ["guard.js"],
        run_at: "document_start",
        all_frames: true,
      },
    ],
  };

  const guardJs = `(() => {
  const BLOCK_VIDEO = ${JSON.stringify(blockVideo)};
  const MAX_IMAGE_BYTES = ${JSON.stringify(maxKb > 0 ? maxKb * 1024 : 0)};
  const BLANK_IMG = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

  if (BLOCK_VIDEO) {
    const style = document.createElement("style");
    style.textContent = "video { display: none !important; visibility: hidden !important; }";
    (document.documentElement || document.head || document).appendChild(style);
    const killVideo = (el) => {
      try {
        el.pause?.();
        el.removeAttribute("src");
        el.querySelectorAll?.("source").forEach((s) => s.remove());
        el.load?.();
      } catch {}
    };
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        for (const n of m.addedNodes) {
          if (n && n.nodeType === 1) {
            if (n.tagName === "VIDEO") killVideo(n);
            else n.querySelectorAll?.("video").forEach(killVideo);
          }
        }
      }
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
  }

  if (MAX_IMAGE_BYTES > 0) {
    const blockedUrls = new Set();
    const checkImg = (img) => {
      try {
        const src = img.currentSrc || img.src || "";
        if (!src || src.startsWith("data:")) return;
        if (blockedUrls.has(src)) {
          img.src = BLANK_IMG;
          img.removeAttribute("srcset");
          return;
        }
        const entries = performance.getEntriesByName(src);
        const last = entries[entries.length - 1];
        const size = last ? (last.transferSize || last.encodedBodySize || 0) : 0;
        if (size > MAX_IMAGE_BYTES) {
          blockedUrls.add(src);
          img.src = BLANK_IMG;
          img.removeAttribute("srcset");
        }
      } catch {}
    };
    const scan = () => document.querySelectorAll("img").forEach(checkImg);
    try {
      const po = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.initiatorType === "img" || entry.initiatorType === "css") {
            const sz = entry.transferSize || entry.encodedBodySize || 0;
            if (sz > MAX_IMAGE_BYTES) {
              blockedUrls.add(entry.name);
              scan();
            }
          }
        }
      });
      po.observe({ type: "resource", buffered: true });
    } catch {}
    window.addEventListener("load", scan, { passive: true });
  }
})();`;

  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  if (rules.length) {
    writeFileSync(join(dir, "rules.json"), JSON.stringify(rules, null, 2));
  }
  writeFileSync(join(dir, "guard.js"), guardJs);
  return dir;
}
