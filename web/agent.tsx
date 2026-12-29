import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useExitTransition } from "./use-exit-transition.ts";
import { useTranslation } from "./i18n.tsx";
import { Markdown } from "./markdown.tsx";
import { WalletPanel, formatUsd } from "./store.tsx";
import { ScheduledPlansPanel } from "./scheduled-plans-panel.tsx";
import { confirmDialog } from "./components/confirm-dialog.tsx";
import { LiveViewPanel } from "./components/live-view-panel.tsx";
import { AgentPersonaModal } from "./components/agent-persona-modal.tsx";
import { AgentBatchCard } from "./components/agent-batch-card.tsx";
import { parseRequestedConcurrencyFromPrompt } from "../agent-concurrency-parser.ts";
import { getHashParam, setHashParams } from "./hooks/use-hash-route.ts";
import "./dev-hub.css";
import {
  deleteAgentConversation,
  fetchAgent,
  fetchAgentConversation,
  fetchAgentUsage,
  attachAgentConversation,
  controlAgentBatch,
  renameAgentConversation,
  respondAgentToolApproval,
  resumeAgentConversation,
  saveAgentSettings,
  sendLiveViewAction,
  testAgentConnection,
  sendAgentMessage,
  startAgentConversation,
  stopAgentConversation,
  type AgentBatchRun,
  type AgentConversation,
  type AgentConversationSummary,
  type AgentMessage,
  type AgentReasoningEffort,
  type AgentReasoningFormat,
  type AgentSettingsView,
  type AgentToolApprovalDecision,
} from "./api.ts";
import type { AiUsageResponse, GetWalletResponse } from "../contracts/cloud-v1.ts";

const POLL_MS = 1500;
const STEP_TEXT_MAX = 2000;
const DAY_MS = 86_400_000;
const LAUNCHER_SIZE = 56;
const LAUNCHER_EDGE_X = 22;
const LAUNCHER_TOP_MIN = 16;
const LAUNCHER_BOTTOM_MIN = 22;
const LAUNCHER_DRAG_THRESHOLD = 5;
const LAUNCHER_POS_KEY = "mlionix.agent.launcher.pos";

interface LauncherSnapPos {
  side: "left" | "right";
  y: number;
}

function clampValue(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function clampLauncherY(y: number, viewportHeight: number): number {
  const maxY = Math.max(LAUNCHER_TOP_MIN, viewportHeight - LAUNCHER_SIZE - LAUNCHER_BOTTOM_MIN);
  return clampValue(y, LAUNCHER_TOP_MIN, maxY);
}

function readLauncherSnapPos(viewportHeight: number): LauncherSnapPos {
  const fallbackY = clampLauncherY(viewportHeight - LAUNCHER_SIZE - LAUNCHER_BOTTOM_MIN, viewportHeight);
  try {
    const raw = window.localStorage.getItem(LAUNCHER_POS_KEY);
    if (!raw) return { side: "right", y: fallbackY };
    const parsed = JSON.parse(raw) as Partial<LauncherSnapPos>;
    const side = parsed.side === "left" ? "left" : "right";
    const y = typeof parsed.y === "number" && Number.isFinite(parsed.y)
      ? clampLauncherY(parsed.y, viewportHeight)
      : fallbackY;
    return { side, y };
  } catch {
    return { side: "right", y: fallbackY };
  }
}

function saveLauncherSnapPos(pos: LauncherSnapPos): void {
  try {
    window.localStorage.setItem(LAUNCHER_POS_KEY, JSON.stringify(pos));
  } catch {}
}

let agentAudioCtx: AudioContext | null = null;
const PANEL_WIDTH_KEY = "mlionix.agentPanelWidth.v2";
const PANEL_WIDTH_DEFAULT = 540;
const PANEL_WIDTH_MIN = 440;
const PANEL_WIDTH_MAX_RATIO = 0.85;

function clampPanelWidth(w: number, viewportWidth: number): number {
  const maxW = Math.max(PANEL_WIDTH_MIN, Math.floor(viewportWidth * PANEL_WIDTH_MAX_RATIO));
  return Math.min(Math.round(clampValue(w, PANEL_WIDTH_MIN, maxW)), viewportWidth);
}

function readPanelWidth(): number {
  try {
    const raw = window.localStorage.getItem(PANEL_WIDTH_KEY);
    if (!raw) return PANEL_WIDTH_DEFAULT;
    const n = Number(raw);
    return Number.isFinite(n) && n >= PANEL_WIDTH_MIN ? n : PANEL_WIDTH_DEFAULT;
  } catch {
    return PANEL_WIDTH_DEFAULT;
  }
}

function savePanelWidth(w: number): void {
  try {
    window.localStorage.setItem(PANEL_WIDTH_KEY, String(Math.round(w)));
  } catch {}
}

function unlockAgentAudioContext(): AudioContext | null {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    if (!agentAudioCtx) agentAudioCtx = new Ctx();
    if (agentAudioCtx.state === "suspended") void agentAudioCtx.resume();
    return agentAudioCtx;
  } catch {
    return null;
  }
}

function playAgentReplyChime(): void {
  const ctx = unlockAgentAudioContext();
  if (!ctx) return;
  const trigger = () => {
    try {
      const t0 = ctx.currentTime + 0.01;
      const playTone = (freq: number, offset: number, duration: number, peak: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, t0 + offset);
        gain.gain.setValueAtTime(0.0001, t0 + offset);
        gain.gain.linearRampToValueAtTime(peak, t0 + offset + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0 + offset);
        osc.stop(t0 + offset + duration + 0.02);
      };
      playTone(1046.5, 0, 0.16, 0.12);
      playTone(1318.5, 0.11, 0.26, 0.14);
    } catch {}
  };
  if (ctx.state === "suspended") {
    ctx.resume().then(trigger).catch(() => {});
  } else {
    trigger();
  }
}

type Translate = (source: string, values?: Record<string, string | number>) => string;

const GLYPHS = {
  sparkle: <><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></>,
  image: <><rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m21 15-4.5-4.5a1.5 1.5 0 0 0-2.1 0L6 19" /></>,
  arrowUp: <path d="M12 19V5M5.5 11.5L12 5l6.5 6.5" />,
  arrowDown: <path d="M12 5v14M5.5 12.5L12 19l6.5-6.5" />,
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none" />,
  compose: <><path d="M11 4H6a2 2 0 00-2 2v12a2 2 0 002 2h12a2 2 0 002-2v-5" /><path d="M18.4 2.6a2 2 0 012.9 2.9L12 14.8l-4 1 1-4z" /></>,
  trash: <><path d="M4 7h16M10 7V5a1 1 0 011-1h2a1 1 0 011 1v2" /><path d="M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12" /></>,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  chevronRight: <path d="M9 6l6 6-6 6" />,
  expand: <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />,
  minimize: <path d="M5 12h14" />,
  close: <path d="M18 6L6 18M6 6l12 12" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18" /></>,
  user: <><circle cx="12" cy="8" r="3.6" /><path d="M5 20c.6-4 3-6 7-6s6.4 2 7 6" /></>,
  users: <><circle cx="9" cy="8" r="3.4" /><path d="M2.5 20c.5-3.6 2.9-5.6 6.5-5.6s6 2 6.5 5.6" /><path d="M16 4.8a3.4 3.4 0 010 6.4M18.5 14.6c1.7.8 2.7 2.6 3 5.4" /></>,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  pointer: <path d="M5 3l6.5 17 2.4-7.1L21 10.5z" />,
  keyboard: <><rect x="2" y="6" width="20" height="12" rx="2" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" /></>,
  camera: <><path d="M4 8a2 2 0 012-2h2l2-2h4l2 2h2a2 2 0 012 2v10a2 2 0 01-2 2H6a2 2 0 01-2-2z" /><circle cx="12" cy="13" r="3.5" /></>,
  list: <path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" />,
  window: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  tool: <path d="M14.7 6.3a4 4 0 00-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 005.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z" />,
  wallet: <><path d="M17 7V5a1 1 0 00-1-1H5a2 2 0 000 4h14a1 1 0 011 1v3" /><path d="M3 6v12a2 2 0 002 2h14a1 1 0 001-1v-3" /><path d="M21 12h-4a2 2 0 000 4h4z" /></>,
  alert: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5M12 16.2v.3" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>,
  shield: <><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="M9 12l2 2 4-4" /></>,
  trend: <><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></>,
  sidebar: <><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M9 4v16" /></>,
} as const;

type GlyphName = keyof typeof GLYPHS;


export function RobotAvatarSvg({ working = false, idleAnim = false }: { working?: boolean; idleAnim?: boolean }) {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      className={`agent-robot-avatar-svg${working ? " is-working" : ""}${idleAnim ? " is-idle-anim" : ""}`}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={`${uid}-shell`} cx="34%" cy="22%" r="76%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="56%" stopColor="#eef4ff" />
          <stop offset="86%" stopColor="#d4e2fc" />
          <stop offset="100%" stopColor="#b8cdf6" />
        </radialGradient>
        <linearGradient id={`${uid}-ear`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#7bb4ff" />
          <stop offset="52%" stopColor="#3568e8" />
          <stop offset="100%" stopColor="#1c3c9e" />
        </linearGradient>
        <linearGradient id={`${uid}-visor`} x1="15%" y1="0%" x2="85%" y2="100%">
          <stop offset="0%" stopColor="#1b3161" />
          <stop offset="48%" stopColor="#0d1a38" />
          <stop offset="100%" stopColor="#071024" />
        </linearGradient>
        <linearGradient id={`${uid}-eye`} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#b8fbff" />
          <stop offset="55%" stopColor="#5be7ff" />
          <stop offset="100%" stopColor="#38a6ff" />
        </linearGradient>
        <linearGradient id={`${uid}-gloss`} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.82" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g className="robot-avatar-head">
        <rect x="3.5" y="23" width="8.5" height="19" rx="4.25" fill={`url(#${uid}-ear)`} />
        <rect className="robot-avatar-ear-led" x="5.4" y="27.5" width="2.4" height="10" rx="1.2" fill="#7df4ff" />
        <rect x="52" y="23" width="8.5" height="19" rx="4.25" fill={`url(#${uid}-ear)`} />
        <rect className="robot-avatar-ear-led" x="56.2" y="27.5" width="2.4" height="10" rx="1.2" fill="#7df4ff" />
        <rect x="9.5" y="10.5" width="45" height="43" rx="20.5" fill={`url(#${uid}-shell)`} stroke="#ffffff" strokeOpacity="0.9" strokeWidth="1.2" />
        <ellipse cx="32" cy="15.2" rx="13.5" ry="3.2" fill={`url(#${uid}-gloss)`} />
        <rect x="14.5" y="19.5" width="35" height="24.5" rx="12" fill={`url(#${uid}-visor)`} stroke="#4c82f7" strokeOpacity="0.35" strokeWidth="1" />
        <path d="M21 22.2 C25.5 20.6, 33 20.6, 38.5 22" stroke="#9ec5ff" strokeOpacity="0.28" strokeWidth="1.6" strokeLinecap="round" />
        <g className="robot-avatar-cheeks">
          <ellipse cx="20.5" cy="36.2" rx="3.1" ry="1.8" fill="#ff85a8" fillOpacity="0.65" />
          <ellipse cx="43.5" cy="36.2" rx="3.1" ry="1.8" fill="#ff85a8" fillOpacity="0.65" />
        </g>
        {working ? (
          <g className="robot-avatar-eyes-work">
            <rect x="20.5" y="29" width="7.2" height="5" rx="2.5" fill={`url(#${uid}-eye)`} />
            <rect x="36.3" y="29" width="7.2" height="5" rx="2.5" fill={`url(#${uid}-eye)`} />
          </g>
        ) : (
          <>
            <g className="robot-avatar-eyes-idle">
              <rect x="21.5" y="26.5" width="6.2" height="9.2" rx="3.1" fill={`url(#${uid}-eye)`} />
              <circle cx="23.6" cy="29.1" r="1.15" fill="#ffffff" fillOpacity="0.92" />
              <rect x="36.3" y="26.5" width="6.2" height="9.2" rx="3.1" fill={`url(#${uid}-eye)`} />
              <circle cx="38.4" cy="29.1" r="1.15" fill="#ffffff" fillOpacity="0.92" />
              <path d="M29.4 38.2 Q32 40.1 34.6 38.2" stroke="#6ee7ff" strokeOpacity="0.65" strokeWidth="1.6" strokeLinecap="round" />
            </g>
            <g className="robot-avatar-eyes-happy">
              <path d="M20.6 32.8 Q24.6 26.8 28.6 32.8" stroke={`url(#${uid}-eye)`} strokeWidth="2.9" strokeLinecap="round" fill="none" />
              <path d="M35.4 32.8 Q39.4 26.8 43.4 32.8" stroke={`url(#${uid}-eye)`} strokeWidth="2.9" strokeLinecap="round" fill="none" />
              <path d="M28.5 37.6 Q32 40.8 35.5 37.6" stroke="#7df4ff" strokeWidth="1.8" strokeLinecap="round" fill="none" />
            </g>
          </>
        )}
      </g>
    </svg>
  );
}

function Glyph({ name, className }: { name: GlyphName; className?: string }) {
  return <svg className={className ? `icon ${className}` : "icon"} viewBox="0 0 24 24" aria-hidden="true">{GLYPHS[name]}</svg>;
}

const SUGGESTIONS: { icon: GlyphName; title: string; text: string }[] = [
  { icon: "users", title: "Create profiles", text: "Create 5 profiles that reuse the proxies of profiles A and B, open example.com in each and tell me what you see" },
  { icon: "trend", title: "Draft posts on X", text: "Open my X profile, find what is trending in my niche today and draft 3 posts" },
  { icon: "shield", title: "Check proxies", text: "Check which of my profiles have a failing proxy" },
  { icon: "mail", title: "Summarize Gmail", text: "Open profile A, go to the Gmail inbox and summarize the unread emails" },
];

/** Micro-USD (1,000,000 = $1) as dollars and cents; a tiny non-zero amount shows as "<$0.01". */
export function formatMicroUsd(micro: number, language = "en-US"): string {
  if (micro > 0 && micro < 5_000) return `<${formatUsd(1, language)}`;
  return formatUsd(Math.round(micro / 10_000), language);
}

/** "mlionix_profiles_list" → "Profiles list", "browser_navigate" → "Navigate". */
export function toolLabel(name: string): string {
  const words = name.replace(/^mlionix_/, "").replace(/^browser_/, "").split("_").filter(Boolean).join(" ");
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
}

export function clip(text: string, max = STEP_TEXT_MAX): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function prettyArgs(args: string): string {
  try { return JSON.stringify(JSON.parse(args), null, 2); } catch { return args; }
}

function hostOf(url: string): string {
  try { return new URL(url).host.replace(/^www\./, ""); } catch { return ""; }
}

/** A short past-tense line for one tool call, with an icon: "Opened example.com", "Read the page". */
export function describeStep(step: { name: string; args: string }, t: Translate): { label: string; icon: GlyphName } {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(step.args || "{}");
    if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
  } catch { /* plain or partial arguments */ }
  const text = (key: string) => typeof args[key] === "string" ? clip((args[key] as string).trim(), 48) : "";
  const element = text("element");
  switch (step.name) {
    case "mlionix_profiles_list": return { label: t("Listed profiles"), icon: "list" };
    case "mlionix_profile_create": {
      const name = text("name");
      return { label: name ? t("Created profile {name}", { name }) : t("Created a profile"), icon: "user" };
    }
    case "mlionix_profile_update": return { label: t("Updated a profile"), icon: "user" };
    case "mlionix_profile_delete": return { label: t("Moved a profile to Trash"), icon: "trash" };
    case "mlionix_profiles_replace_proxies": return { label: t("Changed proxies"), icon: "shield" };
    case "mlionix_trash_list": return { label: t("Checked Trash"), icon: "trash" };
    case "mlionix_trash_restore": return { label: t("Restored from Trash"), icon: "trash" };
    case "mlionix_browser_open": return { label: t("Opened profile"), icon: "window" };
    case "mlionix_browser_select": return { label: t("Switched browser"), icon: "window" };
    case "mlionix_browser_status": return { label: t("Checked browser"), icon: "window" };
    case "mlionix_browser_close":
    case "browser_close": return { label: t("Closed browser"), icon: "window" };
    case "browser_navigate": {
      const host = hostOf(typeof args.url === "string" ? args.url : "");
      return { label: host ? t("Opened {host}", { host }) : t("Opened a page"), icon: "globe" };
    }
    case "browser_navigate_back": return { label: t("Went back"), icon: "globe" };
    case "browser_snapshot": return { label: t("Read the page"), icon: "eye" };
    case "browser_take_screenshot": return { label: t("Took a screenshot"), icon: "camera" };
    case "browser_click": return { label: element ? t("Clicked {element}", { element }) : t("Clicked"), icon: "pointer" };
    case "browser_hover": return { label: t("Hovered"), icon: "pointer" };
    case "browser_select_option": return { label: t("Selected an option"), icon: "pointer" };
    case "browser_type": return { label: element ? t("Typed into {element}", { element }) : t("Typed"), icon: "keyboard" };
    case "browser_fill_form": return { label: t("Filled in a form"), icon: "keyboard" };
    case "browser_press_key": {
      const key = text("key");
      return { label: key ? t("Pressed {key}", { key }) : t("Pressed a key"), icon: "keyboard" };
    }
    case "browser_wait_for": return { label: t("Waited"), icon: "clock" };
    case "browser_tabs": return { label: t("Switched tabs"), icon: "window" };
    default: return { label: toolLabel(step.name), icon: "tool" };
  }
}

export interface AgentStep { id: string; name: string; args: string; result?: string; durationMs?: number }
export type AgentTurn = { role: "user"; text: string; images?: string[] } | { role: "agent"; steps: AgentStep[]; texts: string[] };

/** Groups the transcript: each user message, then one agent turn with its tool steps and its text. */
export function agentTurns(messages: AgentMessage[], toolDurations?: Record<string, number>): AgentTurn[] {
  const turns: AgentTurn[] = [];
  const steps = new Map<string, AgentStep>();
  for (const message of messages) {
    if (message.role === "user") { turns.push({ role: "user", text: message.content ?? "", ...(message.images?.length ? { images: message.images } : {}) }); continue; }
    if (message.role === "tool") {
      const step = steps.get(message.tool_call_id ?? "");
      if (step) { step.result = message.content ?? ""; const dur = message.tool_call_id ? toolDurations?.[message.tool_call_id] : undefined; if (typeof dur === "number") step.durationMs = dur; }
      continue;
    }
    let turn = turns.at(-1);
    if (turn?.role !== "agent") { turn = { role: "agent", steps: [], texts: [] }; turns.push(turn); }
    if (message.content?.trim()) turn.texts.push(message.content.trim());
    for (const call of message.tool_calls ?? []) {
      const step: AgentStep = { id: call.id, name: call.function.name, args: call.function.arguments };
      steps.set(call.id, step);
      turn.steps.push(step);
    }
  }
  return turns;
}

/** Chat history buckets, newest first, like ChatGPT's sidebar. */
export function groupConversations<T extends { updatedAt: string }>(items: T[], now = new Date()): { label: "Today" | "Previous 7 days" | "Older"; items: T[] }[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const groups: { label: "Today" | "Previous 7 days" | "Older"; items: T[] }[] = [
    { label: "Today", items: [] }, { label: "Previous 7 days", items: [] }, { label: "Older", items: [] },
  ];
  for (const item of items) {
    const time = Date.parse(item.updatedAt);
    groups[time >= today ? 0 : time >= today - 7 * DAY_MS ? 1 : 2]!.items.push(item);
  }
  return groups.filter((group) => group.items.length > 0);
}

/** Close a popover on an outside click or Escape. */
function useDismiss<T extends HTMLElement>(open: boolean, close: () => void) {
  const ref = useRef<T>(null);
  const onClose = useRef(close);
  onClose.current = close;
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) onClose.current(); };
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") onClose.current(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return ref;
}

/** Agent state shared by the full page and the side panel, so both show the same chat and draft. */
function useAgentController(visible: boolean) {
  const [settings, setSettings] = useState<AgentSettingsView | null>(null);
  const [conversations, setConversations] = useState<AgentConversationSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [conversation, setConversation] = useState<AgentConversation | null>(null);
  const [usage, setUsage] = useState<AiUsageResponse | null>(null);
  const [composer, setComposer] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState(0);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;

  const fail = (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure));
  const loadUsage = useCallback(() => fetchAgentUsage().then(setUsage, () => setUsage(null)), []);
  const loadList = useCallback(() => fetchAgent().then((result) => {
    setSettings(result.settings);
    setConversations(result.conversations);
  }), []);
  const refresh = useCallback(() => {
    const id = selectedRef.current;
    if (id) void fetchAgentConversation(id).then((next) => { if (selectedRef.current === id) setConversation(next); }, () => {});
  }, []);
  const show = (next: AgentConversation) => {
    if (selectedRef.current !== null && selectedRef.current !== next.id) return;
    selectedRef.current = next.id;
    setSelectedId(next.id);
    setConversation(next);
    setConversations((list) => [next, ...list.filter((item) => item.id !== next.id)]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  };
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await work(); } catch (failure) { fail(failure); } finally { setBusy(false); }
  };

  // The launcher shows a running chat before the agent is opened; errors show once it is.
  useEffect(() => {
    void loadList().catch((failure) => { if (visible) fail(failure); });
    if (!visible) return;
    void loadUsage();
    refresh();
  }, [visible, loadList, loadUsage, refresh]);

  // Runs continue in the background; poll while one is running.
  const anyRunning = conversation?.status === "running" || conversations.some((item) => item.status === "running");
  useEffect(() => {
    if (!anyRunning) return;
    const timer = window.setInterval(() => { void loadList().catch(() => {}); refresh(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [anyRunning, loadList, refresh]);

  // A finished run changed the balance and the free allowance.
  const lastStatus = useRef(conversation?.status);
  useEffect(() => {
    if (lastStatus.current === "running" && conversation?.status !== "running") void loadUsage();
    lastStatus.current = conversation?.status;
  }, [conversation?.status, loadUsage]);

  const focus = () => setFocusKey((key) => key + 1);
  const LAST_CONV_KEY = "mlionix.agent.lastConvId";
  const open = useCallback((id: string) => {
    selectedRef.current = id;
    setSelectedId(id); setConversation(null); setError(null);
    try { window.localStorage.setItem(LAST_CONV_KEY, id); } catch {}
    void attachAgentConversation(id).then((next) => { if (selectedRef.current === id) setConversation(next); }, () => {
      void fetchAgentConversation(id).then((next) => { if (selectedRef.current === id) setConversation(next); }, fail);
    });
  }, []);
  const newChat = (text = "") => {
    selectedRef.current = null;
    setSelectedId(null); setConversation(null); setError(null); setComposer(text);
    try { window.localStorage.removeItem(LAST_CONV_KEY); } catch {}
    focus();
  };
  const autoAttachedRef = useRef(false);
  useEffect(() => {
    if (!visible || autoAttachedRef.current || selectedRef.current !== null || conversations.length === 0) return;
    autoAttachedRef.current = true;
    let savedId = "";
    try { savedId = window.localStorage.getItem(LAST_CONV_KEY) ?? ""; } catch {}
    const runningItem = conversations.find((c) => c.status === "running");
    const targetId = runningItem?.id || (savedId && conversations.some((c) => c.id === savedId) ? savedId : "");
    if (targetId) open(targetId);
  }, [visible, conversations, open]);
  const running = conversation?.status === "running";
  return {
    settings, setSettings, conversations, selectedId, conversation, setConversation, usage, loadUsage, composer, setComposer, images, setImages, busy, error, setError,
    focusKey, focus, running, anyRunning, open, newChat,
    remove: async (id: string, question: string) => {
      if (!(await confirmDialog(question))) return;
      void act(async () => {
        await deleteAgentConversation(id);
        setConversations((list) => list.filter((item) => item.id !== id));
        if (selectedRef.current === id) newChat();
      });
    },
    send: () => {
      const prompt = composer.trim();
      if ((!prompt && images.length === 0) || busy || running) return;
      const requestedConc = parseRequestedConcurrencyFromPrompt(prompt);
      if (requestedConc !== null) {
        setSettings((prev) => (prev ? { ...prev, maxConcurrency: requestedConc } : prev));
      }
      const attached = images.length > 0 ? [...images] : undefined;
      void act(async () => {
        show(conversation ? await sendAgentMessage(conversation.id, prompt, attached) : await startAgentConversation(prompt, attached));
        setComposer("");
        setImages([]);
      });
    },
    resume: () => conversation && void act(async () => show(await resumeAgentConversation(conversation.id))),
    stop: () => conversation && void act(async () => setConversation(await stopAgentConversation(conversation.id))),
    rename: (id: string, title: string) => {
      const clean = title.trim();
      if (!clean) return;
      void act(async () => {
        const updated = await renameAgentConversation(id, clean);
        setConversations((list) => list.map((item) => (item.id === id ? { ...item, title: updated.title, updatedAt: updated.updatedAt } : item)));
        if (selectedRef.current === id) setConversation(updated);
      });
    },
    respondApproval: (approvalId: string, decision: AgentToolApprovalDecision) => {
      if (!conversation) return;
      void act(async () => {
        await respondAgentToolApproval(conversation.id, approvalId, decision);
        refresh();
      });
    },
  };
}

type Agent = ReturnType<typeof useAgentController>;

/**
 * The in-app agent: the full Agent page, plus a floating launcher and a side
 * panel on every other page. Both views share one controller.
 */
export function AgentHost({ active, cloudMode, owner, wallet, draft, onReloadWallet, onUseCloud, onOpenPage }: {
  /** The full Agent page is the current view. */
  active: boolean;
  cloudMode: boolean;
  /** Only the workspace owner can add funds. */
  owner: boolean;
  /** The workspace wallet when this Cloud has the in-app store; null otherwise. */
  wallet: GetWalletResponse | null;
  /** Text for the composer from "Ask agent" on the profile list; a new key starts a new chat with it. */
  draft: { text: string; key: number };
  onReloadWallet: () => Promise<void>;
  onUseCloud: () => void;
  onOpenPage: () => void;
}) {
  const { t, language } = useTranslation();
  const [hasOpenedPanel, setHasOpenedPanel] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [historyCollapsed, setHistoryCollapsed] = useState<boolean>(() => {
    try { return window.localStorage.getItem("mlionix.agent.historyCollapsed") === "1"; } catch { return false; }
  });
  const historyBeforeLiveRef = useRef<boolean | null>(null);
  const [liveViewOpen, setLiveViewOpen] = useState(false);
  const [liveRunningCount, setLiveRunningCount] = useState(0);
  const [bgSaving, setBgSaving] = useState(false);
  const toggleHistoryCollapsed = () => {
    historyBeforeLiveRef.current = null;
    setHistoryCollapsed((prev) => {
      const next = !prev;
      try { window.localStorage.setItem("mlionix.agent.historyCollapsed", next ? "1" : "0"); } catch {}
      return next;
    });
  };
  const setLiveView = (nextOrUpdater: boolean | ((prev: boolean) => boolean)) => {
    setLiveViewOpen((prev) => {
      const next = typeof nextOrUpdater === "function" ? nextOrUpdater(prev) : nextOrUpdater;
      if (active) {
        if (next && !prev) {
          historyBeforeLiveRef.current = historyCollapsed;
          if (!historyCollapsed) setHistoryCollapsed(true);
        } else if (!next && prev && historyBeforeLiveRef.current !== null) {
          setHistoryCollapsed(historyBeforeLiveRef.current);
          historyBeforeLiveRef.current = null;
        }
      }
      return next;
    });
  };
  const [chatSubView, setChatSubView] = useState<"chat" | "plans">(() =>
    getHashParam("tab") === "plans" ? "plans" : "chat",
  );
  useEffect(() => {
    if (!active) return;
    setHashParams("agent", chatSubView === "plans" ? { tab: "plans" } : {}, true);
  }, [active, chatSubView]);
  const walletExit = useExitTransition(walletOpen ? true : null);
  const agent = useAgentController(active || panelOpen);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const openRafRef = useRef<number | null>(null);
  const [viewport, setViewport] = useState<{ w: number; h: number }>(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 1280,
    h: typeof window !== "undefined" ? window.innerHeight : 800,
  }));
  const [snapPos, setSnapPos] = useState<LauncherSnapPos>(() =>
    readLauncherSnapPos(typeof window !== "undefined" ? window.innerHeight : 800),
  );
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    dragged: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const [hasUnreadReply, setHasUnreadReply] = useState(false);
  const [replyPulse, setReplyPulse] = useState(false);
  const replyPulseTimerRef = useRef<number | null>(null);
  const replyPulseRafRef = useRef<number | null>(null);
  const replyTrackerRef = useRef<{
    initialized: boolean;
    anyRunning: boolean;
    convId: string | null;
    assistantSig: string;
  }>({ initialized: false, anyRunning: false, convId: null, assistantSig: "" });

  const cancelOpenRaf = () => {
    if (openRafRef.current !== null) {
      cancelAnimationFrame(openRafRef.current);
      openRafRef.current = null;
    }
  };
  useEffect(() => () => {
    cancelOpenRaf();
    if (replyPulseTimerRef.current !== null) window.clearTimeout(replyPulseTimerRef.current);
    if (replyPulseRafRef.current !== null) cancelAnimationFrame(replyPulseRafRef.current);
  }, []);

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      setViewport({ w, h });
      setSnapPos((prev) => ({ side: prev.side, y: clampLauncherY(prev.y, h) }));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const launcherX = dragPos
    ? dragPos.x
    : snapPos.side === "left"
      ? LAUNCHER_EDGE_X
      : Math.max(LAUNCHER_EDGE_X, viewport.w - LAUNCHER_SIZE - LAUNCHER_EDGE_X);
  const launcherY = dragPos ? dragPos.y : clampLauncherY(snapPos.y, viewport.h);

  const [storedPanelWidth, setStoredPanelWidth] = useState<number>(() => readPanelWidth());
  const [resizingPanel, setResizingPanel] = useState(false);
  const resizeRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    if (!resizingPanel) return;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "ew-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
  }, [resizingPanel]);

  const panelWidth = clampPanelWidth(storedPanelWidth, viewport.w);
  const drawerLiveSplit = !active && liveViewOpen && viewport.w >= 760;
  const effectivePanelWidth = drawerLiveSplit
    ? Math.min(Math.max(740, viewport.w - 32), Math.max(panelWidth + 560, 980))
    : panelWidth;

  const onPanelResizeDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
    resizeRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: panelWidth };
    setResizingPanel(true);
  };

  const onPanelResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const st = resizeRef.current;
    if (!st || st.pointerId !== event.pointerId) return;
    const next = clampPanelWidth(st.startWidth + (st.startX - event.clientX), viewport.w);
    setStoredPanelWidth(next);
  };

  const finishPanelResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const st = resizeRef.current;
    if (!st || st.pointerId !== event.pointerId) return;
    const next = clampPanelWidth(st.startWidth + (st.startX - event.clientX), viewport.w);
    resizeRef.current = null;
    setStoredPanelWidth(next);
    savePanelWidth(next);
    setResizingPanel(false);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {}
  };

  const onPanelResizeDoubleClick = () => {
    const reset = clampPanelWidth(PANEL_WIDTH_DEFAULT, viewport.w);
    setStoredPanelWidth(reset);
    savePanelWidth(reset);
  };
  const panelLeft = viewport.w - effectivePanelWidth;
  const originX = Math.round(launcherX + LAUNCHER_SIZE / 2 - panelLeft);
  const originY = Math.round(launcherY + LAUNCHER_SIZE / 2);

  const openPanel = () => {
    unlockAgentAudioContext();
    setHasUnreadReply(false);
    setReplyPulse(false);
    cancelOpenRaf();
    if (!hasOpenedPanel) {
      setHasOpenedPanel(true);
      openRafRef.current = requestAnimationFrame(() => {
        openRafRef.current = requestAnimationFrame(() => {
          openRafRef.current = null;
          setPanelOpen(true);
        });
      });
      return;
    }
    setPanelOpen(true);
  };
  const minimizePanel = () => {
    cancelOpenRaf();
    setPanelOpen(false);
    requestAnimationFrame(() => launcherRef.current?.focus());
  };

  useEffect(() => {
    if (!draft.key) return;
    agent.newChat(draft.text);
    if (!active) openPanel();
  }, [draft.key]);
  useEffect(() => {
    if (active) {
      cancelOpenRaf();
      setPanelOpen(false);
    }
    if (active || panelOpen) {
      setHasUnreadReply(false);
      setReplyPulse(false);
    }
  }, [active, panelOpen]);

  useEffect(() => {
    const conv = agent.conversation;
    const convId = conv?.id ?? agent.selectedId;
    const assistantMessages = (conv?.messages ?? []).filter((m) => m.role === "assistant" && (m.content ?? "").trim().length > 0);
    const lastAssistant = assistantMessages.at(-1);
    const assistantSig = lastAssistant
      ? `${assistantMessages.length}:${(lastAssistant.content ?? "").length}`
      : "0:0";
    const hasAssistantContent = assistantMessages.length > 0;
    const prev = replyTrackerRef.current;

    if (!prev.initialized) {
      replyTrackerRef.current = { initialized: true, anyRunning: agent.anyRunning, convId, assistantSig };
      return;
    }

    const finishedRun = prev.anyRunning && !agent.anyRunning;
    const newReplyInConv = !!conv && conv.id === prev.convId && assistantSig !== prev.assistantSig && hasAssistantContent;
    replyTrackerRef.current = { initialized: true, anyRunning: agent.anyRunning, convId, assistantSig };

    if (!active && !panelOpen && (finishedRun || newReplyInConv)) {
      setHasUnreadReply(true);
      if (replyPulseTimerRef.current !== null) window.clearTimeout(replyPulseTimerRef.current);
      if (replyPulseRafRef.current !== null) cancelAnimationFrame(replyPulseRafRef.current);
      setReplyPulse(false);
      replyPulseRafRef.current = requestAnimationFrame(() => {
        replyPulseRafRef.current = null;
        setReplyPulse(true);
        replyPulseTimerRef.current = window.setTimeout(() => {
          replyPulseTimerRef.current = null;
          setReplyPulse(false);
        }, 1150);
      });
      playAgentReplyChime();
    }
  }, [active, panelOpen, agent.anyRunning, agent.selectedId, agent.conversation]);

  const onLauncherPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    unlockAgentAudioContext();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: launcherX,
      originY: launcherY,
      dragged: false,
    };
  };

  const onLauncherPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const state = dragRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!state.dragged && Math.hypot(dx, dy) < LAUNCHER_DRAG_THRESHOLD) return;
    state.dragged = true;
    const maxX = Math.max(8, viewport.w - LAUNCHER_SIZE - 8);
    const maxY = Math.max(LAUNCHER_TOP_MIN, viewport.h - LAUNCHER_SIZE - LAUNCHER_BOTTOM_MIN);
    setDragPos({
      x: clampValue(state.originX + dx, 8, maxX),
      y: clampValue(state.originY + dy, LAUNCHER_TOP_MIN, maxY),
    });
  };

  const finishLauncherDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const state = dragRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {}
    dragRef.current = null;
    if (state.dragged) {
      const dx = event.clientX - state.startX;
      const dy = event.clientY - state.startY;
      const maxX = Math.max(8, viewport.w - LAUNCHER_SIZE - 8);
      const finalX = clampValue(state.originX + dx, 8, maxX);
      const finalY = clampLauncherY(state.originY + dy, viewport.h);
      const side: "left" | "right" = finalX + LAUNCHER_SIZE / 2 < viewport.w / 2 ? "left" : "right";
      const nextPos: LauncherSnapPos = { side, y: finalY };
      setSnapPos(nextPos);
      saveLauncherSnapPos(nextPos);
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 80);
    }
    setDragPos(null);
  };

  const backgroundSession = agent.settings?.backgroundSession ?? true;
  const toggleBackgroundSession = async () => {
    if (bgSaving) return;
    const next = !backgroundSession;
    const prevSettings = agent.settings;
    if (prevSettings) {
      agent.setSettings({ ...prevSettings, backgroundSession: next });
    }
    setBgSaving(true);
    try {
      const saved = await saveAgentSettings({
        source: prevSettings?.source ?? "mlionix",
        backgroundSession: next,
      });
      agent.setSettings(saved);
    } catch {
      if (prevSettings) agent.setSettings(prevSettings);
    } finally {
      setBgSaving(false);
    }
  };

  const renderBgSwitch = (short = false) => (
    <button
      type="button"
      role="switch"
      aria-checked={backgroundSession}
      className={`agent-bg-switch${short ? " is-compact" : ""}${backgroundSession ? " is-on" : ""}${bgSaving ? " is-busy" : ""}`}
      title={backgroundSession
        ? "AI后台会话已开启：AI 打开的环境窗口将在后台静默运行，不抢占桌面焦点"
        : "AI后台会话已关闭：AI 打开的环境窗口将在桌面正常前台显示"}
      onClick={() => void toggleBackgroundSession()}
    >
      <span className="agent-bg-switch-label">{short ? "后台" : "AI后台会话"}</span>
      <span className="agent-bg-track" aria-hidden="true">
        <span className="agent-bg-thumb" />
      </span>
    </button>
  );

  const renderLiveBtn = (short = false) => (
    <button
      type="button"
      className={`agent-lv-btn${short ? " is-compact" : ""}${liveViewOpen ? " is-active" : ""}${liveRunningCount > 0 ? " has-live" : ""}`}
      title={liveViewOpen ? "收起实时画面" : "展开实时画面（Live View）"}
      onClick={() => setLiveView((v) => !v)}
    >
      {liveRunningCount > 0 ? (
        <span className="agent-lv-dot" aria-hidden="true" />
      ) : (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2" y="3" width="12" height="8.5" rx="1.6" />
          <path d="M5.5 13.5h5M8 11.5v2" />
        </svg>
      )}
      <span>{short ? "画面" : "实时画面"}</span>
      {liveRunningCount > 0 && <span className="agent-lv-count">{liveRunningCount}</span>}
    </button>
  );

  const openWallet = () => { setWalletOpen(true); void onReloadWallet(); };
  const chat = (compact: boolean) => <AgentChat
    agent={agent}
    compact={compact}
    cloudMode={cloudMode}
    canTopUp={owner && !!wallet}
    liveViewOpen={liveViewOpen}
    onSetLiveViewOpen={setLiveView}
    liveRunningCount={liveRunningCount}
    onRunningCountChange={setLiveRunningCount}
    backgroundSession={backgroundSession}
    onAddFunds={openWallet}
    onUseCloud={onUseCloud}
  />;

  const activeTitle = chatSubView === "plans"
    ? t("Scheduled plans")
    : (agent.conversation?.title?.trim() || agent.conversations.find((c) => c.id === agent.selectedId)?.title?.trim() || t("New chat"));
  const activeCost = chatSubView === "chat" && !!agent.conversation?.billedMicro
    ? <span className="agent-cost">{t("This chat: {amount}", { amount: formatMicroUsd(agent.conversation.billedMicro, language) })}</span>
    : null;

  return <>
    {active && <div className="workspace agent-page agent-fullscreen view-in">
      <aside className={`agent-history${historyCollapsed ? " is-collapsed" : ""}`} aria-label={t("Chats")}>
        <div className="agent-history-inner">
          <div className="agent-history-head">
            <span className="agent-history-title">{t("AI Assistant")}</span>
            <button
              type="button"
              className="agent-icon-btn"
              title="收起侧边栏"
              aria-label="收起侧边栏"
              onClick={toggleHistoryCollapsed}
            >
              <Glyph name="sidebar" />
            </button>
          </div>
          <div className="agent-history-body">
            <button type="button" className="agent-newchat" onClick={() => { setChatSubView("chat"); agent.newChat(); }}>
              <Glyph name="compose" />{t("New chat")}
            </button>
            <button
              type="button"
              className={`agent-plans-nav${chatSubView === "plans" ? " active" : ""}`}
              onClick={() => setChatSubView("plans")}
            >
              <Glyph name="clock" />
              {t("Scheduled plans")}
            </button>
            <ChatList agent={agent} onPicked={() => setChatSubView("chat")} />
          </div>
        </div>
      </aside>
      <section className="agent-main">
        <header className="agent-main-bar">
          <div className="agent-main-bar-left">
            {historyCollapsed && (
              <>
                <button
                  type="button"
                  className="agent-icon-btn"
                  title="展开侧边栏"
                  aria-label="展开侧边栏"
                  onClick={toggleHistoryCollapsed}
                >
                  <Glyph name="sidebar" />
                </button>
                <button
                  type="button"
                  className="agent-icon-btn"
                  title={t("New chat")}
                  aria-label={t("New chat")}
                  onClick={() => { setChatSubView("chat"); agent.newChat(); }}
                >
                  <Glyph name="compose" />
                </button>
                <span className="agent-main-brand">{t("AI Assistant")}</span>
                <span className="agent-main-sep" aria-hidden="true">/</span>
              </>
            )}
            <span className="agent-main-title">{activeTitle}</span>
          </div>
          <div className="agent-main-bar-right">
            {activeCost}
            {chatSubView === "chat" && (
              <div className="agent-bar-controls">
                {renderBgSwitch(false)}
                {renderLiveBtn(false)}
              </div>
            )}
          </div>
        </header>
        <div className="agent-main-body">
          {chatSubView === "plans"
            ? <ScheduledPlansPanel onOpenConversation={(convId) => { setChatSubView("chat"); agent.open(convId); }} />
            : chat(false)}
        </div>
      </section>
    </div>}

    {!active && <button ref={launcherRef} type="button"
      className={`agent-launcher${panelOpen ? " is-hidden" : ""}${dragPos ? " is-dragging" : ""}${agent.anyRunning ? " is-working" : ""}${snapPos.side === "right" ? " is-right" : " is-left"}${replyPulse ? " is-replying" : ""}`}
      style={{ left: `${launcherX}px`, top: `${launcherY}px` }}
      aria-hidden={panelOpen} tabIndex={panelOpen ? -1 : 0}
      aria-label={agent.anyRunning ? t("Open the agent (working)") : t("Open the agent")}
      onPointerDown={onLauncherPointerDown}
      onPointerMove={onLauncherPointerMove}
      onPointerUp={finishLauncherDrag}
      onPointerCancel={finishLauncherDrag}
      onClick={() => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        openPanel();
      }}>
      <span className="robot-bubble" aria-hidden="true">{agent.anyRunning ? t("Working on it...") : hasUnreadReply ? t("New reply!") : t("Need a hand?")}</span>
      <span className="robot-shadow" aria-hidden="true" />
      <svg className="agent-robot-svg" viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <defs>
          <radialGradient id="mnxRobotShell" cx="34%" cy="22%" r="76%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="56%" stopColor="#eef4ff" />
            <stop offset="86%" stopColor="#d4e2fc" />
            <stop offset="100%" stopColor="#b8cdf6" />
          </radialGradient>
          <linearGradient id="mnxRobotEar" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#7bb4ff" />
            <stop offset="52%" stopColor="#3568e8" />
            <stop offset="100%" stopColor="#1c3c9e" />
          </linearGradient>
          <linearGradient id="mnxRobotVisor" x1="15%" y1="0%" x2="85%" y2="100%">
            <stop offset="0%" stopColor="#1b3161" />
            <stop offset="48%" stopColor="#0d1a38" />
            <stop offset="100%" stopColor="#071024" />
          </linearGradient>
          <linearGradient id="mnxRobotEye" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#b8fbff" />
            <stop offset="55%" stopColor="#5be7ff" />
            <stop offset="100%" stopColor="#38a6ff" />
          </linearGradient>
          <linearGradient id="mnxRobotGloss" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.82" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
        </defs>

        <g className="robot-head">
          {/* Left & right rounded headphone earcups */}
          <rect className="robot-ear-shell" x="3.5" y="23" width="8.5" height="19" rx="4.25" fill="url(#mnxRobotEar)" />
          <rect className="robot-ear-led" x="5.4" y="27.5" width="2.4" height="10" rx="1.2" fill="#7df4ff" />
          <rect className="robot-ear-shell" x="52" y="23" width="8.5" height="19" rx="4.25" fill="url(#mnxRobotEar)" />
          <rect className="robot-ear-led" x="56.2" y="27.5" width="2.4" height="10" rx="1.2" fill="#7df4ff" />

          {/* Main sleek liquid white 3D head shell */}
          <rect x="9.5" y="10.5" width="45" height="43" rx="20.5" fill="url(#mnxRobotShell)" stroke="#ffffff" strokeOpacity="0.85" strokeWidth="1.2" />
          {/* Top forehead specular gloss */}
          <ellipse cx="32" cy="15.2" rx="13.5" ry="3.2" fill="url(#mnxRobotGloss)" />

          {/* Recessed deep navy-blue glass visor */}
          <rect x="14.5" y="19.5" width="35" height="24.5" rx="12" fill="url(#mnxRobotVisor)" stroke="#4c82f7" strokeOpacity="0.32" strokeWidth="1" />
          {/* Visor subtle top-left glass reflection */}
          <path d="M21 22.2 C25.5 20.6, 33 20.6, 38.5 22" stroke="#9ec5ff" strokeOpacity="0.28" strokeWidth="1.6" strokeLinecap="round" />

          {/* Soft rosy cheeks (shown on hover / happy reply) */}
          <g className="robot-cheeks">
            <ellipse cx="20.5" cy="36.2" rx="3.1" ry="1.8" fill="#ff85a8" fillOpacity="0.65" />
            <ellipse cx="43.5" cy="36.2" rx="3.1" ry="1.8" fill="#ff85a8" fillOpacity="0.65" />
          </g>

          {/* State 1: Idle blinking glowing digital eyes */}
          <g className="robot-eyes robot-eyes-idle">
            <g className="robot-eye-blink">
              <rect x="21.5" y="26.5" width="6.2" height="9.2" rx="3.1" fill="url(#mnxRobotEye)" />
              <circle cx="23.6" cy="29.1" r="1.15" fill="#ffffff" fillOpacity="0.92" />
              <rect x="36.3" y="26.5" width="6.2" height="9.2" rx="3.1" fill="url(#mnxRobotEye)" />
              <circle cx="38.4" cy="29.1" r="1.15" fill="#ffffff" fillOpacity="0.92" />
            </g>
            {/* Subtle cute smile dot/curve */}
            <path d="M29.4 38.2 Q32 40.1 34.6 38.2" stroke="#6ee7ff" strokeOpacity="0.65" strokeWidth="1.6" strokeLinecap="round" />
          </g>

          {/* State 2: Hover / Reply happy smiling crescent eyes */}
          <g className="robot-eyes robot-eyes-happy">
            <path d="M20.6 32.8 Q24.6 26.8 28.6 32.8" stroke="url(#mnxRobotEye)" strokeWidth="2.9" strokeLinecap="round" />
            <path d="M35.4 32.8 Q39.4 26.8 43.4 32.8" stroke="url(#mnxRobotEye)" strokeWidth="2.9" strokeLinecap="round" />
            <path d="M28.5 37.6 Q32 40.8 35.5 37.6" stroke="#7df4ff" strokeWidth="1.8" strokeLinecap="round" />
          </g>

          {/* State 3: Dragging surprised wide-open eyes */}
          <g className="robot-eyes robot-eyes-drag">
            <circle cx="24.6" cy="31" r="4.1" stroke="url(#mnxRobotEye)" strokeWidth="2.4" fill="#0d234d" />
            <circle cx="23.5" cy="29.6" r="1.15" fill="#ffffff" />
            <circle cx="39.4" cy="31" r="4.1" stroke="url(#mnxRobotEye)" strokeWidth="2.4" fill="#0d234d" />
            <circle cx="38.3" cy="29.6" r="1.15" fill="#ffffff" />
            <circle cx="32" cy="38.3" r="1.5" fill="#7df4ff" />
          </g>

          {/* State 4: Working focused scanning eyes */}
          <g className="robot-eyes robot-eyes-work">
            <g className="robot-eye-scan">
              <rect x="21.4" y="28.3" width="6.6" height="5.4" rx="2.7" fill="url(#mnxRobotEye)" />
              <rect x="36.0" y="28.3" width="6.6" height="5.4" rx="2.7" fill="url(#mnxRobotEye)" />
            </g>
            <line x1="28.5" y1="38.4" x2="35.5" y2="38.4" stroke="#60d5ff" strokeOpacity="0.8" strokeWidth="1.7" strokeLinecap="round" />
          </g>
        </g>
      </svg>
      {agent.anyRunning && <span className="agent-launcher-dot" aria-hidden="true" />}
      {!agent.anyRunning && hasUnreadReply && <span className="agent-launcher-unread" aria-hidden="true" />}
    </button>}

    {!active && hasOpenedPanel && <aside className={`agent-panel${panelOpen ? " is-open" : " is-minimized"}${resizingPanel ? " is-resizing" : ""}${drawerLiveSplit ? " is-live-split" : ""}`}
      style={{ width: `${effectivePanelWidth}px`, "--agent-origin-x": `${originX}px`, "--agent-origin-y": `${originY}px` } as CSSProperties}
      role="dialog" aria-label={t("Agent")}
      aria-hidden={!panelOpen} tabIndex={panelOpen ? undefined : -1}
      onKeyDown={(event) => {
        if (panelOpen && event.key === "Escape" && !document.querySelector(".agent-panel .agent-pop")) { event.preventDefault(); minimizePanel(); }
      }}>
      <div
        className="agent-panel-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={t("Resize panel")}
        title={t("Drag to resize · Double-click to reset")}
        onPointerDown={onPanelResizeDown}
        onPointerMove={onPanelResizeMove}
        onPointerUp={finishPanelResize}
        onPointerCancel={finishPanelResize}
        onDoubleClick={onPanelResizeDoubleClick}
      />
      <header className="agent-panel-head">
        <ChatSwitcher agent={agent} />
        <div className="agent-panel-head-tools">
          {renderBgSwitch(!drawerLiveSplit)}
          {renderLiveBtn(!drawerLiveSplit)}
        </div>
        <div className="agent-panel-head-actions">
          <button type="button" className="agent-iconbtn" title={t("New chat")} aria-label={t("New chat")} onClick={() => agent.newChat()}><Glyph name="compose" /></button>
          <button type="button" className="agent-iconbtn" title={t("Open full screen")} aria-label={t("Open full screen")}
            onClick={() => { cancelOpenRaf(); setPanelOpen(false); onOpenPage(); }}><Glyph name="expand" /></button>
          <button type="button" className="agent-iconbtn" title={t("Minimize")} aria-label={t("Minimize")} onClick={minimizePanel}><Glyph name="minimize" /></button>
        </div>
      </header>
      {chat(true)}
    </aside>}

    {walletExit.shouldRender && wallet && <div className={walletExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"} onMouseDown={(event) => { if (event.target === event.currentTarget) setWalletOpen(false); }}
      onKeyDown={(event) => { if (event.key === "Escape") setWalletOpen(false); }}>
      <div className="agent-wallet proxy-page" role="dialog" aria-modal="true" aria-label={t("Add funds")}>
        <WalletPanel wallet={wallet} owner={owner} onClose={() => setWalletOpen(false)} onReload={async () => { await onReloadWallet(); await agent.loadUsage(); }} />
      </div>
    </div>}
  </>;
}

function ChatList({ agent, onPicked }: { agent: Agent; onPicked?: () => void }) {
  const { t, language } = useTranslation();
  if (!agent.conversations.length) return <p className="agent-chats-empty">{t("Your chats appear here.")}</p>;
  return <div className="agent-chats">
    {groupConversations(agent.conversations).map((group) => <section key={group.label}>
      <h4>{t(group.label)}</h4>
      <ul>
        {group.items.map((item) => {
          const current = item.id === agent.selectedId;
          return <li key={item.id} className={current ? "active" : undefined}>
            <button type="button" className="agent-chat-open" title={item.title} aria-current={current ? "true" : undefined}
              onClick={() => { agent.open(item.id); onPicked?.(); }}>
              <span className="agent-chat-title">{item.title || t("New chat")}</span>
              {item.status === "running"
                ? <span className="agent-spinner" role="img" aria-label={t("Working…")} />
                : item.status !== "idle" && <span className="agent-dot" data-status={item.status} aria-hidden="true" />}
            </button>
            <div className="agent-chat-actions">
              <button type="button" className="agent-chat-rename" title="重命名" aria-label="重命名会话"
                onClick={() => {
                  const nextTitle = window.prompt("重命名会话", item.title || "");
                  if (nextTitle && nextTitle.trim()) agent.rename(item.id, nextTitle);
                }}>✎</button>
              <button type="button" className="agent-chat-del" title={t("Delete")} aria-label={t("Delete chat {title}", { title: item.title })}
                onClick={() => agent.remove(item.id, t("Delete this chat?"))}><Glyph name="trash" className="sm" /></button>
            </div>
          </li>;
        })}
      </ul>
    </section>)}
  </div>;
}

function ChatSwitcher({ agent }: { agent: Agent }) {
  const { t, language } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false));
  const switcherExit = useExitTransition(open ? true : null);
  const title = agent.conversation?.title || agent.conversations.find((item) => item.id === agent.selectedId)?.title || t("New chat");
  return <div className="agent-switcher" ref={ref}>
    <button type="button" className="agent-switcher-btn" aria-haspopup="true" aria-expanded={open} title={t("Chats")} onClick={() => setOpen((value) => !value)}>
      <span className="agent-switcher-title">{title}</span><Glyph name="chevronDown" className="sm" />
    </button>
    {switcherExit.shouldRender && <div className={switcherExit.isExiting ? "popover agent-pop agent-switcher-pop is-exiting" : "popover agent-pop agent-switcher-pop"}>
      <ChatList agent={agent} onPicked={() => setOpen(false)} />
    </div>}
  </div>;
}

function AgentChat({
  agent,
  compact,
  cloudMode,
  canTopUp,
  liveViewOpen,
  onSetLiveViewOpen,
  liveRunningCount,
  onRunningCountChange,
  backgroundSession,
  onAddFunds,
  onUseCloud,
}: {
  agent: Agent;
  compact: boolean;
  cloudMode: boolean;
  canTopUp: boolean;
  liveViewOpen: boolean;
  onSetLiveViewOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  liveRunningCount: number;
  onRunningCountChange: (count: number) => void;
  backgroundSession: boolean;
  onAddFunds: () => void;
  onUseCloud: () => void;
}) {
  const { t, language } = useTranslation();
  const [modelOpen, setModelOpen] = useState(false);
  const [concurrencyOpen, setConcurrencyOpen] = useState(false);
  const [draftConcurrency, setDraftConcurrency] = useState<number>(() => Math.min(15, Math.max(1, agent.settings?.maxConcurrency ?? 1)));
  const [concSavedTag, setConcSavedTag] = useState(false);
  const [concAutoSynced, setConcAutoSynced] = useState(false);
  const concSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const concSavedHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const concSyncPulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastManualConcRef = useRef<number | null>(null);
  const prevMaxConcRef = useRef<number>(Math.min(15, Math.max(1, Math.round(agent.settings?.maxConcurrency ?? 1))));
  const lastSyncedBatchIdRef = useRef<string | null>(null);
  const [batchActionBusy, setBatchActionBusy] = useState<string | null>(null);
  const [focusProfileId, setFocusProfileId] = useState<string>("");
  const [focusRequestKey, setFocusRequestKey] = useState<number>(0);
  const concurrencyWrapRef = useDismiss<HTMLDivElement>(concurrencyOpen, () => setConcurrencyOpen(false));
  const [personaOpen, setPersonaOpen] = useState(false);
  const [personaCustomized, setPersonaCustomized] = useState(false);
  const [dismissedBannerConv, setDismissedBannerConv] = useState<string | null>(null);
  const [liveSplitPct, setLiveSplitPct] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem("mlionix.agent.liveSplitPct"));
      return Number.isFinite(saved) && saved >= 32 && saved <= 72 ? saved : 55;
    } catch {
      return 55;
    }
  });
  const [draggingSplit, setDraggingSplit] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const splitDragRef = useRef<{ pointerId: number } | null>(null);
  const [away, setAway] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const { settings, conversation, usage, busy, running } = agent;

  const onSplitPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
    splitDragRef.current = { pointerId: event.pointerId };
    setDraggingSplit(true);
  };
  const onSplitPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!splitDragRef.current || splitDragRef.current.pointerId !== event.pointerId) return;
    const box = splitContainerRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return;
    const rightPct = ((box.right - event.clientX) / box.width) * 100;
    const clamped = Math.max(32, Math.min(72, Math.round(rightPct * 10) / 10));
    setLiveSplitPct(clamped);
  };
  const finishSplitDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!splitDragRef.current || splitDragRef.current.pointerId !== event.pointerId) return;
    splitDragRef.current = null;
    setDraggingSplit(false);
    try {
      window.localStorage.setItem("mlionix.agent.liveSplitPct", String(liveSplitPct));
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {}
  };
  const resetSplitRatio = () => {
    setLiveSplitPct(55);
    try { window.localStorage.setItem("mlionix.agent.liveSplitPct", "55"); } catch {}
  };

  const toBottom = (smooth = false) => {
    const box = scrollRef.current;
    if (!box) return;
    const motion = smooth && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollTo({ top: box.scrollHeight, behavior: motion ? "smooth" : "auto" });
  };
  const onScroll = () => {
    const box = scrollRef.current;
    if (!box) return;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 96;
    stick.current = near;
    setAway(!near);
  };
  // Follow new content only while the reader is at the bottom; a new chat always starts there.
  useLayoutEffect(() => { stick.current = true; setAway(false); toBottom(); }, [agent.selectedId]);
  const messageCount = conversation?.messages.length ?? 0;
  useLayoutEffect(() => { if (stick.current) toBottom(); }, [messageCount, conversation?.status, conversation?.id]);

  // Grow the composer with its text, from one line up to eight.
  useLayoutEffect(() => {
    const box = composerRef.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 200)}px`;
  }, [agent.composer]);
  useEffect(() => {
    const box = composerRef.current;
    if (!box) return;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, [agent.focusKey]);

  const send = () => {
    stick.current = true;
    agent.send();
    window.requestAnimationFrame(() => toBottom(true));
  };
  const onComposerKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); }
  };

  const appendImageFiles = async (files: Iterable<File>) => {
    const picked: File[] = [];
    for (const file of files) {
      if (file.type.startsWith("image/")) picked.push(file);
    }
    if (!picked.length) return;
    const encoded = await Promise.all(picked.slice(0, 4).map(readImageAsDataUrl));
    agent.setImages((prev) => [...prev, ...encoded.filter(Boolean)].slice(0, 4));
  };

  const onComposerPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    const imgFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) imgFiles.push(f);
      }
    }
    if (imgFiles.length > 0) {
      event.preventDefault();
      void appendImageFiles(imgFiles);
    }
  };

  const onComposerDrop = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (event.dataTransfer?.files?.length) {
      void appendImageFiles(event.dataTransfer.files);
    }
  };

  const ownModel = settings?.source === "own";
  const needsCloud = !!settings && !ownModel && !cloudMode;
  const empty = !conversation && !agent.selectedId;
  const turns = agentTurns(conversation?.messages ?? [], conversation?.toolDurations);
  if (running && turns.at(-1)?.role !== "agent") turns.push({ role: "agent", steps: [], texts: [] });

  const batches = conversation?.batches ?? [];
  const latestBatchId = batches.at(-1)?.id;
  const { byTurn: batchesByTurn, orphans: orphanBatches } = (() => {
    const byTurn = new Map<number, AgentBatchRun[]>();
    const orphans: AgentBatchRun[] = [];
    if (!batches.length) return { byTurn, orphans };
    const dispatchSteps: Array<{ turnIndex: number; stepId: string; result?: string }> = [];
    turns.forEach((turn, turnIndex) => {
      if (turn.role !== "agent") return;
      for (const step of turn.steps) {
        if (step.name === "mlionix_dispatch_batch") {
          dispatchSteps.push({ turnIndex, stepId: step.id, result: step.result });
        }
      }
    });
    const usedStepIds = new Set<string>();
    const lastAgentIdx = turns.reduce((acc, turn, idx) => (turn.role === "agent" ? idx : acc), -1);
    const pushTo = (turnIdx: number, batch: AgentBatchRun) => {
      const list = byTurn.get(turnIdx) ?? [];
      list.push(batch);
      byTurn.set(turnIdx, list);
    };
    for (const batch of batches) {
      let matched = batch.toolCallId
        ? dispatchSteps.find((s) => s.stepId === batch.toolCallId)
        : undefined;
      if (!matched) {
        const needle = `"batchId":"${batch.id}"`;
        matched = dispatchSteps.find((s) => !usedStepIds.has(s.stepId) && typeof s.result === "string" && s.result.includes(needle));
      }
      if (!matched) {
        matched = dispatchSteps.find((s) => !usedStepIds.has(s.stepId));
      }
      if (matched) {
        usedStepIds.add(matched.stepId);
        pushTo(matched.turnIndex, batch);
      } else if (lastAgentIdx >= 0) {
        pushTo(lastAgentIdx, batch);
      } else {
        orphans.push(batch);
      }
    }
    return { byTurn, orphans };
  })();

  const renderBatchCards = (list: AgentBatchRun[]) => (
    <div className="agent-batch-list">
      {list.map((batch) => (
        <AgentBatchCard
          key={batch.id}
          batch={batch}
          busy={batchActionBusy !== null && batchActionBusy.startsWith(`${batch.id}:`)}
          defaultCollapsed={batch.status === "completed" && batch.id !== latestBatchId}
          onPause={() => void handleBatchControl(batch.id, "pause")}
          onResume={() => void handleBatchControl(batch.id, "resume")}
          onCancel={() => void handleBatchControl(batch.id, "cancel")}
          onRetryFailed={() => void handleBatchControl(batch.id, "retry-failed")}
          onInspectProfile={handleInspectBatchProfile}
          onRaiseProfile={handleRaiseBatchProfile}
        />
      ))}
    </div>
  );

  const convKey = agent.selectedId ?? "__new__";
  const showSmartLiveBanner =
    !liveViewOpen &&
    liveRunningCount > 0 &&
    running &&
    backgroundSession &&
    dismissedBannerConv !== convKey;

  const model = <ModelMenu settings={settings} open={modelOpen} up onToggle={setModelOpen}
    onSaved={(next) => { agent.setSettings(next); void agent.loadUsage(); }} />;
  const fundsLink = canTopUp && <button type="button" className="agent-link" onClick={onAddFunds}>{t("Add funds")}</button>;
  const credits = !ownModel && usage && <>
    <span>{t("Free this month: {left} of {total} left", { left: formatMicroUsd(usage.freeLeftMicro, language), total: formatMicroUsd(usage.freeAllowanceMicro, language) })}</span>
    <span>{t("Balance {amount}", { amount: formatUsd(Math.max(0, usage.balanceCents - Math.ceil(usage.pendingMicro / 10_000)), language) })}</span>
    {fundsLink}
  </>;
  const cost = !!conversation?.billedMicro && <span className="agent-cost">{t("This chat: {amount}", { amount: formatMicroUsd(conversation.billedMicro, language) })}</span>;
  const cloudCard = needsCloud && <div className="agent-notice">
    <span className="agent-notice-icon"><Glyph name="sparkle" /></span>
    <div className="agent-notice-body">
      <strong>{t("Get free AI credits every month")}</strong>
      <p>{t("Sign in to MlioNix Cloud to get free monthly AI credits for the agent, or use your own model.")}</p>
      <div className="agent-notice-actions">
        <button type="button" className="btn primary sm" onClick={onUseCloud}>{t("Sign in to MlioNix Cloud")}</button>
        <button type="button" className="btn sm" onClick={() => setModelOpen(true)}>{t("Use my own model")}</button>
      </div>
    </div>
  </div>;

  const maxConcurrency = Math.min(15, Math.max(1, Math.round(settings?.maxConcurrency ?? 1)));
  const keepOpenAfterBatch = settings?.keepBrowserOpenAfterBatch ?? false;
  const latestBatch = batches.at(-1);

  useEffect(() => {
    setDraftConcurrency(maxConcurrency);
    if (prevMaxConcRef.current !== maxConcurrency) {
      prevMaxConcRef.current = maxConcurrency;
      if (lastManualConcRef.current === maxConcurrency) {
        lastManualConcRef.current = null;
      } else {
        setConcAutoSynced(true);
        if (concSyncPulseTimerRef.current) clearTimeout(concSyncPulseTimerRef.current);
        concSyncPulseTimerRef.current = setTimeout(() => setConcAutoSynced(false), 1200);
      }
    }
  }, [maxConcurrency]);

  useEffect(() => {
    if (!latestBatch?.id) return;
    if (lastSyncedBatchIdRef.current === latestBatch.id) return;
    lastSyncedBatchIdRef.current = latestBatch.id;
    const clamped = Math.min(15, Math.max(1, Math.round(latestBatch.concurrency || 1)));
    if (clamped !== maxConcurrency) {
      agent.setSettings((prev) => (prev ? { ...prev, maxConcurrency: clamped } : prev));
    }
  }, [latestBatch?.id, latestBatch?.concurrency, maxConcurrency, agent.setSettings]);

  useEffect(() => () => {
    if (concSaveTimerRef.current) clearTimeout(concSaveTimerRef.current);
    if (concSavedHideTimerRef.current) clearTimeout(concSavedHideTimerRef.current);
    if (concSyncPulseTimerRef.current) clearTimeout(concSyncPulseTimerRef.current);
  }, []);

  const persistBatchSettings = async (nextConcurrency: number, nextKeepOpen: boolean) => {
    const prev = agent.settings;
    const clamped = Math.min(15, Math.max(1, Math.round(nextConcurrency)));
    lastManualConcRef.current = clamped;
    if (prev) {
      agent.setSettings({ ...prev, maxConcurrency: clamped, keepBrowserOpenAfterBatch: nextKeepOpen });
    }
    try {
      const saved = await saveAgentSettings({
        source: prev?.source ?? "mlionix",
        maxConcurrency: clamped,
        keepBrowserOpenAfterBatch: nextKeepOpen,
      });
      agent.setSettings(saved);
      setConcSavedTag(true);
      if (concSavedHideTimerRef.current) clearTimeout(concSavedHideTimerRef.current);
      concSavedHideTimerRef.current = setTimeout(() => setConcSavedTag(false), 1200);
    } catch {
      if (prev) agent.setSettings(prev);
    }
  };

  const scheduleConcurrencyChange = (nextVal: number) => {
    const clamped = Math.min(15, Math.max(1, Math.round(nextVal)));
    setDraftConcurrency(clamped);
    setConcSavedTag(false);
    if (concSaveTimerRef.current) clearTimeout(concSaveTimerRef.current);
    concSaveTimerRef.current = setTimeout(() => {
      concSaveTimerRef.current = null;
      void persistBatchSettings(clamped, keepOpenAfterBatch);
    }, 200);
  };

  const onConcurrencyWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const delta = event.deltaY < 0 ? 1 : event.deltaY > 0 ? -1 : 0;
    if (delta === 0) return;
    const next = Math.min(15, Math.max(1, draftConcurrency + delta));
    if (next !== draftConcurrency) scheduleConcurrencyChange(next);
  };

  const handleBatchControl = async (batchId: string, action: "pause" | "resume" | "cancel" | "retry-failed") => {
    if (!conversation?.id || batchActionBusy) return;
    setBatchActionBusy(`${batchId}:${action}`);
    try {
      const updated = await controlAgentBatch(batchId, action, conversation.id);
      agent.setConversation(updated);
    } catch (err) {
      agent.setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchActionBusy(null);
    }
  };

  const handleInspectBatchProfile = (profileId: string) => {
    setFocusProfileId(profileId);
    setFocusRequestKey((k) => k + 1);
    onSetLiveViewOpen(true);
  };

  const handleRaiseBatchProfile = (profileId: string) => {
    void sendLiveViewAction(profileId, { action: "bringToFront" }).catch(() => {});
  };

  const livePanelNode = (
    <LiveViewPanel
      open={liveViewOpen}
      compact={compact}
      variant="split"
      focusProfileId={focusProfileId}
      focusRequestKey={focusRequestKey}
      onClose={() => onSetLiveViewOpen(false)}
      onRunningCountChange={onRunningCountChange}
    />
  );

  return <div
    ref={splitContainerRef}
    className={`agent-chat${compact ? " compact" : ""}${liveViewOpen ? " has-live-split" : ""}${draggingSplit ? " is-dragging-split" : ""}`}
  >

    <AgentPersonaModal
      open={personaOpen}
      onClose={() => setPersonaOpen(false)}
      onStatusChange={setPersonaCustomized}
    />

    {compact && liveViewOpen && (
      <div className="agent-live-pane is-drawer-left">
        {livePanelNode}
      </div>
    )}
    {!liveViewOpen && livePanelNode}

    <div className="agent-chat-pane">
      {showSmartLiveBanner && (
        <div className="agent-live-banner" role="status">
          <span className="agent-lv-dot" aria-hidden="true" />
          <span className="agent-live-banner-text">
            AI 正在后台运行浏览器环境（{liveRunningCount} 个）
          </span>
          <button
            type="button"
            className="agent-live-banner-open"
            onClick={() => onSetLiveViewOpen(true)}
          >
            展开实时画面
          </button>
          <button
            type="button"
            className="agent-live-banner-dismiss"
            aria-label="忽略提示"
            title="本次对话不再提示"
            onClick={() => setDismissedBannerConv(convKey)}
          >
            ×
          </button>
        </div>
      )}

      <div className="agent-scroll" ref={scrollRef} onScroll={onScroll}>
      <div className={`agent-column${empty ? " empty" : ""}`}>
        {empty ? <div className="agent-empty">
          <span className="agent-empty-mark"><RobotAvatarSvg idleAnim /></span>
          <h2>{t("What should the agent do?")}</h2>
          <p>{t("The agent opens your profiles, browses like you and reports back. It keeps working in the background while you use MlioNix.")}</p>
          <div className="agent-suggestions">
            {SUGGESTIONS.map((item) => <button type="button" key={item.title} onClick={() => { agent.setComposer(t(item.text)); agent.focus(); }}>
              <span className="agent-suggestion-icon"><Glyph name={item.icon} /></span>
              <span className="agent-suggestion-text"><strong>{t(item.title)}</strong><span>{t(item.text)}</span></span>
            </button>)}
          </div>
          {cloudCard}
        </div> : <>
          {cloudCard}
          {turns.map((turn, index) => turn.role === "user"
            ? <div key={index} className="agent-turn user"><div className="agent-bubble">
                {turn.images && turn.images.length > 0 && <div className="agent-bubble-images">
                  {turn.images.map((src, i) => <img key={i} className="agent-bubble-img" src={src} alt="" onClick={() => setLightbox(src)} />)}
                </div>}
                {turn.text && <span>{turn.text}</span>}
              </div></div>
            : <AgentReply
                key={index}
                turn={turn}
                live={running && index === turns.length - 1}
                batches={batchesByTurn.get(index)}
                renderBatches={renderBatchCards}
              />)}
          {orphanBatches.length > 0 && renderBatchCards(orphanBatches)}
          {conversation && ((conversation.promptTokens ?? 0) + (conversation.completionTokens ?? 0) > 0 || conversation.billedMicro > 0 || Object.keys(conversation.toolDurations ?? {}).length > 0) && (() => {
            const totalTokens = (conversation.promptTokens ?? 0) + (conversation.completionTokens ?? 0);
            const totalToolMs = Object.values(conversation.toolDurations ?? {}).reduce((a, b) => a + b, 0);
            const costUsd = conversation.billedMicro / 1_000_000;
            return (
              <div className="agent-session-stats">
                {totalTokens > 0 && <span>Tokens：{totalTokens.toLocaleString()}（输入 {(conversation.promptTokens ?? 0).toLocaleString()} / 输出 {(conversation.completionTokens ?? 0).toLocaleString()}）</span>}
                {totalToolMs > 0 && <span>工具耗时：{totalToolMs < 1000 ? `${totalToolMs}ms` : `${(totalToolMs / 1000).toFixed(1)}s`}</span>}
                {conversation.billedMicro > 0 && <span>估算费用：${costUsd < 0.01 ? costUsd.toFixed(4) : costUsd.toFixed(2)}</span>}
              </div>
            );
          })()}
          {conversation?.pendingApproval && <div className="agent-approval-card" role="alertdialog" aria-label="高风险工具确认">
            <div className="agent-approval-head">
              <span className="agent-approval-badge">高风险操作确认</span>
              <code className="agent-approval-tool">{conversation.pendingApproval.toolName}</code>
            </div>
            <p className="agent-approval-reason">{conversation.pendingApproval.riskReason}</p>
            <pre className="agent-approval-args">{conversation.pendingApproval.argsSummary}</pre>
            <div className="agent-approval-actions">
              <button type="button" className="btn primary sm" disabled={busy}
                onClick={() => agent.respondApproval(conversation.pendingApproval!.approvalId, "allow_once")}>允许本次</button>
              <button type="button" className="btn sm" disabled={busy}
                onClick={() => agent.respondApproval(conversation.pendingApproval!.approvalId, "always_allow")}>本次会话总是允许</button>
              <button type="button" className="btn ghost sm agent-approval-deny" disabled={busy}
                onClick={() => agent.respondApproval(conversation.pendingApproval!.approvalId, "deny")}>拒绝</button>
            </div>
          </div>}
          {conversation?.status === "error" && <div className="agent-notice danger" role="alert">
            <span className="agent-notice-icon"><Glyph name="alert" /></span>
            <div className="agent-notice-body">
              <strong>{t("The agent stopped with an error.")}</strong>
              {conversation.error && <p>{conversation.error}</p>}
              <div className="agent-notice-actions"><button type="button" className="btn sm" disabled={busy} onClick={agent.resume}>{t("Try again")}</button></div>
            </div>
          </div>}
          {conversation?.status === "paused" && conversation.pauseReason === "credits" && <div className="agent-notice warn">
            <span className="agent-notice-icon"><Glyph name="wallet" /></span>
            <div className="agent-notice-body">
              <strong>{usage && usage.freeLeftMicro <= 0 ? t("Your free AI credits for this month are used up") : t("Not enough credits")}</strong>
              <p>{canTopUp ? t("Add funds to your workspace balance, then continue where the agent stopped.") : t("The agent continues where it stopped once the workspace has funds.")}</p>
              <div className="agent-notice-actions">
                {canTopUp
                  ? <button type="button" className="btn primary sm" onClick={onAddFunds}>{t("Add funds")}</button>
                  : <span className="agent-muted">{t("Ask the workspace owner to add funds.")}</span>}
                <button type="button" className="btn sm" disabled={busy} onClick={agent.resume}>{t("Continue")}</button>
              </div>
            </div>
          </div>}
        </>}
      </div>
    </div>

    <div className="agent-dock">
      {away && !empty && <button type="button" className="agent-jump" aria-label={t("Jump to latest")} title={t("Jump to latest")}
        onClick={() => { stick.current = true; toBottom(true); }}><Glyph name="arrowDown" /></button>}
      {agent.error && <div className="agent-error" role="alert"><Glyph name="alert" className="sm" />{agent.error}</div>}
      <form className={`agent-composer${dragOver ? " is-dragover" : ""}`}
        onSubmit={(event) => { event.preventDefault(); send(); }}
        onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onComposerDrop}
        onMouseDown={(event) => { if (event.target === event.currentTarget) { event.preventDefault(); composerRef.current?.focus(); } }}>
        <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden
          onChange={(event) => {
            if (event.target.files?.length) void appendImageFiles(event.target.files);
            event.target.value = "";
          }} />
        {agent.images.length > 0 && <div className="agent-attachments">
          {agent.images.map((src, idx) => <div key={idx} className="agent-att-thumb">
            <img src={src} alt="" />
            <button type="button" className="agent-att-remove" aria-label={t("Remove image")}
              onClick={() => agent.setImages((prev) => prev.filter((_, i) => i !== idx))}>×</button>
          </div>)}
        </div>}
        <div className="agent-composer-input-row">
          <textarea ref={composerRef} rows={2} value={agent.composer} aria-label={t("Message to the agent")} placeholder={t("Message the agent…")}
            onChange={(event) => agent.setComposer(event.target.value)} onKeyDown={onComposerKey} onPaste={onComposerPaste} />
        </div>
        <div className="agent-composer-toolbar">
          <div className="agent-composer-left">
            <button type="button" className="agent-attach-btn" title={t("Attach image")} aria-label={t("Attach image")}
              disabled={busy || agent.images.length >= 4}
              onClick={() => fileInputRef.current?.click()}><Glyph name="image" /></button>
            {model}
            <div className="agent-concurrency-wrap" ref={concurrencyWrapRef}>
              <button
                type="button"
                className={`agent-concurrency-btn${concurrencyOpen ? " is-active" : ""}${draftConcurrency > 10 ? " is-high" : ""}${concAutoSynced ? " is-synced" : ""}`}
                title="设置多 Agent 并发线程数与完结关窗策略（支持滑块拖拽与滚轮调节）"
                onClick={() => setConcurrencyOpen((v) => !v)}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M2.5 4h5M10.5 4h3M2.5 8h2M7.5 8h6M2.5 12h6M11.5 12h2" />
                  <circle cx="9" cy="4" r="1.4" />
                  <circle cx="6" cy="8" r="1.4" />
                  <circle cx="10" cy="12" r="1.4" />
                </svg>
                <span>{draftConcurrency} 线程</span>
              </button>
              {concurrencyOpen && (
                <div
                  className="agent-concurrency-pop"
                  role="dialog"
                  aria-label="并发线程数设置"
                  onWheel={onConcurrencyWheel}
                >
                  <div className="agent-conc-head">
                    <div className="agent-conc-head-left">
                      <span className="agent-conc-title">并发线程</span>
                      <span className={`agent-conc-badge${draftConcurrency === 1 ? "" : draftConcurrency > 10 ? " is-high" : " is-multi"}`}>
                        {draftConcurrency === 1 ? "单线程" : draftConcurrency > 10 ? "高负载" : "多线程"}
                      </span>
                    </div>
                    <div className="agent-conc-head-right">
                      {concSavedTag && <span className="agent-conc-saved">已保存</span>}
                      <span className="agent-conc-val">{draftConcurrency}</span>
                    </div>
                  </div>
                  <div
                    className="agent-conc-slider-wrap"
                    style={{ "--pct": `${((draftConcurrency - 1) / 14) * 100}%` } as CSSProperties}
                  >
                    <input
                      type="range"
                      className="agent-conc-slider"
                      min={1}
                      max={15}
                      step={1}
                      value={draftConcurrency}
                      aria-label="并发线程数滑块"
                      onChange={(e) => scheduleConcurrencyChange(Number(e.target.value))}
                    />
                    <div className="agent-conc-ticks">
                      {[1, 5, 10, 15].map((tick) => (
                        <button
                          key={tick}
                          type="button"
                          className={`agent-conc-tick${draftConcurrency === tick ? " is-on" : ""}`}
                          style={{ left: `${((tick - 1) / 14) * 100}%` }}
                          onClick={() => scheduleConcurrencyChange(tick)}
                        >
                          {tick}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="agent-conc-hint">拖拽滑块或滚动滚轮微调 · 1–15 线程</div>
                  {draftConcurrency > 10 && (
                    <div className="agent-conc-warn">
                      并发 &gt; 10 线程将占用较多内存，建议 32GB+ 内存开启
                    </div>
                  )}
                  <div className="agent-conc-divider" />
                  <button
                    type="button"
                    role="switch"
                    aria-checked={!keepOpenAfterBatch}
                    className={`agent-conc-toggle-row${!keepOpenAfterBatch ? " is-on" : ""}`}
                    onClick={() => void persistBatchSettings(draftConcurrency, !keepOpenAfterBatch)}
                  >
                    <span>完结自动关闭窗口</span>
                    <span className="agent-conc-switch-track" aria-hidden="true">
                      <span className="agent-conc-switch-thumb" />
                    </span>
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              className={`agent-persona-btn${personaOpen ? " is-active" : ""}`}
              title="自定义 AI 身份（IDENTITY.md）与行为准则（SOUL.md）"
              onClick={() => setPersonaOpen(true)}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="8" cy="5.6" r="2.6" />
                <path d="M3 13.2c.6-2.4 2.5-3.8 5-3.8s4.4 1.4 5 3.8" />
                <rect x="1.5" y="1.5" width="13" height="13" rx="3.2" strokeOpacity="0.45" />
              </svg>
              <span>人设</span>
              {personaCustomized && <span className="agent-persona-dot" aria-hidden="true" />}
            </button>
          </div>
          <div className="agent-composer-right">
            {running
              ? <button type="button" className="agent-send stop" title={t("Stop")} aria-label={t("Stop")} disabled={busy} onClick={agent.stop}><Glyph name="stop" /></button>
              : <button type="submit" className="agent-send" title={t("Send")} aria-label={t("Send")} disabled={(!agent.composer.trim() && agent.images.length === 0) || busy}><Glyph name="arrowUp" /></button>}
          </div>
        </div>
      </form>
      {lightbox && <div className="agent-lightbox" onClick={() => setLightbox(null)}><img src={lightbox} alt="" /></div>}
      {(credits || (compact && cost)) && <div className="agent-footnote">
        <div className="agent-footnote-row">{credits}{compact && cost}</div>
      </div>}
    </div>
    </div>

    {!compact && liveViewOpen && (
      <>
        <div
          className="agent-live-splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label="调节实时画面宽度"
          title="拖动调节比例 · 双击重置"
          onPointerDown={onSplitPointerDown}
          onPointerMove={onSplitPointerMove}
          onPointerUp={finishSplitDrag}
          onPointerCancel={finishSplitDrag}
          onDoubleClick={resetSplitRatio}
        />
        <div className="agent-live-pane is-full-right" style={{ flexBasis: `${liveSplitPct}%` }}>
          {livePanelNode}
        </div>
      </>
    )}
  </div>;
}

function AgentReply({
  turn,
  live,
  batches,
  renderBatches,
}: {
  turn: Extract<AgentTurn, { role: "agent" }>;
  live: boolean;
  batches?: AgentBatchRun[];
  renderBatches?: (list: AgentBatchRun[]) => React.ReactNode;
}) {
  const { t, language } = useTranslation();
  const current = live ? turn.steps.at(-1) : undefined;
  return <div className="agent-turn agent">
    <span className={`agent-avatar${live ? " live" : ""}`} aria-hidden="true"><RobotAvatarSvg working={live} /></span>
    <div className="agent-turn-body">
      {turn.steps.length > 0 && <ToolSteps steps={turn.steps} live={live} />}
      {batches && batches.length > 0 && renderBatches?.(batches)}
      {turn.texts.map((text, index) => <Markdown key={index} text={text} />)}
      {live && <div className="agent-working" role="status">
        <span className="agent-shimmer">{t("Working…")}</span>
        {current && current.result === undefined && <span className="agent-working-step">{describeStep(current, t).label}</span>}
      </div>}
    </div>
  </div>;
}

function ToolSteps({ steps, live }: { steps: AgentStep[]; live: boolean }) {
  const { t, language } = useTranslation();
  const [open, setOpen] = useState(false);
  const described = steps.map((step) => describeStep(step, t));
  const labels = [...new Set(described.map((step) => step.label))];
  const icons = [...new Set(described.map((step) => step.icon))].slice(0, 3);
  return <div className={`agent-tools${open ? " open" : ""}${live ? " is-live" : ""}`}>
    <button type="button" className="agent-tools-sum" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      <span className="agent-tools-icons" aria-hidden="true">{icons.map((icon) => <span key={icon}><Glyph name={icon} /></span>)}</span>
      <span className="agent-tools-count">{steps.length === 1 ? t("Used 1 tool") : t("Used {count} tools", { count: steps.length })}</span>
      <span className="agent-tools-names">{labels.slice(0, 3).join(", ")}{labels.length > 3 ? "…" : ""}</span>
      <Glyph name="chevronRight" className="sm agent-chev" />
    </button>
    {open && <ol className="agent-timeline">
      {steps.map((step, index) => <ToolStep key={step.id} step={step} label={described[index]!.label} icon={described[index]!.icon}
        pending={live && step.result === undefined} />)}
    </ol>}
  </div>;
}

function ToolStep({ step, label, icon, pending }: { step: AgentStep; label: string; icon: GlyphName; pending: boolean }) {
  const { t, language } = useTranslation();
  const [open, setOpen] = useState(false);
  return <li className={open ? "open" : undefined}>
    <span className="agent-step-icon" aria-hidden="true">{pending ? <span className="agent-spinner" /> : <Glyph name={icon} />}</span>
    <div className="agent-step-body">
      <button type="button" className="agent-step-head" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span>{label}</span>{typeof step.durationMs === "number" && <span className="agent-step-dur">{step.durationMs < 1000 ? `${step.durationMs}ms` : `${(step.durationMs / 1000).toFixed(1)}s`}</span>}<Glyph name="chevronRight" className="sm agent-chev" />
      </button>
      {open && <div className="agent-step-detail">
        <span className="agent-step-label">{t("Input")}</span>
        <pre>{clip(prettyArgs(step.args))}</pre>
        {step.result !== undefined && <>
          <span className="agent-step-label">{t("Result")}</span>
          <pre>{clip(step.result)}</pre>
        </>}
      </div>}
    </div>
  </li>;
}

const EFFORT_PILLS: ReadonlyArray<{ value: AgentReasoningEffort | ""; short: string; label: string }> = [
  { value: "", short: "默认", label: "默认" },
  { value: "low", short: "低", label: "low" },
  { value: "medium", short: "中", label: "medium" },
  { value: "high", short: "高", label: "high" },
  { value: "max", short: "极高", label: "max" },
];

function ModelMenu({ settings, open, up, onToggle, onSaved }: {
  settings: AgentSettingsView | null;
  open: boolean;
  /** Opens upward from the composer toolbar. */
  up: boolean;
  onToggle: (open: boolean) => void;
  onSaved: (settings: AgentSettingsView) => void;
}) {
  const { t } = useTranslation();
  const [modalOpen, setModalOpen] = useState(false);
  const [modalInitialSource, setModalInitialSource] = useState<"mlionix" | "own" | undefined>(undefined);
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickErr, setQuickErr] = useState<string | null>(null);
  const ref = useDismiss<HTMLDivElement>(open, () => onToggle(false));
  const modelExit = useExitTransition(open ? true : null);
  const effort = settings?.source === "own" ? (settings.reasoningEffort ?? "") : "";
  const effortMeta = EFFORT_PILLS.find((p) => p.value === effort);
  const label = settings?.source === "own" ? settings.model || t("Your own model") : "MlioNix AI";
  const title = effort ? `${label} · ${t("Reasoning effort")}: ${effort}` : label;

  const openModal = (initialSource?: "mlionix" | "own") => {
    setModalInitialSource(initialSource);
    onToggle(false);
    setQuickErr(null);
    setModalOpen(true);
  };

  const quickSwitchSource = async (target: "mlionix" | "own") => {
    if (!settings || quickBusy) return;
    if (settings.source === target) { onToggle(false); return; }
    if (target === "own" && (!settings.baseUrl?.trim() || !settings.model?.trim())) {
      openModal("own");
      return;
    }
    setQuickBusy(true);
    setQuickErr(null);
    try {
      const next = await saveAgentSettings(
        target === "own"
          ? {
              source: "own",
              baseUrl: settings.baseUrl,
              model: settings.model,
              reasoningEffort: settings.reasoningEffort ?? "",
              reasoningFormat: settings.reasoningFormat ?? "auto",
            }
          : { source: "mlionix" },
      );
      onSaved(next);
      onToggle(false);
    } catch (err) {
      setQuickErr(err instanceof Error ? err.message : String(err));
    } finally {
      setQuickBusy(false);
    }
  };

  const quickSetEffort = async (nextEffort: AgentReasoningEffort | "") => {
    if (!settings || settings.source !== "own" || quickBusy) return;
    if ((settings.reasoningEffort ?? "") === nextEffort) return;
    setQuickBusy(true);
    setQuickErr(null);
    try {
      const next = await saveAgentSettings({
        source: "own",
        baseUrl: settings.baseUrl,
        model: settings.model,
        reasoningEffort: nextEffort,
        reasoningFormat: settings.reasoningFormat ?? "auto",
      });
      onSaved(next);
    } catch (err) {
      setQuickErr(err instanceof Error ? err.message : String(err));
    } finally {
      setQuickBusy(false);
    }
  };

  return <div className="agent-model" ref={ref}>
    <button type="button" className="agent-model-chip" aria-haspopup="menu" aria-expanded={open} title={title} disabled={!settings}
      onClick={() => { setQuickErr(null); onToggle(!open); }}>
      <span className="agent-model-chip-name">{label}</span>
      {effort && effortMeta && <span className="agent-model-chip-effort">· {effortMeta.short}</span>}
      <Glyph name="chevronDown" className="sm agent-model-chip-chev" />
    </button>

    {modelExit.shouldRender && settings && <div
      className={`popover agent-pop agent-model-quick${up ? " up" : ""}${modelExit.isExiting ? " is-exiting" : ""}`}
      role="menu"
      aria-label={t("Model")}
    >
      <div className="agent-quick-list">
        <button
          type="button"
          role="menuitemradio"
          aria-checked={settings.source === "mlionix"}
          className={`agent-quick-item${settings.source === "mlionix" ? " on" : ""}`}
          disabled={quickBusy}
          onClick={() => void quickSwitchSource("mlionix")}
        >
          <span className="agent-quick-item-text">
            <strong>MlioNix AI</strong>
            <small>官方托管 · 每月免费额度</small>
          </span>
          <Glyph name="check" className="sm agent-quick-check" />
        </button>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={settings.source === "own"}
          className={`agent-quick-item${settings.source === "own" ? " on" : ""}`}
          disabled={quickBusy}
          onClick={() => void quickSwitchSource("own")}
        >
          <span className="agent-quick-item-text">
            <strong>自有模型</strong>
            <small>{settings.model?.trim() || "点击配置 OpenAI 兼容端点"}</small>
          </span>
          <Glyph name="check" className="sm agent-quick-check" />
        </button>
      </div>

      {settings.source === "own" && (
        <div className="agent-quick-section">
          <div className="agent-quick-section-label">推理强度</div>
          <div className="agent-quick-effort-pills" role="group" aria-label="推理强度">
            {EFFORT_PILLS.map((pill) => (
              <button
                key={pill.value || "default"}
                type="button"
                disabled={quickBusy}
                className={`agent-quick-effort-btn${effort === pill.value ? " active" : ""}`}
                onClick={() => void quickSetEffort(pill.value)}
              >
                {pill.short}
              </button>
            ))}
          </div>
        </div>
      )}

      {quickErr && <div className="agent-quick-err">{quickErr}</div>}

      <div className="agent-quick-divider" />
      <button type="button" className="agent-quick-footer-btn" onClick={() => openModal(undefined)}>
        <Glyph name="tool" className="sm" />
        <span>配置模型与高级参数…</span>
        <Glyph name="chevronRight" className="sm agent-quick-arrow" />
      </button>
    </div>}

    {modalOpen && settings && createPortal(
      <AgentSettingsModal
        settings={settings}
        initialSource={modalInitialSource}
        onSaved={(next) => { onSaved(next); setModalOpen(false); }}
        onClose={() => setModalOpen(false)}
      />,
      document.body,
    )}
  </div>;
}

function AgentSettingsModal({ settings, initialSource, onSaved, onClose }: {
  settings: AgentSettingsView;
  initialSource?: "mlionix" | "own";
  onSaved: (settings: AgentSettingsView) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="agent-settings-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="模型与推理配置"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="agent-settings-modal">
        <div className="agent-settings-head">
          <div>
            <h3>模型与推理配置</h3>
            <p>选择官方托管或接入任意 OpenAI 兼容模型服务端点。</p>
          </div>
          <button type="button" className="agent-settings-close" aria-label="关闭" onClick={onClose}>
            <Glyph name="close" />
          </button>
        </div>
        <AgentSettingsPanel settings={settings} initialSource={initialSource} onSaved={onSaved} onClose={onClose} />
      </div>
    </div>
  );
}

function AgentSelect<T extends string>({ value, options, ariaLabel, onChange }: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  ariaLabel: string;
  onChange: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() => Math.max(0, options.findIndex((o) => o.value === value)));
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false));
  const exit = useExitTransition(open ? true : null);
  const current = options.find((o) => o.value === value) ?? options[0]!;

  const toggle = () => {
    if (!open) {
      const idx = options.findIndex((o) => o.value === value);
      setActiveIndex(idx >= 0 ? idx : 0);
    }
    setOpen((prev) => !prev);
  };

  const selectAt = (idx: number) => {
    const opt = options[idx];
    if (!opt) return;
    onChange(opt.value);
    setOpen(false);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) { setOpen(true); return; }
      setActiveIndex((i) => (i + 1) % options.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) { setOpen(true); return; }
      setActiveIndex((i) => (i - 1 + options.length) % options.length);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!open) { setOpen(true); return; }
      selectAt(activeIndex);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };

  return <div className="agent-select" ref={ref}>
    <button
      type="button"
      className="agent-select-trigger"
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-label={ariaLabel}
      onClick={toggle}
      onKeyDown={onKeyDown}
    >
      <span>{current.label}</span>
      <Glyph name="chevronDown" className="sm agent-select-chevron" />
    </button>
    {exit.shouldRender && <div
      className={`agent-select-menu${exit.isExiting ? " is-exiting" : ""}`}
      role="listbox"
      aria-label={ariaLabel}
    >
      {options.map((opt, idx) => {
        const selected = opt.value === value;
        const active = idx === activeIndex;
        return <button
          key={opt.value}
          type="button"
          role="option"
          aria-selected={selected}
          className={`agent-select-opt${selected ? " selected" : ""}${active ? " active" : ""}`}
          onMouseEnter={() => setActiveIndex(idx)}
          onClick={() => selectAt(idx)}
        >
          <span>{opt.label}</span>
          <Glyph name="check" className="sm agent-select-check" />
        </button>;
      })}
    </div>}
  </div>;
}

function AgentSettingsPanel({ settings, initialSource, onSaved, onClose }: {
  settings: AgentSettingsView;
  initialSource?: "mlionix" | "own";
  onSaved: (settings: AgentSettingsView) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState(initialSource ?? settings.source);
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl);
  const [model, setModel] = useState(settings.model);
  const [reasoningEffort, setReasoningEffort] = useState<AgentReasoningEffort | "">(settings.reasoningEffort ?? "");
  const [reasoningFormat, setReasoningFormat] = useState<AgentReasoningFormat>(settings.reasoningFormat ?? "auto");
  const [apiKey, setApiKey] = useState("");
  const [requireToolApproval, setRequireToolApproval] = useState(settings.requireToolApproval ?? true);
  const [maxSteps, setMaxSteps] = useState(settings.browserUseConfig?.maxSteps ?? 40);
  const [maxFailures, setMaxFailures] = useState(settings.browserUseConfig?.maxFailures ?? 5);
  const [useThinking, setUseThinking] = useState(settings.browserUseConfig?.useThinking ?? true);
  const [plannerModel, setPlannerModel] = useState(settings.modelRoles?.planner ?? "");
  const [executorModel, setExecutorModel] = useState(settings.modelRoles?.executor ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const PROVIDER_PRESETS = [
    { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", vision: true, tools: true },
    { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", vision: false, tools: true },
    { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-3.5-sonnet", vision: true, tools: true },
    { id: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com/v1", model: "claude-3-5-sonnet-latest", vision: true, tools: true },
    { id: "ollama", name: "Ollama 本地", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:14b", vision: false, tools: true },
    { id: "lmstudio", name: "LM Studio 本地", baseUrl: "http://127.0.0.1:1234/v1", model: "local-model", vision: false, tools: true },
  ] as const;
  const runTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testAgentConnection({ baseUrl: baseUrl.trim(), model: model.trim(), apiKey: apiKey.trim() || undefined });
      if (res.ok) {
        setTestResult({
          ok: true,
          text: `连接成功（${res.latencyMs ?? 0}ms${typeof res.modelCount === "number" ? ` · 发现 ${res.modelCount} 个模型` : ""}）`,
        });
      } else {
        setTestResult({ ok: false, text: res.error || "连接失败" });
      }
    } catch (err) {
      setTestResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  };
  const save = async (key: string | undefined) => {
    setBusy(true); setError(null);
    const commanderPatch = {
      requireToolApproval,
      browserUseConfig: { maxSteps, maxFailures, useThinking },
      modelRoles: {
        ...(model.trim() ? { main: model.trim() } : {}),
        ...(plannerModel.trim() ? { planner: plannerModel.trim() } : {}),
        ...(executorModel.trim() ? { executor: executorModel.trim() } : {}),
      },
    };
    try {
      onSaved(await saveAgentSettings(source === "own"
        ? { source, baseUrl: baseUrl.trim(), model: model.trim(), reasoningEffort, reasoningFormat, apiKey: key, ...commanderPatch }
        : { source, ...commanderPatch }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setBusy(false); }
  };
  return <form className="agent-settings-form" onSubmit={(event) => { event.preventDefault(); void save(apiKey || undefined); }}>
    <div className="agent-settings-body">
      <div className="agent-seg-switch" role="tablist" aria-label={t("Model")}>
        <button
          type="button"
          role="tab"
          aria-selected={source === "mlionix"}
          className={`agent-seg-btn${source === "mlionix" ? " active" : ""}`}
          onClick={() => setSource("mlionix")}
        >
          MlioNix AI（推荐）
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={source === "own"}
          className={`agent-seg-btn${source === "own" ? " active" : ""}`}
          onClick={() => setSource("own")}
        >
          自有模型（高级）
        </button>
      </div>

      {source === "mlionix" ? (
        <div className="agent-managed-card">
          <span className="agent-managed-icon"><Glyph name="sparkle" /></span>
          <div>
            <strong>官方托管 · 开箱即用</strong>
            <p>先使用每月免费额度，超出后扣除工作区余额；无需手动管理 API 密钥或端点地址。</p>
          </div>
        </div>
      ) : (
        <div className="agent-own">
          <div className="agent-preset-section">
            <span className="agent-preset-label">快速预设</span>
            <div className="agent-preset-pills">
              {PROVIDER_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`agent-preset-pill${baseUrl.trim() === p.baseUrl ? " on" : ""}`}
                  title={[p.tools ? "Tools" : "", p.vision ? "Vision" : ""].filter(Boolean).join(" · ")}
                  onClick={() => {
                    setBaseUrl(p.baseUrl);
                    setModel(p.model);
                    setTestResult(null);
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>
          </div>

          <div className="agent-url-row">
            <label className="fld" style={{ flex: 1 }}>
              <span>{t("Server URL")}</span>
              <input className="input" value={baseUrl} placeholder="http://localhost:11434/v1" onChange={(event) => setBaseUrl(event.target.value)} />
            </label>
            <button type="button" className="btn sm agent-test-btn" disabled={testing || !baseUrl.trim()} onClick={() => void runTestConnection()}>
              {testing ? "测试中…" : "测试连接"}
            </button>
          </div>
          {testResult && <div className={`agent-test-res ${testResult.ok ? "ok" : "err"}`}>{testResult.text}</div>}

          <label className="fld">
            <span>{t("Model")}</span>
            <input className="input" value={model} placeholder="llama3.1 / deepseek-chat / gpt-4o-mini" onChange={(event) => setModel(event.target.value)} />
          </label>

          <div className="agent-form-grid-2">
            <div className="fld">
              <span>{t("Reasoning effort")}</span>
              <AgentSelect<AgentReasoningEffort | "">
                value={reasoningEffort}
                ariaLabel={t("Reasoning effort")}
                onChange={setReasoningEffort}
                options={[
                  { value: "", label: t("Effort default") },
                  { value: "low", label: t("Effort low") },
                  { value: "medium", label: t("Effort medium") },
                  { value: "high", label: t("Effort high") },
                  { value: "max", label: t("Effort max") },
                ]}
              />
            </div>
            <div className="fld">
              <span>{t("Reasoning parameter format")}</span>
              <AgentSelect<AgentReasoningFormat>
                value={reasoningFormat}
                ariaLabel={t("Reasoning parameter format")}
                onChange={setReasoningFormat}
                options={[
                  { value: "auto", label: t("Format auto") },
                  { value: "openai", label: "OpenAI" },
                  { value: "openrouter", label: "OpenRouter" },
                  { value: "siliconflow", label: t("Format siliconflow") },
                  { value: "anthropic", label: "Anthropic" },
                ]}
              />
            </div>
          </div>

          <label className="fld">
            <span className="agent-fld-row">
              <span>{t("API key")}</span>
              {settings.hasKey && (
                <button type="button" className="agent-link agent-remove-key" disabled={busy} onClick={() => void save("")}>
                  {t("Remove saved key")}
                </button>
              )}
            </span>
            <input className="input" type="password" autoComplete="off" value={apiKey} placeholder={settings.hasKey ? t("Saved. Leave blank to keep it.") : t("Optional")} onChange={(event) => setApiKey(event.target.value)} />
          </label>
        </div>
      )}

      <details className="agent-commander-cfg">
        <summary>执行安全与高级参数（Commander）</summary>
        <div className="agent-commander-grid">
          <label className="agent-commander-check">
            <input type="checkbox" checked={requireToolApproval} onChange={(e) => setRequireToolApproval(e.target.checked)} />
            <span>高危工具执行前弹窗确认（删环境 / JS / Cookie）</span>
          </label>
          <label className="agent-commander-check">
            <input type="checkbox" checked={useThinking} onChange={(e) => setUseThinking(e.target.checked)} />
            <span>启用深度思考规划（useThinking）</span>
          </label>
          <div className="agent-commander-row">
            <label className="fld"><span>单轮最大步数</span><input className="input" type="number" min={5} max={100} value={maxSteps} onChange={(e) => setMaxSteps(Number(e.target.value) || 40)} /></label>
            <label className="fld"><span>连续失败熔断</span><input className="input" type="number" min={1} max={20} value={maxFailures} onChange={(e) => setMaxFailures(Number(e.target.value) || 5)} /></label>
          </div>
          <label className="fld"><span>规划模型角色（可选）</span><input className="input" value={plannerModel} placeholder="留空默认复用主模型" onChange={(e) => setPlannerModel(e.target.value)} /></label>
          <label className="fld"><span>执行模型角色（可选 · 多 Agent 并发 Worker 专用）</span><input className="input" value={executorModel} placeholder="留空默认跟随主模型（可填更快速/省钱模型）" onChange={(e) => setExecutorModel(e.target.value)} /></label>
        </div>
      </details>

      {error && <div className="agent-error" role="alert">{error}</div>}
    </div>

    <div className="agent-settings-foot">
      <p className="agent-settings-hint">{t("Page content the agent reads is sent to the model you choose.")}</p>
      <div className="agent-settings-actions">
        <button type="button" className="btn ghost sm" onClick={onClose}>{t("Cancel")}</button>
        <button type="submit" className="btn primary sm" disabled={busy || (source === "own" && (!baseUrl.trim() || !model.trim()))}>{busy ? t("Saving…") : t("Save")}</button>
      </div>
    </div>
  </form>;
}


async function readImageAsDataUrl(file: File): Promise<string> {
  return await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve("");
    reader.onload = () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      if (!raw || file.type === "image/gif" || raw.length <= 1_800_000) {
        resolve(raw);
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(raw);
      img.onload = () => {
        const maxDim = 1920;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) { resolve(raw); return; }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.88));
      };
      img.src = raw;
    };
    reader.readAsDataURL(file);
  });
}
