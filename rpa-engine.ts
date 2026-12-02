import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Launcher } from "./launcher.ts";
import type { ProfileStore } from "./store.ts";
import {
  RPA_BUILTIN_TEMPLATES,
  RPA_DEFAULT_THREAD_COUNT,
  RPA_HISTORY_PREF_KEY,
  RPA_MAX_HISTORY,
  RPA_MAX_LOOP_ITERATIONS,
  RPA_MAX_THREAD_COUNT,
  RPA_WORKFLOWS_PREF_KEY,
  countExecutableSteps,
  interpolateTemplateString,
  isDomainAllowed,
  normalizeAllowedDomains,
  normalizeRpaStepTree,
  normalizeRpaVariables,
  redactSensitiveText,
  validateRpaWorkflowInput,
  type RpaConditionStep,
  type RpaLocator,
  type RpaLoopStep,
  type RpaProfileRun,
  type RpaRun,
  type RpaRunStatus,
  type RpaStartRunInput,
  type RpaStateSnapshot,
  type RpaStep,
  type RpaStepLog,
  type RpaVariableDef,
  type RpaWorkflow,
  type RpaWorkflowVersion,
} from "./rpa-types.ts";

export type RpaErrorCode =
  | "NO_PROXY_CONFIRM_REQUIRED"
  | "RUN_IN_PROGRESS"
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "PROFILE_BUSY";

export class RpaError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: RpaErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "RpaError";
  }
}

export interface RpaSessionResult {
  logs: RpaStepLog[];
  variables: Record<string, string>;
  blocked?: boolean;
  reason?: string;
}

export type RpaWorkflowRunner = (args: {
  runId: string;
  profileId: string;
  ws: string;
  workflow: RpaWorkflow;
  steps: RpaStep[];
  startFromStepId?: string;
  headless: boolean;
  blockImages: boolean;
  blockVideo: boolean;
  variablesOverride?: Record<string, string>;
  signal: AbortSignal;
  random: () => number;
  stepDelayRangeMs: [number, number];
  saveArtifact: (fileName: string, data: Uint8Array) => string;
  onStepStart: (step: RpaStep) => void;
  onStepDone: (entry: RpaStepLog) => void;
}) => Promise<RpaSessionResult>;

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
      if (isVisible(btn)) { btn.click(); return true; }
    }
    const labels = [
      'accept all', 'accept cookies', 'allow all', 'agree and continue',
      'i agree', 'got it', 'accept', 'agree', 'allow cookies',
      '全部接受', '接受全部', '同意并继续', '全部同意', '接受 cookie', '允许所有'
    ];
    const containers = Array.from(document.querySelectorAll(
      '[role="dialog"], [aria-modal="true"], [id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], [id*="gdpr" i], [id*="onetrust" i]'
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
  } catch { return false; }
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
  } catch { return false; }
})()`;

function abortableSleep(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let done = false;
    const onAbort = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isInspectablePageTarget(target: { type?: string; url?: string }): boolean {
  if (target.type !== "page") return false;
  const u = target.url ?? "";
  return !u.startsWith("devtools://") && !u.startsWith("chrome-extension://");
}

function shuffleItems<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const r = Math.max(0, Math.min(0.999999999, random()));
    const j = Math.floor(r * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

/**
 * Generates self-contained browser JS to resolve a layered locator
 * (`testid -> role -> label -> text -> css -> xpath -> coordinate`),
 * optionally inside a same-origin iframe (`frameSelector`), returning
 * `{ found, x, y, text, value, attr, tag }` and performing optional focus/select/clear/scroll.
 */
function buildLocatorScript(
  locator: RpaLocator,
  action: "inspect" | "focus_clear" | "select_value" | "extract",
  extra?: { clearFirst?: boolean; optionValue?: string; field?: string; attrName?: string },
): string {
  const payload = JSON.stringify({ locator, action, extra: extra ?? {} });
  return `(() => {
    try {
      const cfg = ${payload};
      const loc = cfg.locator;
      if (loc.strategy === 'coordinate') {
        return { found: true, x: Number(loc.x || 0), y: Number(loc.y || 0), text: '', value: '', attr: '' };
      }
      let doc = document;
      let offsetX = 0;
      let offsetY = 0;
      if (loc.frameSelector) {
        const frameEl = document.querySelector(loc.frameSelector);
        if (!frameEl || !frameEl.contentDocument) return { found: false, reason: 'iframe not accessible' };
        const frRect = frameEl.getBoundingClientRect();
        offsetX = frRect.left;
        offsetY = frRect.top;
        doc = frameEl.contentDocument;
      }
      const isVisible = (el) => {
        if (!el || el.nodeType !== 1) return false;
        const r = el.getBoundingClientRect();
        if (!r || (r.width === 0 && r.height === 0)) return false;
        const st = (doc.defaultView || window).getComputedStyle(el);
        return st.display !== 'none' && st.visibility !== 'hidden';
      };
      const findEl = () => {
        const val = String(loc.value || '');
        if (loc.strategy === 'testid') {
          return doc.querySelector('[data-testid="' + CSS.escape(val) + '"]');
        }
        if (loc.strategy === 'css') {
          return doc.querySelector(val);
        }
        if (loc.strategy === 'xpath') {
          const res = doc.evaluate(val, doc, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
          return res.singleNodeValue;
        }
        if (loc.strategy === 'label') {
          const labels = Array.from(doc.querySelectorAll('label'));
          const needle = val.toLowerCase();
          for (const lb of labels) {
            const txt = String(lb.innerText || lb.textContent || '').trim().toLowerCase();
            if (txt.includes(needle)) {
              const forId = lb.getAttribute('for');
              if (forId) {
                const ctrl = doc.getElementById(forId);
                if (ctrl) return ctrl;
              }
              const nested = lb.querySelector('input, textarea, select, [contenteditable="true"]');
              if (nested) return nested;
            }
          }
          const byAttr = Array.from(doc.querySelectorAll('[aria-label], [placeholder]'));
          return byAttr.find((el) => {
            const al = String(el.getAttribute('aria-label') || '').toLowerCase();
            const ph = String(el.getAttribute('placeholder') || '').toLowerCase();
            return al.includes(needle) || ph.includes(needle);
          }) || null;
        }
        if (loc.strategy === 'role') {
          const roleName = String(loc.role || '').trim().toLowerCase();
          const roleSelectors = {
            button: 'button, [role="button"], input[type="button"], input[type="submit"]',
            link: 'a[href], [role="link"]',
            textbox: 'input:not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"]), textarea, [role="textbox"]',
            checkbox: 'input[type="checkbox"], [role="checkbox"]',
            combobox: 'select, [role="combobox"]'
          };
          const sel = roleSelectors[roleName] || (roleName ? '[role="' + CSS.escape(roleName) + '"]' : 'button, a[href], input, select, textarea, [role]');
          const candidates = Array.from(doc.querySelectorAll(sel));
          const needle = val.toLowerCase();
          return candidates.find((el) => {
            if (!isVisible(el)) return false;
            if (!needle) return true;
            const txt = String(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().toLowerCase();
            return txt.includes(needle);
          }) || null;
        }
        if (loc.strategy === 'text') {
          const needle = val.toLowerCase();
          const candidates = Array.from(doc.querySelectorAll('a, button, [role="button"], label, span, div, p, li, h1, h2, h3, td'));
          let best = null;
          for (const el of candidates) {
            if (!isVisible(el)) continue;
            const txt = String(el.innerText || el.textContent || '').trim();
            if (!txt) continue;
            if (txt.toLowerCase().includes(needle)) {
              if (!best || txt.length < String(best.innerText || best.textContent || '').length) {
                best = el;
              }
            }
          }
          return best;
        }
        return null;
      };
      const el = findEl();
      if (!el || !isVisible(el)) return { found: false };
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
      const rect = el.getBoundingClientRect();
      const x = Math.round(offsetX + rect.left + rect.width / 2);
      const y = Math.round(offsetY + rect.top + rect.height / 2);

      if (cfg.action === 'focus_clear') {
        try { el.focus(); } catch {}
        if (cfg.extra.clearFirst) {
          if ('value' in el && typeof el.value === 'string') {
            el.value = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
          } else if (el.isContentEditable) {
            el.innerText = '';
          }
        }
      } else if (cfg.action === 'select_value') {
        if (el.tagName && el.tagName.toLowerCase() === 'select') {
          el.value = String(cfg.extra.optionValue ?? '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          return { found: false, reason: 'target element is not a <select>' };
        }
      }

      const text = String(el.innerText || el.textContent || '').trim();
      const value = 'value' in el ? String(el.value ?? '') : '';
      const attr = cfg.extra.attrName ? String(el.getAttribute(cfg.extra.attrName) ?? '') : '';
      return { found: true, x, y, text, value, attr, tag: String(el.tagName || '').toLowerCase() };
    } catch (err) {
      return { found: false, reason: String(err) };
    }
  })()`;
}

function resolveKeySpec(rawKey: string): { key: string; code: string; vk: number; text?: string } {
  const k = rawKey.trim();
  switch (k.toLowerCase()) {
    case "enter": return { key: "Enter", code: "Enter", vk: 13, text: "\r" };
    case "tab": return { key: "Tab", code: "Tab", vk: 9 };
    case "escape":
    case "esc": return { key: "Escape", code: "Escape", vk: 27 };
    case "backspace": return { key: "Backspace", code: "Backspace", vk: 8 };
    case "space":
    case " ": return { key: " ", code: "Space", vk: 32, text: " " };
    case "arrowdown": return { key: "ArrowDown", code: "ArrowDown", vk: 40 };
    case "arrowup": return { key: "ArrowUp", code: "ArrowUp", vk: 38 };
    case "arrowleft": return { key: "ArrowLeft", code: "ArrowLeft", vk: 37 };
    case "arrowright": return { key: "ArrowRight", code: "ArrowRight", vk: 39 };
    default: {
      const ch = k.slice(0, 1) || "Enter";
      const codeNum = ch.toUpperCase().charCodeAt(0);
      return { key: ch, code: /^[a-z]$/i.test(ch) ? `Key${ch.toUpperCase()}` : ch, vk: codeNum, text: ch };
    }
  }
}

class LoopBreakSignal extends Error {
  constructor() {
    super("RPA_BREAK_LOOP");
  }
}

class ProfileAbortSignal extends Error {
  constructor(
    public readonly kind: "blocked" | "failed" | "skip_rest" | "cancelled",
    message: string,
  ) {
    super(message);
  }
}

export async function runRpaCdpWorkflow(args: {
  runId: string;
  profileId: string;
  ws: string;
  workflow: RpaWorkflow;
  steps: RpaStep[];
  startFromStepId?: string;
  headless: boolean;
  blockImages: boolean;
  blockVideo: boolean;
  variablesOverride?: Record<string, string>;
  signal: AbortSignal;
  random: () => number;
  stepDelayRangeMs: [number, number];
  saveArtifact: (fileName: string, data: Uint8Array) => string;
  onStepStart: (step: RpaStep) => void;
  onStepDone: (entry: RpaStepLog) => void;
}): Promise<RpaSessionResult> {
  const {
    profileId,
    ws,
    workflow,
    steps,
    startFromStepId,
    blockImages,
    blockVideo,
    variablesOverride,
    signal,
    random,
    stepDelayRangeMs,
    saveArtifact,
    onStepStart,
    onStepDone,
  } = args;

  const vars = new Map<string, string>();
  const sensitiveValues = new Set<string>();
  for (const def of workflow.variables) {
    vars.set(def.name, def.value);
    if (def.sensitive && def.value) sensitiveValues.add(def.value);
  }
  if (variablesOverride) {
    for (const [k, v] of Object.entries(variablesOverride)) {
      vars.set(k, String(v));
      const def = workflow.variables.find((d) => d.name === k);
      if (def?.sensitive && v) sensitiveValues.add(String(v));
    }
  }

  const sock = new WebSocket(ws);
  let closed = false;
  let nextId = 1;
  const pending = new Map<number, (msg: { result?: any; error?: any }) => void>();
  const eventListeners = new Set<(method: string, params: any, sessionId?: string) => void>();

  await new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("RPA run cancelled"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("RPA run cancelled"));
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
    timeoutMs = 15_000,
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
        if (msg.error) resolve({ ok: false, error: String(msg.error?.message || "CDP error") });
        else resolve({ ok: true, result: msg.result });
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

  const tabs: Array<{ targetId: string; sessionId: string; mainFrameId?: string }> = [];
  let activeTabIndex = 0;
  let fetchEnabledOnSessions = new Set<string>();
  let lastDocHttpStatus: number | undefined;
  let lastDocUrl = "";

  const currentTab = () => tabs[activeTabIndex];

  const setupTabSession = async (targetId: string): Promise<{ targetId: string; sessionId: string; mainFrameId?: string }> => {
    const att = await send("Target.attachToTarget", { targetId, flatten: true });
    const sessionId = att.result?.sessionId as string | undefined;
    if (!sessionId) throw new Error("Could not attach CDP session");
    await send("Page.enable", {}, sessionId);
    await send("Network.enable", {}, sessionId);
    const ft = await send("Page.getFrameTree", {}, sessionId);
    const mainFrameId = ft.result?.frameTree?.frame?.id as string | undefined;
    if (blockImages || blockVideo) {
      const patterns: Array<{ resourceType: string; requestStage: string }> = [];
      if (blockImages) patterns.push({ resourceType: "Image", requestStage: "Request" });
      if (blockVideo) patterns.push({ resourceType: "Media", requestStage: "Request" });
      const fe = await send("Fetch.enable", { patterns }, sessionId);
      if (fe.ok) fetchEnabledOnSessions.add(sessionId);
    }
    return { targetId, sessionId, mainFrameId };
  };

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
          && typeof msg.params?.requestId === "string"
          && typeof msg.sessionId === "string"
        ) {
          void send("Fetch.failRequest", { requestId: msg.params.requestId, errorReason: "BlockedByClient" }, msg.sessionId);
          return;
        }
        const cur = currentTab();
        if (
          msg.method === "Network.responseReceived"
          && cur
          && msg.sessionId === cur.sessionId
          && msg.params?.type === "Document"
          && (!cur.mainFrameId || msg.params?.frameId === cur.mainFrameId)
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

  const evalJson = async <T = any>(sessionId: string, expression: string, timeoutMs = 8_000): Promise<T | null> => {
    const res = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId, timeoutMs);
    if (!res.ok || res.result?.exceptionDetails) return null;
    return (res.result?.result?.value ?? null) as T | null;
  };

  const resolveLocator = async (
    sessionId: string,
    rawLoc: RpaLocator,
    action: "inspect" | "focus_clear" | "select_value" | "extract",
    timeoutSec = 10,
    extra?: { clearFirst?: boolean; optionValue?: string; field?: string; attrName?: string },
  ): Promise<{ found: boolean; x: number; y: number; text: string; value: string; attr: string; reason?: string }> => {
    const loc: RpaLocator = {
      ...rawLoc,
      value: interpolateTemplateString(rawLoc.value, vars),
      ...(rawLoc.role ? { role: interpolateTemplateString(rawLoc.role, vars) } : {}),
    };
    const deadline = Date.now() + Math.max(1000, timeoutSec * 1000);
    let lastReason: string | undefined;
    while (!signal.aborted) {
      const expr = buildLocatorScript(loc, action, extra);
      const r = await evalJson<{ found?: boolean; x?: number; y?: number; text?: string; value?: string; attr?: string; reason?: string }>(
        sessionId,
        expr,
      );
      if (r?.found) {
        return {
          found: true,
          x: Number(r.x ?? 0),
          y: Number(r.y ?? 0),
          text: String(r.text ?? ""),
          value: String(r.value ?? ""),
          attr: String(r.attr ?? ""),
        };
      }
      if (r?.reason) lastReason = r.reason;
      if (Date.now() >= deadline) break;
      await abortableSleep(250, signal);
    }
    return {
      found: false,
      x: 0,
      y: 0,
      text: "",
      value: "",
      attr: "",
      reason: lastReason || `Element not found (${loc.strategy}: ${loc.value})`,
    };
  };

  const captureDiagnosticShot = async (stepId: string, suffix: string): Promise<string | undefined> => {
    const cur = currentTab();
    if (!cur || closed || sock.readyState !== WebSocket.OPEN) return undefined;
    const shot = await send("Page.captureScreenshot", { format: "png" }, cur.sessionId, 5000).catch(() => ({ ok: false, result: undefined }));
    const b64 = shot.ok && typeof shot.result?.data === "string" ? shot.result.data : "";
    if (!b64) return undefined;
    const safeName = `${profileId}-${stepId.replace(/[^a-zA-Z0-9_-]/g, "_")}-${suffix}.png`;
    try {
      return saveArtifact(safeName, new Uint8Array(Buffer.from(b64, "base64")));
    } catch {
      return undefined;
    }
  };

  const assertNotBlocked = async (sessionId: string): Promise<{ blocked: boolean; reason?: string }> => {
    if (lastDocHttpStatus === 401 || lastDocHttpStatus === 403) {
      return { blocked: true, reason: `HTTP ${lastDocHttpStatus} (blocked; stopped without bypass)` };
    }
    const isCaptcha = await evalJson<boolean>(sessionId, CAPTCHA_DETECT_EXPRESSION, 4000);
    if (isCaptcha) {
      return { blocked: true, reason: "Suspected CAPTCHA / security challenge (stopped without bypass)" };
    }
    return { blocked: false };
  };

  const logs: RpaStepLog[] = [];
  let startIndexFound = !startFromStepId;

  const execStepList = async (stepList: RpaStep[]): Promise<void> => {
    for (const step of stepList) {
      if (signal.aborted) throw new ProfileAbortSignal("cancelled", "Stopped by user");
      if (!startIndexFound) {
        if (step.id === startFromStepId) {
          startIndexFound = true;
        } else {
          continue;
        }
      }
      if (step.disabled) {
        const nowIso = new Date().toISOString();
        logs.push({
          stepId: step.id,
          stepType: step.type,
          label: step.label || step.type,
          status: "skipped",
          durationMs: 0,
          detail: "Disabled",
          startedAt: nowIso,
          finishedAt: nowIso,
        });
        continue;
      }

      onStepStart(step);
      const startedIso = new Date().toISOString();
      const t0 = Date.now();
      const cur = currentTab();
      if (!cur) throw new ProfileAbortSignal("failed", "No active browser tab");

      try {
        let detail = "";
        switch (step.type) {
          case "navigate": {
            const url = interpolateTemplateString(step.url, vars);
            if (!isDomainAllowed(url, workflow.allowedDomains)) {
              throw new ProfileAbortSignal("blocked", `URL domain not in workflow allowlist: ${url}`);
            }
            lastDocHttpStatus = undefined;
            lastDocUrl = url;
            const timeoutMs = (step.timeoutSec ?? 30) * 1000;
            const loadedPromise = waitForPageLoad(cur.sessionId, timeoutMs);
            const nav = await send("Page.navigate", { url }, cur.sessionId, timeoutMs);
            if (!nav.ok || nav.result?.errorText) {
              throw new Error(String(nav.result?.errorText || nav.error || "Navigation failed"));
            }
            const ls = await loadedPromise;
            if (ls.aborted) throw new ProfileAbortSignal("cancelled", "Stopped by user");
            if (!ls.loaded) throw new Error(`Navigation timed out (${step.timeoutSec ?? 30}s)`);
            const blk = await assertNotBlocked(cur.sessionId);
            if (blk.blocked) throw new ProfileAbortSignal("blocked", blk.reason || "Blocked");
            detail = url;
            break;
          }
          case "new_tab": {
            const url = step.url ? interpolateTemplateString(step.url, vars) : "about:blank";
            if (url !== "about:blank" && !isDomainAllowed(url, workflow.allowedDomains)) {
              throw new ProfileAbortSignal("blocked", `URL domain not in allowlist: ${url}`);
            }
            const created = await send("Target.createTarget", { url });
            const tid = created.result?.targetId as string | undefined;
            if (!tid) throw new Error("Failed to create new tab");
            const nextTab = await setupTabSession(tid);
            tabs.push(nextTab);
            activeTabIndex = tabs.length - 1;
            detail = url;
            break;
          }
          case "switch_tab": {
            if (step.index < 0 || step.index >= tabs.length) {
              throw new Error(`Tab index ${step.index} out of range (tabs=${tabs.length})`);
            }
            activeTabIndex = step.index;
            await send("Target.activateTarget", { targetId: tabs[activeTabIndex]!.targetId });
            detail = `tab[${step.index}]`;
            break;
          }
          case "close_tab": {
            if (tabs.length <= 1) {
              detail = "Kept last open tab";
              break;
            }
            const closing = tabs.splice(activeTabIndex, 1)[0]!;
            if (fetchEnabledOnSessions.has(closing.sessionId)) {
              await send("Fetch.disable", {}, closing.sessionId, 1000).catch(() => {});
              fetchEnabledOnSessions.delete(closing.sessionId);
            }
            await send("Target.closeTarget", { targetId: closing.targetId });
            activeTabIndex = Math.min(activeTabIndex, tabs.length - 1);
            detail = "Closed tab";
            break;
          }
          case "reload": {
            const timeoutMs = (step.timeoutSec ?? 30) * 1000;
            const lp = waitForPageLoad(cur.sessionId, timeoutMs);
            await send("Page.reload", {}, cur.sessionId, timeoutMs);
            await lp;
            detail = "Reloaded";
            break;
          }
          case "go_back": {
            const timeoutMs = (step.timeoutSec ?? 30) * 1000;
            const hist = await send("Page.getNavigationHistory", {}, cur.sessionId);
            const idx = Number(hist.result?.currentIndex ?? 0);
            const entries = Array.isArray(hist.result?.entries) ? hist.result.entries : [];
            if (idx > 0 && entries[idx - 1]?.id !== undefined) {
              const lp = waitForPageLoad(cur.sessionId, timeoutMs);
              await send("Page.navigateToHistoryEntry", { entryId: entries[idx - 1].id }, cur.sessionId);
              await lp;
              detail = "Navigated back";
            } else {
              detail = "No history back entry";
            }
            break;
          }
          case "click": {
            const target = await resolveLocator(cur.sessionId, step.locator, "inspect", step.timeoutSec ?? 10);
            if (!target.found) throw new Error(target.reason || "Element not found");
            const button = step.clickType === "right" ? "right" : "left";
            const clickCount = step.clickType === "double" ? 2 : 1;
            await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y }, cur.sessionId);
            await send("Input.dispatchMouseEvent", { type: "mousePressed", x: target.x, y: target.y, button, clickCount }, cur.sessionId);
            await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: target.x, y: target.y, button, clickCount }, cur.sessionId);
            detail = `${step.clickType ?? "single"} @ (${target.x}, ${target.y})`;
            break;
          }
          case "hover": {
            const target = await resolveLocator(cur.sessionId, step.locator, "inspect", step.timeoutSec ?? 10);
            if (!target.found) throw new Error(target.reason || "Element not found");
            await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y }, cur.sessionId);
            detail = `hover @ (${target.x}, ${target.y})`;
            break;
          }
          case "scroll": {
            const times = step.times ?? 1;
            const pauseMs = step.pauseMs ?? 500;
            for (let i = 0; i < times; i++) {
              if (signal.aborted) throw new ProfileAbortSignal("cancelled", "Stopped by user");
              await evalJson(cur.sessionId, `window.scrollBy({ top: ${step.deltaY}, left: 0, behavior: 'smooth' }); true;`);
              if (i < times - 1) await abortableSleep(pauseMs, signal);
            }
            detail = `${times}x ${step.deltaY}px`;
            break;
          }
          case "fill": {
            const value = interpolateTemplateString(step.value, vars);
            const target = await resolveLocator(
              cur.sessionId,
              step.locator,
              "focus_clear",
              step.timeoutSec ?? 10,
              { clearFirst: step.clearFirst ?? true },
            );
            if (!target.found) throw new Error(target.reason || "Input not found");
            await send("Input.dispatchMouseEvent", { type: "mousePressed", x: target.x, y: target.y, button: "left", clickCount: 1 }, cur.sessionId);
            await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: target.x, y: target.y, button: "left", clickCount: 1 }, cur.sessionId);
            if (step.humanType && value.length > 0) {
              const minD = step.minDelayMs ?? 40;
              const maxD = Math.max(minD, step.maxDelayMs ?? 120);
              for (const ch of value) {
                if (signal.aborted) throw new ProfileAbortSignal("cancelled", "Stopped by user");
                await send("Input.insertText", { text: ch }, cur.sessionId);
                await abortableSleep(Math.round(minD + random() * (maxD - minD)), signal);
              }
            } else if (value.length > 0) {
              await send("Input.insertText", { text: value }, cur.sessionId);
            }
            detail = `Filled ${value.length} char(s)`;
            break;
          }
          case "press": {
            const spec = resolveKeySpec(step.key);
            await send("Input.dispatchKeyEvent", {
              type: "keyDown",
              key: spec.key,
              code: spec.code,
              windowsVirtualKeyCode: spec.vk,
              ...(spec.text ? { text: spec.text } : {}),
            }, cur.sessionId);
            await send("Input.dispatchKeyEvent", {
              type: "keyUp",
              key: spec.key,
              code: spec.code,
              windowsVirtualKeyCode: spec.vk,
            }, cur.sessionId);
            detail = spec.key;
            break;
          }
          case "select_option": {
            const optVal = interpolateTemplateString(step.value, vars);
            const target = await resolveLocator(
              cur.sessionId,
              step.locator,
              "select_value",
              step.timeoutSec ?? 10,
              { optionValue: optVal },
            );
            if (!target.found) throw new Error(target.reason || "Select element not found");
            detail = `Selected "${optVal}"`;
            break;
          }
          case "wait_time": {
            const minMs = step.minMs;
            const maxMs = Math.max(minMs, step.maxMs ?? minMs);
            const waitMs = minMs === maxMs ? minMs : Math.round(minMs + random() * (maxMs - minMs));
            const ok = await abortableSleep(waitMs, signal);
            if (!ok) throw new ProfileAbortSignal("cancelled", "Stopped by user");
            detail = `${waitMs}ms`;
            break;
          }
          case "wait_element": {
            const target = await resolveLocator(cur.sessionId, step.locator, "inspect", step.timeoutSec ?? 10);
            if (!target.found) throw new Error(target.reason || "Timed out waiting for element");
            detail = "Element visible";
            break;
          }
          case "extract": {
            let extracted = "";
            if (step.field === "url") {
              extracted = String((await evalJson<string>(cur.sessionId, "location.href")) ?? lastDocUrl);
            } else if (step.field === "title") {
              extracted = String((await evalJson<string>(cur.sessionId, "document.title")) ?? "");
            } else {
              if (!step.locator) throw new Error("Locator required for extract");
              const target = await resolveLocator(
                cur.sessionId,
                step.locator,
                "extract",
                step.timeoutSec ?? 10,
                { field: step.field, attrName: step.attributeName },
              );
              if (!target.found) throw new Error(target.reason || "Extract target not found");
              extracted = step.field === "value" ? target.value : step.field === "attribute" ? target.attr : target.text;
            }
            vars.set(step.saveTo, extracted);
            detail = `Saved to \${${step.saveTo}} (${extracted.length} chars)`;
            break;
          }
          case "set_variable": {
            const val = interpolateTemplateString(step.value, vars);
            vars.set(step.name, val);
            detail = `Updated \${${step.name}}`;
            break;
          }
          case "http_request": {
            const url = interpolateTemplateString(step.url, vars);
            if (!isDomainAllowed(url, workflow.allowedDomains)) {
              throw new ProfileAbortSignal("blocked", `HTTP target domain not in allowlist: ${url}`);
            }
            let headers: Record<string, string> = {};
            if (step.headersJson) {
              const parsed = JSON.parse(interpolateTemplateString(step.headersJson, vars));
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                headers = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)]));
              }
            }
            const res = await fetch(url, {
              method: step.method,
              headers,
              ...(step.method !== "GET" && step.body !== undefined
                ? { body: interpolateTemplateString(step.body, vars) }
                : {}),
              signal: AbortSignal.any([signal, AbortSignal.timeout((step.timeoutSec ?? 15) * 1000)]),
            });
            const bodyText = (await res.text()).slice(0, 128 * 1024);
            if (step.saveTo) vars.set(step.saveTo, bodyText);
            detail = `${step.method} -> HTTP ${res.status}`;
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            break;
          }
          case "evaluate": {
            const code = interpolateTemplateString(step.script, vars);
            const timeoutMs = Math.min(15_000, Math.max(1000, (step.timeoutSec ?? 5) * 1000));
            const res = await send(
              "Runtime.evaluate",
              { expression: `(() => { ${code} })()`, returnByValue: true, awaitPromise: true },
              cur.sessionId,
              timeoutMs,
            );
            if (!res.ok || res.result?.exceptionDetails) {
              throw new Error(res.error || res.result?.exceptionDetails?.text || "Script evaluation error");
            }
            const rawVal = res.result?.result?.value;
            const serialized = rawVal === undefined ? "" : typeof rawVal === "string" ? rawVal : JSON.stringify(rawVal);
            const capped = serialized.slice(0, 64 * 1024);
            if (step.saveTo) vars.set(step.saveTo, capped);
            detail = `Evaluated (${capped.length} chars)`;
            break;
          }
          case "screenshot": {
            const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: Boolean(step.fullPage) }, cur.sessionId, 10_000);
            const b64 = shot.ok && typeof shot.result?.data === "string" ? shot.result.data : "";
            if (!b64) throw new Error("Screenshot failed");
            const safeBase = (step.name || step.id).replace(/[^a-zA-Z0-9_-]/g, "_");
            const artifactFile = saveArtifact(`${profileId}-${safeBase}-${Date.now()}.png`, new Uint8Array(Buffer.from(b64, "base64")));
            const finishedIso = new Date().toISOString();
            logs.push({
              stepId: step.id,
              stepType: step.type,
              label: step.label || "Screenshot",
              status: "ok",
              durationMs: Date.now() - t0,
              detail: redactSensitiveText(`Saved ${artifactFile}`, sensitiveValues),
              artifactFile,
              startedAt: startedIso,
              finishedAt: finishedIso,
            });
            onStepDone(logs[logs.length - 1]!);
            continue;
          }
          case "accept_cookie": {
            const clicked = await evalJson<boolean>(cur.sessionId, CONSENT_ACCEPT_EXPRESSION, 4000);
            detail = clicked ? "Consent clicked" : "No visible consent banner";
            break;
          }
          case "break_loop": {
            const finishedIso = new Date().toISOString();
            logs.push({
              stepId: step.id,
              stepType: step.type,
              label: step.label || "Break loop",
              status: "ok",
              durationMs: Date.now() - t0,
              detail: "Breaking current loop",
              startedAt: startedIso,
              finishedAt: finishedIso,
            });
            onStepDone(logs[logs.length - 1]!);
            throw new LoopBreakSignal();
          }
          case "condition": {
            const cStep = step as RpaConditionStep;
            let matched = false;
            if (cStep.check === "element_exists" && cStep.locator) {
              const hit = await resolveLocator(cur.sessionId, cStep.locator, "inspect", cStep.timeoutSec ?? 3);
              matched = hit.found;
            } else if (cStep.check === "text_contains") {
              const bodyText = String((await evalJson<string>(cur.sessionId, "(document.body && document.body.innerText) || ''")) ?? "");
              matched = bodyText.includes(interpolateTemplateString(cStep.expected, vars));
            } else if (cStep.check === "url_contains") {
              const curUrl = String((await evalJson<string>(cur.sessionId, "location.href")) ?? "");
              matched = curUrl.includes(interpolateTemplateString(cStep.expected, vars));
            } else if (cStep.check === "var_equals") {
              matched = (vars.get(cStep.variableName || "") ?? "") === interpolateTemplateString(cStep.expected, vars);
            } else if (cStep.check === "var_contains") {
              matched = (vars.get(cStep.variableName || "") ?? "").includes(interpolateTemplateString(cStep.expected, vars));
            }
            const finishedIso = new Date().toISOString();
            const entry: RpaStepLog = {
              stepId: step.id,
              stepType: step.type,
              label: step.label || `Condition (${cStep.check})`,
              status: "ok",
              durationMs: Date.now() - t0,
              detail: matched ? `Branch: THEN (${cStep.thenSteps.length})` : `Branch: ELSE (${cStep.elseSteps.length})`,
              startedAt: startedIso,
              finishedAt: finishedIso,
            };
            logs.push(entry);
            onStepDone(entry);
            await execStepList(matched ? cStep.thenSteps : cStep.elseSteps);
            continue;
          }
          case "loop": {
            const lStep = step as RpaLoopStep;
            const cap = Math.min(RPA_MAX_LOOP_ITERATIONS, lStep.maxIterations ?? 20);
            const items: string[] = lStep.mode === "list"
              ? (vars.get(lStep.listVariable || "") ?? "")
                  .split(/\r?\n/)
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .slice(0, cap)
              : Array.from({ length: Math.min(cap, lStep.count ?? 1) }, (_, idx) => String(idx + 1));
            const finishedHeaderIso = new Date().toISOString();
            const headerLog: RpaStepLog = {
              stepId: step.id,
              stepType: step.type,
              label: step.label || `Loop (${items.length})`,
              status: "ok",
              durationMs: Date.now() - t0,
              detail: `${items.length} iteration(s)`,
              startedAt: startedIso,
              finishedAt: finishedHeaderIso,
            };
            logs.push(headerLog);
            onStepDone(headerLog);
            for (const item of items) {
              if (signal.aborted) throw new ProfileAbortSignal("cancelled", "Stopped by user");
              if (lStep.itemVariable) vars.set(lStep.itemVariable, item);
              try {
                await execStepList(lStep.steps);
              } catch (err) {
                if (err instanceof LoopBreakSignal) break;
                throw err;
              }
            }
            continue;
          }
        }

        const finishedIso = new Date().toISOString();
        const logEntry: RpaStepLog = {
          stepId: step.id,
          stepType: step.type,
          label: step.label || step.type,
          status: "ok",
          durationMs: Date.now() - t0,
          ...(detail ? { detail: redactSensitiveText(detail, sensitiveValues) } : {}),
          startedAt: startedIso,
          finishedAt: finishedIso,
        };
        logs.push(logEntry);
        onStepDone(logEntry);
      } catch (err) {
        if (err instanceof LoopBreakSignal) throw err;
        if (err instanceof ProfileAbortSignal) {
          if (err.kind === "blocked") {
            const shot = await captureDiagnosticShot(step.id, "blocked");
            const entry: RpaStepLog = {
              stepId: step.id,
              stepType: step.type,
              label: step.label || step.type,
              status: "blocked",
              durationMs: Date.now() - t0,
              error: redactSensitiveText(err.message, sensitiveValues),
              ...(shot ? { artifactFile: shot } : {}),
              startedAt: startedIso,
              finishedAt: new Date().toISOString(),
            };
            logs.push(entry);
            onStepDone(entry);
          }
          throw err;
        }
        const message = redactSensitiveText(err instanceof Error ? err.message : String(err), sensitiveValues) || "Step failed";
        const shot = await captureDiagnosticShot(step.id, "err");
        const entry: RpaStepLog = {
          stepId: step.id,
          stepType: step.type,
          label: step.label || step.type,
          status: "failed",
          durationMs: Date.now() - t0,
          error: message,
          ...(shot ? { artifactFile: shot } : {}),
          startedAt: startedIso,
          finishedAt: new Date().toISOString(),
        };
        logs.push(entry);
        onStepDone(entry);

        const policy = step.onFailure ?? "stop";
        if (policy === "continue") {
          // Move cleanly to next step
        } else if (policy === "skip_rest") {
          throw new ProfileAbortSignal("skip_rest", message);
        } else {
          throw new ProfileAbortSignal("failed", message);
        }
      }

      const [minDelay, maxDelay] = stepDelayRangeMs;
      if (maxDelay > 0 && !signal.aborted) {
        const delayMs = Math.round(minDelay + random() * Math.max(0, maxDelay - minDelay));
        if (!(await abortableSleep(delayMs, signal))) {
          throw new ProfileAbortSignal("cancelled", "Stopped by user");
        }
      }
    }
  };

  try {
    const targetsRes = await send("Target.getTargets");
    const targets: Array<{ targetId?: string; type?: string; url?: string }> = targetsRes.result?.targetInfos ?? [];
    let firstTargetId = targets.find((t) => typeof t.targetId === "string" && isInspectablePageTarget(t))?.targetId;
    if (!firstTargetId) {
      const created = await send("Target.createTarget", { url: "about:blank" });
      firstTargetId = created.result?.targetId;
    }
    if (!firstTargetId) throw new Error("No inspectable browser tab available");
    tabs.push(await setupTabSession(firstTargetId));
    activeTabIndex = 0;

    await execStepList(steps);
    if (!startIndexFound && startFromStepId) {
      throw new Error(`Debug start step not found: ${startFromStepId}`);
    }
    return { logs, variables: Object.fromEntries(vars) };
  } catch (err) {
    if (err instanceof ProfileAbortSignal) {
      if (err.kind === "blocked") {
        return { logs, variables: Object.fromEntries(vars), blocked: true, reason: err.message };
      }
      if (err.kind === "skip_rest") {
        return { logs, variables: Object.fromEntries(vars), reason: err.message };
      }
      throw err;
    }
    throw err;
  } finally {
    if (sock.readyState === WebSocket.OPEN) {
      for (const sid of fetchEnabledOnSessions) {
        await send("Fetch.disable", {}, sid, 1500).catch(() => {});
      }
      for (const t of tabs) {
        await send("Target.detachFromTarget", { sessionId: t.sessionId }, undefined, 1500).catch(() => {});
      }
    }
    closed = true;
    try { sock.close(); } catch {}
  }
}

function cloneRun(run: RpaRun): RpaRun {
  return structuredClone(run);
}

export class RpaController {
  private readonly store: ProfileStore;
  private readonly launcher: Launcher;
  private readonly artifactRoot: string;
  private readonly runWorkflowFn: RpaWorkflowRunner;
  private readonly random: () => number;
  private readonly stepDelayRangeMs: [number, number];
  private readonly activeLeases = new Set<string>();
  private activeRun: RpaRun | null = null;
  private activeAbort: AbortController | null = null;
  private activeLoopPromise: Promise<void> | null = null;

  constructor(opts: {
    store: ProfileStore;
    launcher: Launcher;
    artifactRoot?: string;
    runWorkflow?: RpaWorkflowRunner;
    random?: () => number;
    stepDelayRangeMs?: [number, number];
  }) {
    this.store = opts.store;
    this.launcher = opts.launcher;
    const launcherRoot = typeof (opts.launcher as { getDataRoot?: () => string }).getDataRoot === "function"
      ? (opts.launcher as { getDataRoot: () => string }).getDataRoot()
      : "";
    this.artifactRoot = opts.artifactRoot
      ?? (launcherRoot ? join(dirname(launcherRoot), "rpa-artifacts") : join(tmpdir(), "mlionix-rpa-artifacts"));
    this.runWorkflowFn = opts.runWorkflow ?? runRpaCdpWorkflow;
    this.random = opts.random ?? Math.random;
    this.stepDelayRangeMs = opts.stepDelayRangeMs ?? [500, 1500];
  }

  listWorkflows(): RpaWorkflow[] {
    const raw = this.store.getUiPreference(RPA_WORKFLOWS_PREF_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as RpaWorkflow[]) : [];
    } catch {
      return [];
    }
  }

  private saveWorkflows(list: RpaWorkflow[]): void {
    this.store.setUiPreference(RPA_WORKFLOWS_PREF_KEY, JSON.stringify(list));
  }

  getWorkflow(id: string): RpaWorkflow {
    const cleanId = String(id ?? "").trim();
    const hit = this.listWorkflows().find((w) => w.id === cleanId);
    if (!hit) throw new RpaError(404, "NOT_FOUND", "Workflow not found.");
    return hit;
  }

  createWorkflow(raw: unknown): RpaWorkflow {
    let parsed: ReturnType<typeof validateRpaWorkflowInput>;
    try {
      parsed = validateRpaWorkflowInput(raw);
    } catch (err) {
      throw new RpaError(400, "INVALID_INPUT", err instanceof Error ? err.message : String(err));
    }
    const list = this.listWorkflows();
    const now = new Date().toISOString();
    const wf: RpaWorkflow = {
      id: randomUUID(),
      name: parsed.name,
      description: parsed.description,
      version: 1,
      steps: parsed.steps,
      variables: parsed.variables,
      allowedDomains: parsed.allowedDomains,
      status: "draft",
      versions: [],
      runCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    list.unshift(wf);
    this.saveWorkflows(list);
    return wf;
  }

  updateWorkflow(id: string, raw: unknown): RpaWorkflow {
    const cleanId = String(id ?? "").trim();
    const list = this.listWorkflows();
    const idx = list.findIndex((w) => w.id === cleanId);
    if (idx < 0) throw new RpaError(404, "NOT_FOUND", "Workflow not found.");
    let parsed: ReturnType<typeof validateRpaWorkflowInput>;
    try {
      parsed = validateRpaWorkflowInput(raw);
    } catch (err) {
      throw new RpaError(400, "INVALID_INPUT", err instanceof Error ? err.message : String(err));
    }
    const prev = list[idx]!;
    const updated: RpaWorkflow = {
      ...prev,
      name: parsed.name,
      description: parsed.description,
      steps: parsed.steps,
      variables: parsed.variables,
      allowedDomains: parsed.allowedDomains,
      updatedAt: new Date().toISOString(),
    };
    list[idx] = updated;
    this.saveWorkflows(list);
    return updated;
  }

  publishWorkflow(id: string, note?: string): RpaWorkflow {
    const cleanId = String(id ?? "").trim();
    const list = this.listWorkflows();
    const idx = list.findIndex((w) => w.id === cleanId);
    if (idx < 0) throw new RpaError(404, "NOT_FOUND", "Workflow not found.");
    const prev = list[idx]!;
    if (prev.steps.length === 0) {
      throw new RpaError(400, "INVALID_INPUT", "Cannot publish an empty workflow with 0 steps.");
    }
    const nextVersion = prev.versions.length > 0 ? Math.max(...prev.versions.map((v) => v.version)) + 1 : prev.version;
    const snap: RpaWorkflowVersion = {
      version: nextVersion,
      steps: structuredClone(prev.steps),
      variables: structuredClone(prev.variables),
      allowedDomains: [...prev.allowedDomains],
      ...(note?.trim() ? { note: note.trim() } : {}),
      publishedAt: new Date().toISOString(),
    };
    const nextVersions = [snap, ...prev.versions].slice(0, 20);
    const updated: RpaWorkflow = {
      ...prev,
      version: nextVersion,
      status: "published",
      versions: nextVersions,
      updatedAt: new Date().toISOString(),
    };
    list[idx] = updated;
    this.saveWorkflows(list);
    return updated;
  }

  rollbackWorkflow(id: string, targetVersion: number): RpaWorkflow {
    const cleanId = String(id ?? "").trim();
    const list = this.listWorkflows();
    const idx = list.findIndex((w) => w.id === cleanId);
    if (idx < 0) throw new RpaError(404, "NOT_FOUND", "Workflow not found.");
    const prev = list[idx]!;
    const ver = prev.versions.find((v) => v.version === targetVersion);
    if (!ver) throw new RpaError(404, "NOT_FOUND", `Version v${targetVersion} not found.`);
    const updated: RpaWorkflow = {
      ...prev,
      version: ver.version,
      steps: structuredClone(ver.steps),
      variables: structuredClone(ver.variables),
      allowedDomains: [...ver.allowedDomains],
      status: "published",
      updatedAt: new Date().toISOString(),
    };
    list[idx] = updated;
    this.saveWorkflows(list);
    return updated;
  }

  duplicateWorkflow(id: string): RpaWorkflow {
    const orig = this.getWorkflow(id);
    const list = this.listWorkflows();
    const now = new Date().toISOString();
    const copy: RpaWorkflow = {
      ...structuredClone(orig),
      id: randomUUID(),
      name: `${orig.name} (Copy)`,
      version: 1,
      status: "draft",
      versions: [],
      runCount: 0,
      lastRunAt: undefined,
      lastRunStatus: undefined,
      createdAt: now,
      updatedAt: now,
    };
    list.unshift(copy);
    this.saveWorkflows(list);
    return copy;
  }

  deleteWorkflow(id: string): RpaWorkflow[] {
    const cleanId = String(id ?? "").trim();
    const list = this.listWorkflows();
    const next = list.filter((w) => w.id !== cleanId);
    if (next.length === list.length) throw new RpaError(404, "NOT_FOUND", "Workflow not found.");
    this.saveWorkflows(next);
    return next;
  }

  createFromTemplate(templateId: string): RpaWorkflow {
    const tpl = RPA_BUILTIN_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) throw new RpaError(404, "NOT_FOUND", "Template not found.");
    return this.createWorkflow({
      name: tpl.name,
      description: tpl.description,
      steps: structuredClone(tpl.steps),
      variables: structuredClone(tpl.variables),
      allowedDomains: [...tpl.allowedDomains],
    });
  }

  importWorkflow(raw: unknown): RpaWorkflow {
    return this.createWorkflow(raw);
  }

  listHistory(): RpaRun[] {
    const raw = this.store.getUiPreference(RPA_HISTORY_PREF_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as RpaRun[]) : [];
    } catch {
      return [];
    }
  }

  private pushHistory(run: RpaRun): void {
    const current = this.listHistory().filter((item) => item.id !== run.id);
    current.unshift(cloneRun(run));
    this.store.setUiPreference(RPA_HISTORY_PREF_KEY, JSON.stringify(current.slice(0, RPA_MAX_HISTORY)));
  }

  clearHistory(): void {
    this.store.setUiPreference(RPA_HISTORY_PREF_KEY, "[]");
  }

  getSnapshot(): RpaStateSnapshot {
    return {
      workflows: this.listWorkflows(),
      templates: RPA_BUILTIN_TEMPLATES,
      activeRun: this.activeRun ? cloneRun(this.activeRun) : null,
      history: this.listHistory(),
    };
  }

  async waitForIdle(): Promise<void> {
    if (this.activeLoopPromise) await this.activeLoopPromise;
  }

  readArtifact(runId: string, fileName: string): Uint8Array {
    if (!/^[a-zA-Z0-9._-]+$/.test(runId) || !/^[a-zA-Z0-9._-]+$/.test(fileName)) {
      throw new RpaError(400, "INVALID_INPUT", "Invalid artifact path.");
    }
    const target = join(this.artifactRoot, runId, fileName);
    if (!existsSync(target)) throw new RpaError(404, "NOT_FOUND", "Artifact not found.");
    return new Uint8Array(readFileSync(target));
  }

  startRun(input: RpaStartRunInput): RpaRun {
    if (this.activeRun && (this.activeRun.status === "running" || this.activeRun.status === "stopping")) {
      throw new RpaError(409, "RUN_IN_PROGRESS", "An RPA task is already running.");
    }
    const workflow = this.getWorkflow(input.workflowId);
    const executableSteps = countExecutableSteps(workflow.steps);
    if (workflow.steps.length === 0 || executableSteps === 0) {
      throw new RpaError(400, "INVALID_INPUT", "Workflow has no enabled steps.");
    }
    const uniqueIds = [...new Set((input.profileIds ?? []).map((id) => String(id).trim()).filter(Boolean))];
    if (uniqueIds.length === 0) {
      throw new RpaError(400, "INVALID_INPUT", "Please select at least one profile.");
    }

    const headless = Boolean(input.headless);
    const autoClose = headless ? true : Boolean(input.autoClose);
    const blockImages = Boolean(input.blockImages);
    const blockVideo = Boolean(input.blockVideo);
    const shuffleProfiles = input.shuffleProfiles === undefined ? true : Boolean(input.shuffleProfiles);
    const threadCount = Math.max(1, Math.min(RPA_MAX_THREAD_COUNT, Math.round(input.threadCount ?? RPA_DEFAULT_THREAD_COUNT)));
    const startFromStepId = input.startFromStepId?.trim() || undefined;
    const now = new Date().toISOString();

    const orderedIds = shuffleProfiles ? shuffleItems(uniqueIds, this.random) : uniqueIds;
    const profileRuns: RpaProfileRun[] = [];
    const eligibleIds: string[] = [];
    const noProxyProfiles: Array<{ id: string; name: string }> = [];

    for (const id of orderedIds) {
      const profile = this.store.getProfile(id);
      if (!profile) {
        profileRuns.push({
          profileId: id,
          profileName: id,
          hasProxy: false,
          status: "skipped",
          totalSteps: executableSteps,
          completedSteps: 0,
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
          totalSteps: executableSteps,
          completedSteps: 0,
          reason: "Firefox profiles are not supported by RPA yet",
          finishedAt: now,
          logs: [],
        });
        continue;
      }
      if (this.activeLeases.has(profile.id) || this.store.getLaunch(profile.id)) {
        profileRuns.push({
          profileId: profile.id,
          profileName: profile.name || profile.id,
          hasProxy: !!profile.proxy,
          status: "skipped",
          totalSteps: executableSteps,
          completedSteps: 0,
          reason: "Profile is already open or leased; skipped",
          finishedAt: now,
          logs: [],
        });
        continue;
      }
      if (!profile.proxy) {
        noProxyProfiles.push({ id: profile.id, name: profile.name || profile.id });
      }
      eligibleIds.push(profile.id);
      profileRuns.push({
        profileId: profile.id,
        profileName: profile.name || profile.id,
        hasProxy: !!profile.proxy,
        status: "queued",
        totalSteps: executableSteps,
        completedSteps: 0,
        logs: [],
      });
    }

    if (eligibleIds.length > 0 && noProxyProfiles.length > 0 && !input.allowNoProxy) {
      throw new RpaError(
        400,
        "NO_PROXY_CONFIRM_REQUIRED",
        "Some selected profiles have no proxy configured.",
        { noProxyProfiles },
      );
    }

    const run: RpaRun = {
      id: randomUUID(),
      workflowId: workflow.id,
      workflowName: workflow.name,
      workflowVersion: workflow.version,
      status: eligibleIds.length === 0 ? "partial" : "running",
      threadCount,
      headless,
      autoClose,
      blockImages,
      blockVideo,
      shuffleProfiles,
      ...(startFromStepId ? { startFromStepId } : {}),
      startedAt: now,
      ...(eligibleIds.length === 0 ? { finishedAt: now } : {}),
      totalProfiles: profileRuns.length,
      completedProfiles: profileRuns.filter((p) => p.status !== "queued").length,
      succeededProfiles: 0,
      skippedProfiles: profileRuns.filter((p) => p.status === "skipped").length,
      failedProfiles: 0,
      profiles: profileRuns,
    };

    if (eligibleIds.length === 0) {
      this.pushHistory(run);
      return cloneRun(run);
    }

    const abort = new AbortController();
    this.activeRun = run;
    this.activeAbort = abort;
    this.activeLoopPromise = this.executeRun(run, workflow, eligibleIds, input.variablesOverride, abort);
    return cloneRun(run);
  }

  rerunFailed(runId: string, allowNoProxy = true): RpaRun {
    const prev = this.listHistory().find((r) => r.id === runId);
    if (!prev) throw new RpaError(404, "NOT_FOUND", "Run record not found.");
    const retryIds = prev.profiles
      .filter((p) => p.status === "failed" || p.status === "cancelled" || p.status === "partial")
      .map((p) => p.profileId);
    if (retryIds.length === 0) {
      throw new RpaError(400, "INVALID_INPUT", "No failed or cancelled profiles in this run.");
    }
    return this.startRun({
      workflowId: prev.workflowId,
      profileIds: retryIds,
      threadCount: prev.threadCount,
      headless: prev.headless,
      autoClose: prev.autoClose,
      blockImages: prev.blockImages,
      blockVideo: prev.blockVideo,
      shuffleProfiles: prev.shuffleProfiles,
      startFromStepId: prev.startFromStepId,
      allowNoProxy,
    });
  }

  stopRun(): RpaRun | null {
    if (!this.activeRun) return null;
    if (this.activeRun.status === "running") this.activeRun.status = "stopping";
    this.activeAbort?.abort();
    return cloneRun(this.activeRun);
  }

  private recomputeCounters(run: RpaRun): void {
    let completed = 0;
    let succeeded = 0;
    let skipped = 0;
    let failed = 0;
    for (const p of run.profiles) {
      if (p.status !== "queued" && p.status !== "running") completed++;
      if (p.status === "succeeded") succeeded++;
      else if (p.status === "skipped") skipped++;
      else if (p.status === "failed" || p.status === "partial") failed++;
    }
    run.completedProfiles = completed;
    run.succeededProfiles = succeeded;
    run.skippedProfiles = skipped;
    run.failedProfiles = failed;
  }

  private async executeRun(
    run: RpaRun,
    workflow: RpaWorkflow,
    queue: string[],
    variablesOverride: Record<string, string> | undefined,
    abort: AbortController,
  ): Promise<void> {
    let cursor = 0;
    const workerCount = Math.max(1, Math.min(run.threadCount, queue.length));
    const runArtifactDir = join(this.artifactRoot, run.id);

    const saveArtifact = (fileName: string, data: Uint8Array): string => {
      mkdirSync(runArtifactDir, { recursive: true });
      const clean = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      writeFileSync(join(runArtifactDir, clean), data);
      return clean;
    };

    const runOneProfile = async (profileId: string): Promise<void> => {
      const entry = run.profiles.find((p) => p.profileId === profileId)!;
      if (abort.signal.aborted) {
        entry.status = "cancelled";
        entry.reason = "Cancelled before start";
        entry.finishedAt = new Date().toISOString();
        this.recomputeCounters(run);
        return;
      }

      if (this.activeLeases.has(profileId)) {
        entry.status = "skipped";
        entry.reason = "Profile lease busy";
        entry.finishedAt = new Date().toISOString();
        this.recomputeCounters(run);
        return;
      }

      this.activeLeases.add(profileId);
      entry.status = "running";
      entry.startedAt = new Date().toISOString();
      let launchedFreshly = false;

      try {
        const launchRes = await this.launcher.start(profileId, [], {
          headless: run.headless,
          autoNavigate: false,
        });
        if (launchRes.reattached) {
          entry.status = "skipped";
          entry.reason = "Profile was already opened elsewhere; skipped";
          return;
        }
        launchedFreshly = true;

        if (abort.signal.aborted) {
          entry.status = "cancelled";
          entry.reason = "Cancelled before workflow start";
          return;
        }

        const res = await this.runWorkflowFn({
          runId: run.id,
          profileId,
          ws: launchRes.ws,
          workflow,
          steps: workflow.steps,
          startFromStepId: run.startFromStepId,
          headless: run.headless,
          blockImages: run.blockImages,
          blockVideo: run.blockVideo,
          variablesOverride,
          signal: abort.signal,
          random: this.random,
          stepDelayRangeMs: this.stepDelayRangeMs,
          saveArtifact,
          onStepStart: (step) => {
            entry.currentStepId = step.id;
            entry.currentStepLabel = step.label || step.type;
          },
          onStepDone: (log) => {
            entry.logs.push(log);
            entry.completedSteps = entry.logs.length;
          },
        });

        entry.currentStepId = undefined;
        entry.currentStepLabel = undefined;

        if (abort.signal.aborted) {
          entry.status = "cancelled";
          entry.reason = "Stopped by user";
        } else if (res.blocked) {
          entry.status = "failed";
          entry.reason = res.reason || "Blocked by HTTP 403 / CAPTCHA / allowlist";
        } else {
          const hadFailure = entry.logs.some((l) => l.status === "failed" || l.status === "blocked");
          entry.status = hadFailure ? "partial" : "succeeded";
          if (res.reason) entry.reason = res.reason;
        }
      } catch (err) {
        entry.currentStepId = undefined;
        entry.currentStepLabel = undefined;
        if (abort.signal.aborted) {
          entry.status = "cancelled";
          entry.reason = "Stopped by user";
        } else {
          entry.status = "failed";
          entry.reason = err instanceof Error ? err.message : String(err);
        }
      } finally {
        entry.currentStepId = undefined;
        entry.currentStepLabel = undefined;
        if (launchedFreshly && run.autoClose) {
          try {
            await this.launcher.stop(profileId);
          } catch (stopErr) {
            const msg = stopErr instanceof Error ? stopErr.message : String(stopErr);
            entry.reason = entry.reason ? `${entry.reason}; close failed: ${msg}` : `Close failed: ${msg}`;
          }
        }
        this.activeLeases.delete(profileId);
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
      if (abort.signal.aborted) {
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

      // Update workflow stats cleanly if workflow still exists.
      const workflows = this.listWorkflows();
      const wfIdx = workflows.findIndex((w) => w.id === run.workflowId);
      if (wfIdx >= 0) {
        const wf = workflows[wfIdx]!;
        workflows[wfIdx] = {
          ...wf,
          runCount: (wf.runCount ?? 0) + 1,
          lastRunAt: run.finishedAt,
          lastRunStatus: run.status,
        };
        this.saveWorkflows(workflows);
      }

      if (this.activeRun?.id === run.id) {
        this.activeRun = null;
        this.activeAbort = null;
        this.activeLoopPromise = null;
      }
    }
  }
}
