import { randomUUID } from "node:crypto";
import type { Launcher } from "./launcher.ts";
import type { ProfileStore } from "./store.ts";

export const COOKIE_BOT_DEFAULT_URLS = [
  "https://www.aliexpress.com/",
  "https://www.amazon.com/",
  "https://www.ebay.com/",
  "https://www.fiverr.com/",
  "https://www.google.com/",
  "https://www.reddit.com/",
  "https://www.twitch.tv/",
  "https://x.com/",
  "https://www.yahoo.com/",
  "https://www.youtube.com/",
  "https://en.wikipedia.org/",
] as const;

export const COOKIE_BOT_MAX_URLS = 100;
export const COOKIE_BOT_MIN_STAY_SEC = 5;
export const COOKIE_BOT_MAX_STAY_SEC = 180;
export const COOKIE_BOT_DEFAULT_STAY_MIN_SEC = 10;
export const COOKIE_BOT_DEFAULT_STAY_MAX_SEC = 60;
export const COOKIE_BOT_NAV_TIMEOUT_MS = 30_000;
export const COOKIE_BOT_CONCURRENCY_HEADFUL = 3;
export const COOKIE_BOT_CONCURRENCY_HEADLESS = 5;
export const COOKIE_BOT_MAX_HISTORY = 20;

export const COOKIE_BOT_TEMPLATES_PREF_KEY = "cookieBotTemplates";
export const COOKIE_BOT_HISTORY_PREF_KEY = "cookieBotRunHistory";

export type CookieBotUrlStatus = "ok" | "timeout" | "blocked" | "failed" | "cancelled";
export type CookieBotProfileStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "partial"
  | "failed"
  | "skipped"
  | "cancelled";
export type CookieBotRunStatus =
  | "running"
  | "stopping"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled";

export interface CookieBotConfig {
  urls: string[];
  stayMinSec: number;
  stayMaxSec: number;
  scroll: boolean;
  autoAcceptCookie: boolean;
  blockImages: boolean;
  blockVideo: boolean;
  autoClose: boolean;
  headless: boolean;
}

export interface CookieBotTemplate extends CookieBotConfig {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface CookieBotUrlLog {
  url: string;
  status: CookieBotUrlStatus;
  stayMs: number;
  scrolled: boolean;
  acceptedConsent: boolean;
  httpStatus?: number;
  finalHost?: string;
  reason?: string;
  startedAt: string;
  finishedAt: string;
}

export interface CookieBotProfileRun {
  profileId: string;
  profileName: string;
  hasProxy: boolean;
  status: CookieBotProfileStatus;
  urlOrder: string[];
  totalUrls: number;
  completedUrls: number;
  succeededUrls: number;
  failedUrls: number;
  currentUrl?: string;
  cookiesBefore?: number;
  cookiesAfter?: number;
  cookiesAdded?: number;
  reason?: string;
  startedAt?: string;
  finishedAt?: string;
  logs: CookieBotUrlLog[];
}

export interface CookieBotRun {
  id: string;
  templateId?: string;
  templateName?: string;
  config: CookieBotConfig;
  status: CookieBotRunStatus;
  concurrency: number;
  startedAt: string;
  finishedAt?: string;
  totalProfiles: number;
  completedProfiles: number;
  succeededProfiles: number;
  skippedProfiles: number;
  failedProfiles: number;
  profiles: CookieBotProfileRun[];
}

export interface CookieBotStateSnapshot {
  activeRun: CookieBotRun | null;
  history: CookieBotRun[];
  templates: CookieBotTemplate[];
  defaultUrls: string[];
}

export type CookieBotConfigInput = Omit<Partial<CookieBotConfig>, "urls"> & { urls?: string[] | string };

export interface CookieBotStartInput {
  profileIds: string[];
  config: CookieBotConfigInput;
  templateId?: string;
  templateName?: string;
  allowNoProxy?: boolean;
}

export interface CookieBotSessionResult {
  cookiesBefore: number;
  cookiesAfter: number;
  cookiesAdded: number;
  logs: CookieBotUrlLog[];
}

export type CookieBotSessionRunner = (args: {
  profileId: string;
  ws: string;
  urls: string[];
  config: CookieBotConfig;
  signal: AbortSignal;
  navTimeoutMs: number;
  random: () => number;
  onUrlStart: (url: string) => void;
  onUrlDone: (entry: CookieBotUrlLog) => void;
}) => Promise<CookieBotSessionResult>;

export type CookieBotErrorCode =
  | "NO_PROXY_CONFIRM_REQUIRED"
  | "RUN_IN_PROGRESS"
  | "INVALID_INPUT"
  | "NOT_FOUND";

export class CookieBotError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: CookieBotErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CookieBotError";
  }
}

export function parseCookieBotUrls(input: string | readonly string[]): { valid: string[]; invalid: string[] } {
  const rawTokens = Array.isArray(input)
    ? input.flatMap((entry) => String(entry ?? "").split(/[\r\n,\s]+/))
    : String(input ?? "").split(/[\r\n,\s]+/);

  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  for (const token of rawTokens) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname.includes(".")) {
        invalid.push(trimmed);
        continue;
      }
      const normalized = parsed.href;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        valid.push(normalized);
      }
    } catch {
      invalid.push(trimmed);
    }
  }
  return { valid, invalid };
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function normalizeCookieBotConfig(
  raw: CookieBotConfigInput | null | undefined,
): CookieBotConfig {
  const { valid, invalid } = parseCookieBotUrls(raw?.urls ?? []);
  if (invalid.length > 0) {
    throw new CookieBotError(
      400,
      "INVALID_INPUT",
      `Invalid URL(s): ${invalid.slice(0, 3).join(", ")}${invalid.length > 3 ? ` (+${invalid.length - 3})` : ""}`,
      { invalidUrls: invalid },
    );
  }
  if (valid.length === 0) {
    throw new CookieBotError(400, "INVALID_INPUT", "Please enter at least one valid http(s) URL.");
  }
  if (valid.length > COOKIE_BOT_MAX_URLS) {
    throw new CookieBotError(
      400,
      "INVALID_INPUT",
      `At most ${COOKIE_BOT_MAX_URLS} URLs can be run in one batch.`,
    );
  }

  let stayMinSec = clampInt(
    raw?.stayMinSec,
    COOKIE_BOT_DEFAULT_STAY_MIN_SEC,
    COOKIE_BOT_MIN_STAY_SEC,
    COOKIE_BOT_MAX_STAY_SEC,
  );
  let stayMaxSec = clampInt(
    raw?.stayMaxSec,
    COOKIE_BOT_DEFAULT_STAY_MAX_SEC,
    COOKIE_BOT_MIN_STAY_SEC,
    COOKIE_BOT_MAX_STAY_SEC,
  );
  if (stayMinSec > stayMaxSec) {
    const tmp = stayMinSec;
    stayMinSec = stayMaxSec;
    stayMaxSec = tmp;
  }

  const headless = Boolean(raw?.headless);
  // Per AdsPower rule & cookie flush safety, headless runs must close cleanly on completion.
  const autoClose = headless ? true : Boolean(raw?.autoClose);

  return {
    urls: valid,
    stayMinSec,
    stayMaxSec,
    scroll: raw?.scroll === undefined ? true : Boolean(raw.scroll),
    autoAcceptCookie: raw?.autoAcceptCookie === undefined ? true : Boolean(raw.autoAcceptCookie),
    blockImages: Boolean(raw?.blockImages),
    blockVideo: Boolean(raw?.blockVideo),
    autoClose,
    headless,
  };
}

export function shuffleUrls(urls: readonly string[], random: () => number = Math.random): string[] {
  const copy = [...urls];
  for (let i = copy.length - 1; i > 0; i--) {
    const r = Math.max(0, Math.min(0.999999999, random()));
    const j = Math.floor(r * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

export function pickStayMs(minSec: number, maxSec: number, random: () => number = Math.random): number {
  const minMs = Math.max(COOKIE_BOT_MIN_STAY_SEC * 1000, Math.round(minSec * 1000));
  const maxMs = Math.max(minMs, Math.round(maxSec * 1000));
  if (minMs === maxMs) return minMs;
  const r = Math.max(0, Math.min(0.999999999, random()));
  return Math.round(minMs + r * (maxMs - minMs));
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isInspectablePageTarget(target: { type?: string; url?: string }): boolean {
  if (target.type !== "page") return false;
  const url = target.url ?? "";
  return !url.startsWith("devtools://") && !url.startsWith("chrome-extension://");
}

const CONSENT_ACCEPT_EXPRESSION = `(() => {
  try {
    const directSelectors = [
      '#onetrust-accept-btn-handler',
      '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
      '#didomi-notice-agree-button',
      '[data-testid="cookie-policy-dialog-accept-button"]',
      '[data-cookiebanner="accept_button"]',
      'button[id*="accept" i][id*="cookie" i]',
      'button[class*="accept" i][class*="cookie" i]',
      'a[id*="accept" i][id*="cookie" i]'
    ];
    const isVisible = (el) => {
      if (!el || el.disabled) return false;
      const rect = el.getBoundingClientRect();
      if (!rect || rect.width < 12 || rect.height < 12) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };
    for (const sel of directSelectors) {
      const btn = document.querySelector(sel);
      if (isVisible(btn)) {
        btn.click();
        return true;
      }
    }
    const labels = [
      'accept all', 'accept cookies', 'allow all', 'agree and continue',
      'i agree', 'got it', 'accept', 'agree', 'allow cookies',
      '全部接受', '接受全部', '同意并继续', '全部同意', '接受 cookie', '允许所有'
    ];
    const containers = Array.from(document.querySelectorAll(
      '[role="dialog"], [aria-modal="true"], [id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], [id*="gdpr" i], [class*="gdpr" i], [id*="onetrust" i]'
    ));
    for (const box of containers) {
      if (!isVisible(box)) continue;
      const btns = box.querySelectorAll('button, [role="button"], a[role="button"], input[type="button"], input[type="submit"]');
      for (const el of btns) {
        if (!isVisible(el)) continue;
        const txt = String(el.innerText || el.value || el.getAttribute('aria-label') || '').trim().toLowerCase();
        if (!txt || txt.length > 40) continue;
        if (labels.some((l) => txt === l || txt.startsWith(l + ' ') || txt.includes('accept all'))) {
          el.click();
          return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  }
})()`;

const CAPTCHA_DETECT_EXPRESSION = `(() => {
  try {
    const hasChallengeEl = Boolean(
      document.querySelector('#challenge-running, #challenge-form, .cf-turnstile, iframe[src*="challenges.cloudflare.com"], iframe[src*="recaptcha"], .g-recaptcha, .h-captcha')
    );
    const title = (document.title || '').toLowerCase();
    const text = ((document.body && document.body.innerText) || '').trim().toLowerCase();
    const shortBody = text.length < 1500;
    const challengeTitle = title.includes('just a moment') || title.includes('attention required') || title.includes('verify you are human');
    const challengeBody = shortBody && (
      text.includes('verify you are human')
      || text.includes('checking your browser before accessing')
      || text.includes('enable javascript and cookies to continue')
      || text.includes('please verify you are a human')
    );
    return (hasChallengeEl && shortBody) || challengeTitle || challengeBody;
  } catch {
    return false;
  }
})()`;

function scrollStepExpression(deltaY: number): string {
  return `(() => {
    try {
      window.scrollBy({ top: ${Math.round(deltaY)}, left: 0, behavior: 'smooth' });
      return true;
    } catch {
      return false;
    }
  })()`;
}

/**
 * Native WebSocket CDP runner for warming a single Chromium profile across a
 * shuffled list of URLs. Never records cookie names or values — counts only.
 */
export async function runCdpCookieSession(args: {
  profileId: string;
  ws: string;
  urls: string[];
  config: CookieBotConfig;
  signal: AbortSignal;
  navTimeoutMs: number;
  random: () => number;
  onUrlStart: (url: string) => void;
  onUrlDone: (entry: CookieBotUrlLog) => void;
}): Promise<CookieBotSessionResult> {
  const { ws, urls, config, signal, navTimeoutMs, random, onUrlStart, onUrlDone } = args;
  const sock = new WebSocket(ws);
  let closed = false;
  let nextId = 1;
  const pending = new Map<number, (msg: { result?: any; error?: any }) => void>();
  const eventListeners = new Set<(method: string, params: any, sessionId?: string) => void>();

  await new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("Cookie robot run was cancelled"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Cookie robot run was cancelled"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      reject(new Error("Timed out connecting to browser CDP"));
    }, 10_000);
    signal.addEventListener("abort", onAbort, { once: true });
    sock.addEventListener("open", () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, { once: true });
    sock.addEventListener("error", () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(new Error("Failed to connect to browser CDP"));
    }, { once: true });
  });

  const send = (
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    timeoutMs = 10_000,
  ): Promise<{ ok: boolean; result?: any; error?: string }> =>
    new Promise((resolve) => {
      if (closed || sock.readyState !== WebSocket.OPEN) {
        resolve({ ok: false, error: "CDP socket is closed" });
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, error: `${method} timed out` });
      }, timeoutMs);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) {
          resolve({ ok: false, error: String(msg.error?.message || "CDP error") });
        } else {
          resolve({ ok: true, result: msg.result });
        }
      });
      try {
        sock.send(
          JSON.stringify({
            id,
            method,
            ...(params ? { params } : {}),
            ...(sessionId ? { sessionId } : {}),
          }),
        );
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });

  let sessionId: string | undefined;
  let fetchEnabled = false;
  let mainFrameId: string | undefined;
  let lastDocHttpStatus: number | undefined;
  let lastDocUrl = "";

  sock.addEventListener("message", (event) => {
    try {
      const msg = JSON.parse(String(event.data));
      if (typeof msg?.id === "number" && pending.has(msg.id)) {
        const cb = pending.get(msg.id)!;
        pending.delete(msg.id);
        cb(msg);
        return;
      }
      if (typeof msg?.method === "string") {
        if (
          msg.method === "Fetch.requestPaused"
          && (!sessionId || msg.sessionId === sessionId)
          && typeof msg.params?.requestId === "string"
        ) {
          void send("Fetch.failRequest", { requestId: msg.params.requestId, errorReason: "BlockedByClient" }, msg.sessionId);
          return;
        }
        if (
          msg.method === "Network.responseReceived"
          && (!sessionId || msg.sessionId === sessionId)
          && msg.params?.type === "Document"
          && (!mainFrameId || msg.params?.frameId === mainFrameId)
        ) {
          const st = Number(msg.params?.response?.status);
          if (Number.isFinite(st) && st > 0) lastDocHttpStatus = st;
          if (typeof msg.params?.response?.url === "string") lastDocUrl = msg.params.response.url;
        }
        for (const listener of eventListeners) {
          listener(msg.method, msg.params, msg.sessionId);
        }
      }
    } catch {}
  });

  sock.addEventListener("close", () => {
    closed = true;
    for (const cb of pending.values()) cb({ error: { message: "CDP closed" } });
    pending.clear();
  });

  const waitForPageLoad = (sid: string, timeoutMs: number): Promise<{ loaded: boolean; aborted: boolean }> =>
    new Promise((resolve) => {
      if (signal.aborted) {
        resolve({ loaded: false, aborted: true });
        return;
      }
      let settled = false;
      let domTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = (res: { loaded: boolean; aborted: boolean }) => {
        if (settled) return;
        settled = true;
        clearTimeout(overallTimer);
        if (domTimer) clearTimeout(domTimer);
        eventListeners.delete(onEvent);
        signal.removeEventListener("abort", onAbort);
        resolve(res);
      };
      const onAbort = () => finish({ loaded: false, aborted: true });
      const overallTimer = setTimeout(() => finish({ loaded: false, aborted: false }), timeoutMs);
      const onEvent = (method: string, _params: any, evSid?: string) => {
        if (evSid && evSid !== sid) return;
        if (method === "Page.loadEventFired") {
          finish({ loaded: true, aborted: false });
        } else if (method === "Page.domContentEventFired" && !domTimer) {
          domTimer = setTimeout(() => finish({ loaded: true, aborted: false }), 1500);
        }
      };
      eventListeners.add(onEvent);
      signal.addEventListener("abort", onAbort, { once: true });
    });

  const readCookieCount = async (sid: string): Promise<number> => {
    const net = await send("Network.getAllCookies", {}, sid);
    if (net.ok && Array.isArray(net.result?.cookies)) {
      return net.result.cookies.length;
    }
    const stor = await send("Storage.getCookies", {}, sid);
    if (stor.ok && Array.isArray(stor.result?.cookies)) {
      return stor.result.cookies.length;
    }
    return 0;
  };

  try {
    const targetsRes = await send("Target.getTargets");
    const targets: Array<{ targetId?: string; type?: string; url?: string }> = targetsRes.result?.targetInfos ?? [];
    let targetId = targets.find((t) => typeof t.targetId === "string" && isInspectablePageTarget(t))?.targetId;
    if (!targetId) {
      const created = await send("Target.createTarget", { url: "about:blank" });
      targetId = created.result?.targetId;
    }
    if (!targetId) throw new Error("No inspectable browser tab available");

    const attached = await send("Target.attachToTarget", { targetId, flatten: true });
    sessionId = attached.result?.sessionId;
    if (!sessionId) throw new Error("Could not attach CDP session to browser tab");

    await send("Page.enable", {}, sessionId);
    await send("Network.enable", {}, sessionId);
    const frameTree = await send("Page.getFrameTree", {}, sessionId);
    mainFrameId = frameTree.result?.frameTree?.frame?.id;

    const cookiesBefore = await readCookieCount(sessionId);

    if (config.blockImages || config.blockVideo) {
      const patterns: Array<{ resourceType: string; requestStage: string }> = [];
      if (config.blockImages) patterns.push({ resourceType: "Image", requestStage: "Request" });
      if (config.blockVideo) patterns.push({ resourceType: "Media", requestStage: "Request" });
      const enabled = await send("Fetch.enable", { patterns }, sessionId);
      fetchEnabled = enabled.ok;
    }

    const logs: CookieBotUrlLog[] = [];

    for (const url of urls) {
      if (signal.aborted) break;
      onUrlStart(url);
      const urlStartIso = new Date().toISOString();
      const urlStartMs = Date.now();
      lastDocHttpStatus = undefined;
      lastDocUrl = url;

      const loadPromise = waitForPageLoad(sessionId, navTimeoutMs);
      const nav = await send("Page.navigate", { url }, sessionId, navTimeoutMs);

      if (signal.aborted) {
        const entry: CookieBotUrlLog = {
          url,
          status: "cancelled",
          stayMs: Date.now() - urlStartMs,
          scrolled: false,
          acceptedConsent: false,
          startedAt: urlStartIso,
          finishedAt: new Date().toISOString(),
          reason: "Cancelled",
        };
        logs.push(entry);
        onUrlDone(entry);
        break;
      }

      if (!nav.ok || nav.result?.errorText) {
        const entry: CookieBotUrlLog = {
          url,
          status: "failed",
          stayMs: Date.now() - urlStartMs,
          scrolled: false,
          acceptedConsent: false,
          reason: String(nav.result?.errorText || nav.error || "Navigation failed"),
          startedAt: urlStartIso,
          finishedAt: new Date().toISOString(),
        };
        logs.push(entry);
        onUrlDone(entry);
        continue;
      }

      const loadState = await loadPromise;
      if (loadState.aborted || signal.aborted) {
        const entry: CookieBotUrlLog = {
          url,
          status: "cancelled",
          stayMs: Date.now() - urlStartMs,
          scrolled: false,
          acceptedConsent: false,
          startedAt: urlStartIso,
          finishedAt: new Date().toISOString(),
          reason: "Cancelled",
        };
        logs.push(entry);
        onUrlDone(entry);
        break;
      }

      if (!loadState.loaded) {
        const entry: CookieBotUrlLog = {
          url,
          status: "timeout",
          stayMs: Date.now() - urlStartMs,
          scrolled: false,
          acceptedConsent: false,
          httpStatus: lastDocHttpStatus,
          reason: `Navigation timed out after ${Math.round(navTimeoutMs / 1000)}s`,
          startedAt: urlStartIso,
          finishedAt: new Date().toISOString(),
        };
        logs.push(entry);
        onUrlDone(entry);
        continue;
      }

      let finalHost: string | undefined;
      try {
        finalHost = new URL(lastDocUrl || url).hostname;
      } catch {}

      if (lastDocHttpStatus === 401 || lastDocHttpStatus === 403) {
        const entry: CookieBotUrlLog = {
          url,
          status: "blocked",
          stayMs: Date.now() - urlStartMs,
          scrolled: false,
          acceptedConsent: false,
          httpStatus: lastDocHttpStatus,
          finalHost,
          reason: `HTTP ${lastDocHttpStatus} (skipped without retry)`,
          startedAt: urlStartIso,
          finishedAt: new Date().toISOString(),
        };
        logs.push(entry);
        onUrlDone(entry);
        continue;
      }

      const captchaEval = await send(
        "Runtime.evaluate",
        { expression: CAPTCHA_DETECT_EXPRESSION, returnByValue: true },
        sessionId,
      );
      if (captchaEval.ok && captchaEval.result?.result?.value === true) {
        const entry: CookieBotUrlLog = {
          url,
          status: "blocked",
          stayMs: Date.now() - urlStartMs,
          scrolled: false,
          acceptedConsent: false,
          httpStatus: lastDocHttpStatus,
          finalHost,
          reason: "Suspected CAPTCHA / security challenge (skipped)",
          startedAt: urlStartIso,
          finishedAt: new Date().toISOString(),
        };
        logs.push(entry);
        onUrlDone(entry);
        continue;
      }

      let acceptedConsent = false;
      if (config.autoAcceptCookie && !signal.aborted) {
        await abortableSleep(450, signal);
        if (!signal.aborted) {
          const consentRes = await send(
            "Runtime.evaluate",
            { expression: CONSENT_ACCEPT_EXPRESSION, returnByValue: true },
            sessionId,
          );
          acceptedConsent = consentRes.ok && consentRes.result?.result?.value === true;
        }
      }

      const stayMs = pickStayMs(config.stayMinSec, config.stayMaxSec, random);
      let scrolled = false;
      if (config.scroll && !signal.aborted) {
        const segments = Math.max(3, Math.min(5, Math.round(stayMs / 4000)));
        const stepWaitMs = Math.max(250, Math.floor(stayMs / segments));
        for (let s = 0; s < segments; s++) {
          if (!(await abortableSleep(stepWaitMs, signal))) break;
          const delta = 220 + Math.round((random() * 0.6 + 0.4) * 380);
          const scRes = await send(
            "Runtime.evaluate",
            { expression: scrollStepExpression(delta), returnByValue: true },
            sessionId,
          );
          if (scRes.ok) scrolled = true;
        }
      } else {
        await abortableSleep(stayMs, signal);
      }

      const entry: CookieBotUrlLog = {
        url,
        status: signal.aborted ? "cancelled" : "ok",
        stayMs: Date.now() - urlStartMs,
        scrolled,
        acceptedConsent,
        httpStatus: lastDocHttpStatus,
        finalHost,
        ...(signal.aborted ? { reason: "Cancelled" } : {}),
        startedAt: urlStartIso,
        finishedAt: new Date().toISOString(),
      };
      logs.push(entry);
      onUrlDone(entry);
      if (signal.aborted) break;
    }

    const cookiesAfter = await readCookieCount(sessionId);
    return {
      cookiesBefore,
      cookiesAfter,
      cookiesAdded: Math.max(0, cookiesAfter - cookiesBefore),
      logs,
    };
  } finally {
    if (sessionId && fetchEnabled && sock.readyState === WebSocket.OPEN) {
      await send("Fetch.disable", {}, sessionId, 1500).catch(() => {});
    }
    if (sessionId && sock.readyState === WebSocket.OPEN) {
      await send("Target.detachFromTarget", { sessionId }, undefined, 1500).catch(() => {});
    }
    closed = true;
    try {
      sock.close();
    } catch {}
  }
}

function cloneRun(run: CookieBotRun): CookieBotRun {
  return structuredClone(run);
}

export class CookieBotController {
  private readonly store: ProfileStore;
  private readonly launcher: Launcher;
  private readonly runSession: CookieBotSessionRunner;
  private readonly random: () => number;
  private readonly navTimeoutMs: number;
  private activeRun: CookieBotRun | null = null;
  private activeAbort: AbortController | null = null;
  private activeLoopPromise: Promise<void> | null = null;

  constructor(opts: {
    store: ProfileStore;
    launcher: Launcher;
    runSession?: CookieBotSessionRunner;
    random?: () => number;
    navTimeoutMs?: number;
  }) {
    this.store = opts.store;
    this.launcher = opts.launcher;
    this.runSession = opts.runSession ?? runCdpCookieSession;
    this.random = opts.random ?? Math.random;
    this.navTimeoutMs = opts.navTimeoutMs ?? COOKIE_BOT_NAV_TIMEOUT_MS;
  }

  listTemplates(): CookieBotTemplate[] {
    const raw = this.store.getUiPreference(COOKIE_BOT_TEMPLATES_PREF_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is CookieBotTemplate =>
          !!item && typeof item === "object" && typeof item.id === "string" && typeof item.name === "string" && Array.isArray(item.urls),
      );
    } catch {
      return [];
    }
  }

  private saveTemplates(list: CookieBotTemplate[]): void {
    this.store.setUiPreference(COOKIE_BOT_TEMPLATES_PREF_KEY, JSON.stringify(list));
  }

  createTemplate(input: { name: string; config: CookieBotConfigInput }): CookieBotTemplate {
    const name = String(input?.name ?? "").trim();
    if (!name) throw new CookieBotError(400, "INVALID_INPUT", "Template name is required.");
    const config = normalizeCookieBotConfig(input?.config);
    const list = this.listTemplates();
    if (list.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
      throw new CookieBotError(400, "INVALID_INPUT", `Template "${name}" already exists.`);
    }
    const now = new Date().toISOString();
    const tpl: CookieBotTemplate = {
      id: randomUUID(),
      name,
      ...config,
      createdAt: now,
      updatedAt: now,
    };
    list.unshift(tpl);
    this.saveTemplates(list);
    return tpl;
  }

  updateTemplate(input: {
    id: string;
    name?: string;
    config: CookieBotConfigInput;
  }): CookieBotTemplate {
    const id = String(input?.id ?? "").trim();
    const list = this.listTemplates();
    const idx = list.findIndex((t) => t.id === id);
    if (idx < 0) throw new CookieBotError(404, "NOT_FOUND", "Template not found.");
    const current = list[idx]!;
    const nextName = input.name !== undefined ? String(input.name).trim() : current.name;
    if (!nextName) throw new CookieBotError(400, "INVALID_INPUT", "Template name is required.");
    if (list.some((t) => t.id !== id && t.name.toLowerCase() === nextName.toLowerCase())) {
      throw new CookieBotError(400, "INVALID_INPUT", `Template "${nextName}" already exists.`);
    }
    const config = normalizeCookieBotConfig(input.config);
    const updated: CookieBotTemplate = {
      ...current,
      name: nextName,
      ...config,
      updatedAt: new Date().toISOString(),
    };
    list[idx] = updated;
    this.saveTemplates(list);
    return updated;
  }

  renameTemplate(id: string, name: string): CookieBotTemplate {
    const cleanId = String(id ?? "").trim();
    const cleanName = String(name ?? "").trim();
    if (!cleanName) throw new CookieBotError(400, "INVALID_INPUT", "Template name is required.");
    const list = this.listTemplates();
    const idx = list.findIndex((t) => t.id === cleanId);
    if (idx < 0) throw new CookieBotError(404, "NOT_FOUND", "Template not found.");
    if (list.some((t) => t.id !== cleanId && t.name.toLowerCase() === cleanName.toLowerCase())) {
      throw new CookieBotError(400, "INVALID_INPUT", `Template "${cleanName}" already exists.`);
    }
    const updated: CookieBotTemplate = {
      ...list[idx]!,
      name: cleanName,
      updatedAt: new Date().toISOString(),
    };
    list[idx] = updated;
    this.saveTemplates(list);
    return updated;
  }

  deleteTemplate(id: string): CookieBotTemplate[] {
    const cleanId = String(id ?? "").trim();
    const list = this.listTemplates();
    const next = list.filter((t) => t.id !== cleanId);
    if (next.length === list.length) {
      throw new CookieBotError(404, "NOT_FOUND", "Template not found.");
    }
    this.saveTemplates(next);
    return next;
  }

  listHistory(): CookieBotRun[] {
    const raw = this.store.getUiPreference(COOKIE_BOT_HISTORY_PREF_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as CookieBotRun[]) : [];
    } catch {
      return [];
    }
  }

  private pushHistory(run: CookieBotRun): void {
    const current = this.listHistory().filter((item) => item.id !== run.id);
    current.unshift(cloneRun(run));
    this.store.setUiPreference(
      COOKIE_BOT_HISTORY_PREF_KEY,
      JSON.stringify(current.slice(0, COOKIE_BOT_MAX_HISTORY)),
    );
  }

  clearHistory(): void {
    this.store.setUiPreference(COOKIE_BOT_HISTORY_PREF_KEY, "[]");
  }

  getSnapshot(): CookieBotStateSnapshot {
    return {
      activeRun: this.activeRun ? cloneRun(this.activeRun) : null,
      history: this.listHistory(),
      templates: this.listTemplates(),
      defaultUrls: [...COOKIE_BOT_DEFAULT_URLS],
    };
  }

  async waitForIdle(): Promise<void> {
    if (this.activeLoopPromise) {
      await this.activeLoopPromise;
    }
  }

  start(input: CookieBotStartInput): CookieBotRun {
    if (this.activeRun && (this.activeRun.status === "running" || this.activeRun.status === "stopping")) {
      throw new CookieBotError(409, "RUN_IN_PROGRESS", "A Cookie Robot run is already in progress.");
    }

    const uniqueIds = [...new Set((input?.profileIds ?? []).map((id) => String(id).trim()).filter(Boolean))];
    if (uniqueIds.length === 0) {
      throw new CookieBotError(400, "INVALID_INPUT", "Please select at least one profile.");
    }

    const config = normalizeCookieBotConfig(input?.config);
    const concurrency = config.headless ? COOKIE_BOT_CONCURRENCY_HEADLESS : COOKIE_BOT_CONCURRENCY_HEADFUL;
    const now = new Date().toISOString();

    const profileRuns: CookieBotProfileRun[] = [];
    const eligibleProfileIds: string[] = [];
    const noProxyProfiles: Array<{ id: string; name: string }> = [];

    for (const id of uniqueIds) {
      const profile = this.store.getProfile(id);
      if (!profile) {
        profileRuns.push({
          profileId: id,
          profileName: id,
          hasProxy: false,
          status: "skipped",
          urlOrder: [],
          totalUrls: config.urls.length,
          completedUrls: 0,
          succeededUrls: 0,
          failedUrls: 0,
          reason: "Profile not found",
          finishedAt: now,
          logs: [],
        });
        continue;
      }

      if (profile.engine === "firefox") {
        profileRuns.push({
          profileId: profile.id,
          profileName: profile.name || profile.id,
          hasProxy: !!profile.proxy,
          status: "skipped",
          urlOrder: [],
          totalUrls: config.urls.length,
          completedUrls: 0,
          succeededUrls: 0,
          failedUrls: 0,
          reason: "Firefox profiles are not supported by Cookie Robot yet",
          finishedAt: now,
          logs: [],
        });
        continue;
      }

      const alreadyRunning = Boolean(this.store.getLaunch(profile.id));
      if (alreadyRunning) {
        profileRuns.push({
          profileId: profile.id,
          profileName: profile.name || profile.id,
          hasProxy: !!profile.proxy,
          status: "skipped",
          urlOrder: [],
          totalUrls: config.urls.length,
          completedUrls: 0,
          succeededUrls: 0,
          failedUrls: 0,
          reason: "Profile is already open; skipped to avoid interfering with active work",
          finishedAt: now,
          logs: [],
        });
        continue;
      }

      if (!profile.proxy) {
        noProxyProfiles.push({ id: profile.id, name: profile.name || profile.id });
      }

      eligibleProfileIds.push(profile.id);
      profileRuns.push({
        profileId: profile.id,
        profileName: profile.name || profile.id,
        hasProxy: !!profile.proxy,
        status: "queued",
        urlOrder: [],
        totalUrls: config.urls.length,
        completedUrls: 0,
        succeededUrls: 0,
        failedUrls: 0,
        logs: [],
      });
    }

    if (eligibleProfileIds.length > 0 && noProxyProfiles.length > 0 && !input.allowNoProxy) {
      throw new CookieBotError(
        400,
        "NO_PROXY_CONFIRM_REQUIRED",
        "Some selected profiles have no proxy configured.",
        { noProxyProfiles },
      );
    }

    const run: CookieBotRun = {
      id: randomUUID(),
      ...(input.templateId ? { templateId: input.templateId } : {}),
      ...(input.templateName ? { templateName: input.templateName } : {}),
      config,
      status: eligibleProfileIds.length === 0 ? "partial" : "running",
      concurrency,
      startedAt: now,
      ...(eligibleProfileIds.length === 0 ? { finishedAt: now } : {}),
      totalProfiles: profileRuns.length,
      completedProfiles: profileRuns.filter((p) => p.status !== "queued").length,
      succeededProfiles: 0,
      skippedProfiles: profileRuns.filter((p) => p.status === "skipped").length,
      failedProfiles: 0,
      profiles: profileRuns,
    };

    if (eligibleProfileIds.length === 0) {
      this.pushHistory(run);
      return cloneRun(run);
    }

    const abortController = new AbortController();
    this.activeRun = run;
    this.activeAbort = abortController;
    this.activeLoopPromise = this.executeRun(run, eligibleProfileIds, abortController);
    return cloneRun(run);
  }

  stop(): CookieBotRun | null {
    if (!this.activeRun) return null;
    if (this.activeRun.status === "running") {
      this.activeRun.status = "stopping";
    }
    this.activeAbort?.abort();
    return cloneRun(this.activeRun);
  }

  private recomputeCounters(run: CookieBotRun): void {
    let completed = 0;
    let succeeded = 0;
    let skipped = 0;
    let failed = 0;
    for (const p of run.profiles) {
      if (p.status !== "queued" && p.status !== "running") completed++;
      if (p.status === "succeeded" || p.status === "partial") succeeded++;
      else if (p.status === "skipped") skipped++;
      else if (p.status === "failed") failed++;
    }
    run.completedProfiles = completed;
    run.succeededProfiles = succeeded;
    run.skippedProfiles = skipped;
    run.failedProfiles = failed;
  }

  private async executeRun(run: CookieBotRun, queue: string[], abortController: AbortController): Promise<void> {
    let cursor = 0;
    const workerCount = Math.max(1, Math.min(run.concurrency, queue.length));

    const runOneProfile = async (profileId: string): Promise<void> => {
      const entry = run.profiles.find((p) => p.profileId === profileId)!;
      if (abortController.signal.aborted) {
        entry.status = "cancelled";
        entry.reason = "Cancelled before start";
        entry.finishedAt = new Date().toISOString();
        this.recomputeCounters(run);
        return;
      }

      // Per Multilogin anti-correlation practice: shuffle URL order independently per profile.
      const urlOrder = shuffleUrls(run.config.urls, this.random);
      entry.status = "running";
      entry.urlOrder = urlOrder;
      entry.startedAt = new Date().toISOString();

      let launchedFreshly = false;
      try {
        const launchRes = await this.launcher.start(profileId, [], {
          headless: run.config.headless,
          autoNavigate: false,
        });
        if (launchRes.reattached) {
          entry.status = "skipped";
          entry.reason = "Profile was already opened elsewhere; skipped";
          entry.finishedAt = new Date().toISOString();
          this.recomputeCounters(run);
          return;
        }
        launchedFreshly = true;

        if (abortController.signal.aborted) {
          entry.status = "cancelled";
          entry.reason = "Cancelled before navigation";
          return;
        }

        const sessionRes = await this.runSession({
          profileId,
          ws: launchRes.ws,
          urls: urlOrder,
          config: run.config,
          signal: abortController.signal,
          navTimeoutMs: this.navTimeoutMs,
          random: this.random,
          onUrlStart: (url) => {
            entry.currentUrl = url;
          },
          onUrlDone: (log) => {
            entry.logs.push(log);
            entry.completedUrls = entry.logs.length;
            if (log.status === "ok") entry.succeededUrls++;
            else if (log.status !== "cancelled") entry.failedUrls++;
          },
        });

        entry.currentUrl = undefined;
        entry.cookiesBefore = sessionRes.cookiesBefore;
        entry.cookiesAfter = sessionRes.cookiesAfter;
        entry.cookiesAdded = sessionRes.cookiesAdded;

        if (abortController.signal.aborted) {
          entry.status = "cancelled";
          entry.reason = "Stopped by user";
        } else if (entry.succeededUrls === urlOrder.length) {
          entry.status = "succeeded";
        } else if (entry.succeededUrls > 0) {
          entry.status = "partial";
        } else {
          entry.status = "failed";
          entry.reason = entry.logs[entry.logs.length - 1]?.reason || "All URLs failed";
        }
      } catch (err) {
        entry.currentUrl = undefined;
        if (abortController.signal.aborted) {
          entry.status = "cancelled";
          entry.reason = "Stopped by user";
        } else {
          entry.status = "failed";
          entry.reason = err instanceof Error ? err.message : String(err);
        }
      } finally {
        entry.currentUrl = undefined;
        if (launchedFreshly && run.config.autoClose) {
          try {
            await this.launcher.stop(profileId);
          } catch (stopErr) {
            const msg = stopErr instanceof Error ? stopErr.message : String(stopErr);
            entry.reason = entry.reason ? `${entry.reason}; close failed: ${msg}` : `Close failed: ${msg}`;
          }
        }
        entry.finishedAt = new Date().toISOString();
        this.recomputeCounters(run);
      }
    };

    try {
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (true) {
            const idx = cursor++;
            if (idx >= queue.length) break;
            await runOneProfile(queue[idx]!);
          }
        }),
      );
    } finally {
      for (const p of run.profiles) {
        if (p.status === "queued") {
          p.status = "cancelled";
          p.reason = "Cancelled";
          p.finishedAt = new Date().toISOString();
        }
      }
      this.recomputeCounters(run);
      if (abortController.signal.aborted) {
        run.status = "cancelled";
      } else if (run.succeededProfiles > 0 && run.failedProfiles === 0 && run.skippedProfiles === 0) {
        run.status = "completed";
      } else if (run.succeededProfiles === 0 && run.failedProfiles > 0) {
        run.status = "failed";
      } else {
        run.status = "partial";
      }
      run.finishedAt = new Date().toISOString();
      this.pushHistory(run);
      if (this.activeRun?.id === run.id) {
        this.activeRun = null;
        this.activeAbort = null;
        this.activeLoopPromise = null;
      }
    }
  }
}
