import { Channel } from "@tauri-apps/api/core";
import { type CSSProperties, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./extensions.css";
import "./proxies.css";
import "./services.css";
import "./agent.css";
import "./rpa.css";
import mlioMEmblem from "./mlio-m-emblem.png";
import mlioLogoIcon from "./mlio-logo.png";
import { AgentHost } from "./agent.tsx";
import { useHashRoute } from "./hooks/use-hash-route.ts";
import { ConfirmDialogHost, alertDialog, confirmDialog } from "./components/confirm-dialog.tsx";
import { SyncConsolePage } from "./pages/sync/sync-console.tsx";
import "./pages/sync/sync-console.css";
import { ExtensionsPage } from "./extensions.tsx";
import { ProxiesPage } from "./proxies.tsx";
import { ServicesPage } from "./services.tsx";
import { ClearCacheModal, type ClearCacheProfile } from "./clear-cache-modal.tsx";
import { CookieBotModal, type CookieBotTargetProfile } from "./cookie-bot-modal.tsx";
import { BatchEditModals, type BatchEditModalKind } from "./batch-edit-modals.tsx";
import {
  BurnSecretsView,
  CleanupReceiptModal,
  CreateBurnSecretModal,
  CreateEphemeralModal,
  EphemeralRosterView,
  InjectSecretModal,
  SecretAuditModal,
} from "./ephemeral-burn.tsx";
import { useSegmentedPill } from "./use-segmented-pill.ts";
import { useExitTransition } from "./use-exit-transition.ts";
import { reconcileRoster, type RosterSnapshot } from "./roster-diff.ts";
import { applyExcelSelection, createShiftSelectState, type ShiftSelectState } from "./shift-select.ts";
import { KernelManagerCard } from "./kernel-manager-card.tsx";
import { NetworkStatusWidget } from "./network-widget.tsx";
import { DirectBypassCard, type DirectBypassDraftHandle } from "./direct-bypass-card.tsx";
import { ProxyProviderOffer, ProxyStoreContext } from "./proxy-offer.tsx";
import { useCloudStore } from "./store.tsx";
import { useStoreEvents } from "./store-events.ts";
import { TrashPage } from "./trash.tsx";
import { parsePastedProxy, type ParsedProxyInput } from "./proxy-input.ts";
import { parseMoreLoginProxy, type ProxyProtocolChoice } from "../morelogin-proxy.ts";
import { ScriptRunPanel, ScriptsPage } from "./scripts.tsx";
import { RpaPage } from "./rpa.tsx";
import { I18nProvider, availableLanguages, languageNativeName, useTranslation } from "./i18n.tsx";
import { localeTimezoneMismatch } from "../profile-locale.ts";
import { folderTree, folderScope, folderGrantPermission, type FolderInfo } from "../folders.ts";
import { THEME_KEY, readThemeChoice, themeCookie, type ThemeChoice } from "./theme.ts";
import {
  BATCH_PROXY_CHECK_CONCURRENCY,
  BATCH_PROXY_MODAL_CHECK_CONCURRENCY,
  runConcurrencyPool,
} from "./concurrency.ts";
import {
  DEFAULT_ACCESS_CONTROL_PRESET,
  DEFAULT_BROWSER_UI_LOCALE_SETTINGS,
  DEFAULT_CACHE_MANAGEMENT_SETTINGS,
  DEFAULT_DOWNLOAD_SETTINGS,
  DEFAULT_IP_CHANNEL_SETTINGS,
  DEFAULT_SIMULATED_PASTE_SETTINGS,
  DEFAULT_STARTUP_PRESET,
  DEFAULT_TRANSLATE_SETTINGS,
  DEFAULT_WEBRTC_SETTINGS,
  normalizeIpLookupChannel,
  parseAccessControlPreset,
  parseBrowserUiLocaleSettings,
  parseCacheManagementSettings,
  parseDownloadSettings,
  parseIpChannelSettings,
  parseSimulatedPasteSettings,
  parseStartupPreset,
  parseTranslateSettings,
  parseWebRtcSettings,
  type AccessControlPresetSettings,
  type BrowserUiLocaleSettings,
  type CacheManagementSettings,
  type DownloadSettings,
  type IpChannelSettings,
  type IpLookupChannel,
  type SimulatedPasteSettings,
  type StartupPresetSettings,
  type TranslateSettings,
  type WebRtcProxyMode,
  type WebRtcSettings,
} from "../settings-presets.ts";
import {
  describeDesktopUpdateResult,
  parseDesktopUpdateResult,
  type DesktopUpdateResult,
} from "./desktop-update-result.ts";
import {
  type UiProfile,
  type HealthSource,
  type DiagnoseReport,
  type EditProfile,
  type Extension,
  type AppModeConfig,
  type CloudAuthState,
  CloudSessionRestoreError,
  CloudAuthError,
  type CloudDiagnosticEvent,
  type CloudTeamState,
  acceptCloudInvitation,
  acceptCloudLegal,
  createCloudConnector,
  fetchCloudConnector,
  revokeCloudConnector,
  cloudSessionContextReady,
  cloudWorkspaceReady,
  fetchAppMode,
  fetchCloudAuth,
  fetchCloudEvents,
  fetchRuntimeDownloads,
  type RuntimeDownload,
  fetchCloudTeam,
  cloudWorkspaceAction,
  forgetCloudSession,
  signInCloud,
  signOutCloud,
  signUpCloud,
  restoreCloudSession,
  requestCloudPasswordReset,
  resendCloudSignUp,
  verifyCloudSignUp,
  selectAppMode,
  saveServicesHidden,
  fetchProfiles,
  serialLoader,
  fetchHealth,
  fetchDiskSpace,
  type DiskSpace,
  fetchLogs,
  fetchErrorLogs,
  openErrorLogFolder,
  reportSystemErrorToServer,
  type SystemErrorLogSnapshot,
  fetchDiagnose,
  checkProxy,
  ProxyCheckError,
  type ProxyCheckInput,
  type ProxyCheckResult,
  addProfileCookies,
  fetchPendingCookies,
  clearPendingCookies,
  openProfile,
  closeProfile,
  restartProfile,
  raiseProfile,
  restoreParkedSession,
  fetchExtensions,
  extensionEngine,
  assignExtensionBulk,
  uploadExports,
  moveProfiles,
  deleteProfiles,
  createProfile,
  createProfilesBatch,
  fetchProfileEdit,
  updateProfile,
  refreshProfileTimezone,
  convertMobileProfile,
  exportProfiles,
  type ExportFormat,
  type ExportProgress,
  updateFromFile,
  createGroup,
  renameGroup,
  moveGroup,
  deleteGroup,
  fetchTotp,
  fetchSavedProxies,
  batchModifyProfileProxies,
  batchUpdateProfiles,
  fetchChromiumKernels,
  checkProfileProxy,
  fetchUiPreferences,
  saveUiPreferences,
  cleanCacheNow,
  repairCacheData,
  openCacheFolder,
  pickCacheFolderFallback,
  openSyncPopupWindow,
  fetchCookieBotState,
  listEphemeralSessions,
  createEphemeralSession,
  startEphemeralSession,
  completeEphemeralSession,
  getEphemeralReceipt,
  sweepEphemeralSessions,
  listBurnSecrets,
  createBurnSecret,
  injectBurnSecret,
  burnSecretNow,
  getBurnSecretAudit,
  type CookieBotRun,
  type SavedProxyView,
  type UiBurnAuditEvent,
  type UiBurnSecret,
  type UiCleanupReceipt,
  type UiEphemeralSession,
} from "./api.ts";

const IP_CHANNEL_OPTIONS: ReadonlyArray<{ value: IpLookupChannel; label: string }> = [
  { value: "ip2location", label: "IP2Location" },
  { value: "maxmind", label: "MaxMind" },
  { value: "db-ip", label: "DB-IP" },
  { value: "ip-api", label: "IP-API" },
];

const WEBRTC_MODE_OPTIONS: ReadonlyArray<{ value: WebRtcProxyMode; label: string }> = [
  { value: "proxy_ip", label: "Proxy IP (Mask local/public IP with proxy exit IP)" },
  { value: "disable_non_proxied_udp_only", label: "Disable non-proxied UDP only (Better compatibility for slow or blocked sites)" },
];

function formatFreedBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Run async tasks with bounded concurrency (so "Open 50" isn't 50 at once). */
async function runPool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const worker = async () => { while (i < items.length) await fn(items[i++]!); };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

const CSV_TEMPLATE =
  "name,group,platform,proxy,username,password,email,emailpassword,twofa\n" +
  "alice_warmup,Warmup,x.com,1.2.3.4:8080:proxyuser:proxypass,alice_user,SuperSecret1,alice@example.com,MailboxSecret1,JBSWY3DPEHPK3PXP\n" +
  "bob_eu,EU,telegram.org,,bob_user,SuperSecret2,bob@example.com,MailboxSecret2,\n" +
  "carol_noproxy,Warmup,,,carol_user,SuperSecret3,carol@example.com,MailboxSecret3,KRSXG5CTMVRXEZLU\n";

const TXT_EXAMPLE =
  "id=k1example01\ngroup=Warmup\nplatform=x.com\nname=alice_warmup\nusername=alice@example.com\n" +
  "password=SuperSecret1\nemail=mailbox@example.com\nemailpassword=MailboxSecret1\nfakey=JBSWY3DPEHPK3PXP\ncookie=[]\nproxytype=http\n" +
  "proxy=1.2.3.4:8080:proxyuser:proxypass\nua=\nresolution=1920*1080\n******************\n";

// Example sheet for the Update-from-file flow. The FIRST column (id) is what
// matches each row to an existing profile — keep it. Edit the other columns;
// delete any column you don't want to change.
const UPDATE_TEMPLATE_CSV =
  "id,name,group,platform,proxy,proxytype,username,password,twofa,resolution,custom_no\n" +
  "<paste-the-profile-id-here>,New name,Warmup,x.com,1.2.3.4:8080:user:pass,http,new@example.com,NewPass1,JBSWY3DPEHPK3PXP,1920*1080,123456\n";

/**
 * How many profiles a pasted AdsPower export would create. Every record starts
 * with its own `id=` line, so counting those is exact rather than a guess at
 * blocks — and it gives the operator a number to sanity-check before importing.
 */
function countPastedRecords(text: string): number {
  return (text.match(/^id=/gm) ?? []).length;
}

function sameExtensionSelection(left: string[], right: string[]): boolean {
  const leftIds = new Set(left);
  const rightIds = new Set(right);
  return leftIds.size === rightIds.size && [...leftIds].every((id) => rightIds.has(id));
}

function downloadText(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

const REFRESH_MS = 3000;
const IDLE_REFRESH_MS = 10000;
const PROFILE_PAGE_SIZE = 100;
const PAGE_SIZES = [25, 50, 100, 200, 500];
const MIN_PAGE_SIZE = 1;
const MAX_PAGE_SIZE = 5000;

const PAGE_TITLES: Record<"profiles" | "scripts" | "rpa" | "settings" | "extensions" | "proxies" | "trash" | "services" | "agent" | "sync", string> = {
  profiles: "Profile Management",
  scripts: "Scripts",
  rpa: "RPA Automation",
  settings: "Settings",
  extensions: "Extensions",
  proxies: "Proxies",
  trash: "Trash",
  services: "Services",
  agent: "Agent", sync: "Synchronizer",
};

const SETTINGS_SECTIONS = [
  { id: "settings-account", label: "Account" },
  { id: "settings-appearance", label: "Appearance" },
  { id: "settings-profile-label", label: "Profile window label" },
  { id: "settings-startup", label: "Browser startup page" },
  { id: "settings-browser-ui-locale", label: "Browser UI language" },
  { id: "settings-translate", label: "Webpage translation" },
  { id: "settings-access-control", label: "Media resource control" },
  { id: "settings-simulated-paste", label: "Simulated paste settings" },
  { id: "settings-ip-channel", label: "IP lookup channel" },
  { id: "settings-download-behavior", label: "Profile file save location" },
  { id: "settings-cache-management", label: "Cache management" },
  { id: "settings-direct-bypass", label: "Direct bypass" },
  { id: "settings-workspace", label: "Workspace & Mode" },
  { id: "settings-updates", label: "Updates & Diagnostics" },
  { id: "settings-logs", label: "System error logs" },
] as const;

type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

interface SettingsDraftState {
  theme: ThemeChoice;
  language: string;
  servicesHidden: boolean;
  profileLabelMode: ProfileLabelMode;
  startupPreset: StartupPresetSettings;
  browserUiLocaleSettings: BrowserUiLocaleSettings;
  translateSettings: TranslateSettings;
  accessControlPreset: AccessControlPresetSettings;
  simulatedPasteSettings: SimulatedPasteSettings;
  ipChannelSettings: IpChannelSettings;
  webRtcSettings: WebRtcSettings;
  downloadSettings: DownloadSettings;
  cacheSettings: CacheManagementSettings;
}

/** Mirrors MAX_CUSTOM_NO_LENGTH in parse.ts — the server rejects anything longer. */
const MAX_CUSTOM_NO = 12;

/**
 * Roster columns. `width` is the single source of truth: each column is laid out
 * at exactly that width and the table's min-width is their sum, so a column can
 * never be squeezed below a readable size — the roster scrolls sideways instead.
 * Only the checkbox column is fixed; everything else can be hidden.
 */
const COLUMNS = [
  { key: "no", label: "No.", sort: true, width: 76, minWidth: 40 },
  { key: "name", label: "Name", sort: true, width: 220, minWidth: 63 },
  { key: "action", label: "Action", sort: false, width: 276, minWidth: 176 },
  { key: "platform", label: "Platform", sort: true, width: 128, minWidth: 58 },
  { key: "tags", label: "Tags", sort: false, width: 140, minWidth: 58 },
  { key: "proxy", label: "Proxy", sort: true, width: 160, minWidth: 148 },
  /* F3: Notes column — user-defined remarks, like MoreLogin */
  { key: "notes", label: "Notes", sort: true, width: 150, minWidth: 55 },
  { key: "group", label: "Group", sort: true, width: 120, minWidth: 110 },
] as const;

const COLUMN_MIN_WIDTHS: Record<string, number> = Object.fromEntries(
  COLUMNS.map((column) => [column.key, column.minWidth]),
);
const COLUMN_DEFAULT_WIDTHS: Record<string, number> = Object.fromEntries(
  COLUMNS.map((column) => [column.key, column.width]),
);

function getColumnMinWidth(columnKey: string): number {
  return COLUMN_MIN_WIDTHS[columnKey] ?? 40;
}

function clampColumnWidth(columnKey: string, width: number): number {
  return Math.max(getColumnMinWidth(columnKey), Math.min(1200, Math.round(width)));
}

/** Width of the always-present select-all checkbox column. */
const CHECKBOX_COLUMN_WIDTH = 44;

type ColumnKey = (typeof COLUMNS)[number]["key"];
type SortKey = ColumnKey | "status";

type BulkToolbarItemId =
  | "batchCheck"
  | "batchEdit"
  | "cookieBot"
  | "clearCache"
  | "runScript"
  | "convertMobile"
  | "export"
  | "editFromFile"
  | "moveGroup"
  | "extensions";

const BULK_TOOLBAR_EST_WIDTHS: Record<BulkToolbarItemId, number> = {
  batchCheck: 86,
  batchEdit: 98,
  cookieBot: 112,
  clearCache: 86,
  runScript: 86,
  convertMobile: 112,
  export: 76,
  editFromFile: 96,
  moveGroup: 162,
  extensions: 260,
};

const THEMES: ReadonlyArray<{
  key: ThemeChoice;
  label: string;
  icon: "laptop" | "sun" | "moon";
  group: "system" | "light" | "dark";
  bg: string;
  surface: string;
  accent: string;
  ink: string;
}> = [
  { key: "system", label: "System", icon: "laptop", group: "system", bg: "#eaf1fb", surface: "#1a1a21", accent: "#3366e6", ink: "#1b1a18" },
  // Design-token themes (fingerprint-browser-design-tokens.md): Linear Dark is
  // the recommended default. They sit first so the header popover and the
  // Settings theme cards offer them before the older palettes; the popover
  // groups and the Settings grid both render from this list, so no other
  // markup changes when a theme is added here.
  { key: "linear-dark", label: "Linear Dark", icon: "moon", group: "dark", bg: "#0a0a0b", surface: "#121214", accent: "#5e6ad2", ink: "#f4f4f5" },
  { key: "linear-light", label: "Linear Light", icon: "sun", group: "light", bg: "#eaf1fb", surface: "#ffffff", accent: "#5e6ad2", ink: "#18181b" },
  { key: "soft-dark", label: "Soft Dark", icon: "moon", group: "dark", bg: "#12141a", surface: "#1c1f28", accent: "#818cf8", ink: "#e5e7eb" },
  { key: "midnight", label: "Midnight", icon: "moon", group: "dark", bg: "#050507", surface: "#0f0f12", accent: "#7c3aed", ink: "#f8f8f8" },
  { key: "light", label: "Default Stone", icon: "sun", group: "light", bg: "#eaf1fb", surface: "#ffffff", accent: "#3366e6", ink: "#1b1a18" },
  { key: "pure-snow", label: "Pure Snow", icon: "sun", group: "light", bg: "#eaf1fb", surface: "#ffffff", accent: "#2563eb", ink: "#0f172a" },
  { key: "nordic-mist", label: "Nordic Mist", icon: "sun", group: "light", bg: "#e7eef5", surface: "#fafcff", accent: "#2b6cb0", ink: "#1a2636" },
  { key: "sage-zen", label: "Bamboo Sage", icon: "sun", group: "light", bg: "#e7eeea", surface: "#fbfdfb", accent: "#177a52", ink: "#18241d" },
  { key: "warm-paper", label: "Warm Paper", icon: "sun", group: "light", bg: "#ece5d8", surface: "#faf6ee", accent: "#b4532a", ink: "#241e18" },
  { key: "graphite-mono", label: "Minimalist Ink", icon: "sun", group: "light", bg: "#ececed", surface: "#ffffff", accent: "#202024", ink: "#121214" },
  { key: "dark", label: "Classic Dark", icon: "moon", group: "dark", bg: "#0a0a0e", surface: "#1a1a21", accent: "#5e88f0", ink: "#f1f1f4" },
  { key: "midnight-slate", label: "Midnight Slate", icon: "moon", group: "dark", bg: "#0c1118", surface: "#151d28", accent: "#60a5fa", ink: "#e8eef6" },
  { key: "nord-night", label: "Nord Polar", icon: "moon", group: "dark", bg: "#242933", surface: "#2e3440", accent: "#88c0d0", ink: "#eceff4" },
  { key: "forest-night", label: "Pine Night", icon: "moon", group: "dark", bg: "#0b110e", surface: "#141e19", accent: "#34d399", ink: "#e7f0eb" },
  { key: "oled-black", label: "Pure OLED", icon: "moon", group: "dark", bg: "#000000", surface: "#0e0e11", accent: "#6b93f6", ink: "#f5f5f7" },
];

const DARK_THEME_KEYS = new Set<string>(THEMES.filter((item) => item.group === "dark").map((item) => item.key));

function readTheme(): ThemeChoice {
  let cookies = "";
  let stored: string | null = null;
  try { cookies = document.cookie; } catch {}
  try { stored = localStorage.getItem(THEME_KEY); } catch {}
  return readThemeChoice(cookies, stored);
}

const SIDEBAR_KEY = "mlionix.shell.sidebarCollapsed";

type SearchFieldKey = "number" | "name" | "platform" | "tags" | "proxy" | "notes" | "group";
const SEARCH_FILTER_OPTIONS: ReadonlyArray<{ key: SearchFieldKey; label: string }> = [
  { key: "number", label: "编号" },
  { key: "name", label: "名称" },
  { key: "platform", label: "平台" },
  { key: "tags", label: "标签" },
  { key: "proxy", label: "代理" },
  { key: "notes", label: "备注" },
  { key: "group", label: "分组" },
];
const ALL_SEARCH_FIELDS: SearchFieldKey[] = SEARCH_FILTER_OPTIONS.map((o) => o.key);
const NUMBER_RANGE_RE = /^(\d+)-(\d+)$/;

/**
 * Below this width the sidebar always renders as the icon rail. Hiding it
 * entirely (the old breakpoint behavior) left a small window with no
 * navigation at all — this is a desktop app and the user sizes it freely.
 */
const RAIL_MEDIA = "(max-width: 760px)";

function readRailForced(): boolean {
  try { return window.matchMedia(RAIL_MEDIA).matches; } catch { return false; }
}
const HIDDEN_COLUMNS_KEY = "mlionix.roster.hiddenColumns";
const HIDDEN_COLUMNS_COOKIE = "mlionix_hidden_cols";
const PAGE_SIZE_KEY = "mlionix.roster.pageSize";
const PAGE_SIZE_COOKIE = "mlionix_page_size";

/** Tags are off until an operator asks for them — most rosters do not use them. */
const DEFAULT_HIDDEN_COLUMNS: ColumnKey[] = ["tags"];

function parseHiddenColumnsList(raw: unknown): Set<ColumnKey> {
  const known = new Set(COLUMNS.map((column) => column.key as string));
  return new Set(
    (Array.isArray(raw) ? raw : []).filter(
      (key) => typeof key === "string" && known.has(key) && key !== "action",
    ) as ColumnKey[],
  );
}

/** Roster layout preferences are a convenience: a hostile/empty store must not break the view. */
function readHiddenColumns(): Set<ColumnKey> {
  try {
    const stored = localStorage.getItem(HIDDEN_COLUMNS_KEY) ?? readCookieValue(HIDDEN_COLUMNS_COOKIE);
    if (stored === null) return new Set(DEFAULT_HIDDEN_COLUMNS);
    return parseHiddenColumnsList(JSON.parse(stored));
  } catch { return new Set(DEFAULT_HIDDEN_COLUMNS); }
}

function readSidebarCollapsed(): boolean {
  try { return localStorage.getItem(SIDEBAR_KEY) === "1"; } catch { return false; }
}

function readPageSize(): number {
  try {
    const raw = localStorage.getItem(PAGE_SIZE_KEY) ?? readCookieValue(PAGE_SIZE_COOKIE);
    if (raw === null) return PROFILE_PAGE_SIZE;
    const stored = Number(raw);
    return Number.isInteger(stored) && stored >= MIN_PAGE_SIZE && stored <= MAX_PAGE_SIZE ? stored : PROFILE_PAGE_SIZE;
  } catch { return PROFILE_PAGE_SIZE; }
}

function writeSetting(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* private mode / disabled storage */ }
}

const COLUMN_WIDTHS_KEY = "mlionix.roster.columnWidths";
const COLUMN_WIDTHS_COOKIE = "mlionix_col_widths";
const LAUNCH_INTERVAL_KEY = "mlionix.batchLaunch.interval";
const LAUNCH_INTERVAL_COOKIE = "mlionix_launch_interval";
const PROFILE_LABEL_MODE_KEY = "mlionix.profileWindow.labelMode";
const PROFILE_LABEL_MODE_COOKIE = "mlionix_profile_label_mode";

type ProfileLabelMode = "name" | "number";

function readProfileLabelMode(): ProfileLabelMode {
  try {
    const raw = localStorage.getItem(PROFILE_LABEL_MODE_KEY) ?? readCookieValue(PROFILE_LABEL_MODE_COOKIE);
    return raw === "number" ? "number" : "name";
  } catch { return "name"; }
}

function readCookieValue(name: string): string | null {
  try {
    const match = document.cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
    return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
  } catch { return null; }
}

function writeCookieValue(name: string, value: string): void {
  try {
    document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax`;
  } catch {}
}

function readColumnWidths(): Record<string, number> {
  try {
    const raw = localStorage.getItem(COLUMN_WIDTHS_KEY) ?? readCookieValue(COLUMN_WIDTHS_COOKIE);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 30 && v <= 1200) {
        clean[k] = clampColumnWidth(k, v);
      }
    }
    return clean;
  } catch { return {}; }
}

function saveColumnWidths(widths: Record<string, number>): void {
  const json = JSON.stringify(widths);
  writeSetting(COLUMN_WIDTHS_KEY, json);
  writeCookieValue(COLUMN_WIDTHS_COOKIE, json);
  void saveUiPreferences({ columnWidths: widths });
}

function readLaunchInterval(): number {
  try {
    const raw = localStorage.getItem(LAUNCH_INTERVAL_KEY) ?? readCookieValue(LAUNCH_INTERVAL_COOKIE);
    if (raw === null) return 1;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 && n <= 600 ? n : 1;
  } catch { return 1; }
}

function saveLaunchInterval(seconds: number): void {
  const str = String(seconds);
  writeSetting(LAUNCH_INTERVAL_KEY, str);
  writeCookieValue(LAUNCH_INTERVAL_COOKIE, str);
  void saveUiPreferences({ launchInterval: seconds });
}

const CLOUD_DIAGNOSTIC_LABELS: Record<CloudDiagnosticEvent["type"], string> = {
  open_started: "Cloud open started",
  cloud_registered: "Cloud session registered",
  browser_started: "CloakBrowser started",
  browser_launch_preflight_failed: "Browser profile preparation failed",
  browser_launch_mode_conflict_failed: "Browser was already starting in another mode",
  browser_launch_binary_verification_failed: "Browser runtime verification failed",
  browser_launch_profile_directory_failed: "Browser profile folder could not be prepared",
  browser_launch_relay_setup_failed: "Proxy relay setup failed",
  browser_launch_process_spawn_failed: "CloakBrowser process could not start",
  browser_launch_cdp_readiness_failed: "CloakBrowser debugging connection was not ready",
  session_restore_started: "Session restore started",
  session_restore_completed: "Session restore completed",
  session_restore_unclassified_failed: "Session restore failed before classification",
  session_restore_invalid_bundle_failed: "Session data was invalid",
  session_restore_invalid_bundle_timeout: "Session data validation timed out",
  session_restore_connect_failed: "Browser connection failed",
  session_restore_connect_timeout: "Browser connection timed out",
  session_restore_context_failed: "Persistent browser context was unavailable",
  session_restore_context_timeout: "Persistent browser context timed out",
  session_restore_origin_storage_failed: "Website storage restore failed",
  session_restore_origin_storage_timeout: "Website storage restore timed out",
  session_restore_cookie_clear_failed: "Cookie clear failed",
  session_restore_cookie_clear_timeout: "Cookie clear timed out",
  session_restore_cookie_add_failed: "Cookie restore failed",
  session_restore_cookie_add_timeout: "Cookie restore timed out",
  session_restore_navigation_failed: "Startup navigation failed",
  session_restore_navigation_timeout: "Startup navigation timed out",
  session_restore_disconnect_failed: "Browser connection cleanup failed",
  session_restore_disconnect_timeout: "Browser connection cleanup timed out",
  open_running: "Cloud profile is running",
  open_failed: "Cloud profile open failed",
  close_started: "Cloud close started",
  session_captured: "Session captured",
  browser_stopped: "CloakBrowser stopped",
  session_synced: "Session synchronized",
  checkpoint_saved: "Session checkpoint saved",
  checkpoint_unchanged: "Session checkpoint unchanged",
  checkpoint_capture_failed: "Session checkpoint capture failed",
  checkpoint_invalid: "Session checkpoint was invalid",
  manual_stop_detected: "Manual browser close detected",
  session_sync_pending: "Session synchronization is pending",
  dirty_monitor_unavailable: "Fast session monitoring is unavailable",
  cloud_registration_released: "Cloud session registration released",
  cleanup_retained: "Browser or recovery state was retained",
  heartbeat_failed: "Cloud heartbeat failed",
  heartbeat_terminal_conflict: "Cloud lease ended after a version conflict",
  heartbeat_terminal_access_ended: "Cloud lease ended after access was revoked",
  no_page_observed: "Browser has no visible page",
  no_page_close_requested: "Browser close requested after pages disappeared",
  browser_death_confirmed: "Browser process exit confirmed",
  browser_teardown_unconfirmed: "Browser teardown could not be confirmed",
  session_sync_conflict: "Session synchronization has a terminal conflict",
  access_ended: "Cloud access ended",
  parked_session_restored: "Saved session restored to Cloud",
  checkpoint_uploaded: "Open session saved to Cloud",
  checkpoint_upload_failed: "Open session could not be saved to Cloud",
};

function cloudDiagnosticFailed(type: CloudDiagnosticEvent["type"]): boolean {
  return type.includes("failed") || type.includes("timeout") || type === "checkpoint_invalid"
    || type === "session_sync_pending" || type === "session_sync_conflict"
    || type === "cleanup_retained" || type === "heartbeat_terminal_conflict"
    || type === "heartbeat_terminal_access_ended" || type === "no_page_close_requested"
    || type === "browser_teardown_unconfirmed" || type === "access_ended";
}

/**
 * Stroke-icon set (16px grid, 1.7 stroke) used everywhere a control needs a
 * glyph. Inline so the dashboard ships no icon font or sprite request, and one
 * `.icon` rule in styles.css controls size and color for all of them.
 */
const ICONS = {
  plus: <path d="M12 5v14M5 12h14" />,
  import: <><path d="M12 3v12" /><path d="M8 11l4 4 4-4" /><path d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" /></>,
  /* Pulling a file INTO the app. A bare download tray reads as "save to disk",
     which is the opposite of what the import control does. */
  fileImport: <><path d="M15 2H7a2 2 0 00-2 2v16a2 2 0 002 2h10a2 2 0 002-2V6z" /><path d="M14 2v4a2 2 0 002 2h3" /><path d="M12 18v-7" /><path d="M9 14l3-3 3 3" /></>,
  export: <><path d="M12 15V3" /><path d="M8 7l4-4 4 4" /><path d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></>,
  close: <path d="M18 6L6 18M6 6l12 12" />,
  refresh: <><path d="M20 11a8 8 0 10-2.3 5.7" /><path d="M20 4v7h-7" /></>,
  chevronRight: <path d="M9 6l6 6-6 6" />,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  chevronLeft: <path d="M15 6l-6 6 6 6" />,
  sort: <path d="M8 9l4-4 4 4M8 15l4 4 4-4" />,
  sortUp: <path d="M7 14l5-5 5 5" />,
  sortDown: <path d="M7 10l5 5 5-5" />,
  profiles: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M8 9v11" /></>,
  folder: <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />,
  folders: <><path d="M8 17a2 2 0 01-2-2V5a2 2 0 012-2h2.88a2 2 0 011.41.59l.71.7A2 2 0 0014.41 5H18a2 2 0 012 2v8a2 2 0 01-2 2z" /><path d="M2 8v11a2 2 0 002 2h14" /></>,
  puzzle: <path d="M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z" />,
  logs: <><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>,
  user: <><circle cx="12" cy="8" r="3.6" /><path d="M5 20c.6-4 3-6 7-6s6.4 2 7 6" /></>,
  settings: <><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></>,
  columns: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16M15 4v16" /></>,
  play: <path d="M7 4.5l12 7.5-12 7.5z" />,
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" />,
  power: <><path d="M12 3v9" /><path d="M6.5 6.5a8 8 0 1011 0" /></>,
  trash: <><path d="M4 7h16M10 7V5a1 1 0 011-1h2a1 1 0 011 1v2" /><path d="M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12" /></>,
  edit: <><path d="M4 20h4L20 8a2.8 2.8 0 10-4-4L4 16z" /><path d="M14 6l4 4" /></>,
  move: <><path d="M4 20h13a3 3 0 003-3v-6a2 2 0 00-2-2h-7.5a2 2 0 01-1.6-.8L7.6 5.8A2 2 0 006 5H4a2 2 0 00-2 2v11a2 2 0 002 2z" /><path d="M9 14h6M13 11.5l2.5 2.5L13 16.5" /></>,
  raise: <><rect x="8" y="3" width="13" height="13" rx="2" /><path d="M16 16v3a2 2 0 01-2 2H5a2 2 0 01-2-2v-9a2 2 0 012-2h3" /></>,
  key: <><circle cx="8" cy="12" r="4" /><path d="M12 12h9M18 12v3M15.5 12v2.5" /></>,
  fingerprint: <><path d="M7 11a5 5 0 0110 0v2a9 9 0 01-1.5 5" /><path d="M10 11a2 2 0 014 0v2a12 12 0 01-2.5 7" /><path d="M4.5 15a14 14 0 00.5-4 7 7 0 0114 0" /></>,
  cookie: <><circle cx="12" cy="12" r="9" /><circle cx="8.5" cy="10" r="1" /><circle cx="13.5" cy="15" r="1" /><circle cx="16" cy="9" r="1" /></>,
  more: <><circle cx="6" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="18" cy="12" r="1.4" /></>,
  alert: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5M12 16.2v.3" /></>,
  warning: <><path d="M10.3 4.2L2.8 17a2 2 0 001.7 3h15a2 2 0 001.7-3L13.7 4.2a2 2 0 00-3.4 0z" /><path d="M12 9.5v4M12 17v.3" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  activity: <path d="M3 12h4l3 8 4-16 3 8h4" />,
  lock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 118 0v3" /></>,
  cloud: <path d="M7.5 19a4.5 4.5 0 01-.4-9 6 6 0 0111.4 1.6A3.9 3.9 0 0117.5 19z" />,
  laptop: <><rect x="4" y="5" width="16" height="11" rx="2" /><path d="M2 20h20" /></>,
  hash: <path d="M9 4L7 20M17 4l-2 16M4 9h16M3 15h16" />,
  window: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18" /></>,
  file: <><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" /><path d="M14 3v5h5" /></>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 012-2h8" /></>,
  filter: <path d="M4 5h16l-6 7v6l-4 2v-8z" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  moon: <path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z" />,
  agent: <><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></>,
  services: <><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>,
  synchronizer: <><rect x="3" y="4" width="8" height="7" rx="1.5" /><rect x="13" y="4" width="8" height="7" rx="1.5" /><rect x="3" y="13" width="8" height="7" rx="1.5" /><path d="M14 16.5h6M18 14.5l2 2-2 2" /></>,
  clearCache: <><path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" /><path d="M22 21H7" /><path d="m5 11 9 9" /></>,
  robot: <><path d="M12 3v3" /><circle cx="12" cy="3" r="1" /><rect x="4" y="7" width="16" height="12" rx="3" /><circle cx="9.5" cy="12" r="1.2" /><circle cx="14.5" cy="12" r="1.2" /><path d="M9 15.5h6M2 12h2M20 12h2" /></>,
  rpa: <><rect x="3" y="4" width="6" height="6" rx="1.5" /><rect x="15" y="4" width="6" height="6" rx="1.5" /><rect x="9" y="14" width="6" height="6" rx="1.5" /><path d="M9 7h6M12 10v4" /></>,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.4 9.1a2.7 2.7 0 015.3.7c0 1.8-2.7 2.2-2.7 3.7" /><path d="M12 16.8v.3" /></>,
  palette: <><circle cx="13.5" cy="6.5" r=".9" fill="currentColor" stroke="none" /><circle cx="17.5" cy="10.5" r=".9" fill="currentColor" stroke="none" /><circle cx="8.5" cy="7.5" r=".9" fill="currentColor" stroke="none" /><circle cx="6.5" cy="12.5" r=".9" fill="currentColor" stroke="none" /><path d="M12 3a9 9 0 100 18 1.8 1.8 0 001.8-1.8c0-.5-.2-.9-.5-1.2-.3-.3-.4-.7-.4-1.2a1.8 1.8 0 011.8-1.8H17a4 4 0 004-4c0-4.4-4-8-9-8z" /></>,
  /* Theme switch button (top-right): the user-supplied Icons8 PNG itself, used as an alpha mask over currentColor, so the pixels match the original exactly and the colour follows the theme. */
  themeSwitch: <><defs><mask id="themeSwitchMask"><image href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADIAAAAyCAYAAAAeP4ixAAAB/0lEQVR42u3YT29NQRjH8c+VCloR/7ZILWvBTqoiqQix8A5suhHRSOxseQF2YlG0SrqSWEhsiNCFRNiQiGDVih0SQgmqj0Wnyc3JTXvv6W17UvNLZjFznjNzvvPMzDPnqUWE1aA1VokySAbJIPOro8Q7G3EWx7EBz3EDz1YSpNbi8bsd4+hp8OwlhjCGr8tOEhGtlOFYWFPJrrfFvhdVWvHINnzA+hbm6U1adtfwuSoeOVeY+W8RcT8ifjbhpR8RMRoRfVXwyCvsqavfxdW04XvRj31N9PMWI7iOT8u92Q/gSaFtEO8LbTtwGEexaYE+f6XJGMJDxHKADGOgrv4a5+exX4v9OIa9qC3Q/7s0xjA+LhVIDZfQlWa5Aw/wtMkxduIEtta1zeA7pht46U464mMp40i+omSQNt+1urGr5N1sMZrGRCqLCoi7I2I8Vl6PIqK7bEDcjBfJE1XQZAq4X1rdI2cqBCF9y+kye6SvwRn/p00f1VmYxCn8bmC3LtnO6WAZkM5CfQT32gRyJV1n5jSA2w3sBnG5rt6V40gGySAZJINkkAySQTJIBskg/0XyYaZQ78HfNo1b/K84gi1N/NzNlAEp5nUPpbIUOtWk3USZpTVawRV0swzIY1ysEMQFsznhhmom99uPk2aT0SuhSdyaD6JZkHz8ZpAMkkGqo3+XVmFQeseAcAAAAABJRU5ErkJggg==" x="0" y="0" width="24" height="24" /></mask></defs><rect x="0" y="0" width="24" height="24" fill="currentColor" stroke="none" mask="url(#themeSwitchMask)" /></>,
  /* Per-profile Add cookies button (behind the launch button): traced from user-supplied figure 2 (bitten cookie + plus), thickened to match the 1.7 stroke of the other icons. */
  /* Left-nav Window Synchronizer button: two rounded-corner rectangles exchanging arrows (v1 with larger corner radius). */
  synchronizerAlt: <><rect x="3" y="4" width="10" height="8" rx="3" /><rect x="11" y="12" width="10" height="8" rx="3" /><path d="M14 8h4M17 6l2 2-2 2" /><path d="M10 16H6M7 14l-2 2 2 2" /></>,
} as const;

type IconName = keyof typeof ICONS;

function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg className={className ? `icon ${className}` : "icon"} viewBox="0 0 24 24" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

/**
 * Close a popover on outside click or Escape. The returned ref goes on the
 * wrapper holding BOTH the trigger and the panel, so clicking the trigger again
 * toggles it instead of closing and immediately reopening.
 */
function useDismiss<T extends HTMLElement>(open: boolean, close: () => void) {
  const ref = useRef<T>(null);
  const onClose = useRef(close);
  onClose.current = close;
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose.current();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose.current(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return ref;
}

/**
 * The number an operator sees for a profile: their custom NO. when set, else the
 * store serial, else the row's position. Mirrors profileDisplayNo in launcher.ts
 * so the roster, the browser window title and the identity bookmark agree.
 */
function displayNo(profile: UiProfile, fallbackIndex: number): { value: string; custom: boolean } {
  const custom = (profile.customNo ?? "").trim();
  if (custom) return { value: custom, custom: true };
  if (profile.serial != null) return { value: String(profile.serial), custom: false };
  return { value: String(fallbackIndex + 1), custom: false };
}

/**
 * Whether this profile's last measured fingerprint still matches the one its
 * import claimed. Renders nothing when there is no attestation to check
 * against — "unknown" must not look like "verified".
 */
const FingerprintBadge = memo(function FingerprintBadge({ p }: { p: UiProfile }) {
  const v = p.fpVerdict;
  if (!v) return null;
  if (v.verdict === "match") {
    return (
      <span className="fpbadge ok">
        verified
      </span>
    );
  }
  return (
    <span className="fpbadge warn">
      identity changed
    </span>
  );
});

const StatusDot = memo(function StatusDot({ running }: { running: boolean }) {
  return <span className={`dot ${running ? "on" : ""}`} />;
});

/** Morphs smoothly between an action glyph (play/stop) and a fine spinner without changing button width. */
function LifecycleIcon({ icon, spinning }: { icon: "play" | "stop"; spinning: boolean }) {
  return (
    <span className={`lifecycle-icon${spinning ? " spinning" : ""}`} aria-hidden="true">
      <span className="lifecycle-glyph"><Icon name={icon} className="sm" /></span>
      <span className="lifecycle-spinner" />
    </span>
  );
}

function HealthSources({ sources }: { sources: HealthSource[] }) {
  if (sources.length === 0) return <div className="health-sources none">No health nodes</div>;
  return (
    <div className="health-sources" aria-label="Automation node freshness">
      {sources.map((source) => (
        <span
          key={source.sourceId}
          className={`health-source${source.stale ? " stale" : ""}`}
          title={`Last snapshot ${new Date(source.lastSnapshotAt).toLocaleString()}`}
        >
          <Icon name="activity" className="sm" />
          {source.sourceId} · {source.stale ? "stale" : "fresh"} · {new Date(source.lastSnapshotAt).toLocaleTimeString()}
        </span>
      ))}
    </div>
  );
}

/**
 * Real brand marks for the platforms a profile can target. A letter in a colored
 * box reads as a placeholder; the actual logo is what makes a row scannable at a
 * glance. Paths are the official single-color marks on a 24x24 grid, filled (not
 * stroked) — see .brandmark in styles.css. Tile colors live in CSS as .pm-*.
 */
const PLATFORM_MARKS: Record<string, { key: string; path: string }> = {
  "x.com": {
    key: "x",
    path: "M18.9 1.153h3.682l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.153h7.594l5.243 6.932ZM17.61 20.644h2.04L6.486 3.24H4.298Z",
  },
  "telegram.org": {
    key: "telegram",
    path: "M23.91 3.79 20.3 20.84c-.25 1.21-.98 1.5-1.99.93l-5.49-4.05-2.65 2.55c-.3.3-.55.55-1.12.55l.4-5.63 10.24-9.25c.45-.4-.1-.62-.69-.22L6.44 13.09.2 11.14c-1.36-.42-1.38-1.36.28-2.01L22.17 1.8c1.13-.42 2.12.26 1.74 1.99Z",
  },
  "instagram.com": {
    key: "instagram",
    path: "M12 0C8.74 0 8.33.01 7.05.07 5.78.13 4.9.33 4.14.63a5.9 5.9 0 0 0-2.13 1.38A5.9 5.9 0 0 0 .63 4.14C.33 4.9.13 5.78.07 7.05.01 8.33 0 8.74 0 12s.01 3.67.07 4.95c.06 1.27.26 2.15.56 2.91a5.9 5.9 0 0 0 1.38 2.13 5.9 5.9 0 0 0 2.13 1.38c.76.3 1.64.5 2.91.56C8.33 23.99 8.74 24 12 24s3.67-.01 4.95-.07c1.27-.06 2.15-.26 2.91-.56a5.9 5.9 0 0 0 2.13-1.38 5.9 5.9 0 0 0 1.38-2.13c.3-.76.5-1.64.56-2.91.06-1.28.07-1.69.07-4.95s-.01-3.67-.07-4.95c-.06-1.27-.26-2.15-.56-2.91a5.9 5.9 0 0 0-1.38-2.13A5.9 5.9 0 0 0 19.86.63c-.76-.3-1.64-.5-2.91-.56C15.67.01 15.26 0 12 0Zm0 2.16c3.2 0 3.58.01 4.85.07 1.17.05 1.8.25 2.23.41.56.22.96.48 1.38.9.42.42.68.82.9 1.38.16.42.36 1.06.41 2.23.06 1.27.07 1.65.07 4.85s-.01 3.58-.07 4.85c-.05 1.17-.25 1.8-.41 2.23-.22.56-.48.96-.9 1.38-.42.42-.82.68-1.38.9-.42.16-1.06.36-2.23.41-1.27.06-1.65.07-4.85.07s-3.58-.01-4.85-.07c-1.17-.05-1.8-.25-2.23-.41a3.7 3.7 0 0 1-1.38-.9 3.7 3.7 0 0 1-.9-1.38c-.16-.42-.36-1.06-.41-2.23-.06-1.27-.07-1.65-.07-4.85s.01-3.58.07-4.85c.05-1.17.25-1.8.41-2.23.22-.56.48-.96.9-1.38.42-.42.82-.68 1.38-.9.42-.16 1.06-.36 2.23-.41C8.42 2.17 8.8 2.16 12 2.16Zm0 3.68a6.16 6.16 0 1 0 0 12.32 6.16 6.16 0 0 0 0-12.32ZM12 16a4 4 0 1 1 0-8 4 4 0 0 1 0 8Zm7.85-10.4a1.44 1.44 0 1 1-2.88 0 1.44 1.44 0 0 1 2.88 0Z",
  },
  "facebook.com": {
    key: "facebook",
    path: "M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.09 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.25h3.33l-.53 3.49h-2.8V24C19.61 23.09 24 18.1 24 12.07Z",
  },
  "tiktok.com": {
    key: "tiktok",
    path: "M12.53.02C13.84 0 15.14.01 16.44 0c.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07Z",
  },
  "linkedin.com": {
    key: "linkedin",
    path: "M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28ZM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13Zm1.78 13.02H3.56V9h3.56v11.45ZM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0Z",
  },
  "reddit.com": {
    key: "reddit",
    path: "M12 0C5.37 0 0 5.37 0 12s5.37 12 12 12 12-5.37 12-12S18.63 0 12 0Zm6.07 6.53a1.4 1.4 0 0 1 1.4 1.4 1.4 1.4 0 0 1-.83 1.28c.02.15.03.3.03.45 0 2.87-3.44 5.2-7.67 5.2s-7.67-2.33-7.67-5.2c0-.16.01-.31.03-.46a1.4 1.4 0 1 1 1.58-2.28 7.6 7.6 0 0 1 4.1-1.31l.78-3.66a.34.34 0 0 1 .4-.26l2.6.55a1 1 0 1 1-.14.67l-2.24-.48-.7 3.3c1.5.06 2.9.5 4.05 1.2a1.4 1.4 0 0 1 1.28-.8ZM8.1 10.42a1.16 1.16 0 1 0 0 2.32 1.16 1.16 0 0 0 0-2.32Zm7.8 0a1.16 1.16 0 1 0 0 2.32 1.16 1.16 0 0 0 0-2.32Zm-7.6 4.9a.34.34 0 0 0-.24.58c.98.98 2.53 1.46 3.94 1.46s2.96-.48 3.94-1.46a.34.34 0 0 0-.48-.48c-.78.78-2.1 1.18-3.46 1.18s-2.68-.4-3.46-1.18a.34.34 0 0 0-.24-.1Z",
  },
  "youtube.com": {
    key: "youtube",
    path: "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z",
  },
  "threads.com": {
    key: "threads",
    path: "M18.263 11.097c-.03-3.486-1.92-5.586-5.111-5.586-2.13 0-3.922.963-4.863 2.499l2.062 1.438c.535-.843 1.272-1.543 2.628-1.543 1.528 0 2.318.85 2.544 2.431a15 15 0 0 0-2.236-.173c-4.125 0-6.068 1.867-6.068 4.336s1.943 3.99 4.804 3.99c3.139 0 5.013-2.115 5.781-4.735.798.361 1.348 1.204 1.348 2.47 0 3.387-3.907 5.232-7.22 5.232-4.885 0-8.077-3.207-8.077-8.424 0-6.392 4.223-10.487 9.9-10.487 3.808 0 5.69 1.671 6.97 3.914l2.108-1.475C21.44 2.078 18.331 0 13.663 0 6.227 0 1.168 5.277 1.168 12.934c0 7 4.953 11.066 10.856 11.066 4.878 0 9.809-2.846 9.809-7.716 0-2.545-1.46-4.231-3.569-5.187m-6.33 4.855c-1.077 0-2.026-.512-2.026-1.453 0-1.483 1.822-1.934 3.606-1.934.678 0 1.34.045 1.927.173-.422 1.927-1.671 3.215-3.508 3.214Z",
  },
  "pinterest.com": {
    key: "pinterest",
    path: "M12.017 0C5.396 0 .029 5.367.029 11.987c0 5.079 3.158 9.417 7.618 11.162-.105-.949-.199-2.403.041-3.439.219-.937 1.406-5.957 1.406-5.957s-.359-.72-.359-1.781c0-1.663.967-2.911 2.168-2.911 1.024 0 1.518.769 1.518 1.688 0 1.029-.653 2.567-.992 3.992-.285 1.193.6 2.165 1.775 2.165 2.128 0 3.768-2.245 3.768-5.487 0-2.861-2.063-4.869-5.008-4.869-3.41 0-5.409 2.562-5.409 5.199 0 1.033.394 2.143.889 2.741.099.12.112.225.085.345-.09.375-.293 1.199-.334 1.363-.053.225-.172.271-.401.165-1.495-.69-2.433-2.878-2.433-4.646 0-3.776 2.748-7.252 7.92-7.252 4.158 0 7.392 2.967 7.392 6.923 0 4.135-2.607 7.462-6.233 7.462-1.214 0-2.354-.629-2.758-1.379l-.749 2.848c-.269 1.045-1.004 2.352-1.498 3.146 1.123.345 2.306.535 3.55.535 6.607 0 11.985-5.365 11.985-11.987C23.97 5.39 18.592.026 11.985.026L12.017 0z",
  },
  "snapchat.com": {
    key: "snapchat",
    path: "M12.206.793c.99 0 4.347.276 5.93 3.821.529 1.193.403 3.219.299 4.847l-.003.06c-.012.18-.022.345-.03.51.075.045.203.09.401.09.3-.016.659-.12 1.033-.301.165-.088.344-.104.464-.104.182 0 .359.029.509.09.45.149.734.479.734.838.015.449-.39.839-1.213 1.168-.089.029-.209.075-.344.119-.45.135-1.139.36-1.333.81-.09.224-.061.524.12.868l.015.015c.06.136 1.526 3.475 4.791 4.014.255.044.435.27.42.509 0 .075-.015.149-.045.225-.24.569-1.273.988-3.146 1.271-.059.091-.12.375-.164.57-.029.179-.074.36-.134.553-.076.271-.27.405-.555.405h-.03c-.135 0-.313-.031-.538-.074-.36-.075-.765-.135-1.273-.135-.3 0-.599.015-.913.074-.6.104-1.123.464-1.723.884-.853.599-1.826 1.288-3.294 1.288-.06 0-.119-.015-.18-.015h-.149c-1.468 0-2.427-.675-3.279-1.288-.599-.42-1.107-.779-1.707-.884-.314-.045-.629-.074-.928-.074-.54 0-.958.089-1.272.149-.211.043-.391.074-.54.074-.374 0-.523-.224-.583-.42-.061-.192-.09-.389-.135-.567-.046-.181-.105-.494-.166-.57-1.918-.222-2.95-.642-3.189-1.226-.031-.063-.052-.15-.055-.225-.015-.243.165-.465.42-.509 3.264-.54 4.73-3.879 4.791-4.02l.016-.029c.18-.345.224-.645.119-.869-.195-.434-.884-.658-1.332-.809-.121-.029-.24-.074-.346-.119-1.107-.435-1.257-.93-1.197-1.273.09-.479.674-.793 1.168-.793.146 0 .27.029.383.074.42.194.789.3 1.104.3.234 0 .384-.06.465-.105l-.046-.569c-.098-1.626-.225-3.651.307-4.837C7.392 1.077 10.739.807 11.727.807l.419-.015h.06z",
  },
  "discord.com": {
    key: "discord",
    path: "M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z",
  },
  "twitch.tv": {
    key: "twitch",
    path: "M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z",
  },
  "gmail.com": {
    key: "gmail",
    path: "M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z",
  },
  "amazon.com": {
    key: "amazon",
    path: "M.045 18.02c.072-.116.187-.124.348-.022 3.636 2.11 7.594 3.166 11.87 3.166 2.852 0 5.668-.533 8.447-1.595l.315-.14c.138-.06.234-.1.293-.13.226-.088.39-.046.525.13.12.174.09.336-.12.48-.256.19-.6.41-1.006.654-1.244.743-2.64 1.316-4.185 1.726a17.617 17.617 0 01-10.951-.577 17.88 17.88 0 01-5.43-3.35c-.1-.074-.151-.15-.151-.22 0-.047.021-.09.051-.13zm6.565-6.218c0-1.005.247-1.863.743-2.577.495-.71 1.17-1.25 2.04-1.615.796-.335 1.756-.575 2.912-.72.39-.046 1.033-.103 1.92-.174v-.37c0-.93-.105-1.558-.3-1.875-.302-.43-.78-.65-1.44-.65h-.182c-.48.046-.896.196-1.246.46-.35.27-.575.63-.675 1.096-.06.3-.206.465-.435.51l-2.52-.315c-.248-.06-.372-.18-.372-.39 0-.046.007-.09.022-.15.247-1.29.855-2.25 1.82-2.88.976-.616 2.1-.975 3.39-1.05h.54c1.65 0 2.957.434 3.888 1.29.135.15.27.3.405.48.12.165.224.314.283.45.075.134.15.33.195.57.06.254.105.42.135.51.03.104.062.3.076.615.01.313.02.493.02.553v5.28c0 .376.06.72.165 1.036.105.313.21.54.315.674l.51.674c.09.136.136.256.136.36 0 .12-.06.226-.18.314-1.2 1.05-1.86 1.62-1.963 1.71-.165.135-.375.15-.63.045a6.062 6.062 0 01-.526-.496l-.31-.347a9.391 9.391 0 01-.317-.42l-.3-.435c-.81.886-1.603 1.44-2.4 1.665-.494.15-1.093.227-1.83.227-1.11 0-2.04-.343-2.76-1.034-.72-.69-1.08-1.665-1.08-2.94l-.05-.076zm3.753-.438c0 .566.14 1.02.425 1.364.285.34.675.512 1.155.512.045 0 .106-.007.195-.02.09-.016.134-.023.166-.023.614-.16 1.08-.553 1.424-1.178.165-.28.285-.58.36-.91.09-.32.12-.59.135-.8.015-.195.015-.54.015-1.005v-.54c-.84 0-1.484.06-1.92.18-1.275.36-1.92 1.17-1.92 2.43l-.035-.02zm9.162 7.027c.03-.06.075-.11.132-.17.362-.243.714-.41 1.05-.5a8.094 8.094 0 011.612-.24c.14-.012.28 0 .41.03.65.06 1.05.168 1.172.33.063.09.099.228.099.39v.15c0 .51-.149 1.11-.424 1.8-.278.69-.664 1.248-1.156 1.68-.073.06-.14.09-.197.09-.03 0-.06 0-.09-.012-.09-.044-.107-.12-.064-.24.54-1.26.806-2.143.806-2.64 0-.15-.03-.27-.087-.344-.145-.166-.55-.257-1.224-.257-.243 0-.533.016-.87.046-.363.045-.7.09-1 .135-.09 0-.148-.014-.18-.044-.03-.03-.036-.047-.02-.077 0-.017.006-.03.02-.063v-.06z",
  },
  "ebay.com": {
    key: "ebay",
    path: "M6.056 12.132v-4.92h1.2v3.026c.59-.703 1.402-.906 2.202-.906 1.34 0 2.828.904 2.828 2.855 0 .233-.015.457-.06.668.24-.953 1.274-1.305 2.896-1.344.51-.018 1.095-.018 1.56-.018v-.135c0-.885-.556-1.244-1.53-1.244-.72 0-1.245.3-1.305.81h-1.275c.136-1.29 1.5-1.62 2.686-1.62 1.064 0 1.995.27 2.415 1.02l-.436-.84h1.41l2.055 4.125 2.055-4.126H24l-3.72 7.305h-1.346l1.07-2.04-2.33-4.38c.13.255.2.555.2.93v2.46c0 .346.01.69.04 1.005H16.8a6.543 6.543 0 01-.046-.765c-.603.734-1.32.96-2.32.96-1.48 0-2.272-.78-2.272-1.695 0-.15.015-.284.037-.405-.3 1.246-1.36 2.086-2.767 2.086-.87 0-1.694-.315-2.2-.93 0 .24-.015.494-.04.734h-1.18c.02-.39.04-.855.04-1.245v-1.05h-4.83c.065 1.095.818 1.74 1.853 1.74.718 0 1.355-.3 1.568-.93h1.24c-.24 1.29-1.61 1.725-2.79 1.725C.95 15.009 0 13.822 0 12.232c0-1.754.982-2.91 3.116-2.91 1.688 0 2.93.886 2.94 2.806v.005zm9.137.183c-1.095.034-1.77.233-1.77.95 0 .465.36.97 1.305.97 1.26 0 1.935-.69 1.935-1.814v-.13c-.45 0-.99.006-1.484.022h.012zm-6.06 1.875c1.11 0 1.876-.806 1.876-2.02s-.768-2.02-1.893-2.02c-1.11 0-1.89.806-1.89 2.02s.765 2.02 1.875 2.02h.03zm-4.35-2.514c-.044-1.125-.854-1.546-1.725-1.546-.944 0-1.694.474-1.815 1.546z",
  },
  "etsy.com": {
    key: "etsy",
    path: "M8.559 2.445c0-.325.033-.52.59-.52h7.465c1.3 0 2.02 1.11 2.54 3.193l.42 1.666h1.27c.23-4.728.43-6.784.43-6.784s-3.196.36-5.09.36H6.635L1.521.196v1.37l1.725.326c1.21.24 1.5.496 1.6 1.606 0 0 .11 3.27.11 8.64 0 5.385-.09 8.61-.09 8.61 0 .973-.39 1.333-1.59 1.573l-1.722.33V24l5.13-.165h8.55c1.935 0 6.39.165 6.39.165.105-1.17.75-6.48.855-7.064h-1.2l-1.284 2.91c-1.005 2.28-2.476 2.445-4.11 2.445h-4.906c-1.63 0-2.415-.64-2.415-2.05V12.8s3.62 0 4.79.096c.912.064 1.463.325 1.76 1.598l.39 1.695h1.41l-.09-4.278.192-4.305h-1.391l-.45 1.89c-.283 1.244-.48 1.47-1.754 1.6-1.666.17-4.815.14-4.815.14V2.45h-.05z",
  },
};

const KNOWN_PLATFORMS: { value: string; label: string }[] = [
  { value: "", label: "(none)" },
  { value: "x.com", label: "Twitter / X" },
  { value: "instagram.com", label: "Instagram" },
  { value: "facebook.com", label: "Facebook" },
  { value: "tiktok.com", label: "TikTok" },
  { value: "linkedin.com", label: "LinkedIn" },
  { value: "reddit.com", label: "Reddit" },
  { value: "telegram.org", label: "Telegram" },
  { value: "youtube.com", label: "YouTube" },
  { value: "threads.com", label: "Threads" },
  { value: "pinterest.com", label: "Pinterest" },
  { value: "snapchat.com", label: "Snapchat" },
  { value: "discord.com", label: "Discord" },
  { value: "twitch.tv", label: "Twitch" },
  { value: "gmail.com", label: "Gmail" },
  { value: "amazon.com", label: "Amazon" },
  { value: "ebay.com", label: "eBay" },
  { value: "etsy.com", label: "Etsy" },
];

const PlatformPill = memo(function PlatformPill({ platform }: { platform: string }) {
  if (!platform) return <span className="muted">—</span>;
  const known = KNOWN_PLATFORMS.find((candidate) => candidate.value === platform);
  const mark = PLATFORM_MARKS[platform];
  return (
    <span className="platform-pill">
      <span className={`glyph pm-${mark?.key ?? "other"}`}>
        {mark
          ? <svg className="brandmark" viewBox="0 0 24 24" aria-hidden="true"><path d={mark.path} /></svg>
          : platform.slice(0, 1).toUpperCase()}
      </span>
      {known?.label ?? platform}
    </span>
  );
});

function PageSizePicker({ value, onChange }: { value: number; onChange: (size: number) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => (PAGE_SIZES.includes(value) ? "" : String(value)));
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(PAGE_SIZES.includes(value) ? "" : String(value));
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, value]);

  const parsedDraft = Number(draft);
  const canApplyCustom = draft.trim().length > 0 && Number.isInteger(parsedDraft) && parsedDraft >= MIN_PAGE_SIZE;

  const commitCustom = () => {
    if (!canApplyCustom) return;
    const clamped = Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, Math.trunc(parsedDraft)));
    onChange(clamped);
    setOpen(false);
  };

  return (
    <div className="page-size-picker" ref={wrapRef}>
      <button
        type="button"
        className="select page-size-trigger"
        aria-label={t("Rows per page")}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {t("{size} / page", { size: value })}
      </button>
      {open && (
        <div className="page-size-menu" role="listbox" aria-label={t("Rows per page")}>
          {PAGE_SIZES.map((size) => (
            <button
              key={size}
              type="button"
              role="option"
              aria-selected={value === size}
              className={`page-size-opt${value === size ? " active" : ""}`}
              onClick={() => { onChange(size); setOpen(false); }}
            >
              <span>{t("{size} / page", { size })}</span>
              {value === size && <Icon name="check" className="sm" />}
            </button>
          ))}
          <div className="page-size-divider" />
          <form
            className="page-size-custom"
            onSubmit={(e) => { e.preventDefault(); commitCustom(); }}
          >
            <input
              type="text"
              inputMode="numeric"
              className="page-size-input"
              aria-label={t("Custom")}
              placeholder={t("Custom")}
              value={draft}
              maxLength={4}
              onChange={(e) => setDraft(e.target.value.replace(/\D/g, "").slice(0, 4))}
            />
            <span className="page-size-unit">{t("/ page")}</span>
            <button type="submit" className="page-size-go" disabled={!canApplyCustom}>
              {t("OK")}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

/**
 * Group selector used in every dialog: a styled <select> of existing groups
 * plus "➕ New group…", which flips to an inline text field so you can create a
 * group on the fly. Consistent with the other modal selects (no native datalist).
 */
function GroupPicker({ value, onChange, groups, allowCreate = true }: { value: string; onChange: (v: string) => void; groups: string[]; allowCreate?: boolean }) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  if (creating) {
    return (
      <div className="grouppick">
        <input autoFocus placeholder={t("New group name")} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="btn gp-back tip" data-tip={t("Pick an existing group")} title={t("Pick an existing group")} onClick={() => { setCreating(false); onChange(""); }}><Icon name="chevronLeft" /></button>
      </div>
    );
  }
  return (
    <select
      value={groups.includes(value) ? value : ""}
      onChange={(e) => {
        if (e.target.value === "__new__") { setCreating(true); onChange(""); }
        else onChange(e.target.value);
      }}
    >
      <option value="">{t("(ungrouped)")}</option>
      {groups.map((g) => <option key={g} value={g}>{g}</option>)}
      {allowCreate && <option value="__new__">{t("➕ New group…")}</option>}
    </select>
  );
}

function PlatformPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  const known = KNOWN_PLATFORMS.some((p) => p.value === value);
  const [creating, setCreating] = useState(false);
  if (creating || (!!value && !known)) {
    return (
      <div className="grouppick">
        <input autoFocus placeholder={t("new platform (e.g. linkedin.com)")} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="btn gp-back tip" data-tip={t("Pick a known platform")} title={t("Pick a known platform")} onClick={() => { setCreating(false); onChange(""); }}><Icon name="chevronLeft" /></button>
      </div>
    );
  }
  return (
    <select value={value} onChange={(e) => { if (e.target.value === "__new__") { setCreating(true); onChange(""); } else onChange(e.target.value); }}>
      {KNOWN_PLATFORMS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
      <option value="__new__">{t("➕ New platform…")}</option>
    </select>
  );
}

/**
 * Portal-anchored combobox used directly inside roster cells (`标签` and `分组`).
 * Renders its option menu in `document.body` so table overflow clipping and
 * `content-visibility: auto` never cut off the dropdown.
 */
function RosterComboEditor({
  placeholder,
  options,
  selectedValues,
  multi,
  allowCreate = true,
  allowClear = false,
  clearLabel,
  onSelectExisting,
  onCreateNew,
  onClear,
  onClose,
}: {
  placeholder: string;
  options: string[];
  selectedValues: string[];
  multi: boolean;
  allowCreate?: boolean;
  allowClear?: boolean;
  clearLabel?: string;
  onSelectExisting: (value: string) => Promise<void> | void;
  onCreateNew: (value: string) => Promise<void> | void;
  onClear?: () => Promise<void> | void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number; width: number; maxHeight: number; above: boolean } | null>(null);

  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();
  const filteredOptions = useMemo(
    () => (needle ? options.filter((item) => item.toLowerCase().includes(needle)) : options),
    [options, needle],
  );
  const exactExisting = useMemo(
    () => (trimmed ? options.find((item) => item.toLowerCase() === needle) ?? null : null),
    [options, trimmed, needle],
  );
  const canShowCreate = allowCreate && !!trimmed && !exactExisting;

  const updateCoords = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const width = Math.max(rect.width, 190);
    const left = Math.max(pad, Math.min(rect.left, window.innerWidth - width - pad));
    const spaceBelow = window.innerHeight - rect.bottom - pad;
    const spaceAbove = rect.top - pad;
    const above = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(240, above ? spaceAbove - 4 : spaceBelow - 4));
    const top = above ? rect.top - 4 : rect.bottom + 4;
    setCoords({ left, top, width, maxHeight, above });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updateCoords();
  }, [open, filteredOptions.length, canShowCreate, updateCoords]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      onClose();
    };
    const onScrollOrResize = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      if (open) updateCoords();
    };
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open, onClose, updateCoords]);

  const handleChooseExisting = async (value: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await onSelectExisting(value);
      if (multi) {
        setQuery("");
        inputRef.current?.focus();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCreate = async (value: string) => {
    if (saving || !value) return;
    setSaving(true);
    try {
      await onCreateNew(value);
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    if (saving || !onClear) return;
    setSaving(true);
    try {
      await onClear();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div ref={rootRef} className="roster-combo" onClick={(e) => e.stopPropagation()}>
      <input
        ref={inputRef}
        className="roster-combo-input"
        autoFocus
        disabled={saving}
        value={query}
        placeholder={placeholder}
        onChange={(e) => {
          setQuery(e.target.value);
          if (!open) setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            if (open) setOpen(false);
            else onClose();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (exactExisting) void handleChooseExisting(exactExisting);
            else if (canShowCreate) void handleCreate(trimmed);
            else if (filteredOptions.length === 1 && !multi) void handleChooseExisting(filteredOptions[0]!);
          }
        }}
      />
      <button
        type="button"
        className={`roster-combo-toggle${open ? " open" : ""}`}
        aria-label={t("Toggle options")}
        aria-expanded={open}
        disabled={saving}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
          inputRef.current?.focus();
        }}
      >
        <Icon name="chevronDown" className="sm" />
      </button>
      {open && coords && createPortal(
        <div
          ref={menuRef}
          className={`roster-combo-menu${coords.above ? " above" : ""}`}
          style={{
            left: coords.left,
            top: coords.top,
            minWidth: coords.width,
            maxHeight: coords.maxHeight,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {allowClear && !trimmed && onClear && (
            <button
              type="button"
              className={`roster-combo-opt muted-opt${selectedValues.length === 0 ? " active" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleClear()}
            >
              <span className="roster-combo-opt-label">{clearLabel ?? t("(ungrouped)")}</span>
              {selectedValues.length === 0 && <Icon name="check" className="sm" />}
            </button>
          )}
          {filteredOptions.map((item) => {
            const active = selectedValues.includes(item);
            return (
              <button
                key={item}
                type="button"
                className={`roster-combo-opt${active ? " active" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void handleChooseExisting(item)}
              >
                <span className="roster-combo-opt-label">{item}</span>
                {active && <Icon name="check" className="sm" />}
              </button>
            );
          })}
          {filteredOptions.length === 0 && !canShowCreate && (
            <div className="roster-combo-empty">{t("No saved items")}</div>
          )}
          {canShowCreate && (
            <button
              type="button"
              className="roster-combo-create"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleCreate(trimmed)}
            >
              + {t('Add "{name}"', { name: trimmed })}
            </button>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * Compact portal-anchored platform picker opened from the `平台` column's hover pencil.
 */
function PlatformQuickPopover({
  anchorRect,
  currentPlatform,
  onSelect,
  onClose,
}: {
  anchorRect: { left: number; top: number; bottom: number; width: number };
  currentPlatform: string;
  onSelect: (value: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);

  const trimmed = filter.trim();
  const needle = trimmed.toLowerCase();
  const knownChoices = useMemo(
    () => KNOWN_PLATFORMS.filter((item) => item.value !== ""),
    [],
  );
  const filtered = useMemo(
    () => (needle ? knownChoices.filter((item) => item.label.toLowerCase().includes(needle) || item.value.toLowerCase().includes(needle)) : knownChoices),
    [knownChoices, needle],
  );
  const exactKnown = useMemo(
    () => (trimmed ? knownChoices.find((item) => item.value.toLowerCase() === needle || item.label.toLowerCase() === needle) ?? null : null),
    [knownChoices, trimmed, needle],
  );

  const pad = 10;
  const menuWidth = 228;
  const left = Math.max(pad, Math.min(anchorRect.left, window.innerWidth - menuWidth - pad));
  const spaceBelow = window.innerHeight - anchorRect.bottom - pad;
  const spaceAbove = anchorRect.top - pad;
  const above = spaceBelow < 240 && spaceAbove > spaceBelow;
  const top = above ? Math.max(pad, anchorRect.top - 4) : anchorRect.bottom + 4;

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const pick = async (value: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await onSelect(value);
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      ref={menuRef}
      className={`platform-quick-pop${above ? " above" : ""}`}
      style={{ left, top, width: menuWidth }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="platform-quick-search">
        <input
          autoFocus
          disabled={saving}
          value={filter}
          placeholder={t("Search or enter platform…")}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && trimmed) {
              e.preventDefault();
              void pick(exactKnown ? exactKnown.value : trimmed);
            }
          }}
        />
      </div>
      <div className="platform-quick-list">
        {!needle && (
          <button
            type="button"
            className={`roster-combo-opt muted-opt${!currentPlatform ? " active" : ""}`}
            onClick={() => void pick("")}
          >
            <span className="roster-combo-opt-label">{t("(none)")}</span>
            {!currentPlatform && <Icon name="check" className="sm" />}
          </button>
        )}
        {filtered.map((item) => {
          const active = currentPlatform === item.value;
          return (
            <button
              key={item.value}
              type="button"
              className={`roster-combo-opt${active ? " active" : ""}`}
              onClick={() => void pick(item.value)}
            >
              <span className="roster-combo-opt-label">
                <PlatformPill platform={item.value} />
              </span>
              {active && <Icon name="check" className="sm" />}
            </button>
          );
        })}
        {trimmed && !exactKnown && (
          <button
            type="button"
            className="roster-combo-create"
            onClick={() => void pick(trimmed)}
          >
            + {t('Add "{name}"', { name: trimmed })}
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}

function ModeSwitchConfirmation({
  mode,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  mode: "local" | "cloud";
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const toLocal = mode === "local";
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal mode-confirm" role="dialog" aria-modal="true" aria-labelledby="mode-confirm-title" onClick={(event) => event.stopPropagation()}>
        <div className="modal-head" id="mode-confirm-title">{toLocal ? t("Switch to Local?") : t("Switch to Cloud?")}</div>
        <div className="modal-body">
          <p>
            {toLocal
              ? t("Cloud profiles will not appear until you switch back. Local mode does not contact MlioNix Cloud.")
              : t("Your Local profiles stay on this computer. MlioNix does not upload them to Cloud automatically.")}
          </p>
          <p className="hint">{t("MlioNix saves and closes active browsers, then restarts automatically.")}</p>
          {error && <div className="modal-err" role="alert">{error}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn ghost" type="button" disabled={busy} onClick={onCancel}>{t("Cancel")}</button>
          <button className="btn primary" type="button" disabled={busy} onClick={onConfirm}>
            {busy ? t("Switching…") : toLocal ? t("Switch to Local") : t("Switch to Cloud")}
          </button>
        </div>
      </div>
    </div>
  );
}

async function copyPlainText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("copy failed");
}

function CopyField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await copyPlainText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="fld grow">
      <span>{label}</span>
      {/* Copy sits inside the field rather than beside it: a separate bordered
          button per credential turned the dialog into a grid of grey boxes. */}
      <div className="inputwrap">
        <input value={value} onChange={(event) => onChange(event.target.value)} />
        <button
          type="button"
          className={`inline-action tip${copied ? " ok" : ""}`}
          data-tip={copied ? "Copied" : `Copy ${label.toLowerCase()}`}
          aria-label={`Copy ${label}`}
          onClick={copy}
        >
          <Icon name={copied ? "check" : "copy"} className="sm" />
        </button>
      </div>
    </div>
  );
}

const AUTOMATIC_FINGERPRINT_FIELDS = [
  ["User agent", "Automatic"],
  ["Browser version", "Automatic · latest installed"],
  ["GPU", "Automatic"],
  ["CPU", "Automatic"],
  ["RAM", "Automatic"],
  ["Fingerprint seed", "Automatic · unique and stable"],
  ["Timezone", "Stored · set from the proxy automatically"],
  ["Canvas / WebGL / audio", "Automatic"],
  ["WebRTC", "Automatic · proxy-aware"],
] as const;

// A template literal, so the translation key holds the same line breaks as the source.
const FINGERPRINT_EDIT_WARNING = `These settings work together. Changing them can create an inconsistent fingerprint, make your browser easier to detect, or trigger account verification. We recommend automatic settings. Custom changes are your responsibility.

Save fingerprint changes?`;

const CLOAKBROWSER_NOTE = "CloakBrowser profiles on one computer can be linked to each other. Use MlioNix Chromium or MlioNix Firefox for separate identities.";

function browserLabel(engine: "chromium" | "firefox", chromiumRuntime?: string): string {
  if (engine === "firefox") return "MlioNix Firefox";
  return chromiumRuntime ? "MlioNix Chromium" : "CloakBrowser";
}

function FingerprintSettings({
  engine,
  chromiumRuntime,
  screen,
  onScreenChange,
  platformOs,
  onPlatformOsChange,
  timezone,
  onTimezoneChange,
  locale,
  onLocaleChange,
  cores,
  onCoresChange,
  seed,
  onSeedChange,
  disabled = false,
  onUndo,
  hardware,
}: {
  engine: "chromium" | "firefox";
  chromiumRuntime?: string;
  screen: string;
  onScreenChange: (value: string) => void;
  platformOs: string;
  onPlatformOsChange?: (value: string) => void;
  timezone?: string;
  onTimezoneChange?: (value: string) => void;
  locale?: string;
  onLocaleChange?: (value: string) => void;
  cores?: string;
  onCoresChange?: (value: string) => void;
  seed?: string;
  onSeedChange?: (value: string) => void;
  disabled?: boolean;
  onUndo?: () => void;
  hardware?: { gpu?: string; cores?: number };
}) {
  const { t } = useTranslation();
  return (
    <details className="fingerprint-settings">
      <summary>
        <span>{t("Fingerprint settings")}</span>
        <span className="automatic-badge">{onTimezoneChange ? t("Advanced") : t("Automatic")}</span>
      </summary>
      <div className="fingerprint-grid">
        <label className="fld">
          <span>{t("Browser")}</span>
          <input value={browserLabel(engine, chromiumRuntime)} readOnly tabIndex={-1} className="ro" />
        </label>
        <label className="fld">
          <span>Screen</span>
          <input value={screen} disabled={disabled} placeholder={t("Automatic · e.g. 1920x1080")} onChange={(event) => onScreenChange(event.target.value)} />
        </label>
        <label className="fld">
          <span>{t("Operating system")}</span>
          {onPlatformOsChange ? (
            <select value={platformOs} disabled={disabled} onChange={(event) => onPlatformOsChange(event.target.value)}>
              <option value="">{t("Automatic — match this computer")}</option>
              <option value="windows">Windows</option>
              <option value="macos">macOS</option>
              <option value="linux">Linux</option>
            </select>
          ) : (
            <input value={{ windows: "Windows", macos: "macOS", linux: "Linux" }[platformOs] ?? "Automatic"} readOnly tabIndex={-1} className="ro" />
          )}
        </label>
        {onTimezoneChange && (
          <label className="fld">
            <span>{t("Timezone")}</span>
            <input value={timezone ?? ""} disabled={disabled} placeholder={t("Automatic · e.g. Europe/Paris")} onChange={(event) => onTimezoneChange(event.target.value)} />
          </label>
        )}
        {onLocaleChange && (
          <label className="fld">
            <span>{t("Language")}</span>
            <input value={locale ?? ""} disabled={disabled} placeholder={t("Automatic · e.g. en-US")} onChange={(event) => onLocaleChange(event.target.value)} />
          </label>
        )}
        {onCoresChange && (
          <label className="fld">
            <span>{t("CPU")}</span>
            <input value={cores ?? ""} disabled={disabled} inputMode="numeric" placeholder={hardware?.cores ? t("Automatic · {n} cores", { n: hardware.cores }) : t("Automatic · e.g. 8")} onChange={(event) => onCoresChange(event.target.value)} />
          </label>
        )}
        {onSeedChange && (
          <label className="fld">
            <span>{t("Fingerprint seed")}</span>
            <input value={seed ?? ""} disabled={disabled} inputMode="numeric" onChange={(event) => onSeedChange(event.target.value)} />
          </label>
        )}
        {AUTOMATIC_FINGERPRINT_FIELDS.filter(([label]) => !(
          (label === "Timezone" && onTimezoneChange) || (label === "CPU" && onCoresChange) || (label === "Fingerprint seed" && onSeedChange)
        )).map(([label, value]) => {
          // A stored value is the same on every computer that opens the profile.
          const stored = label === "GPU" ? hardware?.gpu : label === "CPU" && hardware?.cores ? `${hardware.cores} cores` : undefined;
          return (
            <label className="fld" key={label}>
              <span>{t(label)}</span>
              <input value={stored ? `Stored · ${stored}` : t(value)} title={stored} readOnly tabIndex={-1} className="ro" />
            </label>
          );
        })}
        <div className="hint">{t("We recommend keeping every setting automatic. Custom values can make the browser look inconsistent, easier to detect, and can trigger account checks.")}</div>
        <div className="hint">{onTimezoneChange
          ? `${t("Leave a field blank to keep it automatic. A timezone you type stays when the proxy changes.")}${chromiumRuntime && cores ? ` ${t("MlioNix Chromium shows at most the processor count of the computer it runs on.")}` : ""}`
          : engine === "firefox"
            ? t("MlioNix Firefox uses its native profile. Automation connects through Playwright instead of CDP, and add-ons come from addons.mozilla.org.")
            : t("The browser keeps the locked values coordinated. Screen and operating system are the only fingerprint settings you can override.")}</div>
        {onUndo && <button type="button" className="btn ghost" disabled={disabled} onClick={onUndo}>{t("Undo fingerprint edits")}</button>}
      </div>
    </details>
  );
}

type DesktopInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
type DesktopUpdateStatus =
  | { state: "upToDate"; currentVersion: string }
  | { state: "available"; currentVersion: string; version: string; highlights: string[] };
type DesktopUpdateProgress =
  | { phase: "preparing" | "reconnecting" | "verifying" | "closingBrowsers" | "installing" }
  | { phase: "downloading"; percent: number | null; downloadedBytes: number; totalBytes: number | null };
type DesktopUpdateMessage =
  | DesktopUpdateProgress
  | { phase: "ready"; version: string; highlights: string[] };
type SavedSessionPhase = "restoring" | "manual-signin" | "retryable-failure";
type RemoteMcpCredential =
  | { version: 1; state: "active"; connectorId: string; deviceId: string; token: string }
  | { version: 1; state: "disabled" };
interface RemoteMcpSettings {
  state: "idle" | "loading" | "active" | "disabled" | "error";
  connectorId?: string;
  deviceId?: string;
  url?: string;
  token?: string;
  error?: string;
}

function parseRemoteMcpCredential(value: string): RemoteMcpCredential {
  const parsed = JSON.parse(value) as Record<string, unknown>;
  if (parsed.version !== 1) throw new Error("Stored Remote MCP settings are invalid.");
  if (parsed.state === "disabled") return { version: 1, state: "disabled" };
  if (
    parsed.state === "active" &&
    typeof parsed.connectorId === "string" && parsed.connectorId &&
    typeof parsed.deviceId === "string" && parsed.deviceId &&
    typeof parsed.token === "string" && parsed.token
  ) {
    return {
      version: 1,
      state: "active",
      connectorId: parsed.connectorId,
      deviceId: parsed.deviceId,
      token: parsed.token,
    };
  }
  throw new Error("Stored Remote MCP settings are invalid.");
}

async function readDesktopRemoteMcpCredential(): Promise<RemoteMcpCredential | null | undefined> {
  const invoke = desktopInvoke();
  if (!invoke) return undefined;
  const value = await invoke("credential_get", { key: "remote_mcp_connector" });
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error("Stored Remote MCP settings are invalid.");
  return parseRemoteMcpCredential(value);
}

async function storeDesktopRemoteMcpCredential(value: RemoteMcpCredential): Promise<void> {
  const invoke = desktopInvoke();
  if (!invoke) throw new Error("Remote MCP settings are available in the desktop app.");
  await invoke("credential_set", { key: "remote_mcp_connector", secret: JSON.stringify(value) });
}

async function deleteDesktopRemoteMcpCredential(): Promise<void> {
  const invoke = desktopInvoke();
  if (invoke) await invoke("credential_delete", { key: "remote_mcp_connector" });
}

function isUpdateHighlights(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 3 && value.every((highlight) => typeof highlight === "string");
}

function parseDesktopUpdateStatus(value: unknown): DesktopUpdateStatus {
  if (!value || typeof value !== "object") throw new Error("MlioNix returned an invalid update status.");
  const status = value as Record<string, unknown>;
  if (status.state === "upToDate" && typeof status.currentVersion === "string") {
    return { state: "upToDate", currentVersion: status.currentVersion };
  }
  if (
    status.state === "available" &&
    typeof status.currentVersion === "string" &&
    typeof status.version === "string" &&
    isUpdateHighlights(status.highlights)
  ) {
    return {
      state: "available",
      currentVersion: status.currentVersion,
      version: status.version,
      highlights: status.highlights,
    };
  }
  throw new Error("MlioNix returned an invalid update status.");
}

function parseDesktopUpdateMessage(value: unknown): DesktopUpdateMessage {
  if (!value || typeof value !== "object") throw new Error("MlioNix returned invalid update progress.");
  const progress = value as Record<string, unknown>;
  if (progress.phase === "ready" && typeof progress.version === "string" && isUpdateHighlights(progress.highlights)) {
    return { phase: "ready", version: progress.version, highlights: progress.highlights };
  }
  if (
    progress.phase === "preparing" ||
    progress.phase === "reconnecting" ||
    progress.phase === "verifying" ||
    progress.phase === "closingBrowsers" ||
    progress.phase === "installing"
  ) {
    return { phase: progress.phase };
  }
  const isByteCount = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  if (
    progress.phase === "downloading" &&
    (progress.percent === null ||
      (typeof progress.percent === "number" && Number.isInteger(progress.percent) && progress.percent >= 0 && progress.percent <= 100)) &&
    isByteCount(progress.downloadedBytes) &&
    (progress.totalBytes === null || isByteCount(progress.totalBytes))
  ) {
    return {
      phase: "downloading",
      percent: progress.percent as number | null,
      downloadedBytes: progress.downloadedBytes,
      totalBytes: progress.totalBytes as number | null,
    };
  }
  throw new Error("MlioNix returned invalid update progress.");
}

function desktopInvoke(): DesktopInvoke | undefined {
  return (window as any).__TAURI_INTERNALS__?.invoke as DesktopInvoke | undefined;
}

// On Windows the app raises a Firefox window itself: Windows lets only the active app move another
// app's window forward, and Firefox's own raise only restores a minimized window.
async function bringToFront(id: string) {
  const result = await raiseProfile(id);
  if (result?.ok && typeof result.browserPid === "number") {
    await desktopInvoke()?.("raise_window", { pid: result.browserPid }).catch(() => {});
  }
  return result;
}

function UpdateHighlights({ version, highlights }: { version: string; highlights: string[] }) {
  if (highlights.length === 0) return null;
  return (
    <details className="update-highlights">
      <summary>What’s new in {version}</summary>
      <ul>{highlights.map((highlight) => <li key={highlight}>{highlight}</li>)}</ul>
    </details>
  );
}

function DesktopUpdateProgressView({ progress }: { progress: DesktopUpdateProgress }) {
  const { t } = useTranslation();
  const percent = progress.phase === "downloading" ? progress.percent : null;
  const label = progress.phase === "preparing"
    ? t("Preparing update…")
    : progress.phase === "downloading"
      ? percent === null ? t("Downloading update…") : t("Downloading update… {percent}%", { percent: String(percent) })
      : progress.phase === "reconnecting"
        ? t("Connection lost. Reconnecting…")
        : progress.phase === "verifying"
          ? t("Verifying update…")
          : progress.phase === "closingBrowsers"
            ? t("Saving and closing browsers…")
            : t("Installing and restarting…");
  // Megabytes received, so a slow download still shows movement between percent steps.
  const size = progress.phase !== "downloading"
    ? null
    : progress.totalBytes === null
      ? t("{downloaded} MB", { downloaded: String(Math.floor(progress.downloadedBytes / 1e6)) })
      : t("{downloaded} of {total} MB", {
        downloaded: String(Math.floor(progress.downloadedBytes / 1e6)),
        total: String(Math.ceil(progress.totalBytes / 1e6)),
      });
  return (
    <div className="update-progress" role="status">
      <span>{size ? `${label} ${size}` : label}</span>
      <progress max={100} value={percent ?? undefined} aria-label="Update progress" />
    </div>
  );
}

/** Percent of the bytes these browser downloads have received. */
function downloadPercent(downloads: RuntimeDownload[]): number {
  const total = downloads.reduce((sum, download) => sum + download.totalBytes, 0);
  const received = downloads.reduce((sum, download) => sum + download.receivedBytes, 0);
  return Math.floor(received * 100 / total);
}

/** The browser downloads that opening this profile waits for. */
function profileDownloads(profile: UiProfile, downloads: RuntimeDownload[]): RuntimeDownload[] {
  const runtime = profile.engine === "firefox" ? "firefox" : profile.chromiumRuntime ?? "cloakbrowser";
  return downloads.filter((download) => download.runtime === runtime);
}

function RuntimeDownloadProgressView({ downloads }: { downloads: RuntimeDownload[] }) {
  const { t } = useTranslation();
  const percent = downloadPercent(downloads);
  return (
    <div className="update-progress" role="status">
      <span>{t("Downloading browser… {percent}%", { percent: String(percent) })}</span>
      <progress max={100} value={percent} aria-label={t("Browser download progress")} />
    </div>
  );
}

async function readDesktopCloudCredentials(): Promise<{
  refreshToken?: string;
  deviceCredential?: string;
  queueKey?: string;
} | null> {
  const invoke = desktopInvoke();
  if (!invoke) return null;
  const [refreshToken, deviceCredential, queueKey] = await Promise.all([
    invoke("credential_get", { key: "refresh_token" }),
    invoke("credential_get", { key: "device_credential" }),
    invoke("credential_get", { key: "queue_encryption_key" }),
  ]);
  return {
    ...(typeof refreshToken === "string" && refreshToken ? { refreshToken } : {}),
    ...(typeof deviceCredential === "string" && deviceCredential ? { deviceCredential } : {}),
    ...(typeof queueKey === "string" && queueKey ? { queueKey } : {}),
  };
}

async function storeDesktopCloudCredentials(
  refreshToken: string,
  deviceCredential: string,
  createdQueueKey?: string,
): Promise<boolean> {
  const invoke = desktopInvoke();
  if (!invoke) return false;
  if (createdQueueKey) {
    await invoke("credential_set", { key: "queue_encryption_key", secret: createdQueueKey });
  }
  await invoke("credential_set", { key: "device_credential", secret: deviceCredential });
  await invoke("credential_set", { key: "refresh_token", secret: refreshToken });
  return true;
}

const BLANK_FORM = {
  name: "", engine: "chromium" as "chromium" | "firefox", chromiumRuntime: "" as "" | "mlionix", group: "", platform: "", proxyType: "http", host: "", port: "", user: "", pass: "",
  screen: "", platformOs: "", customNo: "", notes: "", username: "", password: "", email: "", emailPassword: "", twofa: "",
};

const BLANK_COOKIE_FORM = { name: "", value: "", domain: "", path: "/" };

type ProxyCheckUiState = {
  checking: boolean;
  result: ProxyCheckResult | null;
  error: "invalid" | "unavailable" | null;
};

const EMPTY_PROXY_CHECK: ProxyCheckUiState = { checking: false, result: null, error: null };

function proxyFailureMessage(t: (s: string) => string, reason: ProxyCheckResult["reason"]): string {
  if (reason === "authentication_failed") return t("Proxy authentication failed.");
  if (reason === "timeout") return t("Proxy connection timed out.");
  if (reason === "dns_failed") return t("Proxy host could not be resolved.");
  if (reason === "unreachable") return t("Proxy server is unreachable.");
  if (reason === "proxy_bypassed") return t("Traffic did not use this proxy.");
  return t("Proxy connection failed.");
}

function ProxyCheckFeedback({ hasProxy, state, showOffer = true }: { hasProxy: boolean; state: ProxyCheckUiState; showOffer?: boolean }) {
  const { t } = useTranslation();
  if (!hasProxy) return showOffer ? <ProxyProviderOffer placement="profile-dialog" /> : null;
  if (state.error) {
    const invalid = state.error === "invalid";
    return (
      <>
        <div className={`proxy-check-result ${invalid ? "failed" : "unavailable"}`} role="status">
          <Icon name={invalid ? "alert" : "activity"} className="sm" />
          <span>{invalid
            ? t("Proxy details are invalid. Check them and try again.")
            : t("Proxy check is unavailable. Try again later.")}</span>
        </div>
        {showOffer && (invalid
          ? <ProxyProviderOffer placement="profile-dialog-check-failed" replacement />
          : <ProxyProviderOffer placement="profile-dialog" />)}
      </>
    );
  }
  const result = state.result;
  // A profile that already has a proxy keeps the offer, so it also shows in Edit profile.
  if (!result) return showOffer ? <ProxyProviderOffer placement="profile-dialog" /> : null;
  const location = [result.city, result.region, result.country].filter(Boolean).join(", ");
  const exit = [result.ip ? `Exit IP: ${result.ip}` : "", location].filter(Boolean).join(" · ");
  if (result.status === "working") {
    return (
      <>
        <div className="proxy-check-result working" role="status">
          <Icon name="check" className="sm" />
          <span><strong>{t("Proxy is working.")}</strong>{exit && <> {exit}.</>}{result.rotating && <> Rotating exit IPs detected.</>}{result.fallbackUsed && result.channel && <> ({t("Fallback channel used: {channel}", { channel: IP_CHANNEL_OPTIONS.find((opt) => opt.value === result.channel)?.label ?? result.channel })})</>}</span>
        </div>
        {showOffer && <ProxyProviderOffer placement="profile-dialog" />}
      </>
    );
  }
  if (result.status === "unstable") {
    return (
      <>
        <div className="proxy-check-result unstable" role="status">
          <Icon name="warning" className="sm" />
          <span><strong>{t("Proxy checks were mixed.")}</strong> {result.successes} of {result.attempts} succeeded.</span>
        </div>
        {showOffer && <ProxyProviderOffer placement="profile-dialog-check-failed" replacement />}
      </>
    );
  }
  if (result.status === "failed") {
    return (
      <>
        <div className="proxy-check-result failed" role="status">
          <Icon name="alert" className="sm" />
          <span>{proxyFailureMessage(t, result.reason)}</span>
        </div>
        {showOffer && <ProxyProviderOffer placement="profile-dialog-check-failed" replacement />}
      </>
    );
  }
  return (
    <>
      <div className="proxy-check-result unavailable" role="status">
        <Icon name="activity" className="sm" />
        <span>{t("Proxy check is unavailable. Try again later.")}</span>
      </div>
      {showOffer && <ProxyProviderOffer placement="profile-dialog" />}
    </>
  );
}

function GrantControl({ label, direct, inherited, busy, onChange }: {
  label: string; direct: string; inherited: string; busy: boolean; onChange: (permission: string) => void;
}) {
  const { t } = useTranslation();
  const effective = direct === "edit" || inherited === "edit" ? "edit" : direct || inherited;
  const permissionLabel = (value: string) => value === "edit" ? t("Edit") : value === "view" ? t("View") : t("No access");
  return <label className="grant-control">
    <span>{label}</span>
    <select className="select" aria-label={label} value={direct} disabled={busy} onChange={(event) => onChange(event.target.value)}>
      <option value="">{inherited ? t("Inherited: {permission}", { permission: permissionLabel(inherited) }) : t("No access")}</option>
      <option value="view">{t("View")}</option><option value="edit">{t("Edit")}</option>
    </select>
    <small>{t("Effective access: {permission}", { permission: permissionLabel(effective) })}{inherited && direct ? ` · ${t("Inherited: {permission}", { permission: permissionLabel(inherited) })}` : ""}</small>
  </label>;
}

function App() {
  const { t, language, setLanguage } = useTranslation();
  const [profiles, setProfiles] = useState<UiProfile[]>([]);
  const [registeredGroups, setRegisteredGroups] = useState<string[]>([]);
  const [localFolders, setLocalFolders] = useState<FolderInfo[]>([]);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [sharedOnly, setSharedOnly] = useState(false);
  const [folderMenu, setFolderMenu] = useState<string | null>(null);
  const [folderMenuPosition, setFolderMenuPosition] = useState({ left: 0, top: 0 });
  const [newFolderParent, setNewFolderParent] = useState<string | null>(null);
  const [movingFolder, setMovingFolder] = useState<string | null>(null);
  const [folderParent, setFolderParent] = useState("");
  const [folderMoveBusy, setFolderMoveBusy] = useState(false);
  const [folderMoveErr, setFolderMoveErr] = useState<string | null>(null);
  const [accessTarget, setAccessTarget] = useState<{ kind: "folder" | "profile"; id: string; name: string; folder: string } | null>(null);
  const [appMode, setAppMode] = useState<AppModeConfig | null>(null);
  const [modeBusy, setModeBusy] = useState(false);
  const [modeErr, setModeErr] = useState<string | null>(null);
  const [restartRequired, setRestartRequired] = useState(false);
  // "profiles" is the roster; "settings" replaces it in the same content area
  // rather than opening a dialog — Settings outgrew a modal. New profile and
  // Edit stay dialogs: short forms, and a page felt like too much ceremony.
  const { view, params: routeParams, setView } = useHashRoute("profiles");
  const [clearCacheOpen, setClearCacheOpen] = useState(false);
  const [clearCacheProfiles, setClearCacheProfiles] = useState<ClearCacheProfile[]>([]);
  const [cookieBotOpen, setCookieBotOpen] = useState(false);
  const [cookieBotInitialTab, setCookieBotInitialTab] = useState<"config" | "progress">("config");
  const [cookieBotProfiles, setCookieBotProfiles] = useState<CookieBotTargetProfile[]>([]);
  const [activeCookieBotRun, setActiveCookieBotRun] = useState<CookieBotRun | null>(null);
  const cookieBotWasRunningRef = useRef(false);

  useEffect(() => {
    const runningNow = Boolean(
      activeCookieBotRun && (activeCookieBotRun.status === "running" || activeCookieBotRun.status === "stopping"),
    );
    if (cookieBotWasRunningRef.current && !runningNow) {
      void load();
    }
    cookieBotWasRunningRef.current = runningNow;
  }, [activeCookieBotRun]);

  useEffect(() => {
    if (cookieBotOpen) return;
    if (!activeCookieBotRun || (activeCookieBotRun.status !== "running" && activeCookieBotRun.status !== "stopping")) return;
    const timer = window.setInterval(() => {
      void fetchCookieBotState()
        .then((snap) => setActiveCookieBotRun(snap.activeRun))
        .catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [cookieBotOpen, activeCookieBotRun]);
  const openWindowSync = async (ids: string[]) => {
    try {
      await desktopInvoke()?.("allow_foreground_handoff").catch(() => {});
      await openSyncPopupWindow(ids);
      await desktopInvoke()?.("raise_sync_window").catch(() => {});
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : "Could not open the window synchronizer";
      setNotice(message);
    }
  };
  const [scriptRunOpen, setScriptRunOpen] = useState(false);
  const [scriptRunProfiles, setScriptRunProfiles] = useState<UiProfile[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [createBatch, setCreateBatch] = useState(false);
  const [batchCount, setBatchCount] = useState("2");
  const [batchStart, setBatchStart] = useState("1");
  const [batchProxies, setBatchProxies] = useState("");
  const [createProxyOpen, setCreateProxyOpen] = useState(false);
  const [activeSettingsSection, setActiveSettingsSection] = useState<SettingsSectionId>(
    () => (routeParams.section as SettingsSectionId) || "settings-account",
  );
  const settingsScrollRef = useRef<HTMLDivElement | null>(null);
  const settingsSectionRefs = useRef<Record<string, HTMLElement | null>>({});
  const settingsAnchorItemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const settingsAnchorListRef = useRef<HTMLDivElement | null>(null);
  const scrollSpyLockUntilRef = useRef(0);
  const [settingsIndicator, setSettingsIndicator] = useState<{ top: number; height: number; visible: boolean }>({
    top: 0,
    height: 36,
    visible: false,
  });
  const directBypassDraftRef = useRef<DirectBypassDraftHandle | null>(null);
  const [directBypassDirty, setDirectBypassDirty] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [unsavedLeaveOpen, setUnsavedLeaveOpen] = useState(false);
  const pendingLeaveActionRef = useRef<(() => void) | null>(null);
  const [errorLogSnapshot, setErrorLogSnapshot] = useState<SystemErrorLogSnapshot | null>(null);
  const [errorLogBusy, setErrorLogBusy] = useState(false);
  const [errorLogErr, setErrorLogErr] = useState<string | null>(null);
  const [remoteMcp, setRemoteMcp] = useState<RemoteMcpSettings>({ state: "idle" });
  const [remoteMcpTokenVisible, setRemoteMcpTokenVisible] = useState(false);
  const [remoteMcpCopied, setRemoteMcpCopied] = useState<"url" | "token" | null>(null);
  const [cloudEvents, setCloudEvents] = useState<CloudDiagnosticEvent[]>([]);
  const [cloudEventsBusy, setCloudEventsBusy] = useState(false);
  const [cloudEventsErr, setCloudEventsErr] = useState<string | null>(null);
  const [pendingMode, setPendingMode] = useState<"local" | "cloud" | null>(null);
  const [cloudAuth, setCloudAuth] = useState<CloudAuthState | null>(null);
  const [savedSessionPhase, setSavedSessionPhase] = useState<SavedSessionPhase>("restoring");
  const [scheduledRefreshPending, setScheduledRefreshPending] = useState(false);
  const [authView, setAuthView] = useState<"signin" | "signup" | "verify">("signin");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authErr, setAuthErr] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [confirmationEmail, setConfirmationEmail] = useState("");
  const [authCode, setAuthCode] = useState("");
  const [localPrompt, setLocalPrompt] = useState(false);
  const [invitationCode, setInvitationCode] = useState("");
  const [team, setTeam] = useState<CloudTeamState | null>(null);
  const [teamEmail, setTeamEmail] = useState("");
  const [teamRole, setTeamRole] = useState<"admin" | "member">("member");
  const [teamBusy, setTeamBusy] = useState(false);
  const [teamErr, setTeamErr] = useState<string | null>(null);
  const [healthSources, setHealthSources] = useState<HealthSource[]>([]);
  const [appVersion, setAppVersion] = useState("");
  const [desktopUpdate, setDesktopUpdate] = useState<DesktopUpdateStatus | null>(null);
  const [desktopUpdateResult, setDesktopUpdateResult] = useState<DesktopUpdateResult | null>(null);
  const [desktopUpdateResultDismissed, setDesktopUpdateResultDismissed] = useState(false);
  const [desktopUpdateChecking, setDesktopUpdateChecking] = useState(false);
  const [desktopUpdateInstalling, setDesktopUpdateInstalling] = useState(false);
  const [desktopUpdateProgress, setDesktopUpdateProgress] = useState<DesktopUpdateProgress | null>(null);
  const [desktopUpdateErr, setDesktopUpdateErr] = useState<string | null>(null);
  const [logDir, setLogDir] = useState<string | undefined>(undefined);
  const [diskSpace, setDiskSpace] = useState<DiskSpace | null>(null);
  const [diskWarningDismissed, setDiskWarningDismissed] = useState(false);
  const [logView, setLogView] = useState<{ file: string; content: string } | null>(null);
  const [logErr, setLogErr] = useState<string | null>(null);
  const [diag, setDiag] = useState<DiagnoseReport | null>(null);
  const [showDiag, setShowDiag] = useState(false);
  const [q, setQ] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [searchFields, setSearchFields] = useState<Set<SearchFieldKey>>(() => new Set(ALL_SEARCH_FIELDS));
  const [searchFilterOpen, setSearchFilterOpen] = useState(false);
  const [rosterScope, setRosterScope] = useState<"main" | "ephemeral" | "burn">("main");
  const [ephemeralSessions, setEphemeralSessions] = useState<UiEphemeralSession[]>([]);
  const [ephemeralLoading, setEphemeralLoading] = useState(false);
  const [ephemeralBusyId, setEphemeralBusyId] = useState<string | null>(null);
  const [ephemeralFilter, setEphemeralFilter] = useState<"all" | "running" | "purged" | "error">("all");
  const [ephemeralCreateOpen, setEphemeralCreateOpen] = useState(false);
  const [burnSecrets, setBurnSecrets] = useState<UiBurnSecret[]>([]);
  const [burnLoading, setBurnLoading] = useState(false);
  const [burnBusyId, setBurnBusyId] = useState<string | null>(null);
  const [burnFilter, setBurnFilter] = useState<"all" | "available" | "burned">("all");
  const [burnCreateOpen, setBurnCreateOpen] = useState(false);
  const [activeReceiptModal, setActiveReceiptModal] = useState<UiCleanupReceipt | null>(null);
  const [activeInjectModal, setActiveInjectModal] = useState<
    { mode: "bySecret"; secret: UiBurnSecret } | { mode: "bySession"; session: UiEphemeralSession } | null
  >(null);
  const [activeAuditModal, setActiveAuditModal] = useState<{ secret: UiBurnSecret; events: UiBurnAuditEvent[] } | null>(null);

  const refreshEphemeralAndBurn = useCallback(async () => {
    try {
      const [ephRes, secRes] = await Promise.all([
        listEphemeralSessions().catch(() => null),
        listBurnSecrets().catch(() => null),
      ]);
      if (ephRes?.sessions) setEphemeralSessions(ephRes.sessions);
      if (secRes?.secrets) setBurnSecrets(secRes.secrets);
    } catch {
      /* ignore background refresh failure */
    }
  }, []);

  useEffect(() => {
    void refreshEphemeralAndBurn();
  }, [refreshEphemeralAndBurn]);

  useEffect(() => {
    if (view !== "profiles" || rosterScope === "main") return;
    void refreshEphemeralAndBurn();
    const timer = window.setInterval(() => void refreshEphemeralAndBurn(), 5000);
    return () => window.clearInterval(timer);
  }, [view, rosterScope, refreshEphemeralAndBurn]);

  const ephemeralRunningCount = useMemo(
    () => ephemeralSessions.filter((s) => s.status === "RUNNING" || s.status === "CREATING").length,
    [ephemeralSessions],
  );
  const burnAvailableCount = useMemo(
    () => burnSecrets.filter((s) => s.status === "AVAILABLE").length,
    [burnSecrets],
  );
  const searchFilterExit = useExitTransition(searchFilterOpen ? true : null, 140);
  const searchFilterRef = useDismiss<HTMLDivElement>(searchFilterOpen, () => setSearchFilterOpen(false));
  const [group, setGroup] = useState("all");
  const [profilePage, setProfilePage] = useState(0);
  const [pageSize, setPageSize] = useState(readPageSize);
  const pageSizeTouchedRef = useRef(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "no", dir: 1 });
  const [hiddenCols, setHiddenCols] = useState<Set<ColumnKey>>(readHiddenColumns);
  const hiddenColsTouchedRef = useRef(false);
  const [profileLabelMode, setProfileLabelMode] = useState<ProfileLabelMode>(readProfileLabelMode);
  const profileLabelModeTouchedRef = useRef(false);
  const [colsOpen, setColsOpen] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [nodesOpen, setNodesOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(true);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const [railForced, setRailForced] = useState(readRailForced);
  const [tableScrolled, setTableScrolled] = useState(false);
  const [theme, setTheme] = useState<ThemeChoice>(readTheme);
  type BusyAction = "opening" | "closing" | "other";
  const [busy, setBusy] = useState<Record<string, BusyAction>>({});
  const [rowFailedShake, setRowFailedShake] = useState<Record<string, number>>({});
  const [runtimeDownloads, setRuntimeDownloads] = useState<RuntimeDownload[]>([]);
  // Two error slots so an auto-refresh can't silently wipe why an action failed:
  // actionErr is sticky (Open/Close/move/import), connErr tracks load() only.
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [connErr, setConnErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null); // transient success banner
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** F1: Excel-style fixed-anchor Shift+Click range selection state + checkbox modifier keys. */
  const shiftSelectStateRef = useRef<ShiftSelectState>(createShiftSelectState());
  const importSourceSegRef = useRef<HTMLDivElement>(null);
  useSegmentedPill(importSourceSegRef);
  const proxySourceSegRef = useRef<HTMLDivElement>(null);
  useSegmentedPill(proxySourceSegRef);
  const checkboxModifiersRef = useRef<{ shiftKey: boolean; ctrlKey: boolean; metaKey: boolean } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteInFlight = useRef(false);
  const rosterLoader = useRef(serialLoader(() => loadRoster()));
  // Active profile export: null when idle, otherwise how far the server-side
  // collection has progressed ({completed: total} = file being built).
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  // F2: Batch launch interval dialog & live progress state
  const [batchLaunchInterval, setBatchLaunchInterval] = useState<number>(readLaunchInterval);
  const [batchLaunchProgress, setBatchLaunchProgress] = useState<{ current: number; total: number } | null>(null);
  const batchLaunchAbort = useRef<AbortController | null>(null);
  // F4: Batch proxy check/modify state (MoreLogin-style)
  const [batchProxyChecking, setBatchProxyChecking] = useState(false);
  const [batchProxyCheckProgress, setBatchProxyCheckProgress] = useState<{ current: number; total: number } | null>(null);
  const batchProxyCheckAbort = useRef<AbortController | null>(null);
  const [rowProxyChecks, setRowProxyChecks] = useState<Record<string, { status: "checking" | "working" | "unstable" | "failed" | "unavailable"; ip?: string; country?: string; region?: string; city?: string; detail?: string }>>({});
  const [proxyHoverTip, setProxyHoverTip] = useState<{ id: string; x: number; y: number } | null>(null);
  const [rowActionTip, setRowActionTip] = useState<{ text: string; x: number; y: number; placement: "above" | "below" } | null>(null);
  const showRowActionTip = useCallback((el: HTMLElement, text: string) => {
    if (!text) return;
    const r = el.getBoundingClientRect();
    const pad = 12;
    const x = Math.max(pad + 40, Math.min(r.left + r.width / 2, window.innerWidth - pad - 40));
    const showBelow = r.bottom + 36 <= window.innerHeight - pad;
    setRowActionTip(
      showBelow
        ? { text, x, y: r.bottom + 8, placement: "below" }
        : { text, x, y: r.top - 8, placement: "above" },
    );
  }, []);
  const hideRowActionTip = useCallback(() => setRowActionTip(null), []);
  useEffect(() => {
    if (!rowActionTip) return;
    const clearTip = () => setRowActionTip(null);
    window.addEventListener("scroll", clearTip, true);
    window.addEventListener("resize", clearTip);
    return () => {
      window.removeEventListener("scroll", clearTip, true);
      window.removeEventListener("resize", clearTip);
    };
  }, [rowActionTip]);
  // F7: Post-close brief "Archiving…" (存档中…) state per profile
  const [archivingIds, setArchivingIds] = useState<Record<string, boolean>>({});
  const prevRunningIdsRef = useRef<Set<string> | null>(null);
  // Previous roster for loadRoster's diff (a ref, not state: the serialLoader
  // created on the first render captures the first loadRoster closure, so
  // state read here would be stale).
  const prevRosterRef = useRef<RosterSnapshot | null>(null);
  const [batchProxyModifyOpen, setBatchProxyModifyOpen] = useState(false);
  const [batchEditMenuOpen, setBatchEditMenuOpen] = useState(false);
  const [batchEditModal, setBatchEditModal] = useState<BatchEditModalKind>(null);
  const batchEditMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!batchEditMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (batchEditMenuRef.current && !batchEditMenuRef.current.contains(e.target as Node)) {
        setBatchEditMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [batchEditMenuOpen]);
  const [batchProxyModifyTab, setBatchProxyModifyTab] = useState<"same" | "different">("same");
  const [batchProxySameSource, setBatchProxySameSource] = useState<"new" | "saved" | "clear">("new");
  const [batchProxySamePaste, setBatchProxySamePaste] = useState("");
  const [batchProxySameType, setBatchProxySameType] = useState<"http" | "https" | "socks5">("http");
  const [batchProxySameHost, setBatchProxySameHost] = useState("");
  const [batchProxySamePort, setBatchProxySamePort] = useState("");
  const [batchProxySameUser, setBatchProxySameUser] = useState("");
  const [batchProxySamePass, setBatchProxySamePass] = useState("");
  const [batchProxySavedList, setBatchProxySavedList] = useState<SavedProxyView[]>([]);
  const [batchProxySavedId, setBatchProxySavedId] = useState("");
  const [batchProxyDiffInput, setBatchProxyDiffInput] = useState("");
  const [batchProxyDiffType, setBatchProxyDiffType] = useState<ProxyProtocolChoice>("auto");
  const [batchProxyIpChannel, setBatchProxyIpChannel] = useState<IpLookupChannel>("ip2location");
  const [batchProxyHelpTip, setBatchProxyHelpTip] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    width: number;
    arrowLeft: number;
    placement: "below" | "above";
  } | null>(null);
  const [batchProxySkipDup, setBatchProxySkipDup] = useState(false);
  const [batchProxyModalErr, setBatchProxyModalErr] = useState<string | null>(null);
  const [batchProxyModalCheckMsg, setBatchProxyModalCheckMsg] = useState<string | null>(null);
  const [batchProxyModalChecking, setBatchProxyModalChecking] = useState(false);
  const [batchProxyDiffLineChecks, setBatchProxyDiffLineChecks] = useState<
    Record<number, { status: "queued" | "checking" | "working" | "failed"; country?: string; ip?: string; reason?: string }>
  >({});
  const batchProxyModalAbortRef = useRef<AbortController | null>(null);
  const batchProxyCheckGenRef = useRef(0);
  const [batchProxyModifyBusy, setBatchProxyModifyBusy] = useState(false);
  const batchDiffGutterRef = useRef<HTMLDivElement>(null);
  const batchDiffRowInputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const updateBatchDiffRow = (rowIdx: number, val: string) => {
    const rows = batchProxyDiffInput ? batchProxyDiffInput.split(/\r?\n/) : [];
    while (rows.length <= rowIdx) rows.push("");
    rows[rowIdx] = val;
    while (rows.length > 0 && rows[rows.length - 1] === "") rows.pop();
    setBatchProxyDiffInput(rows.join("\n"));
    resetBatchProxyDiffChecks();
  };
  const handleBatchDiffPaste = (rowIdx: number, e: React.ClipboardEvent<HTMLInputElement>) => {
    const rawText = e.clipboardData.getData("text");
    if (!/[\r\n]/.test(rawText)) return;
    e.preventDefault();
    const lines = rawText.replace(/\r\n?/g, "\n").split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    if (!lines.length) return;
    const rows = batchProxyDiffInput ? batchProxyDiffInput.split(/\r?\n/) : [];
    while (rows.length < rowIdx + lines.length) rows.push("");
    for (let i = 0; i < lines.length; i++) {
      rows[rowIdx + i] = lines[i]!;
    }
    while (rows.length > 0 && rows[rows.length - 1] === "") rows.pop();
    setBatchProxyDiffInput(rows.join("\n"));
    resetBatchProxyDiffChecks();
    const targetFocusIdx = rowIdx + lines.length - 1;
    requestAnimationFrame(() => batchDiffRowInputRefs.current[targetFocusIdx]?.focus());
  };
  // F3: Resizable column widths + inline notes editor
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(readColumnWidths);
  const columnResizing = useRef<{ key: string; startX: number; startWidth: number } | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteVal, setEditingNoteVal] = useState("");
  const [editingNameId, setEditingNameId] = useState<string | null>(null);
  const [editingNameVal, setEditingNameVal] = useState("");
  const [editingTagsId, setEditingTagsId] = useState<string | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [platformPicker, setPlatformPicker] = useState<{
    profile: UiProfile;
    rect: { left: number; top: number; bottom: number; width: number };
  } | null>(null);
  const [proxyEditProfile, setProxyEditProfile] = useState<UiProfile | null>(null);
  const [proxyEditType, setProxyEditType] = useState("http");
  const [proxyEditVal, setProxyEditVal] = useState("");
  const [proxyEditChannel, setProxyEditChannel] = useState("");
  const [proxyEditLoading, setProxyEditLoading] = useState(false);
  const [proxyEditCheck, setProxyEditCheck] = useState<ProxyCheckUiState>(EMPTY_PROXY_CHECK);
  const [proxyEditSaving, setProxyEditSaving] = useState(false);
  const [proxyEditErr, setProxyEditErr] = useState<string | null>(null);
  const proxyEditCheckGenRef = useRef(0);
  const proxyEditFetchGenRef = useRef(0);
  const [moveTarget, setMoveTarget] = useState("");
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const [moveCreateOpen, setMoveCreateOpen] = useState(false);
  const [moveCreateName, setMoveCreateName] = useState("");
  const [moveCreateBusy, setMoveCreateBusy] = useState(false);
  const [moveEditingGroup, setMoveEditingGroup] = useState<string | null>(null);
  const [moveEditVal, setMoveEditVal] = useState("");
  const [moveEditBusy, setMoveEditBusy] = useState(false);
  const [launchIntervalOpen, setLaunchIntervalOpen] = useState(false);
  const [toolbarMoreOpen, setToolbarMoreOpen] = useState(false);
  const [toolbarMoreSub, setToolbarMoreSub] = useState<"batchEdit" | "export" | "moveGroup" | null>(null);
  const [toolbarVisibleCount, setToolbarVisibleCount] = useState<number>(10);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const toolbarLeftRef = useRef<HTMLDivElement | null>(null);
  const toolbarMidRef = useRef<HTMLDivElement | null>(null);
  const toolbarTrashWrapRef = useRef<HTMLDivElement | null>(null);
  const toolbarItemWidthsRef = useRef<Partial<Record<BulkToolbarItemId, number>>>({});
  const [newMode, setNewMode] = useState(false);
  const [newGroup, setNewGroup] = useState("");
  const [dragging, setDragging] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [form, setForm] = useState(BLANK_FORM);
  const [createProxyCheck, setCreateProxyCheck] = useState<ProxyCheckUiState>(EMPTY_PROXY_CHECK);
  const createProxyCheckGeneration = useRef(0);
  const [cookieTargets, setCookieTargets] = useState<UiProfile[] | null>(null);
  const [cookieForm, setCookieForm] = useState(BLANK_COOKIE_FORM);
  const [cookieText, setCookieText] = useState("");
  const [cookieErr, setCookieErr] = useState<string | null>(null);
  const [cookieSaving, setCookieSaving] = useState(false);
  const [pendingView, setPendingView] = useState<{ profile: UiProfile; cookies: Array<{ domain: string; name: string }> | null; error: string | null; busy: boolean } | null>(null);
  const [proxyPaste, setProxyPaste] = useState("");
  const [proxyPasteOk, setProxyPasteOk] = useState<string | null>(null);
  // Edit modal + bulk export/update + group rename
  const [editId, setEditId] = useState<string | null>(null);
  const [editExpectedVersion, setEditExpectedVersion] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<Record<string, string>>({});
  const [editInitialFingerprint, setEditInitialFingerprint] = useState<Record<string, string>>({});
  const [editInitialProxy, setEditInitialProxy] = useState({ proxy: "", proxyType: "http" });
  const [outreachOfferDismissed, setOutreachOfferDismissed] = useState(() => {
    try { return localStorage.getItem("mlionix.offers.xreacherDismissed") === "1"; } catch { return false; }
  });
  const [editProxyCheck, setEditProxyCheck] = useState<ProxyCheckUiState>(EMPTY_PROXY_CHECK);
  const editProxyCheckGeneration = useRef(0);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editLoading, setEditLoading] = useState(false);
  // Cloud profile open on this device: edits land in the local cache and sync
  // to Cloud with the running session — no expectedVersion handshake.
  const [editLive, setEditLive] = useState(false);
  // Null until the profile detail loads, so a failed load never names a browser.
  const [editEngine, setEditEngine] = useState<"chromium" | "firefox" | null>(null);
  const [editChromiumRuntime, setEditChromiumRuntime] = useState("");
  const [editChromiumVersion, setEditChromiumVersion] = useState("");
  const [editKernels, setEditKernels] = useState<Array<{ id: string; major: number; version: string; installed: boolean; isLatest: boolean }>>([]);
  const [editKernelBusy, setEditKernelBusy] = useState(false);
  const [editHardware, setEditHardware] = useState<{ gpu?: string; cores?: number } | undefined>();
  const [timezoneBusy, setTimezoneBusy] = useState(false);
  const editFetchId = useRef<string | null>(null);
  const [editMobile, setEditMobile] = useState<NonNullable<EditProfile["desktopConversion"]> | null>(null);
  const [editTotp, setEditTotp] = useState<{ code: string; secs: number } | null>(null);
  const [twoFaFlash, setTwoFaFlash] = useState<{ id: string; code: string } | null>(null);
  const [editExts, setEditExts] = useState<string[]>([]);
  const [editInitialExts, setEditInitialExts] = useState<string[]>([]);
  // Local extension registry
  const [extensions, setExtensions] = useState<Extension[]>([]);
  const [bulkExt, setBulkExt] = useState(""); // extension chosen for bulk assign
  // Update-from-file modal (export → edit → re-upload, matched by id)
  const [showUpdate, setShowUpdate] = useState(false);
  const [updateFile, setUpdateFile] = useState<File | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateErr, setUpdateErr] = useState<string | null>(null);
  const [updateResult, setUpdateResult] = useState<string | null>(null);
  const [updateOver, setUpdateOver] = useState(false);
  const updateFileRef = useRef<HTMLInputElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState("");
  const [addingGroup, setAddingGroup] = useState(false);
  const [sidebarGroupName, setSidebarGroupName] = useState("");
  // Bulk add accounts from provider files or pasted AdsPower text.
  const [showBulk, setShowBulk] = useState(false);
  const [bulkFiles, setBulkFiles] = useState<File[]>([]);
  const [bulkText, setBulkText] = useState("");
  const [bulkGroup, setBulkGroup] = useState("");
  const [bulkPlatform, setBulkPlatform] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkErr, setBulkErr] = useState<string | null>(null);
  const [bulkOver, setBulkOver] = useState(false);
  // One source at a time: two full-height inputs stacked made it ambiguous which
  // one the Import button would actually read.
  const [bulkSource, setBulkSource] = useState<"file" | "paste">("file");
  // After an import, offer proxies for the profiles that have none, until dismissed.
  const [showImportOffer, setShowImportOffer] = useState(false);
  const bulkFileRef = useRef<HTMLInputElement>(null);
  const authGeneration = useRef(0);
  const remoteMcpInFlight = useRef<Promise<void> | null>(null);
  const remoteMcpAccountExit = useRef(false);
  const publishedRuntimeReadiness = useRef<string | null>(null);
  const [runtimeReadinessAttempt, setRuntimeReadinessAttempt] = useState(0);
  const restoreInFlight = useRef(false);
  const savedSessionRestoreEnabled = useRef(true);
  const desktopUpdateCheckStarted = useRef(false);
  const isCloudMode = appMode?.mode === "cloud";
  // Profiles that need a proxy. Local mode only: a Cloud profile shows no
  // proxy until its encrypted payload is fetched, so the count would be wrong.
  const profilesWithoutProxy = isCloudMode ? 0 : profiles.filter((p) => !p.proxy?.trim()).length;
  const workspaceReady = appMode?.mode === "local" || (isCloudMode && cloudWorkspaceReady(cloudAuth));
  const canEditCloud = !isCloudMode || cloudAuth?.workspace?.role === "owner" || cloudAuth?.workspace?.role === "admin" ||
    team?.folders.some((folder) => folder.permission === "edit" && !folder.archivedAt) === true;
  const canManageCloudFolders = cloudAuth?.workspace?.role === "owner" || cloudAuth?.workspace?.role === "admin";
  // In-app wallet and proxy store, when this MlioNix Cloud has it. Otherwise
  // the offers stay links to NobleProxy.
  const cloudStore = useCloudStore(isCloudMode && workspaceReady && !restartRequired, `${cloudAuth?.user?.id ?? ""}:${cloudAuth?.workspace?.id ?? ""}`);
  const storeSnapshot = cloudStore.state?.available === true ? cloudStore.state : null;
  // Store placement events go to Cloud only while the in-app store is available (never in Local mode).
  useStoreEvents(!!storeSnapshot);
  const openCountedProfile = async (id: string) => openProfile(id);
  // "Ask agent" on the profile list opens the agent panel with these profiles in the composer.
  const [agentDraft, setAgentDraft] = useState({ text: "", key: 0 });
  const askAgent = (picked: UiProfile[]) => {
    setAgentDraft((current) => ({ text: `Profiles: ${picked.map((profile) => `${profile.name} (${profile.id})`).join(", ")}\n\n`, key: current.key + 1 }));
  };

  // The app resolves "system" itself and stamps the result on <html>, so the
  // stylesheet carries exactly one dark palette instead of a duplicated media query.
  // Phase 3 — theme switch anti-flash: on a real theme change (never on first
  // mount), <html> carries .theme-animating for 300ms so key surfaces
  // cross-fade their colors instead of snapping.
  const themeAnimTimerRef = useRef<number | null>(null);
  const themeAnimFirstRunRef = useRef(true);
  const markThemeAnimating = () => {
    const el = document.documentElement;
    el.classList.add("theme-animating");
    if (themeAnimTimerRef.current !== null) window.clearTimeout(themeAnimTimerRef.current);
    themeAnimTimerRef.current = window.setTimeout(() => el.classList.remove("theme-animating"), 300);
  };
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = theme === "system" ? (media.matches ? "dark" : "light") : theme;
      document.documentElement.dataset.theme = resolved;
      document.documentElement.dataset.colorScheme = DARK_THEME_KEYS.has(resolved) ? "dark" : "light";
    };
    apply();
    if (themeAnimFirstRunRef.current) {
      themeAnimFirstRunRef.current = false;
    } else {
      markThemeAnimating();
    }
    // Only follow the OS while the operator has actually asked us to.
    if (theme !== "system") return;
    const onSystemThemeChange = () => { apply(); markThemeAnimating(); };
    media.addEventListener("change", onSystemThemeChange);
    return () => media.removeEventListener("change", onSystemThemeChange);
  }, [theme]);

  useEffect(() => {
    const media = window.matchMedia(RAIL_MEDIA);
    const apply = () => setRailForced(media.matches);
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  // Escape closes whatever dialog is open, topmost first — standard desktop
  // behavior the mouse-only close buttons don't cover.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (unsavedLeaveOpen) {
        if (!savingSettings) {
          pendingLeaveActionRef.current = null;
          setUnsavedLeaveOpen(false);
        }
        return;
      }
      if (accessTarget) { if (!teamBusy) setAccessTarget(null); return; }
      if (movingFolder) { if (!folderMoveBusy) setMovingFolder(null); return; }
      if (pendingMode) { if (!modeBusy) setPendingMode(null); return; }
      if (logView || logErr) { setLogView(null); setLogErr(null); return; }
      if (showUpdate) { setShowUpdate(false); return; }
      if (showBulk) { closeBulk(); return; }
      if (pendingView) { if (!pendingView.busy) setPendingView(null); return; }
      if (cookieTargets) { if (!cookieSaving) closeCookie(); return; }
      if (editId) { closeEdit(); return; }
      if (showCreate) closeCreate();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // One roster request at a time: on a slow link a large roster takes longer
  // than the poll interval, and stacked requests share the bandwidth until
  // every one of them fails.
  const { load, poll: pollRoster } = rosterLoader.current;

  const markArchiving = useCallback((id: string, durationMs = 1400) => {
    setArchivingIds((prev) => ({ ...prev, [id]: true }));
    window.setTimeout(() => {
      setArchivingIds((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }, durationMs);
  }, []);

  const closeAndArchiveProfile = async (id: string) => {
    setArchivingIds((prev) => ({ ...prev, [id]: true }));
    try {
      return await closeProfile(id);
    } finally {
      markArchiving(id, 1200);
    }
  };

  const loadRoster = async () => {
    try {
      const roster = await fetchProfiles();
      const reconciled = reconcileRoster(prevRosterRef.current, {
        profiles: roster.profiles,
        groups: roster.groups,
        folders: roster.folders ?? [],
        healthSources: roster.healthSources,
      });
      prevRosterRef.current = reconciled;
      if (reconciled.changed) {
        // On the unchanged path the running set is identical (profiles are
        // element-wise equal), so no archiving marks are needed; the setStates
        // below are skipped, which is what stops the 3s full re-render.
        const nextRunning = new Set(reconciled.profiles.filter((p) => p.running).map((p) => p.id));
        if (prevRunningIdsRef.current) {
          for (const prevId of prevRunningIdsRef.current) {
            if (!nextRunning.has(prevId)) {
              markArchiving(prevId, 1500);
            }
          }
        }
        prevRunningIdsRef.current = nextRunning;
        setProfiles(reconciled.profiles);
        setRegisteredGroups(reconciled.groups);
        setLocalFolders(reconciled.folders);
        setHealthSources(reconciled.healthSources);
      }
      setConnErr(null); // manages connectivity only; never clears an action error
    } catch (e) {
      setConnErr(String(e));
    } finally {
      setLoaded(true);
    }
  };

  const loadCloudEvents = async () => {
    if (!isCloudMode) {
      setCloudEvents([]);
      setCloudEventsErr(null);
      return;
    }
    setCloudEventsBusy(true);
    setCloudEventsErr(null);
    try {
      setCloudEvents((await fetchCloudEvents()).slice().reverse());
    } catch {
      setCloudEventsErr("Recent diagnostics could not be loaded.");
    } finally {
      setCloudEventsBusy(false);
    }
  };

  const loadTeam = async () => {
    if (!isCloudMode) return;
    setTeamBusy(true);
    setTeamErr(null);
    try { setTeam(await fetchCloudTeam()); }
    catch (error) { setTeamErr(error instanceof Error ? error.message : String(error)); }
    finally { setTeamBusy(false); }
  };

  const runTeamAction = async (action: string, input: Record<string, string>, done?: string): Promise<boolean> => {
    setTeamBusy(true);
    setTeamErr(null);
    try {
      await cloudWorkspaceAction(action, input);
      await loadTeam();
      if (done) flash(done);
      return true;
    } catch (error) {
      setTeamErr(error instanceof Error ? error.message : String(error));
      setTeamBusy(false);
      return false;
    }
  };

  const inviteTeamMember = async () => {
    const email = teamEmail.trim();
    const ok = await runTeamAction("invite", { email, role: teamRole }, `Invitation sent to ${email}`);
    if (ok) setTeamEmail("");
  };

  const checkDesktopUpdate = async (manual: boolean) => {
    const invoke = desktopInvoke();
    if (!invoke) {
      if (manual) setDesktopUpdateErr("Updates are available only in the desktop app.");
      return;
    }
    setDesktopUpdateChecking(true);
    if (manual) setDesktopUpdateErr(null);
    try {
      setDesktopUpdate(parseDesktopUpdateStatus(await invoke("check_for_updates")));
    } catch (error) {
      if (manual) setDesktopUpdateErr(error instanceof Error ? error.message : String(error));
    } finally {
      setDesktopUpdateChecking(false);
    }
  };

  const installDesktopUpdate = async () => {
    const invoke = desktopInvoke();
    if (!invoke || desktopUpdate?.state !== "available") return;
    const onProgress = new Channel<unknown>();
    onProgress.onmessage = (value) => {
      try {
        const message = parseDesktopUpdateMessage(value);
        if (message.phase === "ready") {
          setDesktopUpdate((status) => status?.state === "available"
            ? { ...status, version: message.version, highlights: message.highlights }
            : status);
        } else {
          setDesktopUpdateProgress(message);
        }
      } catch { /* Ignore malformed native progress without interrupting the update. */ }
    };
    setDesktopUpdateInstalling(true);
    setDesktopUpdateProgress({ phase: "preparing" });
    setDesktopUpdateErr(null);
    try {
      await invoke("update_now", { onProgress });
    } catch (error) {
      setDesktopUpdateErr(error instanceof Error ? error.message : String(error));
      setDesktopUpdateProgress(null);
      setDesktopUpdateInstalling(false);
    }
  };

  const provisionRemoteMcp = async (): Promise<RemoteMcpSettings> => {
    const created = await createCloudConnector();
    if (
      created.state !== "active" ||
      typeof created.connectorId !== "string" || !created.connectorId ||
      typeof created.deviceId !== "string" || !created.deviceId ||
      typeof created.url !== "string" || !created.url ||
      typeof created.token !== "string" || !created.token
    ) {
      throw new Error("MlioNix Cloud returned invalid Remote MCP settings.");
    }
    try {
      await storeDesktopRemoteMcpCredential({
        version: 1,
        state: "active",
        connectorId: created.connectorId,
        deviceId: created.deviceId,
        token: created.token,
      });
    } catch {
      await revokeCloudConnector(created.connectorId).catch(() => undefined);
      throw new Error("The Remote MCP access key could not be stored securely.");
    }
    return {
      state: "active",
      connectorId: created.connectorId,
      deviceId: created.deviceId,
      url: created.url,
      token: created.token,
    };
  };

  const runRemoteMcpTask = (work: () => Promise<void>): Promise<void> => {
    if (remoteMcpAccountExit.current) return Promise.resolve();
    if (remoteMcpInFlight.current) return remoteMcpInFlight.current;
    const task = work().finally(() => {
      if (remoteMcpInFlight.current === task) remoteMcpInFlight.current = null;
    });
    remoteMcpInFlight.current = task;
    return task;
  };

  const loadRemoteMcp = (): Promise<void> => runRemoteMcpTask(async () => {
    if (!isCloudMode || !cloudWorkspaceReady(cloudAuth)) {
      setRemoteMcp({ state: "idle" });
      return;
    }
    setRemoteMcpTokenVisible(false);
    setRemoteMcpCopied(null);
    setRemoteMcp({ state: "loading" });
    try {
      const stored = await readDesktopRemoteMcpCredential();
      if (stored === undefined) {
        throw new Error("Remote MCP settings are available in the desktop app.");
      }
      if (stored?.state === "disabled") {
        setRemoteMcp({ state: "disabled" });
        return;
      }
      if (stored?.state === "active") {
        const status = await fetchCloudConnector(stored.connectorId);
        if (status.state === "active" && status.url) {
          setRemoteMcp({
            state: "active",
            connectorId: stored.connectorId,
            deviceId: stored.deviceId,
            url: status.url,
            token: stored.token,
          });
          return;
        }
      }
      setRemoteMcp(await provisionRemoteMcp());
    } catch (error) {
      setRemoteMcp({ state: "error", error: error instanceof Error ? error.message : String(error) });
    }
  });

  const enableRemoteMcp = (): Promise<void> => runRemoteMcpTask(async () => {
    setRemoteMcp({ state: "loading" });
    setRemoteMcpTokenVisible(false);
    try {
      setRemoteMcp(await provisionRemoteMcp());
    } catch (error) {
      setRemoteMcp({ state: "error", error: error instanceof Error ? error.message : String(error) });
    }
  });

  const disableRemoteMcp = async () => {
    if (remoteMcp.state !== "active" || !remoteMcp.connectorId) return;
    if (!(await confirmDialog(t("Disable this Remote MCP connection? Connected clients will stop working.")))) return;
    await runRemoteMcpTask(async () => {
      setRemoteMcp({ state: "loading" });
      setRemoteMcpTokenVisible(false);
      try {
        await revokeCloudConnector(remoteMcp.connectorId!);
        await storeDesktopRemoteMcpCredential({ version: 1, state: "disabled" });
        setRemoteMcp({ state: "disabled" });
      } catch (error) {
        setRemoteMcp({ state: "error", error: error instanceof Error ? error.message : String(error) });
      }
    });
  };

  const regenerateRemoteMcp = async () => {
    if (remoteMcp.state !== "active" || !remoteMcp.connectorId) return;
    if (!(await confirmDialog(t("Generate a new Remote MCP access key? Existing clients will disconnect.")))) return;
    await runRemoteMcpTask(async () => {
      setRemoteMcp({ state: "loading" });
      setRemoteMcpTokenVisible(false);
      try {
        await revokeCloudConnector(remoteMcp.connectorId!);
        await storeDesktopRemoteMcpCredential({ version: 1, state: "disabled" });
        setRemoteMcp(await provisionRemoteMcp());
      } catch (error) {
        setRemoteMcp({ state: "error", error: error instanceof Error ? error.message : String(error) });
      }
    });
  };

  const copyRemoteMcp = async (kind: "url" | "token", value: string) => {
    try {
      await copyPlainText(value);
      setRemoteMcpCopied(kind);
      window.setTimeout(() => setRemoteMcpCopied((current) => current === kind ? null : current), 1200);
    } catch {
      setRemoteMcp((current) => ({ ...current, error: "Remote MCP connection details could not be copied." }));
    }
  };

  const prepareRemoteMcpForAccountExit = async (bestEffort = false) => {
    remoteMcpAccountExit.current = true;
    try {
      if (remoteMcpInFlight.current) await remoteMcpInFlight.current;
      const connector = await readDesktopRemoteMcpCredential();
      if (connector?.state === "active") {
        await revokeCloudConnector(connector.connectorId);
        await storeDesktopRemoteMcpCredential({ version: 1, state: "disabled" });
        setRemoteMcp({ state: "disabled" });
        setRemoteMcpTokenVisible(false);
      }
    } catch (error) {
      if (!bestEffort) throw error;
    }
  };

  const loadErrorLogsSnapshot = useCallback(async () => {
    setErrorLogBusy(true);
    setErrorLogErr(null);
    try {
      setErrorLogSnapshot(await fetchErrorLogs());
    } catch (error) {
      setErrorLogErr(error instanceof Error ? error.message : String(error));
    } finally {
      setErrorLogBusy(false);
    }
  }, []);

  const openAccountSettings = () => {
    if (view === "settings") return;
    setModeErr(null);
    setView("settings");
    setActiveSettingsSection("settings-account");
    setRemoteMcpTokenVisible(false);
    void loadRemoteMcp();
    void loadCloudEvents();
    void loadTeam();
    void loadErrorLogsSnapshot();
  };

  /** Leaving Settings must never keep a revealed Remote MCP key on screen. */
  const closeAccountSettings = () => {
    setRemoteMcpTokenVisible(false);
    setRemoteMcpCopied(null);
    setView("profiles");
  };

  const chooseMode = async (mode: "local" | "cloud"): Promise<boolean> => {
    setModeBusy(true);
    setModeErr(null);
    try {
      const result = await selectAppMode(mode);
      setAppMode(result.config);
      const needsRestart = result.restartRequired === true;
      setRestartRequired(needsRestart);
      const invoke = desktopInvoke();
      if (needsRestart && invoke) await invoke("restart_after_mode_change");
      return true;
    } catch (error) {
      setModeErr(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setModeBusy(false);
    }
  };

  const requestModeSwitch = (mode: "local" | "cloud") => {
    setModeErr(null);
    setPendingMode(mode);
  };

  const confirmModeSwitch = async () => {
    if (!pendingMode) return;
    if (await chooseMode(pendingMode)) {
      setPendingMode(null);
      closeAccountSettings();
    }
  };

  const restoreSavedSession = async (startup: boolean) => {
    if (!savedSessionRestoreEnabled.current || restoreInFlight.current) return;
    restoreInFlight.current = true;
    const generation = authGeneration.current;
    if (startup) {
      setSavedSessionPhase("restoring");
      setAuthBusy(true);
    }
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const stored = await readDesktopCloudCredentials();
          if (generation !== authGeneration.current || !savedSessionRestoreEnabled.current) return;
          if (!stored?.refreshToken || !stored.deviceCredential || !stored.queueKey) {
            setCloudAuth({ authenticated: false });
            setSavedSessionPhase("manual-signin");
            setScheduledRefreshPending(false);
            setAuthErr(null);
            return;
          }
          const result = await restoreCloudSession(
            stored.refreshToken,
            stored.deviceCredential,
            stored.queueKey,
            startup,
          );
          if (generation !== authGeneration.current || !savedSessionRestoreEnabled.current) return;
          if (typeof result.refreshToken !== "string" || !result.refreshToken) {
            throw new Error("Cloud did not return a refresh token");
          }
          await storeDesktopCloudCredentials(result.refreshToken, stored.deviceCredential);
          if (generation !== authGeneration.current || !savedSessionRestoreEnabled.current) return;
          setCloudAuth({
            authenticated: true,
            expiresAt: result.expiresAt,
            user: result.user,
            workspace: result.workspace,
            legal: result.legal,
          });
          setSavedSessionPhase("manual-signin");
          setScheduledRefreshPending(false);
          setAuthErr(null);
          return;
        } catch (error) {
          if (generation !== authGeneration.current || !savedSessionRestoreEnabled.current) return;
          if (error instanceof CloudSessionRestoreError && !error.retryable) {
            await deleteDesktopRemoteMcpCredential().catch(() => undefined);
            setRemoteMcp({ state: "idle" });
            setRemoteMcpTokenVisible(false);
            setCloudAuth({ authenticated: false });
            setSavedSessionPhase("manual-signin");
            setScheduledRefreshPending(false);
            setAuthErr(error.message);
            return;
          }
          if (attempt === 0) continue;
          const message = error instanceof CloudSessionRestoreError
            ? error.message
            : "Saved Cloud session could not be restored. Try again when the connection is available.";
          setAuthErr(message);
          if (startup) setSavedSessionPhase("retryable-failure");
          else setScheduledRefreshPending(true);
        }
      }
    } finally {
      restoreInFlight.current = false;
      if (startup && generation === authGeneration.current) setAuthBusy(false);
    }
  };

  const signInInstead = async () => {
    savedSessionRestoreEnabled.current = false;
    const generation = ++authGeneration.current;
    setAuthBusy(true);
    setAuthErr(null);
    try {
      await prepareRemoteMcpForAccountExit(true);
      await forgetCloudSession();
      await deleteDesktopRemoteMcpCredential().catch(() => undefined);
      setRemoteMcp({ state: "idle" });
      if (generation !== authGeneration.current) return;
      setCloudAuth({ authenticated: false });
      setSavedSessionPhase("manual-signin");
      setScheduledRefreshPending(false);
      setProfiles([]);
      setHealthSources([]);
      setSelected(new Set());
      setTeam(null);
      setCloudEvents([]);
      setAuthPassword("");
      setAuthNotice(null);
    } catch (error) {
      if (generation === authGeneration.current) {
        savedSessionRestoreEnabled.current = true;
        setAuthErr(error instanceof Error ? error.message : String(error));
      }
    } finally {
      remoteMcpAccountExit.current = false;
      if (generation === authGeneration.current) setAuthBusy(false);
    }
  };

  const submitCloudAuth = async () => {
    const generation = authGeneration.current;
    setAuthBusy(true);
    setAuthErr(null);
    setAuthNotice(null);
    try {
      if (authView === "signup") {
        const result = await signUpCloud(authEmail, authPassword);
        if (result.verificationRequired) {
          setConfirmationEmail(authEmail);
          setAuthCode("");
          setAuthView("verify");
        } else {
          setAuthNotice(t("Account created. You can sign in now."));
          setAuthView("signin");
        }
      } else {
        if (authView === "verify") {
          await verifyCloudSignUp(confirmationEmail, authCode);
          // The code works once: if the sign-in below fails, the user retries from the sign-in form.
          setAuthView("signin");
        }
        const stored = await readDesktopCloudCredentials();
        const result = await signInCloud(authEmail, authPassword, stored?.queueKey);
        if (generation !== authGeneration.current) return;
        if (typeof result.refreshToken !== "string" || !result.refreshToken) {
          throw new Error("Cloud did not return a refresh token");
        }
        if (typeof result.deviceCredential !== "string" || !result.deviceCredential) {
          throw new Error("Cloud did not return a device credential");
        }
        if (
          !stored?.queueKey &&
          result.queueKeyPersisted !== true &&
          (typeof result.queueKey !== "string" || !result.queueKey)
        ) {
          throw new Error("Cloud did not initialize encrypted pending sync");
        }
        const persisted = await storeDesktopCloudCredentials(
          result.refreshToken,
          result.deviceCredential,
          typeof result.queueKey === "string" ? result.queueKey : undefined,
        );
        if (generation !== authGeneration.current) return;
        savedSessionRestoreEnabled.current = true;
        setCloudAuth({
          authenticated: true,
          expiresAt: result.expiresAt,
          user: result.user,
          workspace: result.workspace,
          legal: result.legal,
        });
        setSavedSessionPhase("manual-signin");
        setScheduledRefreshPending(false);
        setAuthPassword("");
        if (!persisted) setAuthNotice(t("Signed in for this run; desktop credential storage is unavailable."));
      }
    } catch (error) {
      if (generation !== authGeneration.current) return;
      if (error instanceof CloudAuthError && error.code === "email_not_confirmed") {
        // An account that was never confirmed signs in through the code screen.
        setConfirmationEmail(authEmail);
        setAuthCode("");
        setAuthView("verify");
        setAuthNotice(t("Confirm your email first. Enter the code from the email, or send a new code."));
      } else if (error instanceof CloudAuthError && error.code === "otp_invalid") {
        setAuthErr(t("The code is wrong or has expired. Check the newest email, or send a new code."));
      } else {
        setAuthErr(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (generation === authGeneration.current) setAuthBusy(false);
    }
  };

  const signOut = async () => {
    setAuthBusy(true);
    setAuthErr(null);
    try {
      await prepareRemoteMcpForAccountExit();
      await signOutCloud();
      await deleteDesktopRemoteMcpCredential().catch(() => undefined);
      setRemoteMcp({ state: "idle" });
      authGeneration.current++;
      setCloudAuth({ authenticated: false });
      setSavedSessionPhase("manual-signin");
      setScheduledRefreshPending(false);
      setProfiles([]);
      setHealthSources([]);
      setSelected(new Set());
      setTeam(null);
      setCloudEvents([]);
      setAuthPassword("");
      setAuthNotice(null);
      closeAccountSettings();
    } catch (error) {
      setAuthErr(error instanceof Error ? error.message : String(error));
    } finally {
      remoteMcpAccountExit.current = false;
      setAuthBusy(false);
    }
  };

  const resendConfirmation = async () => {
    setAuthBusy(true);
    setAuthErr(null);
    try {
      await resendCloudSignUp(confirmationEmail);
      setAuthCode("");
      setAuthNotice(t("We sent a new email to {email}.", { email: confirmationEmail }));
    } catch (error) {
      setAuthErr(error instanceof Error ? error.message : String(error));
    } finally {
      setAuthBusy(false);
    }
  };

  const forgotPassword = async () => {
    const email = authEmail.trim();
    setAuthErr(null);
    setAuthNotice(null);
    if (!email) {
      setAuthErr(t("Enter your email, then select Forgot password."));
      return;
    }
    setAuthBusy(true);
    try {
      await requestCloudPasswordReset(email);
      setAuthNotice(t("If {email} has an account, a password reset link is on its way. Check spam too.", { email }));
    } catch (error) {
      setAuthErr(error instanceof Error ? error.message : String(error));
    } finally {
      setAuthBusy(false);
    }
  };

  const acceptInvitation = async () => {
    setAuthBusy(true);
    setAuthErr(null);
    try {
      await acceptCloudInvitation(invitationCode);
      setInvitationCode("");
      setAuthNotice("Invitation accepted.");
      setCloudAuth(await fetchCloudAuth());
      await Promise.all([load(), loadTeam()]);
    } catch (error) {
      setAuthErr(error instanceof Error ? error.message : String(error));
    } finally {
      setAuthBusy(false);
    }
  };

  const acceptCurrentLegal = async () => {
    setAuthBusy(true);
    setAuthErr(null);
    try {
      const result = await acceptCloudLegal();
      setCloudAuth((state) => state ? { ...state, legal: result.legal } : state);
    } catch (error) {
      setAuthErr(error instanceof Error ? error.message : String(error));
    } finally {
      setAuthBusy(false);
    }
  };

  useEffect(() => {
    const invoke = desktopInvoke();
    if (!invoke) return;
    let active = true;
    void invoke("last_update_result")
      .then((value) => {
        if (!active) return;
        setDesktopUpdateResult(parseDesktopUpdateResult(value));
        setDesktopUpdateResultDismissed(false);
      })
      .catch((error) => {
        if (active) setDesktopUpdateErr(error instanceof Error ? error.message : String(error));
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    fetchUiPreferences().then((prefs) => {
      if (typeof prefs.launchInterval === "number" && Number.isFinite(prefs.launchInterval) && prefs.launchInterval >= 0 && prefs.launchInterval <= 600) {
        setBatchLaunchInterval(prefs.launchInterval);
        writeSetting(LAUNCH_INTERVAL_KEY, String(prefs.launchInterval));
        writeCookieValue(LAUNCH_INTERVAL_COOKIE, String(prefs.launchInterval));
      }
      if (typeof prefs.pageSize === "number" && Number.isInteger(prefs.pageSize) && prefs.pageSize >= MIN_PAGE_SIZE && prefs.pageSize <= MAX_PAGE_SIZE && !pageSizeTouchedRef.current) {
        setPageSize(prefs.pageSize);
        writeSetting(PAGE_SIZE_KEY, String(prefs.pageSize));
        writeCookieValue(PAGE_SIZE_COOKIE, String(prefs.pageSize));
      }
      if (prefs.columnWidths && Object.keys(prefs.columnWidths).length > 0) {
        const clamped: Record<string, number> = {};
        for (const [k, v] of Object.entries(prefs.columnWidths)) {
          if (typeof v === "number" && Number.isFinite(v)) clamped[k] = clampColumnWidth(k, v);
        }
        if (Object.keys(clamped).length > 0) {
          setColumnWidths((prev) => (Object.keys(prev).length > 0 ? prev : clamped));
        }
      }
      if (Array.isArray(prefs.hiddenColumns) && !hiddenColsTouchedRef.current) {
        const nextHidden = parseHiddenColumnsList(prefs.hiddenColumns);
        setHiddenCols(nextHidden);
        const json = JSON.stringify([...nextHidden]);
        writeSetting(HIDDEN_COLUMNS_KEY, json);
        writeCookieValue(HIDDEN_COLUMNS_COOKIE, json);
      }
      if ((prefs.profileLabelMode === "name" || prefs.profileLabelMode === "number") && !profileLabelModeTouchedRef.current) {
        setProfileLabelMode(prefs.profileLabelMode);
        writeSetting(PROFILE_LABEL_MODE_KEY, prefs.profileLabelMode);
        writeCookieValue(PROFILE_LABEL_MODE_COOKIE, prefs.profileLabelMode);
      }
      if (prefs.theme) {
        const nextTheme = readThemeChoice("", prefs.theme);
        if (nextTheme === prefs.theme) {
          setTheme(nextTheme);
          writeSetting(THEME_KEY, nextTheme);
          try { document.cookie = themeCookie(nextTheme); } catch {}
        }
      }
      if (prefs.startupPreset) setStartupPreset(prefs.startupPreset);
      if (prefs.browserUiLocaleSettings) setBrowserUiLocaleSettings(prefs.browserUiLocaleSettings);
      if (prefs.translateSettings) setTranslateSettings(prefs.translateSettings);
      if (prefs.accessControlPreset) {
        setAccessControlPreset({ ...prefs.accessControlPreset, localAccessEnabled: false, localAccessUrls: [] });
      }
      if (prefs.simulatedPasteSettings) setSimulatedPasteSettings(prefs.simulatedPasteSettings);
      if (prefs.ipChannelSettings) setIpChannelSettings(parseIpChannelSettings(prefs.ipChannelSettings));
      if (prefs.webRtcSettings) setWebRtcSettings(parseWebRtcSettings(prefs.webRtcSettings));
      if (prefs.downloadSettings) setDownloadSettings(parseDownloadSettings(prefs.downloadSettings));
      if (prefs.cacheSettings) setCacheSettings(parseCacheManagementSettings(prefs.cacheSettings));
    }).catch(() => {});
  }, []);

  useEffect(() => {
    fetchAppMode().then((config) => {
      setAppMode(config);
      setRestartRequired(config.restartRequired === true);
    }).catch((error) => {
      setConnErr(String(error));
      setLoaded(true);
    });
  }, []);

  useEffect(() => {
    if (restartRequired) return;
    const readiness = appMode?.mode === "local"
      ? "local"
      : appMode?.mode === "cloud" && cloudAuth !== null
        ? cloudAuth.authenticated ? "cloud_authenticated" : "sign_in_required"
        : null;
    const invoke = desktopInvoke();
    if (!readiness || !invoke || publishedRuntimeReadiness.current === readiness) return;
    let active = true;
    let retry: number | undefined;
    publishedRuntimeReadiness.current = readiness;
    void invoke("agent_runtime_ready", { readiness }).catch(() => {
      if (!active || publishedRuntimeReadiness.current !== readiness) return;
      publishedRuntimeReadiness.current = null;
      retry = window.setTimeout(() => {
        if (active) setRuntimeReadinessAttempt((attempt) => attempt + 1);
      }, 500);
    });
    return () => {
      active = false;
      if (retry !== undefined) window.clearTimeout(retry);
    };
  }, [appMode?.mode, cloudAuth?.authenticated, restartRequired, runtimeReadinessAttempt]);

  useEffect(() => {
    if (!appMode || restartRequired || desktopUpdateCheckStarted.current) return;
    desktopUpdateCheckStarted.current = true;
    void checkDesktopUpdate(false);
  }, [appMode?.mode, restartRequired]);

  useEffect(() => {
    if (appMode?.mode !== "cloud" || restartRequired) return;
    let active = true;
    const generation = authGeneration.current;
    setSavedSessionPhase("restoring");
    const restore = async () => {
      try {
        const state = await fetchCloudAuth();
        if (cloudSessionContextReady(state)) {
          if (active && generation === authGeneration.current) {
            setCloudAuth(state);
            setSavedSessionPhase("manual-signin");
            setAuthErr(null);
          }
          return;
        }
      } catch {
        // A saved session can still recover when the first status probe fails.
      }
      if (active && generation === authGeneration.current) await restoreSavedSession(true);
    };
    void restore();
    return () => { active = false; };
  }, [appMode?.mode, restartRequired]);

  useEffect(() => {
    if (
      appMode?.mode !== "cloud" ||
      restartRequired ||
      !cloudAuth?.authenticated ||
      !cloudAuth.expiresAt
    ) return;
    const delay = Math.max(1_000, cloudAuth.expiresAt - Date.now() - 60_000);
    const timer = window.setTimeout(() => { void restoreSavedSession(false); }, delay);
    return () => window.clearTimeout(timer);
  }, [appMode?.mode, restartRequired, cloudAuth?.authenticated, cloudAuth?.expiresAt]);

  useEffect(() => {
    if (appMode?.mode !== "cloud" || restartRequired) return;
    const retryWhenOnline = () => {
      if (savedSessionPhase === "retryable-failure") void restoreSavedSession(true);
      else if (scheduledRefreshPending) void restoreSavedSession(false);
    };
    window.addEventListener("online", retryWhenOnline);
    return () => window.removeEventListener("online", retryWhenOnline);
  }, [appMode?.mode, restartRequired, savedSessionPhase, scheduledRefreshPending]);

  useEffect(() => {
    if (!isCloudMode || !workspaceReady || restartRequired) return;
    void loadTeam();
  }, [isCloudMode, restartRequired, workspaceReady]);

  useEffect(() => {
    if (view !== "settings" || !isCloudMode || !workspaceReady || restartRequired) return;
    void loadRemoteMcp();
  }, [view, isCloudMode, restartRequired, workspaceReady]);

  useEffect(() => {
    if (!appMode || !workspaceReady || restartRequired) return;
    load();
    fetchHealth().then((health) => { setAppVersion(health.version); setLogDir(health.logDir); }).catch(() => {});
    // The extension registry is local to this computer in both modes; Cloud
    // profiles carry assignments and load the matching uploads at launch.
    fetchExtensions().then(setExtensions).catch(() => {});
    if (appMode.mode === "local") {
      fetchDiagnose().then(setDiag).catch(() => {});
    }
  }, [appMode?.mode, restartRequired, workspaceReady]);

  // Roster polling runs hot (3s) while anything is moving — a launch in
  // flight, a running profile, or a runtime download — and backs off to 10s
  // when idle. User actions already call load() after mutations, so
  // freshness after an action is unaffected.
  const rosterActive = Object.values(busy).some(Boolean) || profiles.some((p) => p.running) || runtimeDownloads.length > 0;

  useEffect(() => {
    if (!appMode || !workspaceReady || restartRequired) return;
    const t = setInterval(pollRoster, rosterActive ? REFRESH_MS : IDLE_REFRESH_MS);
    return () => clearInterval(t);
  }, [appMode?.mode, restartRequired, workspaceReady, rosterActive]);

  // Both browsers delete saved site data when the profiles drive is almost full.
  useEffect(() => {
    let live = true;
    const check = () => void fetchDiskSpace().then((next) => { if (live) setDiskSpace(next); }).catch(() => {});
    check();
    const timer = setInterval(check, 60_000);
    return () => { live = false; clearInterval(timer); };
  }, []);

  // Browser runtime downloads: read once when the profile count changes (a new profile
  // starts its download), then every second while one runs or a row is busy opening.
  const anyBusy = Object.values(busy).some(Boolean);
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    const poll = () => {
      void fetchRuntimeDownloads().then((next) => {
        if (!live) return;
        setRuntimeDownloads(next);
        if (next.length > 0 || anyBusy) timer = window.setTimeout(poll, 1000);
      }).catch(() => {
        // A missed check must not freeze the label while a row still opens.
        if (live && anyBusy) timer = window.setTimeout(poll, 1000);
      });
    };
    poll();
    return () => { live = false; window.clearTimeout(timer); };
  }, [anyBusy, profiles.length]);

  // Live 2FA code in the Edit modal: fetch the current TOTP, count it down
  // locally, and refetch when the window rolls over.
  useEffect(() => {
    if (!editId || isCloudMode) { setEditTotp(null); return; }
    let alive = true;
    const tick = async () => {
      try {
        const r = await fetchTotp(editId);
        if (alive) setEditTotp(r.code ? { code: r.code, secs: r.secondsRemaining ?? 30 } : null);
      } catch { if (alive) setEditTotp(null); }
    };
    tick();
    const timer = setInterval(() => {
      setEditTotp((t) => {
        if (!t) return t;
        if (t.secs <= 1) { tick(); return t; }
        return { ...t, secs: t.secs - 1 };
      });
    }, 1000);
    return () => { alive = false; clearInterval(timer); };
  }, [editId, isCloudMode]);

  const folders = useMemo<FolderInfo[]>(() => {
    if (isCloudMode) return team?.folders.filter((folder) => !folder.archivedAt) ?? [];
    const metadata = new Map(localFolders.map((folder) => [folder.name, folder]));
    return [...new Set([...registeredGroups, ...profiles.map((profile) => profile.group).filter(Boolean)])]
      .map((name) => metadata.get(name) ?? { name });
  }, [isCloudMode, team?.folders, localFolders, registeredGroups, profiles]);
  const tree = useMemo(() => folderTree(folders), [folders]);
  const groups = useMemo(() => ["all", ...tree.map((folder) => folder.name)], [tree]);
  const selectedScope = useMemo(() => folderScope(folders, group), [folders, group]);
  const sharedProfiles = useMemo(() => isCloudMode
    ? profiles.filter((profile) => !folders.some((folder) => folder.name === profile.group)) : [], [isCloudMode, profiles, folders]);
  const breadcrumb = tree.find((folder) => folder.name === group);
  const folderLabel = (name: string) => folders.find((folder) => folder.name === name)?.label ?? name;

  /**
   * Every profile's visible "No.", resolved once against the unsorted roster so
   * sorting or paging can never renumber a row underneath the operator.
   */
  const numbering = useMemo(() => {
    const map = new Map<string, { value: string; custom: boolean }>();
    profiles.forEach((profile, index) => map.set(profile.id, displayNo(profile, index)));
    return map;
  }, [profiles]);

  const openClearCache = (rows: UiProfile[]) => {
    if (rows.length === 0) return;
    setClearCacheProfiles(rows.map((row) => ({
      id: row.id,
      name: row.name,
      no: numbering.get(row.id)?.value ?? displayNo(row, 0).value,
      platform: row.platform || "—",
      group: row.group || "—",
      proxy: row.proxy || "—",
    })));
    setClearCacheOpen(true);
  };

  const openCookieBot = (rows: UiProfile[], initialTab: "config" | "progress" = "config") => {
    setCookieBotProfiles(rows.map((row) => ({
      id: row.id,
      name: row.name,
      no: numbering.get(row.id)?.value ?? displayNo(row, 0).value,
      engine: row.engine ?? "chromium",
      running: Boolean(row.running),
      proxy: row.proxy ?? null,
    })));
    setCookieBotInitialTab(initialTab);
    setCookieBotOpen(true);
  };

  const sortField = (p: UiProfile, key: SortKey): string | number => {
    switch (key) {
      case "no": return Number(numbering.get(p.id)?.value ?? 0);
      case "name": return p.name.toLowerCase();
      case "group": return p.group.toLowerCase();
      case "platform": return p.platform.toLowerCase();
      case "proxy": return (p.proxy ?? "").toLowerCase();
      case "notes": return (p.notes ?? "").toLowerCase();
      case "status": return p.running ? 0 : 1;
      default: return 0;
    }
  };

  const filtered = useMemo(() => {
    const trimmedQ = q.trim();
    const rangeMatch = trimmedQ ? NUMBER_RANGE_RE.exec(trimmedQ) : null;
    const rangeMin = rangeMatch ? Math.min(Number(rangeMatch[1]), Number(rangeMatch[2])) : 0;
    const rangeMax = rangeMatch ? Math.max(Number(rangeMatch[1]), Number(rangeMatch[2])) : 0;
    const needle = trimmedQ.toLowerCase();

    const matched = profiles.filter((p) => {
      if (sharedOnly ? !sharedProfiles.includes(p) : group !== "all" && !selectedScope.has(p.group)) return false;
      if (trimmedQ) {
        const no = numbering.get(p.id)?.value ?? "";
        // Range search (e.g. "5-8"): strictly matches numeric profile No. only, and only when 编号 is checked.
        if (rangeMatch) {
          if (!searchFields.has("number")) return false;
          if (!/^\d+$/.test(no)) return false;
          const num = Number(no);
          return num >= rangeMin && num <= rangeMax;
        }
        if (searchFields.size === 0) return false;
        let hit = false;
        if (!hit && searchFields.has("number")) {
          if (
            no.toLowerCase().includes(needle) ||
            (p.customNo ?? "").toLowerCase().includes(needle) ||
            p.id.toLowerCase().includes(needle)
          ) hit = true;
        }
        if (!hit && searchFields.has("name")) {
          if (p.name.toLowerCase().includes(needle)) hit = true;
        }
        if (!hit && searchFields.has("platform")) {
          if ((p.platform ?? "").toLowerCase().includes(needle)) hit = true;
        }
        if (!hit && searchFields.has("tags")) {
          if ((p.tags ?? []).some((tag) => tag.toLowerCase().includes(needle))) hit = true;
        }
        if (!hit && searchFields.has("proxy")) {
          const proxyHaystack = [
            p.proxy ?? "",
            p.proxyCheck?.ip ?? "",
            p.proxyCheck?.country ?? "",
            p.proxyCheck?.region ?? "",
            p.proxyCheck?.city ?? "",
            p.proxyError ?? "",
          ].join(" ").toLowerCase();
          if (proxyHaystack.includes(needle)) hit = true;
        }
        if (!hit && searchFields.has("notes")) {
          if ((p.notes ?? "").toLowerCase().includes(needle)) hit = true;
        }
        if (!hit && searchFields.has("group")) {
          if ((p.group ?? "").toLowerCase().includes(needle)) hit = true;
        }
        if (!hit) return false;
      }
      return true;
    });
    return matched.sort((a, b) => {
      const left = sortField(a, sort.key);
      const right = sortField(b, sort.key);
      if (left < right) return -sort.dir;
      if (left > right) return sort.dir;
      return a.id.localeCompare(b.id);
    });
  }, [profiles, group, sharedOnly, sharedProfiles, selectedScope, q, searchFields, sort, numbering]);

  const profilePageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const visibleProfilePage = Math.min(profilePage, profilePageCount - 1);
  const visibleProfiles = filtered.slice(visibleProfilePage * pageSize, (visibleProfilePage + 1) * pageSize);
  useEffect(() => { setProfilePage(0); shiftSelectStateRef.current = createShiftSelectState(); }, [q, group, sharedOnly, pageSize]);
  useEffect(() => { shiftSelectStateRef.current = createShiftSelectState(); }, [visibleProfilePage, sort]);

  const editSerial = editId ? profiles.find((profile) => profile.id === editId)?.serial ?? null : null;
  const editRunning = editId ? profiles.find((profile) => profile.id === editId)?.running === true : false;
  const createHasProxy = !!(form.host.trim() || form.port.trim() || form.user.trim() || form.pass);
  const editHasProxy = !!(editForm.proxy ?? "").trim();
  const editProxyChanged = (editForm.proxy ?? "") !== editInitialProxy.proxy ||
    (editHasProxy && editForm.proxyType !== editInitialProxy.proxyType);

  const pastedRecordCount = bulkText.trim() ? countPastedRecords(bulkText) : null;

  const folderMenuRef = useDismiss<HTMLSpanElement>(folderMenu !== null, () => setFolderMenu(null));
  const colsRef = useDismiss<HTMLDivElement>(colsOpen, () => setColsOpen(false));
  const themeMenuRef = useDismiss<HTMLDivElement>(themeMenuOpen, () => setThemeMenuOpen(false));
  const nodesRef = useDismiss<HTMLDivElement>(nodesOpen, () => setNodesOpen(false));
  const exportRef = useDismiss<HTMLDivElement>(exportOpen, () => setExportOpen(false));
  const moveMenuRef = useDismiss<HTMLDivElement>(moveMenuOpen, () => setMoveMenuOpen(false));
  const launchIntervalRef = useDismiss<HTMLDivElement>(launchIntervalOpen, () => setLaunchIntervalOpen(false));
  const toolbarMoreRef = useDismiss<HTMLDivElement>(toolbarMoreOpen, () => { setToolbarMoreOpen(false); setToolbarMoreSub(null); });


  const columnVisible = (key: ColumnKey) => key === "action" || !hiddenCols.has(key);
  const toggleColumn = (key: ColumnKey) => {
    if (key === "action") return;
    hiddenColsTouchedRef.current = true;
    setHiddenCols((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      const arr = [...next];
      const json = JSON.stringify(arr);
      writeSetting(HIDDEN_COLUMNS_KEY, json);
      writeCookieValue(HIDDEN_COLUMNS_COOKIE, json);
      void saveUiPreferences({ hiddenColumns: arr });
      return next;
    });
  };
  const applyPageSize = (size: number) => {
    const safe = Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, Math.trunc(size) || PROFILE_PAGE_SIZE));
    pageSizeTouchedRef.current = true;
    setPageSize(safe);
    writeSetting(PAGE_SIZE_KEY, String(safe));
    writeCookieValue(PAGE_SIZE_COOKIE, String(safe));
    void saveUiPreferences({ pageSize: safe });
  };
  const chooseTheme = (choice: ThemeChoice) => {
    setTheme(choice);
    writeSetting(THEME_KEY, choice);
    try { document.cookie = themeCookie(choice); } catch {}
    void saveUiPreferences({ theme: choice });
  };
  const chooseProfileLabelMode = (mode: ProfileLabelMode) => {
    profileLabelModeTouchedRef.current = true;
    setProfileLabelMode(mode);
    writeSetting(PROFILE_LABEL_MODE_KEY, mode);
    writeCookieValue(PROFILE_LABEL_MODE_COOKIE, mode);
    void saveUiPreferences({ profileLabelMode: mode });
  };
  const [servicesSettingErr, setServicesSettingErr] = useState("");
  const showServices = async (shown: boolean) => {
    setServicesSettingErr("");
    setAppMode((current) => current ? { ...current, servicesHidden: !shown } : current);
    try {
      await saveServicesHidden(!shown);
    } catch (error) {
      setAppMode((current) => current ? { ...current, servicesHidden: shown } : current);
      setServicesSettingErr(error instanceof Error ? error.message : String(error));
    }
  };

  const [startupPreset, setStartupPreset] = useState<StartupPresetSettings>(DEFAULT_STARTUP_PRESET);
  const [browserUiLocaleSettings, setBrowserUiLocaleSettings] = useState<BrowserUiLocaleSettings>(DEFAULT_BROWSER_UI_LOCALE_SETTINGS);
  const [translateSettings, setTranslateSettings] = useState<TranslateSettings>(DEFAULT_TRANSLATE_SETTINGS);
  const [accessControlPreset, setAccessControlPreset] = useState<AccessControlPresetSettings>(DEFAULT_ACCESS_CONTROL_PRESET);
  const [simulatedPasteSettings, setSimulatedPasteSettings] = useState<SimulatedPasteSettings>(DEFAULT_SIMULATED_PASTE_SETTINGS);
  const [ipChannelSettings, setIpChannelSettings] = useState<IpChannelSettings>(DEFAULT_IP_CHANNEL_SETTINGS);
  const [webRtcSettings, setWebRtcSettings] = useState<WebRtcSettings>(DEFAULT_WEBRTC_SETTINGS);
  const [downloadSettings, setDownloadSettings] = useState<DownloadSettings>(DEFAULT_DOWNLOAD_SETTINGS);
  const [cacheSettings, setCacheSettings] = useState<CacheManagementSettings>(DEFAULT_CACHE_MANAGEMENT_SETTINGS);
  const [cacheActionBusy, setCacheActionBusy] = useState<"clean" | "repair" | "pick" | "open" | null>(null);

  // Generic Settings Draft (Dirty State) & Anchor Navigation + ScrollSpy
  const committedSettings = useMemo<SettingsDraftState>(
    () => ({
      theme,
      language,
      servicesHidden: appMode?.servicesHidden === true,
      profileLabelMode,
      startupPreset,
      browserUiLocaleSettings,
      translateSettings,
      accessControlPreset,
      simulatedPasteSettings,
      ipChannelSettings,
      webRtcSettings,
      downloadSettings,
      cacheSettings,
    }),
    [theme, language, appMode?.servicesHidden, profileLabelMode, startupPreset, browserUiLocaleSettings, translateSettings, accessControlPreset, simulatedPasteSettings, ipChannelSettings, webRtcSettings, downloadSettings, cacheSettings],
  );
  const [settingsDraft, setSettingsDraft] = useState<SettingsDraftState>(committedSettings);
  const prevCommittedRef = useRef<SettingsDraftState>(committedSettings);
  useEffect(() => {
    const prev = prevCommittedRef.current;
    prevCommittedRef.current = committedSettings;
    setSettingsDraft((draft) => ({
      theme: draft.theme === prev.theme ? committedSettings.theme : draft.theme,
      language: draft.language === prev.language ? committedSettings.language : draft.language,
      servicesHidden: draft.servicesHidden === prev.servicesHidden ? committedSettings.servicesHidden : draft.servicesHidden,
      profileLabelMode: draft.profileLabelMode === prev.profileLabelMode ? committedSettings.profileLabelMode : draft.profileLabelMode,
      startupPreset: JSON.stringify(draft.startupPreset) === JSON.stringify(prev.startupPreset)
        ? committedSettings.startupPreset
        : draft.startupPreset,
      browserUiLocaleSettings: JSON.stringify(draft.browserUiLocaleSettings) === JSON.stringify(prev.browserUiLocaleSettings)
        ? committedSettings.browserUiLocaleSettings
        : draft.browserUiLocaleSettings,
      translateSettings: JSON.stringify(draft.translateSettings) === JSON.stringify(prev.translateSettings)
        ? committedSettings.translateSettings
        : draft.translateSettings,
      accessControlPreset: JSON.stringify(draft.accessControlPreset) === JSON.stringify(prev.accessControlPreset)
        ? committedSettings.accessControlPreset
        : draft.accessControlPreset,
      simulatedPasteSettings: JSON.stringify(draft.simulatedPasteSettings) === JSON.stringify(prev.simulatedPasteSettings)
        ? committedSettings.simulatedPasteSettings
        : draft.simulatedPasteSettings,
      ipChannelSettings: JSON.stringify(draft.ipChannelSettings) === JSON.stringify(prev.ipChannelSettings)
        ? committedSettings.ipChannelSettings
        : draft.ipChannelSettings,
      webRtcSettings: JSON.stringify(draft.webRtcSettings) === JSON.stringify(prev.webRtcSettings)
        ? committedSettings.webRtcSettings
        : draft.webRtcSettings,
      downloadSettings: JSON.stringify(draft.downloadSettings) === JSON.stringify(prev.downloadSettings)
        ? committedSettings.downloadSettings
        : draft.downloadSettings,
      cacheSettings: JSON.stringify(draft.cacheSettings) === JSON.stringify(prev.cacheSettings)
        ? committedSettings.cacheSettings
        : draft.cacheSettings,
    }));
  }, [committedSettings]);

  const updateSettingsDraft = useCallback((patch: Partial<SettingsDraftState>) => {
    setSettingsDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const settingsDirtyBySection = useMemo(
    () => ({
      appearance:
        settingsDraft.theme !== committedSettings.theme ||
        settingsDraft.language !== committedSettings.language ||
        settingsDraft.servicesHidden !== committedSettings.servicesHidden,
      profileLabel: settingsDraft.profileLabelMode !== committedSettings.profileLabelMode,
      startup: JSON.stringify(settingsDraft.startupPreset) !== JSON.stringify(committedSettings.startupPreset),
      browserUiLocale: JSON.stringify(settingsDraft.browserUiLocaleSettings) !== JSON.stringify(committedSettings.browserUiLocaleSettings),
      translate: JSON.stringify(settingsDraft.translateSettings) !== JSON.stringify(committedSettings.translateSettings),
      accessControl: JSON.stringify(settingsDraft.accessControlPreset) !== JSON.stringify(committedSettings.accessControlPreset),
      simulatedPaste: JSON.stringify(settingsDraft.simulatedPasteSettings) !== JSON.stringify(committedSettings.simulatedPasteSettings),
      ipChannel:
        JSON.stringify(settingsDraft.ipChannelSettings) !== JSON.stringify(committedSettings.ipChannelSettings) ||
        JSON.stringify(settingsDraft.webRtcSettings) !== JSON.stringify(committedSettings.webRtcSettings),
      downloadBehavior: JSON.stringify(settingsDraft.downloadSettings) !== JSON.stringify(committedSettings.downloadSettings),
      cacheManagement: JSON.stringify(settingsDraft.cacheSettings) !== JSON.stringify(committedSettings.cacheSettings),
      directBypass: directBypassDirty,
    }),
    [settingsDraft, committedSettings, directBypassDirty],
  );

  const isSettingsDirty =
    settingsDirtyBySection.appearance ||
    settingsDirtyBySection.profileLabel ||
    settingsDirtyBySection.startup ||
    settingsDirtyBySection.browserUiLocale ||
    settingsDirtyBySection.translate ||
    settingsDirtyBySection.accessControl ||
    settingsDirtyBySection.simulatedPaste ||
    settingsDirtyBySection.ipChannel ||
    settingsDirtyBySection.downloadBehavior ||
    settingsDirtyBySection.cacheManagement ||
    settingsDirtyBySection.directBypass;

  const commitAllSettings = async (): Promise<boolean> => {
    setSavingSettings(true);
    setActionErr(null);
    try {
      if (settingsDraft.theme !== committedSettings.theme) {
        chooseTheme(settingsDraft.theme);
      }
      if (settingsDraft.language !== committedSettings.language) {
        setLanguage(settingsDraft.language);
      }
      if (settingsDraft.servicesHidden !== committedSettings.servicesHidden) {
        await showServices(!settingsDraft.servicesHidden);
      }
      if (settingsDraft.profileLabelMode !== committedSettings.profileLabelMode) {
        chooseProfileLabelMode(settingsDraft.profileLabelMode);
      }
      if (
        settingsDirtyBySection.startup ||
        settingsDirtyBySection.browserUiLocale ||
        settingsDirtyBySection.translate ||
        settingsDirtyBySection.accessControl ||
        settingsDirtyBySection.simulatedPaste ||
        settingsDirtyBySection.ipChannel ||
        settingsDirtyBySection.downloadBehavior ||
        settingsDirtyBySection.cacheManagement
      ) {
        const nextStartup = parseStartupPreset(settingsDraft.startupPreset);
        const nextBrowserUiLocale = parseBrowserUiLocaleSettings(settingsDraft.browserUiLocaleSettings);
        const nextTranslate = parseTranslateSettings(settingsDraft.translateSettings);
        const nextAccessControl = {
          ...parseAccessControlPreset(settingsDraft.accessControlPreset),
          localAccessEnabled: false,
          localAccessUrls: [],
        };
        const nextSimulatedPaste = parseSimulatedPasteSettings(settingsDraft.simulatedPasteSettings);
        const nextIpChannel = parseIpChannelSettings(settingsDraft.ipChannelSettings);
        const nextWebRtc = parseWebRtcSettings(settingsDraft.webRtcSettings);
        const nextDownload = parseDownloadSettings(settingsDraft.downloadSettings);
        const nextCache = parseCacheManagementSettings(settingsDraft.cacheSettings, cacheSettings.cacheDir);
        const savedOk = await saveUiPreferences({
          startupPreset: nextStartup,
          browserUiLocaleSettings: nextBrowserUiLocale,
          translateSettings: nextTranslate,
          accessControlPreset: nextAccessControl,
          simulatedPasteSettings: nextSimulatedPaste,
          ipChannelSettings: nextIpChannel,
          webRtcSettings: nextWebRtc,
          downloadSettings: nextDownload,
          cacheSettings: nextCache,
        });
        if (!savedOk) throw new Error(t("Failed to save settings"));
        setStartupPreset(nextStartup);
        setBrowserUiLocaleSettings(nextBrowserUiLocale);
        setTranslateSettings(nextTranslate);
        setAccessControlPreset(nextAccessControl);
        setSimulatedPasteSettings(nextSimulatedPaste);
        setIpChannelSettings(nextIpChannel);
        setWebRtcSettings(nextWebRtc);
        setDownloadSettings(nextDownload);
        setCacheSettings(nextCache);
        setSettingsDraft((draft) => ({
          ...draft,
          startupPreset: nextStartup,
          browserUiLocaleSettings: nextBrowserUiLocale,
          translateSettings: nextTranslate,
          accessControlPreset: nextAccessControl,
          simulatedPasteSettings: nextSimulatedPaste,
          ipChannelSettings: nextIpChannel,
          webRtcSettings: nextWebRtc,
          downloadSettings: nextDownload,
          cacheSettings: nextCache,
        }));
        if (settingsDirtyBySection.accessControl || settingsDirtyBySection.cacheManagement) void load();
      }
      await directBypassDraftRef.current?.save();
      flash(t("Settings saved"));
      return true;
    } catch (error) {
      setActionErr(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCleanCacheNow = async () => {
    if (cacheActionBusy) return;
    setCacheActionBusy("clean");
    setActionErr(null);
    try {
      const res = await cleanCacheNow();
      if (!res.ok) throw new Error(res.error || t("Failed to save settings"));
      const freed = res.freedBytes ?? 0;
      if (freed > 0) {
        flash(t("Cache cleaned: {profiles} profile(s), freed {size}.", {
          profiles: String(res.cleanedProfiles ?? 0),
          size: formatFreedBytes(freed),
        }));
      } else {
        flash(t("Cache cleaned ({profiles} closed profile(s) inspected; {skipped} running profile(s) skipped).", {
          profiles: String(res.cleanedProfiles ?? 0),
          skipped: String(res.skippedRunning ?? 0),
        }));
      }
    } catch (error) {
      setActionErr(error instanceof Error ? error.message : String(error));
    } finally {
      setCacheActionBusy(null);
    }
  };

  const handleRepairCacheData = async () => {
    if (cacheActionBusy) return;
    setCacheActionBusy("repair");
    setActionErr(null);
    try {
      const res = await repairCacheData();
      if (!res.ok) throw new Error(res.error || t("Conversion failed"));
      flash(t("Data repair complete: inspected {inspected} directory(s), repaired {repaired}.", {
        inspected: String(res.inspected ?? 0),
        repaired: String(res.repaired ?? 0),
      }));
      void load();
    } catch (error) {
      setActionErr(error instanceof Error ? error.message : String(error));
    } finally {
      setCacheActionBusy(null);
    }
  };

  const handlePickCacheDir = async () => {
    if (cacheActionBusy) return;
    setCacheActionBusy("pick");
    setActionErr(null);
    const initialDir = settingsDraft.cacheSettings.cacheDir || cacheSettings.cacheDir || undefined;
    try {
      const invoke = desktopInvoke();
      let picked: string | null = null;
      if (invoke) {
        const result = await invoke("pick_folder", { initialDir });
        picked = typeof result === "string" && result.trim() ? result.trim() : null;
      } else {
        const res = await pickCacheFolderFallback(initialDir);
        if (!res.ok && res.error) throw new Error(res.error);
        if (!res.cancelled && res.dir?.trim()) picked = res.dir.trim();
      }
      if (picked) {
        updateSettingsDraft({
          cacheSettings: {
            ...settingsDraft.cacheSettings,
            cacheDir: picked,
          },
        });
      }
    } catch (error) {
      setActionErr(error instanceof Error ? error.message : String(error));
    } finally {
      setCacheActionBusy(null);
    }
  };

  const handleOpenCacheFolder = async () => {
    if (cacheActionBusy) return;
    setCacheActionBusy("open");
    setActionErr(null);
    try {
      const res = await openCacheFolder(settingsDraft.cacheSettings.cacheDir || cacheSettings.cacheDir || undefined);
      if (!res.ok) throw new Error(res.error || t("Proxy check is unavailable. Try again later."));
      flash(t("Opened cache folder") + (res.dir ? `: ${res.dir}` : ""));
    } catch (error) {
      setActionErr(error instanceof Error ? error.message : String(error));
    } finally {
      setCacheActionBusy(null);
    }
  };

  const discardAllSettings = () => {
    setSettingsDraft(committedSettings);
    directBypassDraftRef.current?.discard();
    setServicesSettingErr("");
  };

  const guardedSettingsNavigate = (action: () => void) => {
    if (view === "settings" && isSettingsDirty) {
      pendingLeaveActionRef.current = action;
      setUnsavedLeaveOpen(true);
      return;
    }
    action();
  };

  const selectFolder = (name: string) => {
    guardedSettingsNavigate(() => {
      setSharedOnly(false);
      setRosterScope("main");
      setGroup(name);
      setView("profiles");
    });
  };

  const scrollToSettingsSection = (id: SettingsSectionId) => {
    const container = settingsScrollRef.current;
    const target = settingsSectionRefs.current[id];
    scrollSpyLockUntilRef.current = performance.now() + 560;
    setActiveSettingsSection(id);
    if (container && target) {
      const delta = target.getBoundingClientRect().top - container.getBoundingClientRect().top;
      container.scrollTo({
        top: Math.max(0, container.scrollTop + delta - 16),
        behavior: "smooth",
      });
    }
  };

  const scrollSpyRafRef = useRef<number | null>(null);
  const handleSettingsScroll = () => {
    if (scrollSpyRafRef.current !== null) return;
    scrollSpyRafRef.current = window.requestAnimationFrame(() => {
      scrollSpyRafRef.current = null;
      if (performance.now() < scrollSpyLockUntilRef.current) return;
      const container = settingsScrollRef.current;
      if (!container) return;
      if (container.scrollTop + container.clientHeight >= container.scrollHeight - 20) {
        const last = SETTINGS_SECTIONS[SETTINGS_SECTIONS.length - 1]!.id;
        setActiveSettingsSection(last);
        return;
      }
      const containerTop = container.getBoundingClientRect().top;
      let current: SettingsSectionId = SETTINGS_SECTIONS[0]!.id;
      for (const sec of SETTINGS_SECTIONS) {
        const el = settingsSectionRefs.current[sec.id];
        if (!el) continue;
        if (el.getBoundingClientRect().top - containerTop <= 96) {
          current = sec.id;
        }
      }
      setActiveSettingsSection(current);
    });
  };

  const syncAnchorIndicator = useCallback(() => {
    const item = settingsAnchorItemRefs.current[activeSettingsSection];
    if (!item || view !== "settings") {
      setSettingsIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }
    setSettingsIndicator({
      top: item.offsetTop,
      height: item.offsetHeight,
      visible: true,
    });
  }, [activeSettingsSection, view]);

  useLayoutEffect(() => {
    syncAnchorIndicator();
  }, [syncAnchorIndicator, language, isCloudMode, settingsDirtyBySection]);

  useEffect(() => {
    if (view !== "settings") return;
    const listEl = settingsAnchorListRef.current;
    if (!listEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncAnchorIndicator());
    ro.observe(listEl);
    return () => ro.disconnect();
  }, [view, syncAnchorIndicator]);

  useEffect(() => {
    const recent = new Map<string, number>();
    const reportOnce = (source: string, message: string, stack?: string) => {
      const msgText = message.trim();
      if (!msgText) return;
      const key = `${source}:${msgText.slice(0, 140)}`;
      const now = Date.now();
      const prev = recent.get(key) ?? 0;
      if (now - prev < 5000) return;
      recent.set(key, now);
      reportSystemErrorToServer(source, msgText, stack);
    };
    const onWinError = (event: ErrorEvent) => {
      const err = event.error instanceof Error ? event.error : null;
      reportOnce(
        "web.error",
        err?.message || event.message || "Unhandled window error",
        err?.stack || `${event.filename ?? ""}:${event.lineno ?? 0}:${event.colno ?? 0}`,
      );
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const msgText = reason instanceof Error ? reason.message : String(reason ?? "Unhandled promise rejection");
      const stack = reason instanceof Error ? reason.stack : undefined;
      reportOnce("web.unhandledRejection", msgText, stack);
    };
    window.addEventListener("error", onWinError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => {
      window.removeEventListener("error", onWinError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }, []);
  const toggleSidebar = () =>
    setSidebarCollapsed((collapsed) => {
      writeSetting(SIDEBAR_KEY, collapsed ? "0" : "1");
      return !collapsed;
    });
  const toggleSort = (key: SortKey) =>
    setSort((current) => (current.key === key ? { key, dir: current.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
  const refreshRoster = async () => {
    setRefreshing(true);
    try { await Promise.all([load(), isCloudMode ? loadTeam() : Promise.resolve()]); } finally { setRefreshing(false); }
  };
  useEffect(() => {
    if (profilePage !== visibleProfilePage) setProfilePage(visibleProfilePage);
  }, [profilePage, visibleProfilePage]);

  const runningCount = profiles.filter((p) => p.running).length;
  const selectedMobileCount = profiles.filter((p) => selected.has(p.id) && p.mobilePersona).length;
  const existingGroups = groups.slice(1); // drop the "all" pseudo-group
  const editableGroups = isCloudMode
    ? existingGroups.filter((name) => team?.folders.some((folder) => folder.name === name && folder.permission === "edit" && !folder.archivedAt))
    : existingGroups;
  const selectedEditable = [...selected].every((id) => profiles.find((profile) => profile.id === id)?.permission === "edit");
  // Bulk assignment offers the extensions of the browsers among the selected profiles.
  const selectedEngines = new Set([...selected].map((id) => profiles.find((profile) => profile.id === id)?.engine));
  const bulkExtensionChoices = extensions.filter((item) => selectedEngines.has(item.engine));
  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const byName = new Map(tree.map((folder) => [folder.name, folder]));
    for (const profile of profiles) {
      for (const name of [profile.group, ...(byName.get(profile.group)?.ancestors ?? [])]) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  }, [tree, profiles]);
  const countFor = (g: string) => folderCounts.get(g) ?? 0;
  const canEditGroup = (name: string) => !isCloudMode ||
    team?.folders.some((folder) => folder.name === name && folder.permission === "edit" && !folder.archivedAt) === true;
  const selectedMovable = !isCloudMode || [...selected].every((id) => canEditGroup(profiles.find((profile) => profile.id === id)?.group ?? ""));
  // Phase 2 — exit transitions (2026-12-03). Each overlay keeps rendering
  // for 120ms after its driving state clears, then unmounts. Reopening
  // during the exit cancels the timer; the exiting root gets
  // `.is-exiting` (pointer-events: none) from the stylesheet.
  const modeExit = useExitTransition(pendingMode);
  const createExit = useExitTransition(showCreate ? true : null);
  const unsavedExit = useExitTransition(unsavedLeaveOpen ? true : null);
  const logExit = useExitTransition(logView ?? logErr ?? null);
  const pendingViewExit = useExitTransition(pendingView);
  const cookieExit = useExitTransition(cookieTargets);
  const movingFolderExit = useExitTransition(movingFolder);
  const accessExit = useExitTransition(accessTarget);
  const editExit = useExitTransition(editId);
  const bulkExit = useExitTransition(showBulk ? true : null);
  const updateExit = useExitTransition(showUpdate ? true : null);
  const batchProxyExit = useExitTransition(batchProxyModifyOpen ? true : null);
  const proxyEditExit = useExitTransition(proxyEditProfile);
  const folderMenuExit = useExitTransition(folderMenu);
  const nodesExit = useExitTransition(nodesOpen ? true : null);
  const colsExit = useExitTransition(colsOpen ? true : null);
  const themeExit = useExitTransition(themeMenuOpen ? true : null);
  const batchEditMenuExit = useExitTransition(batchEditMenuOpen && selected.size > 0 ? true : null);
  const exportMenuExit = useExitTransition(exportOpen && selected.size > 0 && !exportProgress ? true : null);
  const moveMenuExit = useExitTransition(moveMenuOpen && selected.size > 0 && selectedMovable ? true : null);
  const launchIntervalExit = useExitTransition(launchIntervalOpen && selected.size >= 2 && !batchLaunchProgress ? true : null);
  const toolbarMoreExit = useExitTransition(toolbarMoreOpen && selected.size > 0 ? true : null);
  const activeToolbarItemIds = useMemo<BulkToolbarItemId[]>(() => {
    const canModify = !isCloudMode || selectedEditable;
    const ids: BulkToolbarItemId[] = ["batchCheck"];
    if (canModify) ids.push("batchEdit");
    ids.push("cookieBot", "clearCache");
    if (canModify) {
      ids.push("runScript");
      if (!isCloudMode && selectedMobileCount > 0) ids.push("convertMobile");
      ids.push("export", "editFromFile", "moveGroup");
      if (!isCloudMode && bulkExtensionChoices.length > 0) ids.push("extensions");
    }
    return ids;
  }, [isCloudMode, selectedEditable, selectedMobileCount, bulkExtensionChoices.length]);
  const visibleToolbarIds = activeToolbarItemIds.slice(0, Math.min(toolbarVisibleCount, activeToolbarItemIds.length));
  const overflowToolbarIds = activeToolbarItemIds.slice(visibleToolbarIds.length);
  const proxyHelpExit = useExitTransition(batchProxyHelpTip);
  const noticeExit = useExitTransition(notice);
  const exportNoticeExit = useExitTransition(exportProgress);
  const toolbarExit = useExitTransition(selected.size > 0 ? selected : null);
  const clearCacheExit = useExitTransition(clearCacheOpen ? true : null);
  const cookieBotExit = useExitTransition(cookieBotOpen ? true : null);
  // Last non-null content for overlays whose driving value is also displayed.
  const shownLog = logView ?? logErr ?? logExit.snapshot;
  const shownPendingView = pendingView ?? pendingViewExit.snapshot;
  const shownCookieTargets = cookieTargets ?? cookieExit.snapshot;
  const shownMovingFolder = movingFolder ?? movingFolderExit.snapshot;
  const shownAccessTarget = accessTarget ?? accessExit.snapshot;
  const shownProxyHelp = batchProxyHelpTip ?? proxyHelpExit.snapshot;
  const shownExport = exportProgress ?? exportNoticeExit.snapshot;
  const shownEditId = editId ?? editExit.snapshot;
  const shownProxyEditProfile = proxyEditProfile ?? proxyEditExit.snapshot;
  const savedTags = useMemo(
    () => [...new Set(profiles.flatMap((profile) => profile.tags ?? []).map((tag) => tag.trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b)),
    [profiles],
  );
  const installedExtensionIds = new Set(extensions.map((item) => item.id));
  const editExtensionChoices = [
    ...extensions.filter((item) => item.engine === editEngine).map((item) => ({ ...item, missing: false })),
    ...[...new Set([...editInitialExts, ...editExts])]
      .filter((id) => !installedExtensionIds.has(id) && extensionEngine(id) === editEngine)
      .map((id) => ({ id, name: id, missing: true })),
  ];

  /**
   * F1: Excel-style Shift+Click range selection with fixed anchor.
   * - Plain / Ctrl+Click toggles `id` and establishes it as the fixed Shift anchor.
   * - Subsequent Shift+Clicks expand or shrink `[anchor..id]` relative to the anchor baseline
   *   without overwriting the anchor itself.
   */
  const toggle = (id: string, event?: React.MouseEvent | MouseEvent, _indexInVisible?: number) => {
    const shiftKey = Boolean(event?.shiftKey);
    if (shiftKey && typeof window !== "undefined") {
      window.getSelection()?.removeAllRanges();
    }
    const visibleIds = visibleProfiles.map((p) => p.id);
    const result = applyExcelSelection(selected, shiftSelectStateRef.current, visibleIds, id, shiftKey);
    shiftSelectStateRef.current = result.state;
    setSelected(result.selected);
  };
  const allVisibleSelected = visibleProfiles.length > 0 && visibleProfiles.every((p) => selected.has(p.id));
  const someVisibleSelected = !allVisibleSelected && visibleProfiles.some((p) => selected.has(p.id));
  const toggleAll = () => {
    shiftSelectStateRef.current = createShiftSelectState();
    setSelected((s) => {
      const n = new Set(s);
      if (allVisibleSelected) visibleProfiles.forEach((p) => n.delete(p.id));
      else visibleProfiles.forEach((p) => n.add(p.id));
      return n;
    });
  };

  useEffect(() => {
    if (selected.size === 0) {
      shiftSelectStateRef.current = createShiftSelectState();
      setMoveMenuOpen(false);
      setMoveTarget("");
      setNewMode(false);
      setNewGroup("");
      setMoveCreateOpen(false);
      setMoveCreateName("");
      setMoveEditingGroup(null);
      setMoveEditVal("");
      setLaunchIntervalOpen(false);
      setToolbarMoreOpen(false);
      setToolbarMoreSub(null);
    }
  }, [selected.size]);

  useEffect(() => {
    toolbarItemWidthsRef.current = {};
  }, [language]);

  useEffect(() => {
    if (overflowToolbarIds.length === 0 && toolbarMoreOpen) {
      setToolbarMoreOpen(false);
      setToolbarMoreSub(null);
    }
  }, [overflowToolbarIds.length, toolbarMoreOpen]);

  const recalcToolbarOverflow = useCallback(() => {
    const toolbarEl = toolbarRef.current;
    const leftEl = toolbarLeftRef.current;
    if (!toolbarEl || !leftEl) return;
    if (toolbarMidRef.current) {
      const slots = toolbarMidRef.current.querySelectorAll<HTMLElement>("[data-tb-item]");
      for (const slot of slots) {
        const id = slot.dataset.tbItem as BulkToolbarItemId | undefined;
        if (!id) continue;
        const w = Math.ceil(slot.getBoundingClientRect().width);
        if (w > 0) toolbarItemWidthsRef.current[id] = w;
      }
    }
    const cs = getComputedStyle(toolbarEl);
    const padX = (parseFloat(cs.paddingLeft) || 12) + (parseFloat(cs.paddingRight) || 12);
    const containerW = Math.floor(toolbarEl.clientWidth - padX);
    if (containerW <= 0) return;
    const leftW = Math.ceil(leftEl.getBoundingClientRect().width);
    const trashW = toolbarTrashWrapRef.current ? Math.ceil(toolbarTrashWrapRef.current.getBoundingClientRect().width) : 0;
    const gap = 5;
    const moreReserve = 37;
    const wOf = (id: BulkToolbarItemId) => toolbarItemWidthsRef.current[id] ?? BULK_TOOLBAR_EST_WIDTHS[id];
    const allMidW = activeToolbarItemIds.reduce((sum, id, idx) => sum + wOf(id) + (idx > 0 ? gap : 0), 0);
    const totalAll = leftW + (activeToolbarItemIds.length > 0 ? gap + allMidW : 0) + (trashW > 0 ? gap + trashW : 0);
    let nextCount = activeToolbarItemIds.length;
    if (totalAll > containerW - 2) {
      const budget = containerW - 2 - leftW - (trashW > 0 ? gap + trashW : 0) - moreReserve - gap;
      let used = 0;
      let fitted = 0;
      for (let i = 0; i < activeToolbarItemIds.length; i++) {
        const need = wOf(activeToolbarItemIds[i]!) + (i > 0 ? gap : 0);
        if (used + need <= budget) {
          used += need;
          fitted++;
        } else {
          break;
        }
      }
      nextCount = fitted;
    }
    setToolbarVisibleCount((prev) => (prev === nextCount ? prev : nextCount));
  }, [activeToolbarItemIds]);

  useLayoutEffect(() => {
    if (!toolbarExit.shouldRender) return;
    recalcToolbarOverflow();
  }, [
    toolbarExit.shouldRender,
    recalcToolbarOverflow,
    selected.size,
    batchLaunchInterval,
    batchLaunchProgress,
    batchProxyChecking,
    batchProxyCheckProgress,
    moveTarget,
    exportProgress,
    deleting,
    language,
  ]);

  useEffect(() => {
    const el = toolbarRef.current;
    if (!toolbarExit.shouldRender || !el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => recalcToolbarOverflow());
    ro.observe(el);
    return () => ro.disconnect();
  }, [toolbarExit.shouldRender, recalcToolbarOverflow]);

  useEffect(() => {
    if (!moveMenuOpen) {
      setMoveCreateOpen(false);
      setMoveCreateName("");
      setMoveEditingGroup(null);
      setMoveEditVal("");
    }
  }, [moveMenuOpen]);

  const commitMoveMenuCreate = async () => {
    const name = moveCreateName.trim();
    if (!name || moveCreateBusy) return;
    if (name === "all") {
      setActionErr(t("This name is reserved."));
      return;
    }
    setMoveCreateBusy(true);
    setActionErr(null);
    try {
      const result = isCloudMode
        ? await cloudWorkspaceAction("create-folder", { name })
        : await createGroup(name, null);
      if (result.ok === false) {
        setActionErr(result.error || t("Create failed"));
        return;
      }
      const createdName = result.folder?.name ?? name;
      await Promise.all([load(), isCloudMode ? loadTeam() : Promise.resolve()]);
      setMoveTarget(createdName);
      setMoveCreateName("");
      setMoveCreateOpen(false);
      setMoveMenuOpen(false);
    } catch (error) {
      setActionErr(error instanceof Error ? error.message : String(error));
    } finally {
      setMoveCreateBusy(false);
    }
  };

  const commitMoveMenuRename = async (from: string) => {
    const to = moveEditVal.trim();
    if (!from || moveEditBusy) return;
    if (!to || to === folderLabel(from)) {
      setMoveEditingGroup(null);
      setMoveEditVal("");
      return;
    }
    setMoveEditBusy(true);
    setActionErr(null);
    try {
      const r = await renameGroup(from, to);
      if (r.ok === false) {
        setActionErr(r.error || "rename failed");
        return;
      }
      const renamedTo = r.folder?.name ?? to;
      if (moveTarget === from) setMoveTarget(renamedTo);
      remapSelectedFolder(from, renamedTo);
      await Promise.all([load(), isCloudMode ? loadTeam() : Promise.resolve()]);
      setMoveEditingGroup(null);
      setMoveEditVal("");
    } catch (error) {
      setActionErr(error instanceof Error ? error.message : String(error));
    } finally {
      setMoveEditBusy(false);
    }
  };

  const moveSelected = async () => {
    const ids = [...selected];
    const group = newMode ? newGroup.trim() : moveTarget;
    if (ids.length === 0 || !group) return;
    setActionErr(null);
    try {
      if (isCloudMode && newMode) await cloudWorkspaceAction("create-folder", { name: group });
      const r = await moveProfiles(ids, group);
      if (r.ok === false) {
        setActionErr(r.error || "move failed");
        return;
      }
      setSelected(new Set());
      setNewMode(false);
      setNewGroup("");
      setMoveTarget("");
      await load();
    } catch (e) {
      setActionErr(String(e));
    }
  };

  const deleteSelected = async () => {
    const ids = [...selected];
    if (ids.length === 0 || deleteInFlight.current) return;
    if (!(await confirmDialog(appMode?.legacyRemote
      ? t("Delete {count} profile(s)? This removes them from the roster (and any saved session). This can't be undone.", { count: String(ids.length) })
      : t("Move all {count} selected profiles to Trash? This includes every selected page. You can restore them with their saved data.", { count: ids.length.toLocaleString() })))) return;
    deleteInFlight.current = true;
    setDeleting(true);
    setActionErr(null);
    const generation = authGeneration.current;
    try {
      const r = await deleteProfiles(ids);
      if (generation !== authGeneration.current) return;
      if (r.ok === false) {
        setActionErr(r.error || "delete failed");
        return;
      }
      const problems = [
        r.locked?.length && t("{count} in use, not deleted", { count: String(r.locked.length) }),
        r.failed?.length && t("{count} failed", { count: String(r.failed.length) }),
      ].filter(Boolean);
      if (problems.length) setActionErr(t("{problems}. These profiles remain selected.", { problems: problems.join("; ") }));
      setSelected(new Set([...(r.locked ?? []), ...(r.failed ?? [])]));
      flash(appMode?.legacyRemote
        ? t("{count} profiles deleted", { count: r.deleted.toLocaleString() })
        : t("{count} profiles moved to Trash", { count: r.deleted.toLocaleString() }));
      await load();
    } catch (e) {
      if (generation === authGeneration.current) setActionErr(String(e));
    } finally {
      deleteInFlight.current = false;
      setDeleting(false);
    }
  };

  /** A Cloud close whose final capture failed gets a translated notice instead of the server's English one. */
  const actionWarning = (r: any): string => r.captureFailed
    ? t("Browser closed, but its latest session could not be read. Cloud keeps the last saved copy, and this device saves the newer session to Cloud the next time you open the profile here.")
    : r.warning;
  const triggerRowFailedShake = useCallback((id: string) => {
    setRowFailedShake((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
    window.setTimeout(() => {
      setRowFailedShake((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }, 460);
  }, []);

  const act = async (id: string, fn: (id: string) => Promise<any>, kind: BusyAction = "other") => {
    setActionErr(null);
    setBusy((b) => ({ ...b, [id]: kind }));
    try {
      const r = await fn(id);
      await load(); // refresh first; load() no longer clears action errors
      if (r && r.ok === false) {
        triggerRowFailedShake(id);
        setActionErr(r.error || "action failed");
      } else if (r && r.warning) setActionErr(actionWarning(r));
    } catch (e) {
      await load().catch(() => {});
      triggerRowFailedShake(id);
      setActionErr(String(e));
    } finally {
      setBusy((b) => {
        const next = { ...b };
        delete next[id];
        return next;
      });
    }
  };

  /** While a profile opens, its Open button shows the browser download it waits for. */
  const openLabel = (profile: UiProfile) => {
    if (busy[profile.id] !== "opening") return t("Open");
    const waiting = profileDownloads(profile, runtimeDownloads);
    return waiting.length > 0
      ? t("Downloading browser… {percent}%", { percent: String(downloadPercent(waiting)) })
      : t("Opening…");
  };

  /**
   * A session Cloud refused is kept encrypted here. Restoring writes it back as
   * the profile's current session, replacing the logins Cloud holds now.
   */
  const restoreSession = async (profile: UiProfile) => {
    const savedAt = profile.parkedSession
      ? new Date(profile.parkedSession.savedAt).toLocaleString()
      : "";
    if (!(await confirmDialog(t(
      "Restore the session saved on this device for {name} ({savedAt})?\n\nIts cookies and logins replace the ones Cloud has for this profile. Everything else keeps its current Cloud values.",
      { name: profile.name, savedAt },
    )))) return;
    void act(profile.id, restoreParkedSession, "other");
  };

  const openCookie = (targets: UiProfile[]) => {
    setCookieTargets(targets);
    setCookieForm({ ...BLANK_COOKIE_FORM, domain: targets.length === 1 ? targets[0]!.platform : "" });
    setCookieText("");
    setCookieErr(null);
  };
  const closeCookie = () => {
    setCookieTargets(null);
  };
  const openPendingCookies = async (profile: UiProfile) => {
    setPendingView({ profile, cookies: null, error: null, busy: false });
    try {
      const result = await fetchPendingCookies(profile.id);
      setPendingView((view) => view && { ...view, cookies: result.cookies ?? [], error: result.ok ? null : result.error ?? t("Cookies could not be loaded.") });
    } catch (error) {
      setPendingView((view) => view && { ...view, cookies: [], error: error instanceof Error ? error.message : t("Cookies could not be loaded.") });
    }
  };
  const removePendingCookies = async () => {
    if (!pendingView) return;
    setPendingView({ ...pendingView, busy: true, error: null });
    try {
      const result = await clearPendingCookies(pendingView.profile.id);
      if (!result.ok) throw new Error(result.error || t("Cookies could not be removed."));
      setPendingView(null);
      await load().catch(() => {});
      flash(t("Pending cookies removed."));
    } catch (error) {
      setPendingView((view) => view && { ...view, busy: false, error: error instanceof Error ? error.message : t("Cookies could not be removed.") });
    }
  };
  const setCookieField = (key: keyof typeof BLANK_COOKIE_FORM, value: string) =>
    setCookieForm((current) => ({ ...current, [key]: value }));
  const submitCookie = async () => {
    if (!cookieTargets) return;
    setCookieSaving(true);
    setCookieErr(null);
    try {
      const result = await addProfileCookies(cookieTargets.map((profile) => profile.id), cookieText.trim() ? { text: cookieText } : cookieForm);
      await load().catch(() => {});
      if (result.errors?.length) {
        const names = new Map(cookieTargets.map((profile) => [profile.id, profile.name]));
        setCookieErr(result.errors.map((item) => `${names.get(item.id) ?? item.id}: ${item.error}`).join("\n"));
        return;
      }
      if (!result.ok) {
        setCookieErr(result.error || t("Cookies could not be added."));
        return;
      }
      closeCookie();
      flash(t("{count} cookie(s) added: {now} open browser(s) now, {later} profile(s) at next start.", {
        count: String(result.count ?? 0), now: String(result.live ?? 0), later: String(result.nextStart ?? 0),
      }));
    } catch (error) {
      setCookieErr(error instanceof Error ? error.message : t("Cookies could not be added."));
    } finally {
      setCookieSaving(false);
    }
  };


  const doUpload = async (files: FileList | File[]) => {
    setActionErr(null);
    try {
      const list = Array.from(files);
      if (list.length === 0) return;
      const r = await uploadExports(list);
      await load();
      if (r.ok) {
        const issues = r.errors?.length ? t(" Reported {count} invalid record(s); invalid proxies were quarantined for repair.", { count: String(r.errors.length) }) : "";
        await alertDialog(t("Imported {profiles} profile(s) from {files} file(s).{issues}", { profiles: String(r.profiles), files: String(r.files), issues }));
      }
      else setActionErr(r.error || t("Import failed"));
    } catch (e) {
      setActionErr(String(e));
    }
  };

  // ---- Bulk add accounts from provider export files or AdsPower text ----
  const openBulk = () => {
    setBulkFiles([]);
    setBulkText("");
    setBulkGroup(group !== "all" && (!isCloudMode || editableGroups.includes(group)) ? group : "");
    setBulkPlatform("");
    setBulkErr(null);
    setBulkSource("file");
    setShowBulk(true);
  };
  const closeBulk = () => {
    setShowBulk(false);
  };
  const submitBulk = async () => {
    if ((!bulkFiles.length && !bulkText.trim()) || (isCloudMode && !bulkGroup.trim())) return;
    setBulkBusy(true);
    setBulkErr(null);
    try {
      const uploads = [...bulkFiles];
      if (bulkText.trim()) uploads.push(new File([bulkText], "pasted-adspower.txt", { type: "text/plain" }));
      if (!uploads.length) throw new Error("no rows found in the file(s)");
      const r = await uploadExports(uploads, { group: bulkGroup.trim(), platform: bulkPlatform });
      if (r.ok) {
        closeBulk();
        await load();
        setShowImportOffer(true);
        const issues = r.errors?.length ? t(" Reported {count} invalid record(s); invalid proxies were quarantined for repair.", { count: String(r.errors.length) }) : "";
        await alertDialog(t("Imported {profiles} profile(s) from {files} file(s).{issues}", { profiles: String(r.profiles), files: String(r.files), issues }));
      }
      else setBulkErr(r.error || t("Import failed"));
    } catch (e) {
      setBulkErr(String(e));
    } finally {
      setBulkBusy(false);
    }
  };

  const resetCreateProxyCheck = () => {
    createProxyCheckGeneration.current++;
    setCreateProxyCheck(EMPTY_PROXY_CHECK);
  };
  const setF = (k: keyof typeof BLANK_FORM, v: string) => {
    if (k === "proxyType" || k === "host" || k === "port" || k === "user" || k === "pass") {
      resetCreateProxyCheck();
    }
    setForm((f) => ({ ...f, [k]: v }));
  };
  // Open prefilled with the folder you're browsing; close always resets so a
  // cancelled draft never leaks into the next open.
  const openCreateForm = (batch: boolean) => {
    resetCreateProxyCheck();
    setForm({ ...BLANK_FORM, engine: appMode?.defaultEngine ?? "chromium", chromiumRuntime: appMode?.defaultChromiumRuntime ?? "", group: group !== "all" && (!isCloudMode || editableGroups.includes(group)) ? group : "" });
    setProxyPaste("");
    setProxyPasteOk(null);
    setCreateErr(null);
    // A first profile needs no proxy, so the section starts closed until profiles use one.
    setCreateProxyOpen(profiles.some((profile) => !!profile.proxy));
    setCreateBatch(batch);
    setBatchCount("2");
    setBatchStart("1");
    setBatchProxies("");
    setShowCreate(true);
  };
  const openCreate = () => openCreateForm(false);
  const openBatchCreate = () => openCreateForm(true);
  const closeCreate = () => {
    resetCreateProxyCheck();
    setShowCreate(false);
  };
  const applyProxyPaste = (raw: string) => {
    try {
      const parsed = parsePastedProxy(raw, form.proxyType === "socks5" ? "socks5" : "http");
      resetCreateProxyCheck();
      setForm((current) => ({
        ...current,
        proxyType: parsed.type,
        host: parsed.host,
        port: parsed.port,
        user: parsed.user,
        pass: parsed.pass,
      }));
      setProxyPaste("");
      setProxyPasteOk(`✓ ${parsed.type.toUpperCase()} proxy fields filled`);
      setCreateErr(null);
    } catch (error) {
      setProxyPasteOk(null);
      setCreateErr(error instanceof Error ? error.message : String(error));
    }
  };
  const checkCreateProxy = async () => {
    const generation = ++createProxyCheckGeneration.current;
    if (form.proxyType === "https") {
      setCreateProxyCheck({ checking: false, result: null, error: "unavailable" });
      return;
    }
    setCreateProxyCheck({ checking: true, result: null, error: null });
    const proxy: ProxyCheckInput = {
      type: form.proxyType,
      host: form.host,
      port: form.port,
      user: form.user,
      pass: form.pass,
    };
    try {
      const result = await checkProxy(proxy);
      if (generation === createProxyCheckGeneration.current) {
        setCreateProxyCheck({ checking: false, result, error: null });
      }
    } catch (error) {
      if (generation === createProxyCheckGeneration.current) {
        setCreateProxyCheck({
          checking: false,
          result: null,
          error: error instanceof ProxyCheckError ? error.kind : "unavailable",
        });
      }
    }
  };
  const submitCreate = async () => {
    setCreating(true);
    setCreateErr(null);
    try {
      const r = await createProfile({
        name: form.name,
        engine: form.engine,
        ...(form.engine === "chromium" && !appMode?.legacyRemote ? { chromiumRuntime: form.chromiumRuntime || "cloakbrowser" } : {}),
        group: form.group,
        platform: form.platform,
        screen: form.screen,
        ...(form.platformOs ? { platformOs: form.platformOs } : {}),
        ...(isCloudMode ? {} : { customNo: form.customNo }),
        ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
        username: form.username,
        password: form.password,
        email: form.email,
        emailPassword: form.emailPassword,
        twofa: form.twofa,
        proxy: form.host.trim() ? { type: form.proxyType, host: form.host, port: form.port, user: form.user, pass: form.pass } : null,
      });
      if (r.ok) {
        closeCreate();
        await load();
      } else {
        setCreateErr(r.error || "create failed"); // shown inside the modal
      }
    } catch (e) {
      setCreateErr(String(e));
    } finally {
      setCreating(false);
    }
  };
  const submitBatch = async () => {
    setCreating(true);
    setCreateErr(null);
    try {
      if (!/^\d+$/.test(batchCount) || Number(batchCount) < 1 || Number(batchCount) > 100) {
        setCreateErr(t("Enter a quantity from 1 to 100."));
        return;
      }
      const count = Number(batchCount);
      if (!/^\d+$/.test(batchStart) || Number(batchStart) > 1_000_000) {
        setCreateErr(t("Starting number must be from 0 to 1000000."));
        return;
      }
      const startNumber = Number(batchStart);
      const fallback = form.proxyType === "socks5" ? "socks5" : "http";
      const proxies: ParsedProxyInput[] = [];
      let lineNo = 0;
      for (const raw of batchProxies.split(/\r?\n/)) {
        if (!raw.trim()) continue;
        lineNo++;
        try {
          proxies.push(parsePastedProxy(raw, fallback));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setCreateErr(`${t("Proxy line {line} is invalid.", { line: lineNo })} ${message}`);
          return;
        }
      }
      if (proxies.length > count) {
        setCreateErr(t("There are more proxy lines than profiles."));
        return;
      }
      const r = await createProfilesBatch({
        count,
        namePrefix: form.name,
        startNumber,
        engine: form.engine,
        ...(form.engine === "chromium" && !appMode?.legacyRemote ? { chromiumRuntime: form.chromiumRuntime || "cloakbrowser" } : {}),
        group: form.group,
        platform: form.platform,
        screen: form.screen,
        ...(form.platformOs ? { platformOs: form.platformOs } : {}),
        ...(isCloudMode ? {} : { customNo: form.customNo }),
        ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
        proxy: form.host.trim() ? { type: form.proxyType, host: form.host, port: form.port, user: form.user, pass: form.pass } : null,
        ...(proxies.length ? { proxies } : {}),
      });
      if (r.ok) {
        const created = typeof r.created === "number" ? r.created : count;
        closeCreate();
        await load();
        flash(t("Created {count} profile(s).", { count: created }));
      } else {
        if (r.created) await load();
        setCreateErr(r.error || "create failed");
      }
    } catch (e) {
      setCreateErr(String(e));
    } finally {
      setCreating(false);
    }
  };

  // ---- Edit one profile (full detail) ----
  const resetEditProxyCheck = () => {
    editProxyCheckGeneration.current++;
    setEditProxyCheck(EMPTY_PROXY_CHECK);
  };
  const setEF = (k: string, v: string) => {
    if (k === "proxy" || k === "proxyType") {
      resetEditProxyCheck();
      setTimezoneBusy(false);
    }
    setEditForm((f) => ({ ...f, [k]: v }));
  };
  // The dialog opens on the click; the detail fetch fills it in when it lands.
  // The ref discards a stale response if the operator has moved on meanwhile.
  const openEdit = (id: string) => {
    resetEditProxyCheck();
    setActionErr(null);
    editFetchId.current = id;
    setEditId(id);
    setEditForm({});
    setEditInitialFingerprint({});
    setEditExts([]);
    setEditInitialExts([]);
    setEditMobile(null);
    setEditExpectedVersion(null);
    setEditLive(false);
    setEditEngine(null);
    setEditChromiumRuntime("");
    setEditChromiumVersion("");
    setEditHardware(undefined);
    setTimezoneBusy(false);
    setEditErr(null);
    setEditLoading(true);
    void (async () => {
      try {
        const p: EditProfile = await fetchProfileEdit(id);
        if (editFetchId.current !== id) return;
        setEditForm({
          name: p.name, group: p.group, platform: p.platform,
          proxyType: p.proxyType || "http", proxy: p.proxy,
          proxyError: p.proxyError ?? "",
          username: p.username, password: p.password,
          email: p.email, emailPassword: p.emailPassword, twofa: p.twofa,
          resolution: p.resolution, tags: p.tags,
          notes: p.notes ?? "",
          customNo: p.customNo ?? "",
          platformOs: p.platformOs ?? "",
          timezone: p.timezone,
          locale: p.locale ?? "",
          cores: p.cores ?? "",
          fingerprintSeed: p.fingerprintSeed ?? "",
          ipChannel: p.ipChannel ?? "",
          webRtcMode: p.webRtcMode ?? "",
        });
        setEditInitialProxy({ proxy: p.proxy, proxyType: p.proxyType || "http" });
        setEditInitialFingerprint({
          resolution: p.resolution, platformOs: p.platformOs ?? "", timezone: p.timezone ?? "",
          locale: p.locale ?? "", cores: p.cores ?? "", fingerprintSeed: p.fingerprintSeed ?? "",
        });
        setEditEngine(p.engine === "firefox" ? "firefox" : "chromium");
        setEditChromiumRuntime(p.chromiumRuntime ?? "");
        setEditChromiumVersion((p as { chromiumVersion?: string }).chromiumVersion ?? "");
        fetchChromiumKernels().then((snap) => {
          setEditKernels(snap.kernels);
          setEditChromiumVersion((prev) => {
            if (prev && !snap.kernels.some((k) => k.id === prev) && /^155\.0\.8059\.85-mlionix\.\d+$/.test(prev)) {
              const merged155 = snap.kernels.find((k) => k.id === "155.0.8059.85-mlionix.5" || k.major === 155);
              return merged155 ? merged155.id : prev;
            }
            return prev;
          });
        }).catch(() => {});
        setEditHardware(p.hardware);
        setEditExts(p.extensions ?? []);
        setEditInitialExts(p.extensions ?? []);
        setEditMobile(p.desktopConversion ?? null);
        setEditExpectedVersion(p.expectedVersion ?? null);
        setEditLive(p.liveEdit === true);
      } catch (e) {
        if (editFetchId.current === id) setEditErr(String(e));
      } finally {
        if (editFetchId.current === id) setEditLoading(false);
      }
    })();
  };
  const closeEdit = () => {
    setEditId(null);
  };
  // Phase 2 — defer clearing modal form state until the exit animation has
  // finished (shouldRender false), so a closing modal never blanks mid-fade.
  // The close functions keep only the boolean flip. These effects also run
  // once on mount, when the state is already blank.
  useEffect(() => {
    if (!createExit.shouldRender) {
      setForm(BLANK_FORM);
      setProxyPaste("");
      setProxyPasteOk(null);
      setCreateErr(null);
      setCreateBatch(false);
    }
  }, [createExit.shouldRender]);
  useEffect(() => {
    if (!editExit.shouldRender) {
      resetEditProxyCheck();
      editFetchId.current = null;
      setEditExpectedVersion(null);
      setEditLive(false);
      setEditEngine(null);
      setEditChromiumRuntime("");
      setEditChromiumVersion("");
      setEditHardware(undefined);
      setTimezoneBusy(false);
      setEditLoading(false);
      setEditForm({});
      setEditInitialFingerprint({});
      setEditExts([]);
      setEditInitialExts([]);
      setEditErr(null);
      setEditMobile(null);
    }
  }, [editExit.shouldRender]);
  useEffect(() => {
    if (!bulkExit.shouldRender) {
      setBulkFiles([]);
      setBulkText("");
      setBulkErr(null);
    }
  }, [bulkExit.shouldRender]);
  useEffect(() => {
    if (!cookieExit.shouldRender) {
      setCookieForm(BLANK_COOKIE_FORM);
      setCookieText("");
      setCookieErr(null);
    }
  }, [cookieExit.shouldRender]);
  const checkEditedProxy = async () => {
    const generation = ++editProxyCheckGeneration.current;
    const value = editForm.proxy ?? "";
    if (editForm.proxyType === "https" || /^\s*https:\/\//i.test(value)) {
      setEditProxyCheck({ checking: false, result: null, error: "unavailable" });
      return;
    }
    setEditProxyCheck({ checking: true, result: null, error: null });
    let proxy: ProxyCheckInput;
    try {
      proxy = parsePastedProxy(value, editForm.proxyType === "socks5" ? "socks5" : "http");
    } catch {
      if (generation === editProxyCheckGeneration.current) {
        setEditProxyCheck({ checking: false, result: null, error: "invalid" });
      }
      return;
    }
    try {
      const result = await checkProxy(proxy, normalizeIpLookupChannel(editForm.ipChannel));
      if (generation === editProxyCheckGeneration.current) {
        setEditProxyCheck({ checking: false, result, error: null });
      }
    } catch (error) {
      if (generation === editProxyCheckGeneration.current) {
        setEditProxyCheck({
          checking: false,
          result: null,
          error: error instanceof ProxyCheckError ? error.kind : "unavailable",
        });
      }
    }
  };
  const refreshEditedTimezone = async () => {
    if (!editId || editProxyChanged || timezoneBusy || editSaving || editForm.proxyError || editLive) return;
    if (!(await confirmDialog(t(FINGERPRINT_EDIT_WARNING)))) return;
    const id = editId;
    const generation = editProxyCheckGeneration.current;
    setTimezoneBusy(true);
    setEditErr(null);
    try {
      const { timezone, locale } = await refreshProfileTimezone(id);
      if (editFetchId.current !== id || generation !== editProxyCheckGeneration.current) return;
      setEditForm((form) => ({ ...form, timezone, locale }));
      setEditInitialFingerprint((initial) => ({ ...initial, timezone }));
      await load();
    } catch (error) {
      if (editFetchId.current === id && generation === editProxyCheckGeneration.current) setEditErr(error instanceof Error ? error.message : String(error));
    } finally {
      if (editFetchId.current === id && generation === editProxyCheckGeneration.current) setTimezoneBusy(false);
    }
  };
  const saveEdit = async () => {
    if (!editId) return;
    const fingerprintEdits = Object.fromEntries(Object.entries(editInitialFingerprint)
      .filter(([key, value]) => editForm[key] !== value)
      .map(([key]) => [key, editForm[key] ?? ""]));
    if (Object.keys(fingerprintEdits).length && !(await confirmDialog(t(FINGERPRINT_EDIT_WARNING)))) return;
    setEditSaving(true);
    setEditErr(null);
    try {
      if (isCloudMode && !editLive && editExpectedVersion === null) throw new Error("Cloud profile version is missing; close and reopen Edit");
      const r = await updateProfile(editId, {
        name: editForm.name ?? "", group: editForm.group ?? "", platform: editForm.platform ?? "",
        proxy: editForm.proxy ?? "", proxyType: editForm.proxyType ?? "http",
        username: editForm.username ?? "", password: editForm.password ?? "",
        email: editForm.email ?? "", emailPassword: editForm.emailPassword ?? "", twofa: editForm.twofa ?? "",
        tags: editForm.tags ?? "", notes: editForm.notes ?? "", ...fingerprintEdits,
        ipChannel: editForm.ipChannel ?? "",
        webRtcMode: editForm.webRtcMode ?? "",
        ...(!isCloudMode ? { customNo: editForm.customNo ?? "" } : {}),
        ...(!sameExtensionSelection(editExts, editInitialExts) ? { extensions: editExts } : {}),
      }, isCloudMode && !editLive ? editExpectedVersion ?? undefined : undefined);
      if (r.ok) {
        closeEdit();
        await load();
        if (r.restartRequired) flash(t("Saved. The open browser keeps its current proxy and fingerprint until it restarts."));
      }
      else if (r.status === 409) {
        const message = r.error || "Cloud profile changed; reopen Edit before saving";
        closeEdit();
        setActionErr(message);
      } else setEditErr(r.error || "save failed");
    } catch (e) {
      setEditErr(String(e));
    } finally {
      setEditSaving(false);
    }
  };
  const convertEditedMobile = async () => {
    if (!editId || !editMobile) return;
    const platform = editMobile.platform === "macos" ? "macOS" : "Windows";
    const screenNote = editMobile.screenChanged
      ? t(" Its mobile-sized screen will become {resolution}.", { resolution: editMobile.resolution })
      : t(" Its existing desktop-sized screen will be kept.");
    if (!(await confirmDialog(t(
      "Convert this imported mobile persona to a stable {platform} desktop persona?\n\nCookies, login/session, credentials, proxy, timezone, fingerprint seed, tags and extensions are preserved.{screenNote}\n\nThe website may treat the first launch as a new desktop device and request verification. Other unsaved edits in this dialog are not included.",
      { platform, screenNote },
    )))) return;
    setEditSaving(true);
    setEditErr(null);
    try {
      const r = await convertMobileProfile(editId);
      if (!r.ok) { setEditErr(r.error || t("Conversion failed")); return; }
      closeEdit();
      await load();
      flash(t("Converted profile to a stable {platform} desktop persona", { platform }));
    } catch (e) {
      setEditErr(String(e));
    } finally {
      setEditSaving(false);
    }
  };

  // ---- Extensions manager ----
  const reloadExtensions = async () => { try { setExtensions(await fetchExtensions()); } catch {} };
  const toggleEditExt = (id: string) =>
    setEditExts((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]));
  const bulkAssignExt = async (op: "add" | "remove") => {
    const ids = [...selected];
    if (!ids.length || !bulkExt) return;
    setActionErr(null);
    try {
      const r = await assignExtensionBulk(ids, bulkExt, op);
      if (r.ok === false) { setActionErr(r.error || t("Extension assignment failed")); return; }
      await load();
      const name = extensions.find((x) => x.id === bulkExt)?.name ?? t("extension");
      flash(op === "add"
        ? t("Added “{name}” to {count} profile(s)", { name, count: String(r.updated) })
        : t("Removed “{name}” from {count} profile(s)", { name, count: String(r.updated) }));
    } catch (e) {
      setActionErr(String(e));
    }
  };

  // ---- 2FA quick-copy (row authenticator button) ----
  const copy2fa = async (id: string) => {
    setActionErr(null);
    try {
      const r = await fetchTotp(id);
      if (!r.code) { setActionErr(t("No 2FA secret on this profile")); return; }
      try { await navigator.clipboard.writeText(r.code); } catch {}
      setTwoFaFlash({ id, code: r.code });
      setTimeout(() => setTwoFaFlash((f) => (f && f.id === id ? null : f)), 4000);
    } catch (e) {
      setActionErr(String(e));
    }
  };

  // ---- Bulk open / close (bounded concurrency) ----
  /**
   * F2 + F4: Ordered list of selected profiles in exact top-to-bottom visible/filtered table order,
   * driving sequential Staggered Launch, sequential Batch Check, and 1-to-1 Batch Proxy Modify.
   */
  const selectedProfilesInOrder = useMemo(() => {
    const inFiltered = filtered.filter((p) => selected.has(p.id));
    const inFilteredIds = new Set(inFiltered.map((p) => p.id));
    const rest = profiles.filter((p) => selected.has(p.id) && !inFilteredIds.has(p.id));
    return [...inFiltered, ...rest];
  }, [filtered, profiles, selected]);

  const bulkRun = async (op: (id: string) => Promise<any>, pick: (p: UiProfile) => boolean, kind: BusyAction = "other") => {
    const ids = [...selected].filter((id) => { const p = profiles.find((x) => x.id === id); return p && pick(p); });
    if (!ids.length) return;
    setActionErr(null);
    setBusy((b) => { const n = { ...b }; ids.forEach((id) => (n[id] = kind)); return n; });
    const issues: string[] = [];
    await runPool(ids, 4, async (id) => {
      try {
        const r = await op(id);
        if (r?.ok === false) issues.push(`${id}: ${r.error || "action failed"}`);
        else if (r?.warning) issues.push(`${id}: ${actionWarning(r)}`);
      } catch (error) {
        issues.push(`${id}: ${String(error)}`);
      }
    });
    await load();
    setBusy((b) => { const n = { ...b }; ids.forEach((id) => delete n[id]); return n; });
    if (issues.length > 0) setActionErr(issues.join("; "));
  };
  const openSelected = () => {
    if (batchLaunchProgress) {
      batchLaunchAbort.current?.abort();
      return;
    }
    // F2: Launch selected profiles in exact top-to-bottom table order with the configured interval
    const ids = selectedProfilesInOrder.filter((p) => !p.running && !p.mobilePersona).map((p) => p.id);
    if (selected.size >= 2 && batchLaunchInterval > 0) {
      if (!ids.length) return;
      void executeBatchLaunch(ids, batchLaunchInterval);
      return;
    }
    bulkRun(openCountedProfile, (p) => !p.running && !p.mobilePersona, "opening");
  };
  const closeSelected = () => bulkRun(closeAndArchiveProfile, (p) => p.running, "closing");
  /**
   * F2: Execute sequential batch launch with configurable interval AFTER each profile finishes opening.
   * Marks only the actively opening profile busy one at a time, shows live countdown state, and supports abort.
   */
  const executeBatchLaunch = async (ids: string[], intervalSec: number) => {
    saveLaunchInterval(intervalSec);
    if (!ids.length) return;
    setActionErr(null);
    const controller = new AbortController();
    batchLaunchAbort.current = controller;
    setBatchLaunchProgress({ current: 1, total: ids.length });
    const issues: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      if (controller.signal.aborted) break;
      const currentId = ids[i]!;
      setBatchLaunchProgress({ current: i + 1, total: ids.length });
      setBusy((b) => ({ ...b, [currentId]: "opening" }));
      try {
        const r = await openCountedProfile(currentId);
        if (r?.ok === false) issues.push(`${currentId}: ${r.error || "action failed"}`);
        else if (r?.warning) issues.push(`${currentId}: ${actionWarning(r)}`);
      } catch (error) {
        issues.push(`${currentId}: ${String(error)}`);
      } finally {
        setBusy((b) => { const n = { ...b }; delete n[currentId]; return n; });
      }
      void load();
      // Wait interval AFTER current profile finished launching before starting next one
      if (i < ids.length - 1 && intervalSec > 0 && !controller.signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, intervalSec * 1000);
          controller.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    }
    batchLaunchAbort.current = null;
    setBatchLaunchProgress(null);
    await load();
    setBusy((b) => { const n = { ...b }; ids.forEach((id) => delete n[id]); return n; });
    if (issues.length > 0) setActionErr(issues.join("; "));
  };

  /** F3: Save inline note edit right from the roster cell. */
  const saveInlineNote = async (profile: UiProfile, nextVal: string) => {
    const trimmed = nextVal.trim();
    setEditingNoteId(null);
    if (trimmed === (profile.notes ?? "")) return;
    try {
      const r = await updateProfile(profile.id, { notes: trimmed }, isCloudMode && !profile.running ? profile.version : undefined);
      if (r?.ok === false) setActionErr(r.error || "save note failed");
      else await load();
    } catch (err) {
      setActionErr(String(err));
    }
  };

  /** Clear all inline cell editors when switching to another cell. */
  const closeInlineCellEditors = () => {
    setEditingNameId(null);
    setEditingNoteId(null);
    setEditingTagsId(null);
    setEditingGroupId(null);
    setPlatformPicker(null);
  };

  /** Save inline profile name edit triggered by the `名称` hover pencil. */
  const saveInlineName = async (profile: UiProfile, nextVal: string) => {
    const trimmed = nextVal.trim();
    setEditingNameId(null);
    if (!trimmed || trimmed === profile.name) return;
    try {
      const r = await updateProfile(profile.id, { name: trimmed }, isCloudMode && !profile.running ? profile.version : undefined);
      if (r?.ok === false) setActionErr(r.error || "save name failed");
      else await load();
    } catch (err) {
      setActionErr(String(err));
    }
  };

  /** Save inline platform change triggered by the `平台` hover pencil. */
  const saveInlinePlatform = async (profile: UiProfile, nextVal: string) => {
    const trimmed = nextVal.trim();
    setPlatformPicker(null);
    if (trimmed === (profile.platform ?? "")) return;
    try {
      const r = await updateProfile(profile.id, { platform: trimmed }, isCloudMode && !profile.running ? profile.version : undefined);
      if (r?.ok === false) setActionErr(r.error || "save platform failed");
      else await load();
    } catch (err) {
      setActionErr(String(err));
    }
  };

  /** Save inline tags list change triggered by the `标签` hover pencil. */
  const saveInlineTags = async (profile: UiProfile, nextTags: string[]) => {
    const normalized = [...new Set(nextTags.map((tag) => tag.trim()).filter(Boolean))];
    const prev = (profile.tags ?? []).map((tag) => tag.trim()).filter(Boolean);
    if (normalized.length === prev.length && normalized.every((tag, i) => tag === prev[i])) return;
    try {
      const r = await updateProfile(profile.id, { tags: normalized.join(", ") }, isCloudMode && !profile.running ? profile.version : undefined);
      if (r?.ok === false) setActionErr(r.error || "save tags failed");
      else await load();
    } catch (err) {
      setActionErr(String(err));
    }
  };

  /** Save inline group assignment (and register new local group if needed). */
  const saveInlineGroup = async (profile: UiProfile, nextGroup: string) => {
    const trimmed = nextGroup.trim();
    setEditingGroupId(null);
    if (trimmed === (profile.group ?? "")) return;
    try {
      if (trimmed && !isCloudMode && !existingGroups.includes(trimmed)) {
        await createGroup(trimmed).catch(() => null);
      }
      const r = await updateProfile(profile.id, { group: trimmed }, isCloudMode && !profile.running ? profile.version : undefined);
      if (r?.ok === false) setActionErr(r.error || "save group failed");
      else await load();
    } catch (err) {
      setActionErr(String(err));
    }
  };

  /** Open single-profile proxy edit dialog from the `代理` column hover pencil. */
  const openQuickProxyEdit = async (profile: UiProfile) => {
    closeInlineCellEditors();
    proxyEditCheckGenRef.current += 1;
    const fetchGen = ++proxyEditFetchGenRef.current;
    setProxyEditProfile(profile);
    setProxyEditType("http");
    setProxyEditVal(profile.proxy || "");
    setProxyEditChannel("");
    setProxyEditLoading(true);
    setProxyEditCheck(EMPTY_PROXY_CHECK);
    setProxyEditErr(null);
    setProxyEditSaving(false);
    try {
      const detail = await fetchProfileEdit(profile.id);
      if (fetchGen !== proxyEditFetchGenRef.current) return;
      setProxyEditType(detail.proxyType || "http");
      setProxyEditVal(detail.proxy || "");
      setProxyEditChannel(detail.ipChannel || "");
    } catch (err) {
      if (fetchGen !== proxyEditFetchGenRef.current) return;
      setProxyEditErr(err instanceof Error ? err.message : String(err));
    } finally {
      if (fetchGen === proxyEditFetchGenRef.current) setProxyEditLoading(false);
    }
  };

  /** Test the proxy currently typed inside the single-profile proxy dialog. */
  const checkQuickProxy = async () => {
    if (!proxyEditProfile) return;
    const generation = ++proxyEditCheckGenRef.current;
    const value = proxyEditVal.trim();
    if (proxyEditType === "https" || /^\s*https:\/\//i.test(value)) {
      setProxyEditCheck({ checking: false, result: null, error: "unavailable" });
      return;
    }
    setProxyEditCheck({ checking: true, result: null, error: null });
    let proxy: ProxyCheckInput;
    try {
      proxy = parsePastedProxy(value, proxyEditType === "socks5" ? "socks5" : "http");
    } catch {
      if (generation === proxyEditCheckGenRef.current) {
        setProxyEditCheck({ checking: false, result: null, error: "invalid" });
      }
      return;
    }
    try {
      const result = await checkProxy(proxy, normalizeIpLookupChannel(proxyEditChannel || ipChannelSettings.channel));
      if (generation === proxyEditCheckGenRef.current) {
        setProxyEditCheck({ checking: false, result, error: null });
      }
    } catch (error) {
      if (generation === proxyEditCheckGenRef.current) {
        setProxyEditCheck({
          checking: false,
          result: null,
          error: error instanceof ProxyCheckError ? error.kind : "unavailable",
        });
      }
    }
  };

  /** Persist single-profile proxy changes from the quick edit modal. */
  const saveQuickProxy = async () => {
    if (!proxyEditProfile || proxyEditSaving || proxyEditLoading) return;
    const target = proxyEditProfile;
    let nextProxy = proxyEditVal.trim();
    let nextType = proxyEditType;
    if (nextProxy && /^[a-z][a-z0-9+.-]*:\/\//i.test(nextProxy)) {
      try {
        const parsed = parseMoreLoginProxy(nextProxy, nextType === "socks5" ? "socks5" : "http");
        nextProxy = parsed.legacyString;
        nextType = parsed.type;
      } catch (err) {
        setProxyEditErr(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    setProxyEditSaving(true);
    setProxyEditErr(null);
    try {
      const r = await updateProfile(
        target.id,
        { proxy: nextProxy, proxyType: nextType },
        isCloudMode && !target.running ? target.version : undefined,
      );
      if (r?.ok) {
        setRowProxyChecks((prev) => {
          const next = { ...prev };
          delete next[target.id];
          return next;
        });
        setProxyEditProfile(null);
        await load();
        if (r.restartRequired) flash(t("Saved. The open browser keeps its current proxy and fingerprint until it restarts."));
      } else {
        setProxyEditErr(r?.error || "save failed");
      }
    } catch (err) {
      setProxyEditErr(err instanceof Error ? err.message : String(err));
    } finally {
      setProxyEditSaving(false);
    }
  };

  /** One-click single-row proxy check triggered from the icon at the start of the Proxy column. */
  const checkSingleRowProxy = async (target: UiProfile) => {
    if (!target.proxy || target.proxyError) return;
    if (rowProxyChecks[target.id]?.status === "checking") return;
    setRowProxyChecks((prev) => ({ ...prev, [target.id]: { status: "checking" } }));
    try {
      const res = await checkProfileProxy(target.id);
      if (res.missing) {
        setRowProxyChecks((prev) => { const n = { ...prev }; delete n[target.id]; return n; });
        return;
      }
      const check = res.result;
      if (!check) {
        setRowProxyChecks((prev) => ({ ...prev, [target.id]: { status: "failed", detail: res.error || "failed" } }));
        return;
      }
      setRowProxyChecks((prev) => ({
        ...prev,
        [target.id]: {
          status: check.status,
          ip: check.ip,
          country: check.country,
          region: check.region,
          city: check.city,
          detail: check.reason,
        },
      }));
      setProfiles((prev) => prev.map((item) => (item.id === target.id ? { ...item, proxyCheck: check } : item)));
    } catch {
      setRowProxyChecks((prev) => ({ ...prev, [target.id]: { status: "failed" } }));
    }
  };

  /**
   * F4A: 5-worker sliding-window concurrent proxy check for all selected profiles.
   * Keeps up to 5 checks in flight simultaneously (starting the next immediately as each finishes)
   * while updating each inline Proxy column and persisting results.
   */
  const batchCheckProxies = async () => {
    if (batchProxyChecking) {
      batchProxyCheckAbort.current?.abort();
      return;
    }
    const orderedTargets = selectedProfilesInOrder;
    if (!orderedTargets.length) return;
    const controller = new AbortController();
    batchProxyCheckAbort.current = controller;
    setBatchProxyChecking(true);
    setBatchProxyCheckProgress({ current: 0, total: orderedTargets.length });
    setActionErr(null);

    let working = 0;
    let failed = 0;
    let missing = 0;
    let completed = 0;
    const markCompleted = () => {
      completed++;
      if (!controller.signal.aborted) {
        setBatchProxyCheckProgress({ current: completed, total: orderedTargets.length });
      }
    };
    try {
      await runConcurrencyPool(
        orderedTargets,
        BATCH_PROXY_CHECK_CONCURRENCY,
        async (target) => {
          if (controller.signal.aborted) return;
          if (!target.proxy && !target.proxyError) {
            missing++;
            setRowProxyChecks((prev) => {
              if (!prev[target.id]) return prev;
              const next = { ...prev };
              delete next[target.id];
              return next;
            });
            markCompleted();
            return;
          }
          setRowProxyChecks((prev) => ({ ...prev, [target.id]: { status: "checking" } }));
          try {
            const res = await checkProfileProxy(target.id, controller.signal);
            if (controller.signal.aborted) {
              setRowProxyChecks((prev) => {
                if (prev[target.id]?.status !== "checking") return prev;
                const next = { ...prev };
                delete next[target.id];
                return next;
              });
              return;
            }
            if (res.missing) {
              missing++;
              setRowProxyChecks((prev) => { const n = { ...prev }; delete n[target.id]; return n; });
              markCompleted();
              return;
            }
            const check = res.result;
            if (!check) {
              failed++;
              setRowProxyChecks((prev) => ({ ...prev, [target.id]: { status: "failed", detail: res.error || "failed" } }));
              markCompleted();
              return;
            }
            if (check.status === "working") {
              working++;
            } else {
              failed++;
            }
            setRowProxyChecks((prev) => ({
              ...prev,
              [target.id]: {
                status: check.status,
                ip: check.ip,
                country: check.country,
                region: check.region,
                city: check.city,
                detail: check.reason,
              },
            }));
            setProfiles((prev) => prev.map((item) => (item.id === target.id ? { ...item, proxyCheck: check } : item)));
            markCompleted();
          } catch (itemErr) {
            if (controller.signal.aborted || (itemErr instanceof DOMException && itemErr.name === "AbortError")) {
              setRowProxyChecks((prev) => {
                if (prev[target.id]?.status !== "checking") return prev;
                const next = { ...prev };
                delete next[target.id];
                return next;
              });
              return;
            }
            failed++;
            setRowProxyChecks((prev) => ({
              ...prev,
              [target.id]: { status: "failed", detail: itemErr instanceof Error ? itemErr.message : String(itemErr) },
            }));
            markCompleted();
          }
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        flash(t("Proxy check complete: {working} alive, {failed} dead, {missing} without proxy", { working, failed, missing }));
      }
      await load().catch(() => {});
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        setActionErr(err instanceof Error ? err.message : String(err));
      }
    } finally {
      batchProxyCheckAbort.current = null;
      setBatchProxyChecking(false);
      setBatchProxyCheckProgress(null);
      setRowProxyChecks((prev) => {
        const next = { ...prev };
        for (const k of Object.keys(next)) {
          if (next[k]?.status === "checking") delete next[k];
        }
        return next;
      });
    }
  };

  const showBatchProxyHelpTip = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const pad = 12;
    const width = Math.min(452, Math.max(240, window.innerWidth - pad * 2));
    const left = Math.max(pad, Math.min(rect.left - 16, window.innerWidth - width - pad));
    const arrowLeft = Math.max(16, Math.min(rect.left + rect.width / 2 - left, width - 16));
    const estimatedHeight = 168;
    const openBelow = rect.bottom + 10 + estimatedHeight <= window.innerHeight - pad;
    setBatchProxyHelpTip(
      openBelow
        ? { left, top: rect.bottom + 10, width, arrowLeft, placement: "below" }
        : { left, bottom: Math.max(pad, window.innerHeight - rect.top + 10), width, arrowLeft, placement: "above" },
    );
  };

  const resetBatchProxyDiffChecks = () => {
    batchProxyCheckGenRef.current += 1;
    batchProxyModalAbortRef.current?.abort();
    batchProxyModalAbortRef.current = null;
    setBatchProxyDiffLineChecks({});
    setBatchProxyModalChecking(false);
  };

  /** F4B: Open MoreLogin-style Batch Proxy Modify modal. */
  const openBatchProxyModify = () => {
    resetBatchProxyDiffChecks();
    setBatchProxyModalErr(null);
    setBatchProxyModalCheckMsg(null);
    setBatchProxyIpChannel("ip2location");
    setBatchProxyHelpTip(null);
    setBatchProxyModifyOpen(true);
    void fetchSavedProxies().then((list) => {
      setBatchProxySavedList(list);
      if (list.length > 0 && !batchProxySavedId) setBatchProxySavedId(list[0]!.id);
    }).catch(() => {});
  };

  /** F4B: Test the proxy/proxies typed inside the Batch Proxy Modify dialog before saving. */
  const checkModalBatchProxies = async () => {
    if (batchProxyModalChecking) return;
    setBatchProxyModalChecking(true);
    setBatchProxyModalErr(null);
    setBatchProxyModalCheckMsg(null);
    const gen = batchProxyModifyTab === "different" ? ++batchProxyCheckGenRef.current : batchProxyCheckGenRef.current;
    try {
      if (batchProxyModifyTab === "same") {
        let spec: ProxyCheckInput | null = null;
        if (batchProxySameSource === "new") {
          if (!batchProxySameHost.trim()) throw new Error(t("Enter proxy host and port first."));
          if (batchProxySameType === "https") throw new Error(t("HTTPS proxy checks are not supported; HTTP and SOCKS5 can be checked."));
          spec = { type: batchProxySameType, host: batchProxySameHost.trim(), port: batchProxySamePort.trim(), user: batchProxySameUser, pass: batchProxySamePass };
        } else if (batchProxySameSource === "saved") {
          const picked = batchProxySavedList.find((x) => x.id === batchProxySavedId);
          if (!picked) throw new Error(t("Select a saved proxy first."));
          const parsed = parseMoreLoginProxy(`${picked.type}://${picked.legacyProxy}`, "auto");
          if (parsed.type === "https") throw new Error(t("HTTPS proxy checks are not supported; HTTP and SOCKS5 can be checked."));
          spec = { type: parsed.type, host: parsed.host, port: parsed.port, user: parsed.user, pass: parsed.pass };
        } else {
          setBatchProxyModalCheckMsg(t("Direct connection selected (proxy will be cleared)."));
          return;
        }
        const res = await checkProxy(spec);
        if (res.status === "working") {
          setBatchProxyModalCheckMsg(`✓ ${t("Alive")} · ${[res.ip, res.country, res.city].filter(Boolean).join(" · ")}`);
        } else {
          setBatchProxyModalErr(`✕ ${proxyFailureMessage(t, res.reason)}`);
        }
      } else {
        const rawLines = batchProxyDiffInput.split(/\r?\n/);
        const targets = rawLines
          .map((line, lineIndex) => ({ lineIndex, raw: line.trim() }))
          .filter((item) => item.raw.length > 0);
        if (!targets.length) throw new Error(t("Paste at least one proxy line first."));

        batchProxyModalAbortRef.current?.abort();
        const controller = new AbortController();
        batchProxyModalAbortRef.current = controller;

        const initialStates: Record<number, { status: "queued" | "checking" | "working" | "failed" }> = {};
        for (const target of targets) {
          initialStates[target.lineIndex] = { status: "queued" };
        }
        setBatchProxyDiffLineChecks(initialStates);

        let alive = 0;
        let dead = 0;
        await runConcurrencyPool(
          targets,
          BATCH_PROXY_MODAL_CHECK_CONCURRENCY,
          async (target) => {
            if (controller.signal.aborted || batchProxyCheckGenRef.current !== gen) return;
            setBatchProxyDiffLineChecks((prev) => ({
              ...prev,
              [target.lineIndex]: { status: "checking" },
            }));

            let parsed;
            try {
              parsed = parseMoreLoginProxy(target.raw, batchProxyDiffType);
            } catch (err) {
              if (controller.signal.aborted || batchProxyCheckGenRef.current !== gen) return;
              dead++;
              setBatchProxyDiffLineChecks((prev) => ({
                ...prev,
                [target.lineIndex]: {
                  status: "failed",
                  reason: err instanceof Error ? err.message : String(err),
                },
              }));
              return;
            }

            if (parsed.type === "https") {
              if (controller.signal.aborted || batchProxyCheckGenRef.current !== gen) return;
              dead++;
              setBatchProxyDiffLineChecks((prev) => ({
                ...prev,
                [target.lineIndex]: {
                  status: "failed",
                  reason: t("HTTPS proxy checks are not supported; HTTP and SOCKS5 can be checked."),
                },
              }));
              return;
            }

            try {
              const r = await checkProxy(
                { type: parsed.type, host: parsed.host, port: parsed.port, user: parsed.user, pass: parsed.pass },
                batchProxyIpChannel,
              );
              if (controller.signal.aborted || batchProxyCheckGenRef.current !== gen) return;
              if (r.status === "working") {
                alive++;
                const cc = normalizeCountryCode(r.country);
                setBatchProxyDiffLineChecks((prev) => ({
                  ...prev,
                  [target.lineIndex]: { status: "working", ...(cc ? { country: cc } : {}), ...(r.ip ? { ip: r.ip } : {}) },
                }));
              } else {
                dead++;
                setBatchProxyDiffLineChecks((prev) => ({
                  ...prev,
                  [target.lineIndex]: { status: "failed", reason: proxyFailureMessage(t, r.reason) },
                }));
              }
            } catch (err) {
              if (controller.signal.aborted || batchProxyCheckGenRef.current !== gen) return;
              dead++;
              setBatchProxyDiffLineChecks((prev) => ({
                ...prev,
                [target.lineIndex]: { status: "failed", reason: err instanceof Error ? err.message : String(err) },
              }));
            }
          },
          controller.signal,
        );
        if (!controller.signal.aborted && batchProxyCheckGenRef.current === gen) {
          setBatchProxyModalCheckMsg(t("Checked {total} proxies: {alive} alive, {dead} dead or unsupported", { total: targets.length, alive, dead }));
        }
      }
    } catch (err) {
      if (batchProxyModifyTab !== "different" || batchProxyCheckGenRef.current === gen) {
        setBatchProxyModalErr(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (batchProxyModifyTab !== "different" || batchProxyCheckGenRef.current === gen) {
        if (batchProxyCheckGenRef.current === gen) {
          batchProxyModalAbortRef.current = null;
        }
        setBatchProxyModalChecking(false);
      }
    }
  };

  const applyBatchProxyModify = async () => {
    const targets = selectedProfilesInOrder;
    if (!targets.length || batchProxyModifyBusy) return;
    setBatchProxyModifyBusy(true);
    setBatchProxyModalErr(null);
    try {
      const assignments: Array<{ id: string; proxy: string; proxyType: string; ipChannel?: IpLookupChannel }> = [];
      if (batchProxyModifyTab === "same") {
        if (batchProxySameSource === "clear") {
          for (const p of targets) assignments.push({ id: p.id, proxy: "", proxyType: "http" });
        } else if (batchProxySameSource === "saved") {
          const picked = batchProxySavedList.find((x) => x.id === batchProxySavedId);
          if (!picked) throw new Error(t("Select a saved proxy first."));
          for (const p of targets) assignments.push({ id: p.id, proxy: picked.legacyProxy, proxyType: picked.type });
        } else {
          const raw = batchProxySameHost.trim()
            ? `${batchProxySameHost.trim()}:${batchProxySamePort.trim()}${batchProxySameUser || batchProxySamePass ? `:${batchProxySameUser}:${batchProxySamePass}` : ""}`
            : batchProxySamePaste.trim();
          if (!raw) throw new Error(t("Enter or paste a proxy first."));
          const parsed = parseMoreLoginProxy(raw, batchProxySameHost.trim() ? batchProxySameType : "auto");
          for (const p of targets) assignments.push({ id: p.id, proxy: parsed.legacyString, proxyType: parsed.type });
        }
      } else {
        const trimmedInput = batchProxyDiffInput.replace(/[\r\n]+$/, "");
        const rawLines = trimmedInput ? trimmedInput.split(/\r?\n/) : [];
        if (!rawLines.some((l) => l.trim())) {
          throw new Error(t("Paste at least one proxy line first."));
        }
        const seenKeys = new Set<string>();
        if (!batchProxySkipDup) {
          // Strict 1-to-1 correspondence: Line 1 -> Profile 1, Line 2 -> Profile 2, ...
          for (let i = 0; i < targets.length && i < rawLines.length; i++) {
            const candidate = rawLines[i]!.trim();
            if (!candidate) continue; // intentional blank line leaves this profile unchanged
            let parsed;
            try {
              parsed = parseMoreLoginProxy(candidate, batchProxyDiffType);
            } catch (parseErr) {
              throw new Error(`Line ${i + 1}: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`);
            }
            assignments.push({ id: targets[i]!.id, proxy: parsed.legacyString, proxyType: parsed.type, ipChannel: batchProxyIpChannel });
          }
        } else {
          let lineCursor = 0;
          for (let i = 0; i < targets.length && lineCursor < rawLines.length; i++) {
            while (lineCursor < rawLines.length) {
              const lineNo = lineCursor + 1;
              const candidate = rawLines[lineCursor++]!.trim();
              if (!candidate) break; // blank line skips this profile slot
              let parsed;
              try {
                parsed = parseMoreLoginProxy(candidate, batchProxyDiffType);
              } catch (parseErr) {
                throw new Error(`Line ${lineNo}: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`);
              }
              if (seenKeys.has(parsed.dedupeKey)) {
                continue; // skip duplicate proxy and take next line for this profile
              }
              seenKeys.add(parsed.dedupeKey);
              assignments.push({ id: targets[i]!.id, proxy: parsed.legacyString, proxyType: parsed.type, ipChannel: batchProxyIpChannel });
              break;
            }
          }
        }
        if (!assignments.length) throw new Error(t("No valid non-duplicate proxies to assign."));
      }

      const res = await batchModifyProfileProxies(assignments);
      if (!res.ok && (!res.updated || res.updated === 0)) {
        throw new Error(res.errors?.map((e) => `${e.id}: ${e.error}`).join("; ") || res.error || "Update failed");
      }
      setRowProxyChecks((prev) => {
        const next = { ...prev };
        for (const a of assignments) delete next[a.id];
        return next;
      });
      setBatchProxyHelpTip(null);
      resetBatchProxyDiffChecks();
      setBatchProxyModifyOpen(false);
      await load();
      if (res.errors?.length) {
        setActionErr(res.errors.map((e) => `${e.id}: ${e.error}`).join("; "));
      } else {
        flash(t("Updated proxy for {count} profile(s)", { count: res.updated ?? assignments.length }));
      }
    } catch (err) {
      setBatchProxyModalErr(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchProxyModifyBusy(false);
    }
  };
  const convertSelectedMobile = async () => {
    const ids = [...selected].filter((id) => profiles.find((p) => p.id === id)?.mobilePersona);
    if (!ids.length) return;
    if (!(await confirmDialog(t(
      "Convert {count} selected mobile persona(s) to stable desktop personas?\n\nAccount data, sessions, proxies, timezones and fingerprint seeds are preserved. Android keeps the Windows desktop family used by older MlioNix; iPhone/iPad keeps macOS. A website may request device verification on first launch.",
      { count: String(ids.length) },
    )))) return;
    setActionErr(null);
    setBusy((b) => { const n = { ...b }; ids.forEach((id) => (n[id] = "other")); return n; });
    const failed: string[] = [];
    await runPool(ids, 4, async (id) => {
      try {
        const r = await convertMobileProfile(id);
        if (!r.ok) failed.push(`${id}: ${r.error || "conversion failed"}`);
      } catch (e) {
        failed.push(`${id}: ${String(e)}`);
      }
    });
    await load().catch(() => {});
    setBusy((b) => { const n = { ...b }; ids.forEach((id) => delete n[id]); return n; });
    if (failed.length) setActionErr(t("{ok} converted; {failed} failed — {details}", { ok: String(ids.length - failed.length), failed: String(failed.length), details: failed.join("; ") }));
    else flash(t("Converted {count} mobile persona(s) to stable desktop personas", { count: String(ids.length) }));
  };

  // ---- Export selected → file ----
  const exportSelected = async (format: ExportFormat) => {
    setExportOpen(false);
    if (!selected.size || exportProgress) return;
    const ids = [...selected];
    setActionErr(null);
    setExportProgress({ completed: 0, total: ids.length });
    try {
      await exportProfiles(ids, format, (progress) => setExportProgress(progress));
      flash(t("Exported {count} profile(s) as {format}", { count: ids.length.toLocaleString(), format: format.toUpperCase() }));
    } catch (e) {
      setActionErr(String(e));
    } finally {
      setExportProgress(null);
    }
  };

  // ---- Transient success banner ----
  const flash = (m: string) => { setNotice(m); };

  // ---- File-based bulk update (export → edit → re-upload, matched by id) ----
  const openUpdate = () => { setShowUpdate(true); setUpdateFile(null); setUpdateErr(null); setUpdateResult(null); };
  const submitUpdate = async () => {
    if (!updateFile) return;
    setUpdateBusy(true); setUpdateErr(null); setUpdateResult(null);
    try {
      const r = await updateFromFile([updateFile]);
      if (!r.ok) {
        setUpdateErr(r.errors?.length
          ? r.errors.map((item: { id: string; error: string }) => `${item.id}: ${item.error}`).join(" · ")
          : r.error || "update failed");
        if (typeof r.updated !== "number") return;
      }
      let m = `Updated ${r.updated} profile(s)`;
      if (r.notFound?.length) m += ` · ${r.notFound.length} id(s) in the file matched no profile`;
      if (r.skipped) m += ` · ${r.skipped} row(s) skipped (no id)`;
      setUpdateResult(m);
      await load();
    } catch (e) {
      setUpdateErr(String(e));
    } finally {
      setUpdateBusy(false);
    }
  };

  // ---- Group create / rename / delete ----
  const createSidebarGroup = async () => {
    const name = sidebarGroupName.trim();
    if (!name) return;
    if (name === "all") {
      setActionErr(t("This name is reserved."));
      return;
    }
    setActionErr(null);
    try {
      const result = isCloudMode
        ? await cloudWorkspaceAction("create-folder", { name, parentName: newFolderParent })
        : await createGroup(name, newFolderParent);
      if (result.ok === false) {
        setActionErr(result.error || t("Create failed"));
        return;
      }
      await Promise.all([load(), isCloudMode ? loadTeam() : Promise.resolve()]);
      selectFolder(result.folder?.name ?? name);
      setCollapsedFolders((current) => new Set([...current].filter((folder) => folder !== newFolderParent)));
      setSidebarGroupName("");
      setAddingGroup(false);
    } catch (error) {
      setActionErr(error instanceof Error ? error.message : String(error));
    }
  };
  const startRename = (g: string) => { setRenaming(g); setRenameVal(folderLabel(g)); };
  const remapSelectedFolder = (from: string, to: string) => {
    if (folderScope(folders, from).has(group)) selectFolder(to + group.slice(from.length));
  };
  const commitFolderMove = async () => {
    if (!movingFolder) return;
    setFolderMoveBusy(true);
    setFolderMoveErr(null);
    try {
      const result = isCloudMode
        ? await cloudWorkspaceAction("move-folder", { name: movingFolder, parentName: folderParent || null })
        : await moveGroup(movingFolder, folderParent || null);
      if (result.ok === false) throw new Error(result.error || t("Move failed"));
      remapSelectedFolder(movingFolder, result.folder.name);
      setMovingFolder(null);
      await Promise.all([load(), isCloudMode ? loadTeam() : Promise.resolve()]);
    } catch (error) {
      setFolderMoveErr(error instanceof Error ? error.message : String(error));
    } finally { setFolderMoveBusy(false); }
  };
  const openAccess = (target: NonNullable<typeof accessTarget>) => {
    setAccessTarget(target);
    void loadTeam();
  };
  const commitRename = async () => {
    const from = renaming, to = renameVal.trim();
    setRenaming(null);
    if (!from || !to || to === folderLabel(from)) return;
    setActionErr(null);
    try {
      const r = await renameGroup(from, to);
      if (r.ok === false) setActionErr(r.error || "rename failed");
      else {
        remapSelectedFolder(from, r.folder?.name ?? to);
        await Promise.all([load(), isCloudMode ? loadTeam() : Promise.resolve()]);
      }
    } catch (e) {
      setActionErr(String(e));
    }
  };
  const removeGroup = async (g: string) => {
    const n = countFor(g);
    const prompt = isCloudMode
      ? t("Permanently delete folder \"{name}\"? Only an empty folder can be deleted.", { name: g })
      : n
        ? t("Delete group \"{name}\"? Its {count} profile(s) move to Ungrouped (not deleted).", { name: g, count: String(n) })
        : t("Delete group \"{name}\"?", { name: g });
    if (!(await confirmDialog(prompt))) return;
    setActionErr(null);
    try {
      const r = isCloudMode
        ? await cloudWorkspaceAction("delete-folder", { name: g })
        : await deleteGroup(g);
      if (r.ok === false) setActionErr(r.error || "delete failed");
      else {
        if (group === g) setGroup("all");
        await Promise.all([load(), isCloudMode ? loadTeam() : Promise.resolve()]);
      }
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : String(e));
    }
  };

  const desktopUpdateResultSummary = desktopUpdateResult
    ? describeDesktopUpdateResult(desktopUpdateResult, t)
    : null;

  if (!appMode || !workspaceReady || restartRequired) {
    return (
      <>
        <main className="onboarding">
        <section className="onboarding-card" aria-labelledby="onboarding-title">
          <div className="onboarding-brand">
            <div className="brand-lockup">
              <img className="brand-m-emblem" src={mlioMEmblem} alt="" />
              <span className="brand-wordmark-text">MlioNix</span>
            </div>
          </div>
          {restartRequired ? (
            <>
              <h1 id="onboarding-title">{appMode?.mode === "cloud" ? t("Switching to Cloud mode") : t("Switching to Local mode")}</h1>
              {desktopInvoke() ? (
                <>
                  <p role="status">{t("MlioNix restarts to finish the switch.")}</p>
                  {modeErr && <div className="mode-error" role="alert">{modeErr}</div>}
                  <button className="mode-primary" type="button" onClick={() => void desktopInvoke()?.("restart_after_mode_change").catch((error) => setModeErr(String(error)))}>{t("Restart MlioNix")}</button>
                </>
              ) : (
                <>
                  <p>{t("Quit and reopen MlioNix to finish the switch.")}</p>
                  {modeErr && <div className="mode-error" role="alert">{modeErr}</div>}
                  <button className="mode-primary" type="button" onClick={() => window.close()}>{t("Quit MlioNix")}</button>
                </>
              )}
            </>
          ) : appMode?.mode === "cloud" ? (
            cloudAuth?.authenticated ? (
              <>
                <h1 id="onboarding-title">{t("Review the Cloud terms")}</h1>
                <p>{t("Accept the terms to start using MlioNix Cloud.")}</p>
                <div className="auth-actions">
                  <a href="https://mlionix.com/terms/" target="_blank" rel="noreferrer">{t("Terms")}</a>
                  <a href="https://mlionix.com/privacy/" target="_blank" rel="noreferrer">{t("Privacy")}</a>
                  <a href="https://mlionix.com/acceptable-use/" target="_blank" rel="noreferrer">{t("Acceptable Use")}</a>
                </div>
                {authErr && <div className="mode-error" role="alert">{authErr}</div>}
                <button
                  className="mode-primary"
                  type="button"
                  disabled={authBusy || !cloudAuth.legal}
                  onClick={() => void acceptCurrentLegal()}
                >
                  {authBusy ? t("Working…") : cloudAuth.legal ? t("Accept and continue to Cloud") : t("Checking workspace…")}
                </button>
                {modeErr && <div className="mode-error" role="alert">{modeErr}</div>}
              </>
            ) : savedSessionPhase === "restoring" ? (
              <>
                <h1 id="onboarding-title">{t("Restoring saved session")}</h1>
                <p role="status">{t("Checking the saved Cloud session on this device…")}</p>
              </>
            ) : savedSessionPhase === "retryable-failure" ? (
              <>
                <h1 id="onboarding-title">{t("Restoring saved session")}</h1>
                <p>{t("The saved session is still on this device. Reconnect and try again.")}</p>
                {authErr && <div className="mode-error" role="alert">{authErr}</div>}
                <div className="auth-actions">
                  <button className="mode-primary" type="button" disabled={authBusy} onClick={() => void restoreSavedSession(true)}>{t("Try again")}</button>
                  <button className="mode-secondary" type="button" disabled={authBusy} onClick={() => void signInInstead()}>{t("Sign in instead")}</button>
                </div>
              </>
            ) : localPrompt ? (
              <>
                <h1 id="onboarding-title">{t("Continue without Cloud?")}</h1>
                <p>{t("Local profiles stay on this computer only. They do not sync across your devices. You can switch to Cloud later in Settings.")}</p>
                {modeErr && <div className="mode-error" role="alert">{modeErr}</div>}
                <div className="local-choice">
                  <button className="mode-primary" type="button" disabled={modeBusy} onClick={() => { setModeErr(null); setLocalPrompt(false); }}>{t("Back to Cloud sign-in")}</button>
                  <button className="mode-secondary" type="button" disabled={modeBusy} onClick={() => void chooseMode("local")}>{modeBusy ? t("Switching…") : t("Continue locally")}</button>
                </div>
              </>
            ) : authView === "verify" ? (
              <>
                <h1 id="onboarding-title">{t("Check your email")}</h1>
                <p>{t("Enter the 6-digit code we sent to {email}.", { email: confirmationEmail })}</p>
                <form className="auth-form" onSubmit={(event) => { event.preventDefault(); void submitCloudAuth(); }}>
                  <label>{t("Confirmation code")}
                    <input
                      className="code-input"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      autoFocus
                      required
                      value={authCode}
                      onChange={(event) => setAuthCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                    />
                  </label>
                  {authErr && <div className="mode-error" role="alert">{authErr}</div>}
                  {authNotice && <div className="auth-notice" role="status">{authNotice}</div>}
                  <button className="mode-primary" type="submit" disabled={authBusy || authCode.length !== 6}>{authBusy ? t("Working…") : t("Confirm and sign in")}</button>
                </form>
                <div className="auth-actions">
                  <button type="button" disabled={authBusy} onClick={() => void resendConfirmation()}>{t("Send a new code")}</button>
                  <button type="button" disabled={authBusy} onClick={() => { setAuthErr(null); setAuthNotice(null); setAuthView("signin"); }}>{t("Back to sign in")}</button>
                </div>
                <p className="auth-hint">{t("Did not get it? Check your spam folder, or send a new code. If the email has a link instead of a code, open it, then sign in.")}</p>
              </>
            ) : (
              <>
                <h1 id="onboarding-title">{authView === "signin" ? t("Sign in to MlioNix Cloud") : t("Create your Cloud account")}</h1>
                <p>{t("Sync your profiles across your computers and work with your team.")}</p>
                <form className="auth-form" onSubmit={(event) => { event.preventDefault(); void submitCloudAuth(); }}>
                  <label>{t("Email")}<input type="email" autoComplete="email" required value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} /></label>
                  <label>{t("Password")}<input type="password" autoComplete={authView === "signin" ? "current-password" : "new-password"} required value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} /></label>
                  {authErr && <div className="mode-error" role="alert">{authErr}</div>}
                  {authNotice && <div className="auth-notice" role="status">{authNotice}</div>}
                  <button className="mode-primary" type="submit" disabled={authBusy}>{authBusy ? t("Working…") : authView === "signin" ? t("Sign in") : t("Create account")}</button>
                </form>
                <div className="auth-actions">
                  <button type="button" onClick={() => { setAuthErr(null); setAuthNotice(null); setAuthView(authView === "signin" ? "signup" : "signin"); }}>
                    {authView === "signin" ? t("Create an account") : t("Back to sign in")}
                  </button>
                  {authView === "signin" && <button type="button" disabled={authBusy} onClick={() => void forgotPassword()}>{t("Forgot password?")}</button>}
                </div>
                {modeErr && <div className="mode-error" role="alert">{modeErr}</div>}
                <button type="button" className="continue-local" disabled={authBusy} onClick={() => { setModeErr(null); setLocalPrompt(true); }}>{t("Continue locally instead")}</button>
              </>
            )
          ) : appMode ? (
            <>
              <h1 id="onboarding-title">{t("How do you want to use MlioNix?")}</h1>
              <p>{t("Choose where browser profiles live for this installation.")}</p>
              <div className="mode-options">
                <button className="mode-option primary" type="button" disabled={modeBusy} onClick={() => chooseMode("cloud")}>
                  <span className="badge"><Icon name="cloud" className="lg" /></span>
                  <strong>MlioNix Cloud</strong>
                  <span>{t("Sync your profiles across your computers and work with your team.")}</span>
                </button>
                <button className="mode-option" type="button" disabled={modeBusy} onClick={() => chooseMode("local")}>
                  <span className="badge"><Icon name="laptop" className="lg" /></span>
                  <strong>MlioNix Local</strong>
                  <span>{t("No account. Profile data stays on this computer and analytics is off.")}</span>
                </button>
              </div>
              {modeErr && <div className="mode-error" role="alert">{modeErr}</div>}
            </>
          ) : (
            <>
              <h1 id="onboarding-title">{t("Starting MlioNix")}</h1>
              <p>{connErr ?? t("Loading your configuration…")}</p>
              {connErr && <button className="mode-primary" type="button" onClick={() => window.location.reload()}>{t("Try again")}</button>}
            </>
          )}
          </section>
        </main>
        {modeExit.shouldRender && (
          <ModeSwitchConfirmation
            mode={(pendingMode ?? modeExit.snapshot)!}
            busy={modeBusy}
            error={modeErr}
            onConfirm={() => void confirmModeSwitch()}
            onCancel={() => { if (!modeBusy) setPendingMode(null); }}
          />
        )}
      </>
    );
  }

  const diagWhen = diag ? new Date(diag.generatedAt).toLocaleTimeString() : null;
  const shownColumns = COLUMNS
    .filter((column) => columnVisible(column.key))
    .map((column) => (columnWidths[column.key] ? { ...column, width: clampColumnWidth(column.key, columnWidths[column.key]!) } : column));
  const visibleColumnCount = 1 + shownColumns.length;
  // Sum of what is actually on screen: below this the wrapper scrolls rather
  // than letting the browser crush Name down to "mia.h…".
  const tableMinWidth = CHECKBOX_COLUMN_WIDTH + shownColumns.reduce((total, column) => total + column.width, 0);
  const onColumnResizeStart = (columnKey: string, startX: number, startWidth: number) => {
    columnResizing.current = { key: columnKey, startX, startWidth };
    const onMouseMove = (e: MouseEvent) => {
      if (!columnResizing.current) return;
      const key = columnResizing.current.key;
      const delta = e.clientX - columnResizing.current.startX;
      const newWidth = clampColumnWidth(key, columnResizing.current.startWidth + delta);
      setColumnWidths((prev) => {
        const current = prev[key] ?? COLUMN_DEFAULT_WIDTHS[key] ?? newWidth;
        if (current === newWidth) return prev;
        const updated = { ...prev, [key]: newWidth };
        saveColumnWidths(updated);
        return updated;
      });
    };
    const onMouseUp = () => {
      columnResizing.current = null;
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };
  const resetColumnWidth = (columnKey: string) => {
    setColumnWidths((prev) => {
      const updated = { ...prev };
      delete updated[columnKey];
      saveColumnWidths(updated);
      return updated;
    });
  };
  const columnHead = (column: { key: ColumnKey; label: string; sort: boolean; width: number; minWidth: number }) => {
    // The Action column carries no header text: its buttons explain themselves,
    // and a floating "ACTION" label over a right-aligned cluster read as an
    // empty column. The column chooser still lists it by its registry label.
    const label = column.key === "action" ? "" : column.key === "group" && isCloudMode ? t("Folder") : t(column.label);
    // Every column declares its width, so a wide window's extra space spreads
    // proportionally across all of them — an even layout, no dead gap.
    const style = { width: column.width, minWidth: column.minWidth } as CSSProperties;
    const resizeHandle = (
      <div
        className="col-resize-handle"
        title={t("Drag to resize · Double-click to reset")}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => { e.stopPropagation(); resetColumnWidth(column.key); }}
        onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); onColumnResizeStart(column.key, e.clientX, column.width); }}
      />
    );
    if (!column.sort) return <th key={column.key} className={`col-${column.key}`} style={style}>{label}{resizeHandle}</th>;
    const key = column.key as SortKey;
    return (
      <th
        key={column.key}
        className={`col-${column.key} sortable${sort.key === key ? " sorted" : ""}`}
        style={style}
        aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
        onClick={() => toggleSort(key)}
      >
        <span className="th-inner">
          {label}
          <Icon className="sortglyph sm" name={sort.key === key ? (sort.dir === 1 ? "sortUp" : "sortDown") : "sort"} />
        </span>
        {resizeHandle}
      </th>
    );
  };

  return (
    <ProxyStoreContext.Provider value={null}>
    <div
      className="app"
      onDragOver={(e) => { e.preventDefault(); if (isCloudMode) return; if (!dragging) setDragging(true); }}
      onDragLeave={(e) => { e.preventDefault(); if (isCloudMode) return; if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => {
        e.preventDefault();
        if (isCloudMode) return;
        setDragging(false);
        if (e.dataTransfer.files?.length) doUpload(e.dataTransfer.files);
      }}
    >
      {!isCloudMode && dragging && (
        <div className="dropzone">
          <Icon name="fileImport" />
          <span>{t("Drop TXT, CSV, JSON, or XLSX profile exports to import")}</span>
        </div>
      )}

      <aside className={`sidebar${sidebarCollapsed || railForced ? " collapsed" : ""}`}>
        {/* A too-narrow window forces the rail; the toggle would be a no-op. */}
        {!railForced && (
          <button
            type="button"
            className="rail-toggle"
            aria-label={sidebarCollapsed ? t("Expand sidebar") : t("Collapse sidebar")}
            aria-expanded={!sidebarCollapsed}
            onClick={toggleSidebar}
          >
            <Icon key={sidebarCollapsed ? "chev-r" : "chev-l"} name={sidebarCollapsed ? "chevronRight" : "chevronLeft"} className="sm icon-xfade" />
          </button>
        )}
        <div className="brandrow" title={appVersion ? `MlioNix ${appVersion}` : "MlioNix"}>
          <div className="brand">
            <div className="brand-lockup">
              <img className="brand-m-emblem" src={mlioMEmblem} alt="" />
              <span className="brand-wordmark-text">MlioNix</span>
            </div>
            <img className="brand-mark" src={mlioLogoIcon} alt="MlioNix" />
          </div>
        </div>
        <div className="newrow">
          <button
            className="btn primary newbtn"
            disabled={rosterScope === "main" ? !canEditCloud : false}
            onClick={() => {
              if (view === "profiles" && rosterScope === "ephemeral") {
                setEphemeralCreateOpen(true);
              } else if (view === "profiles" && rosterScope === "burn") {
                setBurnCreateOpen(true);
              } else {
                openCreate();
              }
            }}
          >
            <Icon name="plus" />
            <span className="navlabel">
              {view === "profiles" && rosterScope === "ephemeral"
                ? "创建临时环境"
                : view === "profiles" && rosterScope === "burn"
                  ? "新增即焚对象"
                  : t("New Profile")}
            </span>
          </button>
          <button
            className="btn importbtn"
            aria-label={t("Batch create")}
            disabled={!canEditCloud}
            onClick={() => openBatchCreate()}
          ><Icon name="copy" /><span className="navlabel">{t("Batch create")}</span></button>
          <button
            className="btn importbtn"
            aria-label={t("Import profiles")}
            disabled={!canEditCloud}
            onClick={openBulk}
          ><Icon name="fileImport" /><span className="navlabel">{t("Import profiles")}</span></button>
        </div>

        <nav className="sidenav" aria-label={t("Sections")}>
          <button
            type="button"
            className={`navitem${view === "profiles" && group === "all" && !sharedOnly ? " active" : ""}`}
            onClick={() => selectFolder("all")}
          >
            <Icon name="profiles" /><span className="navlabel">{t("All profiles")}</span>
            <span className="cnt">{profiles.length}</span>
          </button>
          {!appMode?.legacyRemote && (
            <button type="button" className={`navitem${view === "proxies" ? " active" : ""}`} onClick={() => guardedSettingsNavigate(() => setView("proxies"))}>
              <Icon name="activity" /><span className="navlabel">{t("Proxies")}</span>
            </button>
          )}
          <button
            type="button"
            className="navitem"
            onClick={() => void openWindowSync([])}
          >
            <Icon name="synchronizerAlt" /><span className="navlabel">{t("Window Synchronizer")}</span>
          </button>
          <button
            type="button"
            className={`navitem${view === "rpa" ? " active" : ""}`}
            onClick={() => guardedSettingsNavigate(() => setView("rpa"))}
          >
            <Icon name="rpa" /><span className="navlabel">{t("RPA Automation")}</span>
          </button>
          <button
            type="button"
            className={`navitem${view === "sync" ? " active" : ""}`}
            onClick={() => guardedSettingsNavigate(() => setView("sync"))}
          >
            <Icon name="synchronizerAlt" /><span className="navlabel">同步器</span>
          </button>
          <button type="button" className={`navitem${view === "agent" ? " active" : ""}`} onClick={() => guardedSettingsNavigate(() => setView("agent"))}>
            <Icon name="agent" /><span className="navlabel">{t("Agent")}</span>
          </button>
          {isCloudMode && sharedProfiles.length > 0 && <button type="button" className={`navitem${view === "profiles" && sharedOnly ? " active" : ""}`} onClick={() => guardedSettingsNavigate(() => { setGroup("all"); setSharedOnly(true); setView("profiles"); })}>
            <Icon name="user" /><span className="navlabel">{t("Shared with me")}</span><span className="cnt">{sharedProfiles.length}</span>
          </button>}
          {!appMode?.legacyRemote && (
            <button type="button" className={`navitem${view === "trash" ? " active" : ""}`} onClick={() => guardedSettingsNavigate(() => setView("trash"))}>
              <Icon name="trash" /><span className="navlabel">{t("Trash")}</span>
            </button>
          )}
          <button
            type="button"
            className={`navitem${view === "extensions" ? " active" : ""}`}
            onClick={() => guardedSettingsNavigate(() => setView("extensions"))}
          >
            <Icon name="puzzle" /><span className="navlabel">{t("Manage extensions")}</span>
            {extensions.length > 0 && <span className="cnt">{extensions.length}</span>}
          </button>
          <button
            type="button"
            className={`navitem${view === "scripts" ? " active" : ""}`}
            onClick={() => guardedSettingsNavigate(() => setView("scripts"))}
          >
            <Icon name="file" /><span className="navlabel">{t("Scripts")}</span>
          </button>
          {!appMode?.servicesHidden && <button type="button" className={`navitem${view === "services" ? " active" : ""}`} onClick={() => guardedSettingsNavigate(() => setView("services"))}>
            <Icon name="services" /><span className="navlabel">{t("Services")}</span>
          </button>}
        </nav>

        <div className="sidesection">
          <button className="sidehead" onClick={() => setGroupsOpen((o) => !o)}>
            <span className={`chev${groupsOpen ? " open" : ""}`}><Icon name="chevronRight" className="sm" /></span>
            <span>{isCloudMode ? t("Folders") : t("Groups")}</span>
            <span className="grow" />
            <span className="cnt">{existingGroups.length}</span>
          </button>
          {groupsOpen && <>
            <div className="folders">
            {existingGroups.length === 0 && <div className="folders-empty">{isCloudMode ? t("No folders yet") : t("No groups yet")}</div>}
            {tree.filter((folder) => !folder.ancestors.some((name) => collapsedFolders.has(name))).map(({ name: g, label, depth }) => (
              <div
                key={g}
                style={{ paddingLeft: 10 + depth * 16 }}
                className={`folder${view === "profiles" && !sharedOnly && group === g ? " active" : ""}`}
                onClick={() => { if (renaming !== g) selectFolder(g); }}
              >
                {renaming === g ? (
                  <input
                    className="renameinput"
                    autoFocus
                    value={renameVal}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameVal(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") commitRename(); else if (e.key === "Escape") setRenaming(null); }}
                    onBlur={commitRename}
                  />
                ) : (
                  <>
                    {folders.some((folder) => folder.parentName === g) ? <button className="folder-toggle" type="button" aria-label={t("Expand or collapse {folder}", { folder: g })} aria-expanded={!collapsedFolders.has(g)} onClick={(event) => {
                      event.stopPropagation(); setCollapsedFolders((current) => { const next = new Set(current); if (next.has(g)) next.delete(g); else next.add(g); return next; });
                    }}><Icon key={collapsedFolders.has(g) ? "chev-r" : "chev-d"} name={collapsedFolders.has(g) ? "chevronRight" : "chevronDown"} className="sm icon-xfade" /></button> : <Icon name="folder" className="sm" />}
                    <button className="fname folder-select" title={g} onClick={() => selectFolder(g)}>{label ?? g}</button>
                    <span className="cnt">{countFor(g)}</span>
                    {!appMode?.legacyRemote && (canEditGroup(g) || canManageCloudFolders) && (
                      <span className="gactions menuwrap" ref={folderMenu === g ? folderMenuRef : undefined} onClick={(event) => event.stopPropagation()}>
                        <button type="button" title={t("Folder actions")} aria-label={t("Actions for {folder}", { folder: g })} aria-expanded={folderMenu === g} onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setFolderMenuPosition({ left: rect.right + 8, top: Math.min(rect.top, window.innerHeight - 172) }); setFolderMenu(folderMenu === g ? null : g); }}><Icon name="more" className="sm" /></button>
                        {folderMenuExit.shouldRender && folderMenuExit.snapshot === g && <span className={folderMenuExit.isExiting ? "popover folder-menu is-exiting" : "popover folder-menu"} style={folderMenuPosition} onClick={() => setFolderMenu(null)}>
                          {canEditGroup(g) && <>
                            <button className="pop-item" onClick={() => { setNewFolderParent(g); setSidebarGroupName(""); setAddingGroup(true); }}><Icon name="plus" className="sm" />{t("New subfolder")}</button>
                            <button className="pop-item" onClick={() => startRename(g)}><Icon name="edit" className="sm" />{t("Rename")}</button>
                          </>}
                          {(!isCloudMode || canManageCloudFolders) && <>
                            <button className="pop-item" onClick={() => { setMovingFolder(g); setFolderParent(folders.find((folder) => folder.name === g)?.parentName ?? ""); setFolderMoveErr(null); }}><Icon name="move" className="sm" />{t("Move to…")}</button>
                            <div className="pop-sep" />
                            <button className="pop-item danger" disabled={folders.some((folder) => folder.parentName === g)} onClick={() => void removeGroup(g)}><Icon name="trash" className="sm" />{t("Delete")}</button>
                          </>}
                          {isCloudMode && canManageCloudFolders && <button className="pop-item" onClick={() => openAccess({ kind: "folder", id: g, name: g, folder: g })}><Icon name="user" className="sm" />{t("Manage access")}</button>}
                        </span>}
                      </span>
                    )}
                  </>
                )}
              </div>
            ))}
            </div>
            {addingGroup ? (
              <div className="newgroup" title={newFolderParent ?? undefined}>
                {newFolderParent && <small>{t("In {folder}", { folder: folderLabel(newFolderParent) })}</small>}
                <input
                  autoFocus
                  aria-label={isCloudMode ? t("New folder name") : t("New group name")}
                  value={sidebarGroupName}
                  onChange={(event) => setSidebarGroupName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void createSidebarGroup();
                    else if (event.key === "Escape") { setAddingGroup(false); setSidebarGroupName(""); }
                  }}
                />
                <button type="button" title={t("Create")} onClick={() => void createSidebarGroup()}><Icon name="check" className="sm" /></button>
                <button type="button" title={t("Cancel")} onClick={() => { setAddingGroup(false); setSidebarGroupName(""); }}><Icon name="close" className="sm" /></button>
              </div>
            ) : (
              <button className="newgroup" type="button" disabled={!canEditCloud || appMode?.legacyRemote} onClick={() => { setNewFolderParent(null); setAddingGroup(true); }}>
                <Icon name="plus" className="sm" />{isCloudMode ? t("New folder") : t("New group")}
              </button>
            )}
          </>}
        </div>

        <div className="sidefoot">
          <button type="button" className={`navitem${view === "settings" ? " active" : ""}`} onClick={openAccountSettings}>
            <Icon name="settings" /><span className="navlabel">{t("Settings")}</span>
          </button>
        </div>
        {modeErr && <div className="mode-error" role="alert">{modeErr}</div>}
      </aside>

      <div className="main">
      <header className="pagehead">
        <h1>{t(PAGE_TITLES[view])}</h1>
        {view === "profiles" && (
          <span className="pagesub">
            {filtered.length === profiles.length ? t("{count} total", { count: profiles.length }) : t("{filtered} of {total}", { filtered: filtered.length, total: profiles.length })}
          </span>
        )}
        <span className="spacer" />
        <div className="headactions">
          <NetworkStatusWidget />
          {view === "profiles" && <>
          {/* Health snapshots are pushed by automation workers through the hub, so
              in Local mode this list is always empty (see ui.ts: the local roster
              returns healthSources: []). Show the control only when something
              actually reports, instead of a button that can only say "none". */}
          {healthSources.length > 0 && (
          <div className="menuwrap" ref={nodesRef}>
            <button
              type="button"
              className={`iconbtn tip${nodesOpen ? " on" : ""}`}
              data-tip={t("Automation nodes")}
              aria-label={t("Automation node freshness")}
              onClick={() => setNodesOpen((o) => !o)}
            ><Icon name="activity" /></button>
            {nodesExit.shouldRender && (
              <div className={nodesExit.isExiting ? "popover below-right is-exiting" : "popover below-right"}>
                <div className="pop-head">{t("Automation nodes")}</div>
                <HealthSources sources={healthSources} />
              </div>
            )}
          </div>
          )}
          <button
            type="button"
            className="iconbtn tip"
            data-tip={t("Refresh")}
            aria-label={t("Refresh profiles")}
            disabled={refreshing}
            onClick={() => void refreshRoster()}
          ><Icon name="refresh" /></button>
          <div className="menuwrap" ref={colsRef}>
            <button
              type="button"
              className={`iconbtn tip${colsOpen ? " on" : ""}`}
              data-tip={t("Columns")}
              aria-label={t("Choose visible columns")}
              onClick={() => setColsOpen((o) => !o)}
            ><Icon name="columns" /></button>
            {colsExit.shouldRender && (
              <div className={colsExit.isExiting ? "popover below-right is-exiting" : "popover below-right"}>
                <div className="pop-head">{t("Visible columns")}</div>
                {COLUMNS.filter((column) => column.key !== "action").map((column) => (
                  <label className="pop-item" key={column.key}>
                    <input type="checkbox" checked={columnVisible(column.key)} onChange={() => toggleColumn(column.key)} />
                    {t(column.label)}
                  </label>
                ))}
              </div>
            )}
          </div>
          </>}
          <div className="menuwrap" ref={themeMenuRef}>
            <button
              type="button"
              className={`iconbtn tip${themeMenuOpen ? " on" : ""}`}
              data-tip={t("Switch theme")}
              aria-label={t("Switch theme")}
              onClick={() => setThemeMenuOpen((o) => !o)}
            ><Icon name="themeSwitch" /></button>
            {themeExit.shouldRender && (
              <div className={themeExit.isExiting ? "popover below-right theme-pop is-exiting" : "popover below-right theme-pop"} role="menu" aria-label={t("Theme")}>
                <div className="pop-head">{t("Theme")}</div>
                {THEMES.filter((item) => item.group === "system").map((option) => (
                  <button
                    key={option.key}
                    type="button"
                    className={`theme-swatch-btn theme-pop-system${theme === option.key ? " active" : ""}`}
                    onClick={() => { chooseTheme(option.key); setThemeMenuOpen(false); }}
                  >
                    <Icon name={option.icon} className="sm" />
                    <span className="theme-swatch-name">{t(option.label)}</span>
                    {theme === option.key && <Icon name="check" className="sm" />}
                  </button>
                ))}
                <div className="theme-pop-section">{t("Light")} · {t("Minimalist style")}</div>
                <div className="theme-pop-grid">
                  {THEMES.filter((item) => item.group === "light").map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      className={`theme-swatch-btn${theme === option.key ? " active" : ""}`}
                      onClick={() => { chooseTheme(option.key); setThemeMenuOpen(false); }}
                    >
                      <span className="theme-swatch-chip" style={{ background: option.bg }}>
                        <span className="theme-swatch-chip-card" style={{ background: option.surface }} />
                        <span className="theme-swatch-chip-dot" style={{ background: option.accent }} />
                      </span>
                      <span className="theme-swatch-name">{t(option.label)}</span>
                    </button>
                  ))}
                </div>
                <div className="theme-pop-section">{t("Dark")} · {t("Minimalist style")}</div>
                <div className="theme-pop-grid">
                  {THEMES.filter((item) => item.group === "dark").map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      className={`theme-swatch-btn${theme === option.key ? " active" : ""}`}
                      onClick={() => { chooseTheme(option.key); setThemeMenuOpen(false); }}
                    >
                      <span className="theme-swatch-chip" style={{ background: option.bg }}>
                        <span className="theme-swatch-chip-card" style={{ background: option.surface }} />
                        <span className="theme-swatch-chip-dot" style={{ background: option.accent }} />
                      </span>
                      <span className="theme-swatch-name">{t(option.label)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <button
            className="account-button"
            type="button"
            aria-label={t("Open Account and Settings")}
            title={t("Account & Settings")}
            onClick={openAccountSettings}
          >
            <span className="avatar"><Icon name="user" /></span>
            <span className="who">
              <b>{isCloudMode ? cloudAuth?.user?.email ?? t("Cloud account") : t("Local workspace")}</b>
              <span>{isCloudMode ? cloudAuth?.workspace?.role ?? t("member") : t("No account")}</span>
            </span>
            <Icon name="chevronRight" className="sm" />
          </button>
        </div>
      </header>

      {(actionErr ?? connErr) && (
        <div className="error">
          <Icon name="alert" />
          <span>{actionErr ?? connErr}</span>
          <button className="dismiss" aria-label={t("Dismiss error")} onClick={() => { setActionErr(null); setConnErr(null); }}>
            <Icon name="close" className="sm" />
          </button>
        </div>
      )}
      {noticeExit.shouldRender && (
        <div className={noticeExit.isExiting ? "notice is-exiting" : "notice"} role="status" onClick={() => setNotice(null)}>
          <Icon name="check" className="sm" />{noticeExit.snapshot}
        </div>
      )}
      {exportNoticeExit.shouldRender && shownExport && (
        <div className={exportNoticeExit.isExiting ? "notice is-exiting" : "notice"} role="status">
          <Icon name="export" className="sm" />
          {shownExport.completed >= shownExport.total
            ? t("Building export file…")
            : t("Preparing export: {completed} / {total} profiles", {
                completed: shownExport.completed.toLocaleString(),
                total: shownExport.total.toLocaleString(),
              })}
        </div>
      )}
      {diskSpace?.low && diskSpace.freeBytes !== null && !diskWarningDismissed && (
        <div className="update-banner update-result warning" role="alert">
          <Icon name="warning" />
          <div className="update-copy">
            <strong>{t("Low disk space: {free} GB free on the drive that holds your profiles.", { free: (diskSpace.freeBytes / 1024 ** 3).toFixed(1) })}</strong>
            <span>{t("When the disk is almost full, browsers delete saved site data, which can log profiles out. Free up space on this drive.")}</span>
          </div>
          <button className="update-result-dismiss" type="button" aria-label={t("Dismiss disk space warning")} onClick={() => setDiskWarningDismissed(true)}>
            <Icon name="close" className="sm" />
          </button>
        </div>
      )}
      {desktopUpdateResultSummary && !desktopUpdateResultDismissed && (
        <div
          className={`update-banner update-result ${desktopUpdateResultSummary.tone}`}
          role={desktopUpdateResultSummary.tone === "success" ? "status" : "alert"}
        >
          <Icon name={desktopUpdateResultSummary.tone === "success" ? "check" : desktopUpdateResultSummary.tone === "warning" ? "warning" : "alert"} />
          <div className="update-copy">
            <strong>{desktopUpdateResultSummary.title}</strong>
            <span>{desktopUpdateResultSummary.detail}</span>
          </div>
          <button
            className="update-result-dismiss"
            type="button"
            aria-label={t("Dismiss last update result")}
            onClick={() => setDesktopUpdateResultDismissed(true)}
          >
            <Icon name="close" className="sm" />
          </button>
        </div>
      )}
      {desktopUpdate?.state === "available" && (
        <div className="update-banner">
          <Icon name="import" />
          <div className="update-copy">
            <span role="status"><strong>{t("MlioNix {version} is available.", { version: desktopUpdate.version })}</strong> {t("The update will save active browsers and restart the app.")}</span>
            <UpdateHighlights version={desktopUpdate.version} highlights={desktopUpdate.highlights} />
            {desktopUpdateProgress && <DesktopUpdateProgressView progress={desktopUpdateProgress} />}
            {desktopUpdateErr && <span className="modal-err" role="alert">{t(desktopUpdateErr)}</span>}
          </div>
          <button className="btn primary" type="button" disabled={desktopUpdateChecking || desktopUpdateInstalling} onClick={() => void installDesktopUpdate()}>
            {desktopUpdateInstalling ? t("Updating…") : t("Update now")}
          </button>
        </div>
      )}

      {!appMode?.legacyRemote && <>
        <ProxiesPage key={`proxies:${appMode?.mode}:${cloudAuth?.user?.id ?? ""}:${cloudAuth?.workspace?.id ?? ""}`}
          active={view === "proxies"} groups={[...(isCloudMode ? [] : [""]), ...groups.slice(1)]} folders={folders} onChanged={load} />
        <TrashPage key={`trash:${appMode?.mode}:${cloudAuth?.user?.id ?? ""}:${cloudAuth?.workspace?.id ?? ""}`}
          active={view === "trash"} onChanged={load} folderTree={folders} />
      </>}
      <ServicesPage active={view === "services"} />
      <AgentHost key={`agent:${appMode?.mode}:${cloudAuth?.user?.id ?? ""}:${cloudAuth?.workspace?.id ?? ""}`} active={view === "agent"}
        cloudMode={isCloudMode} owner={cloudAuth?.workspace?.role === "owner"} wallet={storeSnapshot?.wallet ?? null} draft={agentDraft}
        onReloadWallet={cloudStore.reload} onUseCloud={() => requestModeSwitch("cloud")} onOpenPage={() => setView("agent")} />
      {clearCacheExit.shouldRender && (
        <ClearCacheModal
          profiles={clearCacheProfiles}
          exiting={clearCacheExit.isExiting}
          onClose={() => setClearCacheOpen(false)}
          onDone={(message) => { setClearCacheOpen(false); setNotice(message); }}
        />
      )}
      {cookieBotExit.shouldRender && (
        <CookieBotModal
          profiles={cookieBotProfiles}
          initialTab={cookieBotInitialTab}
          exiting={cookieBotExit.isExiting}
          onClose={() => setCookieBotOpen(false)}
          onRunStateChange={(run) => setActiveCookieBotRun(run)}
        />
      )}
      {view === "profiles" ? (
      <div className="workspace view-in">
        {(rosterScope === "main" && (breadcrumb || sharedOnly)) && <nav className="folder-breadcrumb" aria-label={t("Folder path")}>
          <button className="btn ghost xs" onClick={() => selectFolder("all")}>{t("All profiles")}</button>
          {sharedOnly ? <span>{t("Shared with me")}</span> : [...(breadcrumb?.ancestors ?? []), group].map((name) => <span key={name}> / <button className="btn ghost xs" onClick={() => selectFolder(name)}>{folderLabel(name)}</button></span>)}
        </nav>}
        <div className="filterbar">
          {rosterScope === "main" ? (
          <>
          <select
            className="select group-filter"
            aria-label={isCloudMode ? "Folder filter" : "Group filter"}
            value={group}
            onChange={(e) => selectFolder(e.target.value)}
          >
            <option value="all">{isCloudMode ? t("All folders") : t("All groups")}</option>
            {existingGroups.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
          <div className="searchfield">
            <Icon name="search" className="sm" />
            <input
              className="input search"
              placeholder={t("Search by No., id, name or tag…")}
              aria-label={t("Search profiles")}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  setQ(searchInput.trim());
                }
              }}
            />
            {(searchInput || q) && (
              <button
                type="button"
                className="clear"
                aria-label={t("Clear search")}
                onClick={() => { setSearchInput(""); setQ(""); }}
              >
                <Icon name="close" className="sm" />
              </button>
            )}
          </div>
          <div className="menuwrap search-filter-wrap" ref={searchFilterRef}>
            <button
              type="button"
              className={`iconbtn search-filter-btn${searchFilterOpen ? " on" : ""}${searchFields.size < ALL_SEARCH_FIELDS.length ? " filtered" : ""}`}
              aria-label="筛选搜索类型"
              aria-expanded={searchFilterOpen}
              onClick={() => setSearchFilterOpen((o) => !o)}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 4.5C3 3.67 3.67 3 4.5 3h15c.83 0 1.5.67 1.5 1.5v1.3c0 .44-.19.86-.52 1.15L14.5 12.6v6.05c0 .58-.34 1.11-.87 1.35l-2.6 1.17c-.96.43-2.03-.27-2.03-1.32V12.6L3.52 6.95A1.5 1.5 0 0 1 3 5.8V4.5Z" />
              </svg>
            </button>
            {searchFilterExit.shouldRender && (
              <div className={`popover below-left search-filter-pop${searchFilterExit.isExiting ? " is-exiting" : ""}`}>
                <div className="pop-head search-filter-head">
                  <span>搜索类型</span>
                  <button
                    type="button"
                    className="search-filter-reset"
                    aria-label="重置为全选"
                    disabled={searchFields.size === ALL_SEARCH_FIELDS.length}
                    onClick={() => setSearchFields(new Set(ALL_SEARCH_FIELDS))}
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
                      <path d="M22 21H7" />
                      <path d="m5 11 9 9" />
                    </svg>
                  </button>
                </div>
                {SEARCH_FILTER_OPTIONS.map((opt) => {
                  const checked = searchFields.has(opt.key);
                  return (
                    <label className="pop-item search-filter-item" key={opt.key}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setSearchFields((prev) => {
                            const next = new Set(prev);
                            if (next.has(opt.key)) next.delete(opt.key);
                            else next.add(opt.key);
                            return next;
                          });
                        }}
                      />
                      <span>{opt.label}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
          {runtimeDownloads.length > 0 && <RuntimeDownloadProgressView downloads={runtimeDownloads} />}
          {activeCookieBotRun && (activeCookieBotRun.status === "running" || activeCookieBotRun.status === "stopping") && (
            <button
              type="button"
              className="cb-running-chip"
              onClick={() => openCookieBot(cookieBotProfiles.length ? cookieBotProfiles.map((cp) => profiles.find((p) => p.id === cp.id)).filter((p): p is UiProfile => Boolean(p)) : selectedProfilesInOrder, "progress")}
            >
              <span className="cb-live-dot" />
              <span>
                {t("Cookie Robot running {done}/{total}", {
                  done: activeCookieBotRun.completedProfiles,
                  total: activeCookieBotRun.totalProfiles,
                })}
              </span>
            </button>
          )}
          </>
          ) : rosterScope === "ephemeral" ? (
            <div className="eph-subfilter">
              {(["all", "running", "purged", "error"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`btn xs${ephemeralFilter === k ? " primary" : " ghost"}`}
                  onClick={() => setEphemeralFilter(k)}
                >
                  {k === "all" ? "全部" : k === "running" ? "运行 / 待销毁" : k === "purged" ? "已销毁" : "重试 / 异常"}
                </button>
              ))}
              <button
                type="button"
                className="btn xs"
                disabled={ephemeralLoading}
                onClick={() => {
                  setEphemeralLoading(true);
                  void sweepEphemeralSessions()
                    .then((res) => {
                      setNotice(`已完成巡检：清理 ${res.purged} 个`);
                      return refreshEphemeralAndBurn();
                    })
                    .catch((e) => setActionErr(e instanceof Error ? e.message : String(e)))
                    .finally(() => setEphemeralLoading(false));
                }}
              >
                立即巡检清理
              </button>
            </div>
          ) : (
            <div className="eph-subfilter">
              {(["all", "available", "burned"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`btn xs${burnFilter === k ? " primary" : " ghost"}`}
                  onClick={() => setBurnFilter(k)}
                >
                  {k === "all" ? "全部" : k === "available" ? "可用 / 消费中" : "已焚毁 / 过期"}
                </button>
              ))}
            </div>
          )}
          <div className="roster-scope-tabs" role="tablist" aria-label="环境模式切换">
            <button
              type="button"
              role="tab"
              aria-selected={rosterScope === "main"}
              className={`roster-scope-btn${rosterScope === "main" ? " active" : ""}`}
              onClick={() => setRosterScope("main")}
            >
              主环境
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rosterScope === "ephemeral"}
              className={`roster-scope-btn${rosterScope === "ephemeral" ? " active" : ""}`}
              onClick={() => setRosterScope("ephemeral")}
            >
              临时环境
              {ephemeralRunningCount > 0 && <span className="scope-badge">{ephemeralRunningCount}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rosterScope === "burn"}
              className={`roster-scope-btn${rosterScope === "burn" ? " active" : ""}`}
              onClick={() => setRosterScope("burn")}
            >
              阅后即焚
              {burnAvailableCount > 0 && <span className="scope-badge">{burnAvailableCount}</span>}
            </button>
          </div>
        </div>

        {rosterScope === "ephemeral" ? (
          <EphemeralRosterView
            sessions={ephemeralSessions}
            loading={ephemeralLoading}
            busyId={ephemeralBusyId}
            filter={ephemeralFilter}
            onStart={(sessionId) => {
              setEphemeralBusyId(sessionId);
              void startEphemeralSession(sessionId)
                .then(() => { setNotice("临时环境已启动"); return refreshEphemeralAndBurn(); })
                .catch((e) => setActionErr(e instanceof Error ? e.message : String(e)))
                .finally(() => setEphemeralBusyId(null));
            }}
            onComplete={(sessionId) => {
              setEphemeralBusyId(sessionId);
              void completeEphemeralSession(sessionId)
                .then((res) => {
                  setActiveReceiptModal(res.receipt);
                  setNotice(res.receipt.status === "purged" ? "临时环境已彻底销毁" : "存在文件锁，已转入清理重试");
                  return refreshEphemeralAndBurn();
                })
                .catch((e) => setActionErr(e instanceof Error ? e.message : String(e)))
                .finally(() => setEphemeralBusyId(null));
            }}
            onViewReceipt={(sessionId) => {
              void getEphemeralReceipt(sessionId)
                .then((res) => setActiveReceiptModal(res.receipt))
                .catch((e) => setActionErr(e instanceof Error ? e.message : String(e)));
            }}
            onOpenInjectForSession={(session) => setActiveInjectModal({ mode: "bySession", session })}
            onOpenCreate={() => setEphemeralCreateOpen(true)}
          />
        ) : rosterScope === "burn" ? (
          <BurnSecretsView
            secrets={burnSecrets}
            loading={burnLoading}
            busyId={burnBusyId}
            filter={burnFilter}
            onOpenInjectForSecret={(secret) => setActiveInjectModal({ mode: "bySecret", secret })}
            onBurnNow={(secretId) => {
              setBurnBusyId(secretId);
              void burnSecretNow(secretId)
                .then(() => { setNotice("敏感对象已焚毁并覆写清零"); return refreshEphemeralAndBurn(); })
                .catch((e) => setActionErr(e instanceof Error ? e.message : String(e)))
                .finally(() => setBurnBusyId(null));
            }}
            onViewAudit={(secret) => {
              setBurnLoading(true);
              void getBurnSecretAudit(secret.secretId)
                .then((res) => setActiveAuditModal({ secret, events: res.events }))
                .catch((e) => setActionErr(e instanceof Error ? e.message : String(e)))
                .finally(() => setBurnLoading(false));
            }}
            onOpenCreate={() => setBurnCreateOpen(true)}
          />
        ) : (
        <>

        {showImportOffer && profilesWithoutProxy > 0 && (
          <div className="import-offer">
            <ProxyProviderOffer placement="import-no-proxy" missing={profilesWithoutProxy} />
            <button type="button" className="iconbtn" aria-label={t("Dismiss")} onClick={() => setShowImportOffer(false)}><Icon name="close" className="sm" /></button>
          </div>
        )}

        {/* Bulk actions only exist once there is a selection to act on — an
            always-present strip of disabled buttons read as clutter. */}
        {toolbarExit.shouldRender && (() => {
        const renderBatchEditItems = (afterSelect?: () => void) => (
          <>
            <button type="button" className="pop-item" role="menuitem" onClick={() => { setBatchEditMenuOpen(false); afterSelect?.(); openBatchProxyModify(); }}>
              {t("Proxy info")}
            </button>
            <button type="button" className="pop-item" role="menuitem" onClick={() => { setBatchEditMenuOpen(false); afterSelect?.(); setBatchEditModal("kernel"); }}>
              {t("Kernel")}
            </button>
            <button type="button" className="pop-item" role="menuitem" onClick={() => { setBatchEditMenuOpen(false); afterSelect?.(); setBatchEditModal("startup"); }}>
              {t("Startup page")}
            </button>
            <button type="button" className="pop-item" role="menuitem" onClick={() => { setBatchEditMenuOpen(false); afterSelect?.(); setBatchEditModal("fingerprint"); }}>
              {t("Fingerprint params")}
            </button>
            <button type="button" className="pop-item" role="menuitem" onClick={() => { setBatchEditMenuOpen(false); afterSelect?.(); setBatchEditModal("custom_name"); }}>
              {t("Custom name")}
            </button>
            <button type="button" className="pop-item" role="menuitem" onClick={() => { setBatchEditMenuOpen(false); afterSelect?.(); setBatchEditModal("access_control"); }}>
              {t("Access control")}
            </button>
            <button type="button" className="pop-item" role="menuitem" onClick={() => { setBatchEditMenuOpen(false); afterSelect?.(); setBatchEditModal("os"); }}>
              {t("Operating system")}
            </button>
            <button type="button" className="pop-item" role="menuitem" onClick={() => { setBatchEditMenuOpen(false); afterSelect?.(); setBatchEditModal("window_appearance"); }}>
              {t("Window appearance")}
            </button>
          </>
        );
        const renderExportItems = (afterSelect?: () => void) => (
          <>
            <button type="button" className="pop-item" onClick={() => { afterSelect?.(); exportSelected("csv"); }}><Icon name="file" className="sm" />{t("Export as CSV (credentials)")}</button>
            <button type="button" className="pop-item" onClick={() => { afterSelect?.(); exportSelected("txt"); }}><Icon name="file" className="sm" />{t("Export as .txt (full profile)")}</button>
            <button type="button" className="pop-item" onClick={() => { afterSelect?.(); exportSelected("xlsx"); }}><Icon name="file" className="sm" />{t("Export as Excel (full profile)")}</button>
          </>
        );
        const renderMoveGroupOptions = (closeDropdown?: () => void) => (
          <>
            {editableGroups.map((g) => (
              moveEditingGroup === g ? (
                <div key={g} className="move-group-inline-row" onClick={(e) => e.stopPropagation()}>
                  <input
                    className="move-group-inline-input"
                    autoFocus
                    value={moveEditVal}
                    disabled={moveEditBusy}
                    aria-label={t("Rename")}
                    onChange={(e) => setMoveEditVal(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") { e.preventDefault(); void commitMoveMenuRename(g); }
                      else if (e.key === "Escape") { e.preventDefault(); setMoveEditingGroup(null); setMoveEditVal(""); }
                    }}
                  />
                  <button
                    type="button"
                    className="move-group-inline-confirm"
                    title={t("Save")}
                    aria-label={t("Save")}
                    disabled={moveEditBusy || !moveEditVal.trim()}
                    onClick={() => void commitMoveMenuRename(g)}
                  >
                    <Icon name="check" className="sm" />
                  </button>
                </div>
              ) : (
                <div key={g} className={`move-group-row${moveTarget === g ? " is-selected" : ""}`}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={moveTarget === g}
                    className={`pop-item move-group-select${moveTarget === g ? " is-selected" : ""}`}
                    onClick={() => {
                      setMoveTarget(g);
                      closeDropdown?.();
                    }}
                  >
                    <span className="move-group-label">{folderLabel(g)}</span>
                    {moveTarget === g && <Icon name="check" className="sm" />}
                  </button>
                  {canEditGroup(g) && (
                    <button
                      type="button"
                      className="move-group-edit-btn"
                      title={t("Rename")}
                      aria-label={`${t("Rename")} ${folderLabel(g)}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMoveCreateOpen(false);
                        setMoveEditingGroup(g);
                        setMoveEditVal(folderLabel(g));
                      }}
                    >
                      <Icon name="edit" className="sm" />
                    </button>
                  )}
                </div>
              )
            ))}
            {editableGroups.length > 0 && <div className="pop-sep" />}
            {moveCreateOpen ? (
              <div className="move-group-inline-row" onClick={(e) => e.stopPropagation()}>
                <input
                  className="move-group-inline-input"
                  autoFocus
                  placeholder={t("New group name")}
                  value={moveCreateName}
                  disabled={moveCreateBusy}
                  aria-label={t("New group name")}
                  onChange={(e) => setMoveCreateName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); void commitMoveMenuCreate(); }
                    else if (e.key === "Escape") { e.preventDefault(); setMoveCreateOpen(false); setMoveCreateName(""); }
                  }}
                />
                <button
                  type="button"
                  className="move-group-inline-confirm"
                  title={t("Create")}
                  aria-label={t("Create")}
                  disabled={moveCreateBusy || !moveCreateName.trim()}
                  onClick={() => void commitMoveMenuCreate()}
                >
                  <Icon name="check" className="sm" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                role="option"
                aria-selected={false}
                className="pop-item move-group-new"
                onClick={(e) => {
                  e.stopPropagation();
                  setMoveEditingGroup(null);
                  setMoveCreateOpen(true);
                }}
              >
                <Icon name="plus" className="sm" />
                <span>{t("+ new group…").replace(/^\+\s*/, "")}</span>
              </button>
            )}
          </>
        );
        const renderInlineToolbarItem = (id: BulkToolbarItemId) => {
          switch (id) {
            case "batchCheck":
              return (
                <button
                  className={`btn${batchProxyChecking ? " warn" : ""}`}
                  type="button"
                  disabled={!selected.size && !batchProxyChecking}
                  onClick={() => void batchCheckProxies()}
                >
                  <Icon name="activity" className="sm" />
                  {batchProxyChecking && batchProxyCheckProgress
                    ? t("Stop check ({current}/{total})", { current: batchProxyCheckProgress.current, total: batchProxyCheckProgress.total })
                    : batchProxyChecking
                      ? t("Checking…")
                      : t("Batch check")}
                </button>
              );
            case "batchEdit":
              return (
                <div className="menuwrap" ref={batchEditMenuRef}>
                  <button
                    className={`btn${batchEditMenuOpen ? " active" : ""}`}
                    type="button"
                    disabled={!selected.size}
                    aria-expanded={batchEditMenuOpen}
                    onClick={() => setBatchEditMenuOpen((o) => !o)}
                  >
                    <Icon name="edit" className="sm" />{t("Batch edit")}<Icon name="chevronDown" className="sm" />
                  </button>
                  {batchEditMenuExit.shouldRender && (
                    <div className={batchEditMenuExit.isExiting ? "batch-edit-menu popover below-left is-exiting" : "batch-edit-menu popover below-left"} role="menu">
                      {renderBatchEditItems()}
                    </div>
                  )}
                </div>
              );
            case "cookieBot":
              return (
                <button
                  className="btn"
                  type="button"
                  disabled={!selected.size}
                  onClick={() => openCookieBot(selectedProfilesInOrder)}
                >
                  <Icon name="robot" className="sm" />{t("Cookie Robot")}
                </button>
              );
            case "clearCache":
              return (
                <button
                  className="btn"
                  type="button"
                  disabled={!selected.size}
                  onClick={() => openClearCache(profiles.filter((profile) => selected.has(profile.id)))}
                >
                  <Icon name="clearCache" className="sm" />{t("Clear cache")}
                </button>
              );
            case "runScript":
              return (
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    setScriptRunProfiles(profiles.filter((profile) => selected.has(profile.id)));
                    setScriptRunOpen(true);
                  }}
                ><Icon name="play" className="sm" />{t("Run script")}</button>
              );
            case "convertMobile":
              return (
                <button className="btn warn" onClick={convertSelectedMobile}>
                  <Icon name="laptop" className="sm" />{t("Convert mobile ({count})", { count: String(selectedMobileCount) })}
                </button>
              );
            case "export":
              return (
                <div className="menuwrap" ref={exportRef}>
                  <button className="btn" disabled={!selected.size || !!exportProgress} onClick={() => setExportOpen((o) => !o)}>
                    <Icon name="export" className="sm" />{t("Export")}<Icon name="chevronDown" className="sm" />
                  </button>
                  {exportMenuExit.shouldRender && (
                    <div className={exportMenuExit.isExiting ? "exportmenu popover below-left is-exiting" : "exportmenu popover below-left"} onMouseLeave={() => setExportOpen(false)}>
                      {renderExportItems()}
                    </div>
                  )}
                </div>
              );
            case "editFromFile":
              return (
                <button className="btn" disabled={!selected.size || !!exportProgress} onClick={openUpdate}>
                  <Icon name="edit" className="sm" />{t("Edit from file")}
                </button>
              );
            case "moveGroup":
              return (
                <div className="movewrap">
                  <span className="vsep" />
                  <div className="menuwrap" ref={moveMenuRef}>
                    <button
                      type="button"
                      className={`btn move-group-trigger${moveMenuOpen ? " active" : ""}`}
                      aria-label={t("Move to group")}
                      aria-haspopup="listbox"
                      aria-expanded={moveMenuOpen}
                      disabled={!selected.size || !selectedMovable}
                      onClick={() => setMoveMenuOpen((o) => !o)}
                    >
                      <span className="move-group-label">{moveTarget ? folderLabel(moveTarget) : t("Move to…")}</span>
                      <Icon name="chevronDown" className="sm move-group-chevron" />
                    </button>
                    {moveMenuExit.shouldRender && (
                      <div className={moveMenuExit.isExiting ? "popover below-left move-group-menu is-exiting" : "popover below-left move-group-menu"} role="listbox" aria-label={t("Move to group")}>
                        {renderMoveGroupOptions(() => setMoveMenuOpen(false))}
                      </div>
                    )}
                  </div>
                  <button className="btn accent" disabled={!selected.size || !selectedMovable || !moveTarget} onClick={moveSelected}>
                    <Icon name="move" className="sm" />{t("Move")}
                  </button>
                </div>
              );
            case "extensions":
              return (
                <div className="toolbar-slot">
                  <span className="vsep" />
                  <div className="extctl">
                    <span className="extctl-lbl"><Icon name="puzzle" className="sm" />{t("Extension")}</span>
                    <select className="select extctl-sel" aria-label={t("Extension for bulk assignment")} disabled={!selected.size} value={bulkExt} onChange={(e) => setBulkExt(e.target.value)}>
                      <option value="">{t("choose…")}</option>
                      {bulkExtensionChoices.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.engine === "firefox" ? "Firefox" : "Chrome"}</option>)}
                    </select>
                    <button className="btn xs" disabled={!selected.size || !bulkExt} onClick={() => bulkAssignExt("add")}>{t("Add")}</button>
                    <button className="btn xs" disabled={!selected.size || !bulkExt} onClick={() => bulkAssignExt("remove")}>{t("Remove")}</button>
                  </div>
                </div>
              );
          }
        };
        const closeMoreMenu = () => { setToolbarMoreOpen(false); setToolbarMoreSub(null); };
        const renderOverflowToolbarItem = (id: BulkToolbarItemId) => {
          switch (id) {
            case "batchCheck":
              return (
                <button
                  key={id}
                  type="button"
                  className="pop-item"
                  role="menuitem"
                  disabled={!selected.size && !batchProxyChecking}
                  onClick={() => { closeMoreMenu(); void batchCheckProxies(); }}
                >
                  <Icon name="activity" className="sm" />
                  {batchProxyChecking && batchProxyCheckProgress
                    ? t("Stop check ({current}/{total})", { current: batchProxyCheckProgress.current, total: batchProxyCheckProgress.total })
                    : batchProxyChecking
                      ? t("Checking…")
                      : t("Batch check")}
                </button>
              );
            case "batchEdit":
              return (
                <div key={id}>
                  <button
                    type="button"
                    className={`pop-item toolbar-more-acc${toolbarMoreSub === "batchEdit" ? " open" : ""}`}
                    aria-expanded={toolbarMoreSub === "batchEdit"}
                    disabled={!selected.size}
                    onClick={() => setToolbarMoreSub((s) => s === "batchEdit" ? null : "batchEdit")}
                  >
                    <Icon name="edit" className="sm" />
                    <span>{t("Batch edit")}</span>
                    <Icon name="chevronDown" className="sm toolbar-more-chev" />
                  </button>
                  {toolbarMoreSub === "batchEdit" && (
                    <div className="toolbar-more-sub" role="menu">
                      {renderBatchEditItems(closeMoreMenu)}
                    </div>
                  )}
                </div>
              );
            case "cookieBot":
              return (
                <button
                  key={id}
                  type="button"
                  className="pop-item"
                  role="menuitem"
                  disabled={!selected.size}
                  onClick={() => { closeMoreMenu(); openCookieBot(selectedProfilesInOrder); }}
                >
                  <Icon name="robot" className="sm" />{t("Cookie Robot")}
                </button>
              );
            case "clearCache":
              return (
                <button
                  key={id}
                  type="button"
                  className="pop-item"
                  role="menuitem"
                  disabled={!selected.size}
                  onClick={() => { closeMoreMenu(); openClearCache(profiles.filter((profile) => selected.has(profile.id))); }}
                >
                  <Icon name="clearCache" className="sm" />{t("Clear cache")}
                </button>
              );
            case "runScript":
              return (
                <button
                  key={id}
                  type="button"
                  className="pop-item"
                  role="menuitem"
                  onClick={() => {
                    closeMoreMenu();
                    setScriptRunProfiles(profiles.filter((profile) => selected.has(profile.id)));
                    setScriptRunOpen(true);
                  }}
                >
                  <Icon name="play" className="sm" />{t("Run script")}
                </button>
              );
            case "convertMobile":
              return (
                <button
                  key={id}
                  type="button"
                  className="pop-item"
                  role="menuitem"
                  onClick={() => { closeMoreMenu(); convertSelectedMobile(); }}
                >
                  <Icon name="laptop" className="sm" />{t("Convert mobile ({count})", { count: String(selectedMobileCount) })}
                </button>
              );
            case "export":
              return (
                <div key={id}>
                  <button
                    type="button"
                    className={`pop-item toolbar-more-acc${toolbarMoreSub === "export" ? " open" : ""}`}
                    aria-expanded={toolbarMoreSub === "export"}
                    disabled={!selected.size || !!exportProgress}
                    onClick={() => setToolbarMoreSub((s) => s === "export" ? null : "export")}
                  >
                    <Icon name="export" className="sm" />
                    <span>{t("Export")}</span>
                    <Icon name="chevronDown" className="sm toolbar-more-chev" />
                  </button>
                  {toolbarMoreSub === "export" && (
                    <div className="toolbar-more-sub" role="menu">
                      {renderExportItems(closeMoreMenu)}
                    </div>
                  )}
                </div>
              );
            case "editFromFile":
              return (
                <button
                  key={id}
                  type="button"
                  className="pop-item"
                  role="menuitem"
                  disabled={!selected.size || !!exportProgress}
                  onClick={() => { closeMoreMenu(); openUpdate(); }}
                >
                  <Icon name="edit" className="sm" />{t("Edit from file")}
                </button>
              );
            case "moveGroup":
              return (
                <div key={id}>
                  <button
                    type="button"
                    className={`pop-item toolbar-more-acc${toolbarMoreSub === "moveGroup" ? " open" : ""}`}
                    aria-expanded={toolbarMoreSub === "moveGroup"}
                    disabled={!selected.size || !selectedMovable}
                    onClick={() => setToolbarMoreSub((s) => s === "moveGroup" ? null : "moveGroup")}
                  >
                    <Icon name="move" className="sm" />
                    <span className="move-group-label">{moveTarget ? folderLabel(moveTarget) : t("Move to group")}</span>
                    <Icon name="chevronDown" className="sm toolbar-more-chev" />
                  </button>
                  {toolbarMoreSub === "moveGroup" && (
                    <div className="toolbar-more-sub">
                      {renderMoveGroupOptions()}
                      <button
                        type="button"
                        className="btn accent sm toolbar-more-move-submit"
                        disabled={!selected.size || !selectedMovable || !moveTarget}
                        onClick={() => { closeMoreMenu(); moveSelected(); }}
                      >
                        <Icon name="move" className="sm" />{t("Move")}
                      </button>
                    </div>
                  )}
                </div>
              );
            case "extensions":
              return (
                <div key={id} className="toolbar-more-ext">
                  <select className="select extctl-sel" aria-label={t("Extension for bulk assignment")} disabled={!selected.size} value={bulkExt} onChange={(e) => setBulkExt(e.target.value)}>
                    <option value="">{t("choose…")}</option>
                    {bulkExtensionChoices.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.engine === "firefox" ? "Firefox" : "Chrome"}</option>)}
                  </select>
                  <div className="toolbar-more-ext-actions">
                    <button type="button" className="btn xs grow" disabled={!selected.size || !bulkExt} onClick={() => { closeMoreMenu(); bulkAssignExt("add"); }}>{t("Add")}</button>
                    <button type="button" className="btn xs grow" disabled={!selected.size || !bulkExt} onClick={() => { closeMoreMenu(); bulkAssignExt("remove"); }}>{t("Remove")}</button>
                  </div>
                </div>
              );
          }
        };
        return (
        <div ref={toolbarRef} className={toolbarExit.isExiting ? "toolbar active is-exiting" : "toolbar active"}>
          <div className="toolbar-left" ref={toolbarLeftRef}>
          <span className="selcount">
            <Icon name="check" className="sm" />
            {t("{count} selected", { count: selected.size > 0 ? selected.size : (toolbarExit.snapshot?.size ?? 0) })}
          </span>
          <div className="split-btn-wrap menuwrap" ref={launchIntervalRef}>
            <button
              className={`btn ${batchLaunchProgress ? "warn" : "primary"}${selected.size >= 2 && !batchLaunchProgress ? " split-main" : ""}`}
              disabled={!selected.size && !batchLaunchProgress}
              onClick={openSelected}
            >
              <Icon name="play" className="sm" />
              {batchLaunchProgress
                ? t("Stop launch ({current}/{total})", { current: batchLaunchProgress.current, total: batchLaunchProgress.total })
                : selected.size >= 2 && batchLaunchInterval > 0
                  ? t("Staggered open ({sec}s)", { sec: batchLaunchInterval })
                  : t("Open")}
            </button>
            {selected.size >= 2 && !batchLaunchProgress && (
              <button
                type="button"
                className={`btn primary split-caret${launchIntervalOpen ? " active" : ""}`}
                aria-label={t("Launch interval (seconds)")}
                aria-expanded={launchIntervalOpen}
                title={`${t("Launch interval:")} ${batchLaunchInterval}${t("s / profile")}`}
                onClick={() => setLaunchIntervalOpen((o) => !o)}
              >
                {batchLaunchInterval === 0 && <span className="split-caret-tag">0s</span>}
                <Icon name="chevronDown" className="sm" />
              </button>
            )}
            {launchIntervalExit.shouldRender && (
              <div className={launchIntervalExit.isExiting ? "popover below-left launch-interval-pop is-exiting" : "popover below-left launch-interval-pop"}>
                <div className="pop-head">{t("Launch interval:")}</div>
                <div className="launch-interval-presets">
                  {[0, 1, 2, 5].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      className={`launch-preset-btn${batchLaunchInterval === sec ? " active" : ""}`}
                      onClick={() => {
                        setBatchLaunchInterval(sec);
                        saveLaunchInterval(sec);
                      }}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
                <div className="launch-interval-ctl">
                  <span className="launch-interval-lbl">{t("Launch interval:")}</span>
                  <input
                    className="launch-interval-input"
                    type="number"
                    min={0}
                    max={600}
                    step={0.5}
                    aria-label={t("Launch interval (seconds)")}
                    value={batchLaunchInterval}
                    onChange={(e) => {
                      const next = Math.min(600, Math.max(0, Number(e.target.value) || 0));
                      setBatchLaunchInterval(next);
                      saveLaunchInterval(next);
                    }}
                  />
                  <span className="launch-interval-unit">{t("s / profile")}</span>
                </div>
              </div>
            )}
          </div>
          <button className="btn solid-danger" disabled={!selected.size} onClick={closeSelected}>
            <Icon name="power" className="sm" />{t("Close")}
          </button>
          </div>
          {activeToolbarItemIds.length > 0 && (
            <div className="toolbar-mid" ref={toolbarMidRef}>
              {visibleToolbarIds.map((id) => (
                <div key={id} className="toolbar-slot" data-tb-item={id}>
                  {renderInlineToolbarItem(id)}
                </div>
              ))}
            </div>
          )}
          {overflowToolbarIds.length > 0 && (
            <div className="menuwrap toolbar-more-wrap" ref={toolbarMoreRef}>
              <button
                type="button"
                className={`iconbtn toolbar-more-btn${toolbarMoreOpen ? " active" : ""}`}
                aria-label={t("More actions")}
                aria-haspopup="menu"
                aria-expanded={toolbarMoreOpen}
                title={t("More actions")}
                onClick={() => {
                  setToolbarMoreOpen((o) => {
                    if (o) setToolbarMoreSub(null);
                    return !o;
                  });
                }}
              >
                <Icon name="more" className="sm" />
              </button>
              {toolbarMoreExit.shouldRender && (
                <div className={toolbarMoreExit.isExiting ? "popover below-right toolbar-more-menu is-exiting" : "popover below-right toolbar-more-menu"} role="menu">
                  {overflowToolbarIds.map((id) => renderOverflowToolbarItem(id))}
                </div>
              )}
            </div>
          )}
          {(!isCloudMode || selectedEditable) && (
            <div className="toolbar-trash-wrap" ref={toolbarTrashWrapRef}>
              <span className="vsep" />
              {(() => {
                const trashLabel = deleting
                  ? t("Processing…")
                  : appMode?.legacyRemote
                    ? t("Delete")
                    : t("Move to Trash ({count})", { count: selected.size.toLocaleString() });
                return (
                  <button
                    type="button"
                    className={`iconbtn toolbar-trash-btn${deleting ? " is-busy" : ""}`}
                    disabled={!selected.size || deleting}
                    aria-label={trashLabel}
                    onClick={deleteSelected}
                  >
                    <svg className="toolbar-trash-svg" viewBox="0 0 24 24" width="19" height="19" fill="none" aria-hidden="true">
                      <g className="trash-lid">
                        <path d="M9.5 4.25h5a1 1 0 0 1 1 1V6.5h-7V5.25a1 1 0 0 1 1-1Z" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
                        <path d="M4.25 6.5h15.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
                      </g>
                      <g className="trash-body">
                        <path d="M6.25 6.5h11.5l-.82 11.48a2.25 2.25 0 0 1-2.24 2.02H9.31a2.25 2.25 0 0 1-2.24-2.02L6.25 6.5Z" fill="currentColor" fillOpacity="0.11" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
                        <path d="M10.25 10.75v5.5M13.75 10.75v5.5" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
                      </g>
                    </svg>
                    <span className="toolbar-trash-tip" role="tooltip">{trashLabel}</span>
                  </button>
                );
              })()}
            </div>
          )}
        </div>
        );
        })()}

        <div
          className={`tablewrap${tableScrolled ? " scrolled" : ""}`}
          onScroll={(event) => setTableScrolled(event.currentTarget.scrollLeft > 0)}
        >
          <table className="profile-table" style={{ minWidth: tableMinWidth }}>
            <thead>
              <tr>
                <th
                  className="chk"
                  style={{ width: CHECKBOX_COLUMN_WIDTH }}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest("input")) return;
                    toggleAll();
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label={t("Select all visible profiles")}
                    checked={allVisibleSelected}
                    ref={(el) => { if (el) el.indeterminate = someVisibleSelected; }}
                    onChange={toggleAll}
                  />
                </th>
                {shownColumns.map(columnHead)}
              </tr>
            </thead>
            <tbody>
              {visibleProfiles.map((p, visibleIndex) => {
                // The numbering memo covers every roster profile, so this
                // lookup cannot miss; a silent fallback here would renumber
                // rows wrongly if that invariant ever broke.
                const no = numbering.get(p.id)!;
                // Running rows are editable too: an open Cloud profile is edited
                // live through the local cache. Only rows locked by ANOTHER
                // session stay read-only — that writer owns the profile.
                const canEditRow = !isCloudMode || (p.permission === "edit" && !p.lockedBy);
                return (
                <tr key={p.id} className={`${p.running ? "running" : ""}${busy[p.id] === "opening" ? " launching" : ""}${busy[p.id] === "closing" || archivingIds[p.id] ? " closing" : ""}${selected.has(p.id) ? " selected" : ""}`}
                  onClick={(e) => {
                    // F1: Row click with Shift/Ctrl triggers multi-select (skip if clicking interactive elements)
                    const target = e.target as HTMLElement;
                    if (target.closest("button, a, input, select, textarea")) return;
                    if (e.shiftKey || e.ctrlKey || e.metaKey) {
                      e.preventDefault();
                      toggle(p.id, e.nativeEvent, visibleIndex);
                    }
                  }}
                >
                  <td
                    className="chk"
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest("input")) return;
                      e.stopPropagation();
                      toggle(p.id, e.nativeEvent, visibleIndex);
                    }}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select ${p.name}`}
                      checked={selected.has(p.id)}
                      onMouseDown={(e) => {
                        checkboxModifiersRef.current = { shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey };
                      }}
                      onChange={(e) => {
                        const mods = checkboxModifiersRef.current;
                        checkboxModifiersRef.current = null;
                        toggle(p.id, (mods ?? e.nativeEvent) as MouseEvent, visibleIndex);
                      }}
                    />
                  </td>
                  {columnVisible("no") && (
                    <td className="col-no">
                      <span className={`no-text${no.custom ? " custom" : ""}`}>{no.value}</span>
                    </td>
                  )}
                  {columnVisible("name") && (
                    <td className="col-name">
                      <span className="name-cell">
                        {editingNameId === p.id ? (
                          <input
                            className="roster-inline-input"
                            autoFocus
                            value={editingNameVal}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => setEditingNameVal(e.target.value)}
                            onBlur={() => void saveInlineName(p, editingNameVal)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") { e.preventDefault(); void saveInlineName(p, editingNameVal); }
                              else if (e.key === "Escape") { e.preventDefault(); setEditingNameId(null); }
                            }}
                          />
                        ) : (
                          <span className="name-head-row">
                            <span className="n">{p.name}<FingerprintBadge p={p} /></span>
                            {canEditRow && (
                              <button
                                type="button"
                                className="cell-edit-pencil"
                                aria-label={t("Edit name")}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  closeInlineCellEditors();
                                  setEditingNameId(p.id);
                                  setEditingNameVal(p.name);
                                }}
                              >
                                <Icon name="edit" className="sm" />
                              </button>
                            )}
                          </span>
                        )}
                        {(p.running || (!p.running && archivingIds[p.id]) || p.lockedBy || p.cloudUnsavedSince) && (
                          <span className="sub">
                            {p.running && <span className="live"><StatusDot running />{t("running")}</span>}
                            {!p.running && archivingIds[p.id] && (
                              <span className="archiving-chip"><span className="archiving-dot" />{t("Archiving…")}</span>
                            )}
                            {p.lockedBy && (
                              <span className="lockedby">
                                <Icon name="lock" className="sm" />{p.lockedBy}
                              </span>
                            )}
                            {p.cloudUnsavedSince && (
                              <span className="unsaved">
                                <Icon name="warning" className="sm" />{t("not saved to Cloud yet")}
                              </span>
                            )}
                          </span>
                        )}
                        {(p.restartPending || !!p.pendingCookieCount) && (
                          <span className="status">
                            {p.restartPending && (
                              <button
                                type="button"
                                className="status-chip warn tip"
                                data-tip={t("Saved proxy or fingerprint changes apply when this browser restarts. Click to restart it now.")}
                                aria-label={t("Restart {profile} so the saved changes apply", { profile: p.name })}
                                disabled={!!busy[p.id]}
                                onClick={() => act(p.id, restartProfile)}
                              ><Icon name="refresh" className="sm" />{t("Applies at next start")}</button>
                            )}
                            {!!p.pendingCookieCount && (
                              <button
                                type="button"
                                className="status-chip tip"
                                data-tip={t("The browser sets these cookies the next time it starts. Click to see or remove them.")}
                                onClick={() => void openPendingCookies(p)}
                              ><Icon name="cookie" className="sm" />{t("{count} cookie(s) at next start", { count: String(p.pendingCookieCount) })}</button>
                            )}
                          </span>
                        )}
                      </span>
                    </td>
                  )}
                  {columnVisible("action") && (
                    <td className="col-action">
                      <span className="rowactions">
                        {busy[p.id] === "opening" ? (
                          <button
                            className={`btn sm lifecycle-btn is-launching${rowFailedShake[p.id] ? " is-error-shake" : ""}`}
                            aria-label={`Open ${p.name}`}
                            disabled
                          >
                            <LifecycleIcon icon="play" spinning />
                            <span className="lifecycle-label" key={openLabel(p)}>{openLabel(p)}</span>
                          </button>
                        ) : (busy[p.id] === "closing" || archivingIds[p.id]) ? (
                          <button className="btn sm lifecycle-btn is-closing" type="button" disabled>
                            <LifecycleIcon icon="stop" spinning />
                            <span className="lifecycle-label">{t("Closing…")}</span>
                          </button>
                        ) : p.running ? (
                          <button
                            className={`btn sm lifecycle-btn is-running${rowFailedShake[p.id] ? " is-error-shake" : ""}`}
                            aria-label={`Close ${p.name}`}
                            disabled={!!busy[p.id]}
                            onClick={() => { hideRowActionTip(); void act(p.id, closeAndArchiveProfile, "closing"); }}
                          >
                            <LifecycleIcon icon="stop" spinning={false} />
                            <span className="lifecycle-label">{t("Close")}</span>
                          </button>
                        ) : p.mobilePersona ? (
                          !p.lockedBy && (!isCloudMode || p.permission === "edit") ? (
                            <button
                              className="btn sm warn"
                              disabled={!!busy[p.id]}
                              onMouseEnter={(e) => showRowActionTip(e.currentTarget, t("Convert this mobile persona to a desktop device"))}
                              onMouseLeave={hideRowActionTip}
                              onFocus={(e) => showRowActionTip(e.currentTarget, t("Convert this mobile persona to a desktop device"))}
                              onBlur={hideRowActionTip}
                              onClick={() => { hideRowActionTip(); openEdit(p.id); }}
                            >
                              <Icon name="laptop" className="sm" />{t("Convert")}
                            </button>
                          ) : null
                        ) : p.parkedSession && p.permission === "edit" ? (
                          <>
                            <button
                              className="btn sm warn"
                              aria-label={`Restore the saved session of ${p.name}`}
                              disabled={!!busy[p.id]}
                              onMouseEnter={(e) => showRowActionTip(e.currentTarget, t("Saved on this device {time}", { time: new Date(p.parkedSession!.savedAt).toLocaleString() }))}
                              onMouseLeave={hideRowActionTip}
                              onFocus={(e) => showRowActionTip(e.currentTarget, t("Saved on this device {time}", { time: new Date(p.parkedSession!.savedAt).toLocaleString() }))}
                              onBlur={hideRowActionTip}
                              onClick={() => { hideRowActionTip(); void restoreSession(p); }}
                            >
                              <Icon name="refresh" className="sm" />{t("Restore session")}
                            </button>
                            <button
                              className={`btn sm lifecycle-btn is-idle${rowFailedShake[p.id] ? " is-error-shake" : ""}`}
                              aria-label={`Open ${p.name}`}
                              disabled={!!busy[p.id]}
                              onClick={() => { hideRowActionTip(); void act(p.id, openCountedProfile, "opening"); }}
                            >
                              <LifecycleIcon icon="play" spinning={false} />
                              <span className="lifecycle-label" key={openLabel(p)}>{openLabel(p)}</span>
                            </button>
                          </>
                        ) : (
                          <button
                            className={`btn sm lifecycle-btn is-idle${rowFailedShake[p.id] ? " is-error-shake" : ""}`}
                            aria-label={`Open ${p.name}`}
                            disabled={!!busy[p.id]}
                            onClick={() => { hideRowActionTip(); void act(p.id, openCountedProfile, "opening"); }}
                          >
                            <LifecycleIcon icon="play" spinning={false} />
                            <span className="lifecycle-label" key={openLabel(p)}>{openLabel(p)}</span>
                          </button>
                        )}
                        {canEditRow && (
                          <button
                            className="iconbtn"
                            aria-label={`Edit ${p.name}`}
                            onMouseEnter={(e) => showRowActionTip(e.currentTarget, t("Edit profile"))}
                            onMouseLeave={hideRowActionTip}
                            onFocus={(e) => showRowActionTip(e.currentTarget, t("Edit profile"))}
                            onBlur={hideRowActionTip}
                            onClick={() => { hideRowActionTip(); openEdit(p.id); }}
                          >
                            <Icon name="edit" className="sm" />
                          </button>
                        )}
                        {canEditRow && (
                          <button
                            className="iconbtn"
                            aria-label={t("Open Cookie Robot for {profile}", { profile: p.name })}
                            onMouseEnter={(e) => showRowActionTip(e.currentTarget, t("Cookie Robot"))}
                            onMouseLeave={hideRowActionTip}
                            onFocus={(e) => showRowActionTip(e.currentTarget, t("Cookie Robot"))}
                            onBlur={hideRowActionTip}
                            onClick={() => { hideRowActionTip(); openCookieBot([p]); }}
                          ><Icon name="robot" className="sm" /></button>
                        )}
                        {canEditRow && (
                          <button
                            className="iconbtn"
                            aria-label={t("Clear cache for {profile}", { profile: p.name })}
                            onMouseEnter={(e) => showRowActionTip(e.currentTarget, t("Clear cache"))}
                            onMouseLeave={hideRowActionTip}
                            onFocus={(e) => showRowActionTip(e.currentTarget, t("Clear cache"))}
                            onBlur={hideRowActionTip}
                            onClick={() => { hideRowActionTip(); openClearCache([p]); }}
                          ><Icon name="clearCache" className="sm" /></button>
                        )}
                        {!isCloudMode && p.has2fa && (
                          <button
                            className={`iconbtn twofa${twoFaFlash?.id === p.id ? " flash" : ""}`}
                            aria-label={t("Copy current 2FA code")}
                            onMouseEnter={(e) => showRowActionTip(e.currentTarget, twoFaFlash?.id === p.id ? t("Copied {code}", { code: twoFaFlash.code }) : t("Copy current 2FA code"))}
                            onMouseLeave={hideRowActionTip}
                            onFocus={(e) => showRowActionTip(e.currentTarget, twoFaFlash?.id === p.id ? t("Copied {code}", { code: twoFaFlash.code }) : t("Copy current 2FA code"))}
                            onBlur={hideRowActionTip}
                            onClick={() => copy2fa(p.id)}
                          >
                            <Icon name={twoFaFlash?.id === p.id ? "check" : "key"} className="sm" />
                          </button>
                        )}
                        {isCloudMode && canManageCloudFolders && (
                          <button
                            className="iconbtn"
                            aria-label={t("Manage access for {profile}", { profile: p.name })}
                            onMouseEnter={(e) => showRowActionTip(e.currentTarget, t("Manage access"))}
                            onMouseLeave={hideRowActionTip}
                            onFocus={(e) => showRowActionTip(e.currentTarget, t("Manage access"))}
                            onBlur={hideRowActionTip}
                            onClick={() => { hideRowActionTip(); openAccess({ kind: "profile", id: p.id, name: p.name, folder: p.group }); }}
                          ><Icon name="user" className="sm" /></button>
                        )}
                        {p.running && (
                          <button
                            className="iconbtn run-extra"
                            aria-label={t("Bring this browser window to the front")}
                            disabled={!!busy[p.id]}
                            onMouseEnter={(e) => showRowActionTip(e.currentTarget, t("Bring to front"))}
                            onMouseLeave={hideRowActionTip}
                            onFocus={(e) => showRowActionTip(e.currentTarget, t("Bring to front"))}
                            onBlur={hideRowActionTip}
                            onClick={() => { hideRowActionTip(); void act(p.id, bringToFront); }}
                          ><Icon name="raise" className="sm" /></button>
                        )}
                      </span>
                    </td>
                  )}
                  {columnVisible("platform") && (
                    <td className="col-platform">
                      <span className="roster-edit-cell">
                        <PlatformPill platform={p.platform} />
                        {canEditRow && (
                          <button
                            type="button"
                            className="cell-edit-pencil"
                            aria-label={t("Edit platform")}
                            onClick={(e) => {
                              e.stopPropagation();
                              const td = (e.currentTarget.closest("td") ?? e.currentTarget) as HTMLElement;
                              const rect = td.getBoundingClientRect();
                              closeInlineCellEditors();
                              setPlatformPicker({
                                profile: p,
                                rect: { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width },
                              });
                            }}
                          >
                            <Icon name="edit" className="sm" />
                          </button>
                        )}
                      </span>
                    </td>
                  )}
                  {columnVisible("tags") && (
                    <td className="col-tags">
                      {editingTagsId === p.id ? (
                        <RosterComboEditor
                          placeholder={t("Enter or select tag")}
                          options={savedTags}
                          selectedValues={p.tags ?? []}
                          multi
                          onSelectExisting={async (tag) => {
                            const current = p.tags ?? [];
                            const nextTags = current.includes(tag)
                              ? current.filter((item) => item !== tag)
                              : [...current, tag];
                            await saveInlineTags(p, nextTags);
                          }}
                          onCreateNew={async (tag) => {
                            const current = p.tags ?? [];
                            await saveInlineTags(p, current.includes(tag) ? current : [...current, tag]);
                            setEditingTagsId(null);
                          }}
                          onClose={() => setEditingTagsId(null)}
                        />
                      ) : (
                        <span className="roster-edit-cell">
                          <span className="roster-cell-content">
                            {p.tags?.length ? p.tags.map((tag) => <span key={tag} className="chip">{tag}</span>) : <span className="muted">—</span>}
                          </span>
                          {canEditRow && (
                            <button
                              type="button"
                              className="cell-edit-pencil"
                              aria-label={t("Edit tags")}
                              onClick={(e) => {
                                e.stopPropagation();
                                closeInlineCellEditors();
                                setEditingTagsId(p.id);
                              }}
                            >
                              <Icon name="edit" className="sm" />
                            </button>
                          )}
                        </span>
                      )}
                    </td>
                  )}
                  {columnVisible("proxy") && (
                    <td className="col-proxy">
                      <span className="roster-edit-cell proxy-edit-cell">
                        {p.proxyError
                          ? <span className="proxy-cell bad"><Icon name="warning" className="sm" />{t("Invalid — edit")}</span>
                          : p.proxy
                            ? (() => {
                                const liveCheck = rowProxyChecks[p.id];
                                const savedCheck = p.proxyCheck;
                                const effStatus = liveCheck?.status ?? savedCheck?.status;
                                const effIp = liveCheck?.ip ?? savedCheck?.ip;
                                const effCountry = liveCheck?.country ?? savedCheck?.country;
                                const effCity = liveCheck?.city ?? savedCheck?.city ?? liveCheck?.region ?? savedCheck?.region;
                                const geoLine = [effCountry, effCity, effIp].filter(Boolean).join(",");
                                const iconState = effStatus ?? "idle";
                                return (
                                  <span className="proxy-cell-wrap">
                                    <button
                                      type="button"
                                      className={`morelogin-proxy-status-icon ${iconState}`}
                                      aria-label={t("Click to check proxy")}
                                      disabled={effStatus === "checking"}
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        void checkSingleRowProxy(p);
                                      }}
                                      onMouseEnter={(ev) => {
                                        const r = ev.currentTarget.getBoundingClientRect();
                                        setProxyHoverTip({ id: p.id, x: r.left + r.width / 2, y: r.top - 8 });
                                      }}
                                      onMouseLeave={() => setProxyHoverTip((cur) => (cur?.id === p.id ? null : cur))}
                                    >
                                      {iconState !== "checking" && <MoreLoginProxyStatusSvg status={iconState} />}
                                    </button>
                                    <span className="morelogin-proxy-lines">
                                      <span className="morelogin-proxy-host proxy-cell">{p.proxy}</span>
                                      {effStatus === "checking" ? (
                                        <span className="morelogin-proxy-geo checking">{t("Checking…")}</span>
                                      ) : (effStatus === "working" || effStatus === "unstable") && geoLine ? (
                                        <span className="morelogin-proxy-geo">
                                          <CountryFlagBadge country={effCountry} />
                                          <span>{geoLine}</span>
                                        </span>
                                      ) : effStatus === "failed" || effStatus === "unavailable" ? (
                                        <span className="morelogin-proxy-geo failed">{t("Connection failed")}</span>
                                      ) : null}
                                    </span>
                                  </span>
                                );
                              })()
                            : <span className="muted">—</span>}
                        {canEditRow && (
                          <button
                            type="button"
                            className="cell-edit-pencil"
                            aria-label={t("Edit proxy")}
                            onClick={(e) => {
                              e.stopPropagation();
                              void openQuickProxyEdit(p);
                            }}
                          >
                            <Icon name="edit" className="sm" />
                          </button>
                        )}
                      </span>
                    </td>
                  )}
                  {/* F3: Notes column — click text or hover pencil to edit inline */}
                  {columnVisible("notes") && (
                    <td className="col-notes">
                      {editingNoteId === p.id ? (
                        <input
                          className="notes-inline-input"
                          autoFocus
                          value={editingNoteVal}
                          placeholder={t("Add note…")}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setEditingNoteVal(e.target.value)}
                          onBlur={() => void saveInlineNote(p, editingNoteVal)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") { e.preventDefault(); void saveInlineNote(p, editingNoteVal); }
                            else if (e.key === "Escape") { e.preventDefault(); setEditingNoteId(null); }
                          }}
                        />
                      ) : (
                        <span className="roster-edit-cell">
                          {p.notes ? (
                            <span
                              className="notes-cell"
                              onClick={() => {
                                if (canEditRow) {
                                  closeInlineCellEditors();
                                  setEditingNoteId(p.id);
                                  setEditingNoteVal(p.notes ?? "");
                                }
                              }}
                            >
                              {p.notes}
                            </span>
                          ) : (
                            <span
                              className="notes-empty"
                              onClick={() => {
                                if (canEditRow) {
                                  closeInlineCellEditors();
                                  setEditingNoteId(p.id);
                                  setEditingNoteVal("");
                                }
                              }}
                            >
                              —
                            </span>
                          )}
                          {canEditRow && (
                            <button
                              type="button"
                              className="cell-edit-pencil"
                              aria-label={t("Edit notes")}
                              onClick={(e) => {
                                e.stopPropagation();
                                closeInlineCellEditors();
                                setEditingNoteId(p.id);
                                setEditingNoteVal(p.notes ?? "");
                              }}
                            >
                              <Icon name="edit" className="sm" />
                            </button>
                          )}
                        </span>
                      )}
                    </td>
                  )}
                  {columnVisible("group") && (
                    <td className="col-group">
                      {editingGroupId === p.id ? (
                        <RosterComboEditor
                          placeholder={t("Enter or select group")}
                          options={editableGroups}
                          selectedValues={p.group ? [p.group] : []}
                          multi={false}
                          allowCreate={!isCloudMode}
                          allowClear={!isCloudMode}
                          clearLabel={t("(ungrouped)")}
                          onSelectExisting={async (chosen) => {
                            await saveInlineGroup(p, chosen);
                          }}
                          onCreateNew={async (newName) => {
                            await saveInlineGroup(p, newName);
                          }}
                          onClear={async () => {
                            await saveInlineGroup(p, "");
                          }}
                          onClose={() => setEditingGroupId(null)}
                        />
                      ) : (
                        <span className="roster-edit-cell">
                          <span className="roster-cell-content">
                            {p.group ? <span className="chip">{p.group}</span> : <span className="muted">—</span>}
                          </span>
                          {canEditRow && (
                            <button
                              type="button"
                              className="cell-edit-pencil"
                              aria-label={t("Edit group")}
                              onClick={(e) => {
                                e.stopPropagation();
                                closeInlineCellEditors();
                                setEditingGroupId(p.id);
                              }}
                            >
                              <Icon name="edit" className="sm" />
                            </button>
                          )}
                        </span>
                      )}
                    </td>
                  )}
                </tr>
                );
              })}
              {loaded && filtered.length === 0 && (
                <tr>
                  <td colSpan={visibleColumnCount} className="empty">
                    <div className="emptystate">
                      <span className="glyph"><Icon name="profiles" /></span>
                      {profiles.length === 0 ? (
                        <>
                          <b>{t("No profiles yet")}</b>
                          <p>{t("Create a profile or import a readable export from another browser.")}</p>
                          <div className="empty-actions">
                            <button className="btn primary" disabled={!canEditCloud} onClick={openCreate}><Icon name="plus" className="sm" />{t("New Profile")}</button>
                            <button className="btn" disabled={!canEditCloud} onClick={openBulk}><Icon name="fileImport" className="sm" />{t("Import profiles")}</button>
                          </div>
                        </>
                      ) : (
                        <>
                          <b>{t("No matches")}</b>
                          <p>{t("No profiles match the current filters.")}</p>
                          <button className="btn" onClick={() => { setSearchInput(""); setQ(""); setGroup("all"); }}>{t("Clear filters")}</button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {showDiag && diag && (
          <div className="diagpanel">
            <div className="when">{t("Last diagnose: {time}", { time: diagWhen ?? "" })}</div>
            {diag.analysis.verdicts.map((v, i) => (
              <div className="v" key={i}>{v}</div>
            ))}
          </div>
        )}

        <footer className="statusbar">
          <span className="stat"><b key={`total-${profiles.length}`} className="stat-num">{profiles.length}</b> {t("profiles")}</span>
          <span className="stat"><StatusDot running={runningCount > 0} /><b key={`run-${runningCount}`} className="stat-num">{runningCount}</b> {t("running")}</span>
          {diag && (
            <span className="diag" onClick={() => setShowDiag((s) => !s)}>
              {t("Diagnose · last {time}", { time: diagWhen ?? "" })}
              <Icon name={showDiag ? "chevronDown" : "chevronRight"} className="sm" />
            </span>
          )}
          <span className="pager">
            <button
              type="button"
              className="iconbtn"
              aria-label={t("Previous page")}
              disabled={visibleProfilePage === 0}
              onClick={() => setProfilePage(visibleProfilePage - 1)}
            ><Icon name="chevronLeft" className="sm" /></button>
            <span className="page-of">{t("Page")} <b>{visibleProfilePage + 1}</b> / {profilePageCount}</span>
            <button
              type="button"
              className="iconbtn"
              aria-label={t("Next page")}
              disabled={visibleProfilePage + 1 >= profilePageCount}
              onClick={() => setProfilePage(visibleProfilePage + 1)}
            ><Icon name="chevronRight" className="sm" /></button>
            <PageSizePicker value={pageSize} onChange={applyPageSize} />
          </span>
        </footer>
        </>
        )}
      </div>
      ) : view === "rpa" ? (
      <RpaPage profiles={profiles} onProfilesChanged={() => void load()} />
      ) : view === "scripts" ? (
      <ScriptsPage onViewRun={() => setScriptRunOpen(true)} />
      ) : view === "extensions" ? (
      <ExtensionsPage
        extensions={extensions}
        profiles={profiles}
        groups={existingGroups}
        platforms={KNOWN_PLATFORMS}
        isCloudMode={isCloudMode}
        onRefresh={async () => { await Promise.all([reloadExtensions(), load()]); }}
        onNotify={flash}
      />
      ) : view === "settings" ? (
      <div className="workspace settings-workspace view-in">
        <aside className="settings-anchor-rail" aria-label={t("Settings sections")}>
          <nav className="settings-anchor-nav">
            <div className="settings-anchor-title">{t("Settings")}</div>
            <div className="settings-anchor-list" ref={settingsAnchorListRef}>
              <span
                className="settings-anchor-indicator"
                aria-hidden="true"
                style={{
                  transform: `translateY(${settingsIndicator.top}px)`,
                  height: `${settingsIndicator.height}px`,
                  opacity: settingsIndicator.visible ? 1 : 0,
                }}
              />
              {SETTINGS_SECTIONS.map((sec) => {
                const isActive = activeSettingsSection === sec.id;
                const sectionDirty =
                  (sec.id === "settings-appearance" && settingsDirtyBySection.appearance) ||
                  (sec.id === "settings-profile-label" && settingsDirtyBySection.profileLabel) ||
                  (sec.id === "settings-startup" && settingsDirtyBySection.startup) ||
                  (sec.id === "settings-browser-ui-locale" && settingsDirtyBySection.browserUiLocale) ||
                  (sec.id === "settings-translate" && settingsDirtyBySection.translate) ||
                  (sec.id === "settings-access-control" && settingsDirtyBySection.accessControl) ||
                  (sec.id === "settings-simulated-paste" && settingsDirtyBySection.simulatedPaste) ||
                  (sec.id === "settings-ip-channel" && settingsDirtyBySection.ipChannel) ||
                  (sec.id === "settings-download-behavior" && settingsDirtyBySection.downloadBehavior) ||
                  (sec.id === "settings-cache-management" && settingsDirtyBySection.cacheManagement) ||
                  (sec.id === "settings-direct-bypass" && settingsDirtyBySection.directBypass);
                const navLabel = sec.id === "settings-workspace" && isCloudMode
                  ? t("Team")
                  : t(sec.label);
                return (
                  <button
                    key={sec.id}
                    ref={(el) => { settingsAnchorItemRefs.current[sec.id] = el; }}
                    type="button"
                    className={`settings-anchor-item${isActive ? " active" : ""}`}
                    aria-current={isActive ? "location" : undefined}
                    onClick={() => scrollToSettingsSection(sec.id)}
                  >
                    <span>{navLabel}</span>
                    {sectionDirty && <span className="settings-anchor-dot" title={t("Unsaved changes")} />}
                  </button>
                );
              })}
            </div>
          </nav>
          <div className="settings-rail-save">
            {isSettingsDirty && (
              <span className="settings-dirty-pill">
                <Icon name="alert" className="sm" />
                {t("Unsaved changes")}
              </span>
            )}
            <button
              className="btn primary save-settings-btn"
              type="button"
              disabled={savingSettings}
              onClick={() => void commitAllSettings()}
            >
              <Icon name="check" className="sm" />
              <span>{savingSettings ? t("Saving…") : t("Save settings")}</span>
            </button>
          </div>
        </aside>

        <div
          className="settings-scroll"
          ref={settingsScrollRef}
          onScroll={handleSettingsScroll}
        >
          <div className="settings-anchor-content">
              <section
                id="settings-account"
                data-settings-section="settings-account"
                ref={(el) => { settingsSectionRefs.current["settings-account"] = el; }}
                className="settings-section"
              >
                <h2 className="sect-title">{t("Account information")}</h2>
                <div className="identity-card">
                  <span className="identity-avatar"><Icon name="user" className="lg" /></span>
                  <span className="identity-lines">
                    <b>{isCloudMode ? cloudAuth?.user?.email ?? t("Cloud account") : t("Local workspace")}</b>
                    <span>
                      {isCloudMode
                        ? `${t(cloudAuth?.workspace?.role ?? "member")} · ${cloudAuth?.workspace?.name ?? t("Cloud workspace")}`
                        : t("No account · profile data stays on this computer")}
                    </span>
                  </span>
                  <span className="chip">{isCloudMode ? t("Cloud") : t("Local")}</span>
                </div>
                <section className="settings-card">
                  <header><Icon name="user" className="sm" /><h2>{t("Account")}</h2></header>
                  <div className="card-body">
                    <div className="settings-row"><span>{t("Signed in as")}</span><strong>{isCloudMode ? cloudAuth?.user?.email ?? t("Cloud account") : t("Local · no account")}</strong></div>
                    <div className="settings-row"><span>{t("Profiles stored")}</span><strong>{profiles.length}</strong></div>
                    {isCloudMode && cloudAuth?.authenticated && (
                      <button className="btn danger" type="button" disabled={authBusy} onClick={() => void signOut()}>
                        <Icon name="power" className="sm" />{authBusy ? t("Signing out…") : t("Sign out / Switch account")}
                      </button>
                    )}
                    {authErr && <p className="modal-err" role="alert">{authErr}</p>}
                  </div>
                </section>

                {isCloudMode && cloudAuth?.authenticated && (
                  <section className="settings-card remote-mcp-settings">
                    <header>
                      <Icon name="cloud" className="sm" /><h2>{t("Remote MCP")}</h2>
                      <span className={`remote-mcp-status ${remoteMcp.state}`}>
                        {remoteMcp.state === "active" ? t("Ready") : remoteMcp.state === "disabled" ? t("Disabled") : remoteMcp.state === "loading" ? t("Preparing") : remoteMcp.state === "error" ? t("Unavailable") : t("Not ready")}
                      </span>
                    </header>
                    <div className="card-body">
                      <p>{t("Connect an AI client on another computer. Browser windows open on this Windows PC, so keep MlioNix running.")}</p>
                      {remoteMcp.state === "loading" && <p className="hint" role="status">{t("Preparing your secure connection…")}</p>}
                      {remoteMcp.state === "active" && remoteMcp.url && remoteMcp.token && (
                        <div className="fade-col">
                          <label className="fld remote-mcp-field">
                            <span>{t("MCP server URL")}</span>
                            <span className="remote-mcp-value">
                              <input className="mono" value={remoteMcp.url} readOnly />
                              <button className="btn" type="button" disabled={authBusy} onClick={() => void copyRemoteMcp("url", remoteMcp.url!)}>{remoteMcpCopied === "url" ? t("Copied") : t("Copy")}</button>
                            </span>
                          </label>
                          <label className="fld remote-mcp-field">
                            <span>{t("Access key")}</span>
                            <span className="remote-mcp-value">
                              <input className="mono" value={remoteMcpTokenVisible ? remoteMcp.token : "••••••••••••••••••••••••"} readOnly aria-label={t("Remote MCP access key")} />
                              <button className="btn" type="button" disabled={authBusy} onClick={() => setRemoteMcpTokenVisible((visible) => !visible)}>{remoteMcpTokenVisible ? t("Hide") : t("Reveal")}</button>
                              <button className="btn" type="button" disabled={authBusy} onClick={() => void copyRemoteMcp("token", remoteMcp.token!)}>{remoteMcpCopied === "token" ? t("Copied") : t("Copy")}</button>
                            </span>
                          </label>
                          <div className="hint remote-mcp-guide">
                            <strong>{t("Connect Claude.ai or ChatGPT")}</strong>
                            <ol>
                              <li>{t("Add a custom MCP connector or app.")}</li>
                              <li>{t("Paste the MCP server URL and select Connect.")}</li>
                              <li>{t("Sign into MlioNix and select Allow.")}</li>
                            </ol>
                            <details>
                              <summary>{t("Claude Code and other clients")}</summary>
                              <p>{t("Claude Code uses an HTTP entry in {file}. Keep the access key in an environment variable. Other bearer-capable MCP clients can use the same URL and secret header.", { file: ".mcp.json" })}</p>
                              <p>{t("Claude.ai and ChatGPT use OAuth and do not need the access key.")}</p>
                            </details>
                          </div>
                          <div className="update-actions">
                            <button className="btn" type="button" disabled={authBusy} onClick={() => void regenerateRemoteMcp()}>{t("Regenerate key")}</button>
                            <button className="btn danger" type="button" disabled={authBusy} onClick={() => void disableRemoteMcp()}>{t("Disable")}</button>
                          </div>
                        </div>
                      )}
                      {remoteMcp.state === "disabled" && (
                        <>
                          <p>{t("Remote connections are disabled for this Windows device.")}</p>
                          <button className="btn" type="button" disabled={authBusy} onClick={() => void enableRemoteMcp()}>{t("Enable Remote MCP")}</button>
                        </>
                      )}
                      {remoteMcp.error && <div className="modal-err" role="alert">{t(remoteMcp.error)}</div>}
                      {remoteMcp.state === "error" && <button className="btn" type="button" disabled={authBusy} onClick={() => void loadRemoteMcp()}>{t("Try again")}</button>}
                    </div>
                  </section>
                )}
              </section>

              <section
                id="settings-appearance"
                data-settings-section="settings-appearance"
                ref={(el) => { settingsSectionRefs.current["settings-appearance"] = el; }}
                className="settings-section"
              >
                <section className="settings-card">
                  <header><Icon name="sun" className="sm" /><h2>{t("Appearance")}</h2></header>
                  <div className="card-body">
                    <p>{t("Choose how MlioNix looks. System follows your operating system setting.")}</p>
                    <label className="fld"><span>{t("language.label")}</span>
                      <select
                        className="select"
                        value={settingsDraft.language}
                        onChange={(event) => updateSettingsDraft({ language: event.target.value })}
                      >
                        {availableLanguages().map((lang) => (
                          <option key={lang} value={lang}>{languageNativeName(lang)}</option>
                        ))}
                      </select>
                    </label>
                    <div className="theme-card-grid" role="radiogroup" aria-label={t("Theme")}>
                      {THEMES.map((option) => (
                        <button
                          key={option.key}
                          type="button"
                          role="radio"
                          aria-checked={settingsDraft.theme === option.key}
                          className={`theme-card${settingsDraft.theme === option.key ? " active" : ""}`}
                          onClick={() => updateSettingsDraft({ theme: option.key })}
                        >
                          <span className="theme-card-preview" style={{ background: option.bg }}>
                            <span className="theme-card-preview-side" style={{ background: option.surface }} />
                            <span className="theme-card-preview-card" style={{ background: option.key === "system" ? "#ffffff" : option.surface }}>
                              <span className="theme-card-preview-pill" style={{ background: option.accent }} />
                              <span className="theme-card-preview-line" style={{ background: option.ink }} />
                            </span>
                          </span>
                          <span className="theme-card-meta">
                            <span>{t(option.label)}</span>
                            {settingsDraft.theme === option.key ? <Icon name="check" className="sm" /> : <Icon name={option.icon} className="sm" />}
                          </span>
                        </button>
                      ))}
                    </div>
                    {appMode && <label className="extchk">
                      <input
                        type="checkbox"
                        checked={!settingsDraft.servicesHidden}
                        onChange={(event) => updateSettingsDraft({ servicesHidden: !event.target.checked })}
                      />
                      <span>{t("Show Services in the sidebar")}</span>
                    </label>}
                    {servicesSettingErr && <p className="modal-err" role="alert">{t(servicesSettingErr)}</p>}
                  </div>
                </section>
              </section>

              <section
                id="settings-profile-label"
                data-settings-section="settings-profile-label"
                ref={(el) => { settingsSectionRefs.current["settings-profile-label"] = el; }}
                className="settings-section"
              >
                <section className="settings-card">
                  <header><Icon name="window" className="sm" /><h2>{t("Profile window label")}</h2></header>
                  <div className="card-body">
                    <p>{t("Choose whether a launched browser window's first identity tab and address bar badge display the profile name or number. Takes effect the next time a profile starts.")}</p>
                    <div className="label-mode-grid" role="radiogroup" aria-label={t("Profile window label")}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={settingsDraft.profileLabelMode === "name"}
                        className={`label-mode-card${settingsDraft.profileLabelMode === "name" ? " active" : ""}`}
                        onClick={() => updateSettingsDraft({ profileLabelMode: "name" })}
                      >
                        <span className="label-mode-preview" aria-hidden="true">
                          <span className="lmp-tab"><span className="lmp-dot" /><span>{t("Sample profile name")}</span></span>
                          <span className="lmp-bar"><span className="lmp-pill">{t("Sample profile name")}</span><span className="lmp-url" /></span>
                        </span>
                        <span className="label-mode-meta">
                          <span>{t("Show profile name")}</span>
                          {settingsDraft.profileLabelMode === "name" && <Icon name="check" className="sm" />}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={settingsDraft.profileLabelMode === "number"}
                        className={`label-mode-card${settingsDraft.profileLabelMode === "number" ? " active" : ""}`}
                        onClick={() => updateSettingsDraft({ profileLabelMode: "number" })}
                      >
                        <span className="label-mode-preview" aria-hidden="true">
                          <span className="lmp-tab"><span className="lmp-dot" /><span>A147</span></span>
                          <span className="lmp-bar"><span className="lmp-pill">A147</span><span className="lmp-url" /></span>
                        </span>
                        <span className="label-mode-meta">
                          <span>{t("Show profile number")}</span>
                          {settingsDraft.profileLabelMode === "number" && <Icon name="check" className="sm" />}
                        </span>
                      </button>
                    </div>
                  </div>
                </section>
              </section>

              <section
                id="settings-startup"
                data-settings-section="settings-startup"
                ref={(el) => { settingsSectionRefs.current["settings-startup"] = el; }}
                className="settings-section"
              >
                <h2 className="sect-title">{t("Browser startup page")}</h2>
                <p className="settings-section-sub">{t("Set default startup page preferences for browser profiles (editable per profile)")}</p>
                <div className="settings-grouped-card">
                  <div className="settings-group-block">
                    <div className="settings-group-label">{t("On startup")}</div>
                    <div className="be-radio-stack" role="radiogroup" aria-label={t("On startup")}>
                      <label className="be-radio-row">
                        <input
                          type="radio"
                          name="settings-startup-mode"
                          checked={settingsDraft.startupPreset.startupMode === "last"}
                          onChange={() => updateSettingsDraft({
                            startupPreset: { ...settingsDraft.startupPreset, startupMode: "last" },
                          })}
                        />
                        <span>{t("Continue browsing pages opened last time")}</span>
                      </label>
                      <label className="be-radio-row">
                        <input
                          type="radio"
                          name="settings-startup-mode"
                          checked={settingsDraft.startupPreset.startupMode === "urls"}
                          onChange={() => updateSettingsDraft({
                            startupPreset: {
                              ...settingsDraft.startupPreset,
                              startupMode: "urls",
                              startupUrls: settingsDraft.startupPreset.startupUrls.length > 0
                                ? settingsDraft.startupPreset.startupUrls
                                : ["https://www.google.com"],
                            },
                          })}
                        />
                        <span>{t("Open specific pages")}</span>
                      </label>
                    </div>
                    {settingsDraft.startupPreset.startupMode === "urls" && (
                      <div className="be-url-list">
                        {(settingsDraft.startupPreset.startupUrls.length > 0
                          ? settingsDraft.startupPreset.startupUrls
                          : ["https://www.google.com"]).map((url, idx, list) => (
                          <div key={idx} className="be-url-row">
                            <input
                              className="be-input"
                              type="text"
                              value={url}
                              placeholder="https://www.google.com"
                              onChange={(e) => {
                                const next = [...list];
                                next[idx] = e.target.value;
                                updateSettingsDraft({
                                  startupPreset: { ...settingsDraft.startupPreset, startupUrls: next },
                                });
                              }}
                            />
                            {idx === list.length - 1 ? (
                              <button
                                type="button"
                                className="be-circle-btn"
                                title={t("Add")}
                                onClick={() => updateSettingsDraft({
                                  startupPreset: {
                                    ...settingsDraft.startupPreset,
                                    startupUrls: [...list, ""],
                                  },
                                })}
                              >+</button>
                            ) : (
                              <button
                                type="button"
                                className="be-circle-btn"
                                title={t("Remove")}
                                onClick={() => {
                                  const next = list.filter((_, i) => i !== idx);
                                  updateSettingsDraft({
                                    startupPreset: {
                                      ...settingsDraft.startupPreset,
                                      startupUrls: next.length ? next : ["https://www.google.com"],
                                    },
                                  });
                                }}
                              >−</button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="settings-group-block">
                    <div className="settings-toggle-row">
                      <div className="settings-toggle-copy">
                        <span className="settings-toggle-title">{t("Also open platform pages configured in Accounts")}</span>
                      </div>
                      <label className="settings-switch-control">
                        <input
                          type="checkbox"
                          className="be-switch-input"
                          checked={settingsDraft.startupPreset.openAccountPlatformPage}
                          onChange={(e) => updateSettingsDraft({
                            startupPreset: { ...settingsDraft.startupPreset, openAccountPlatformPage: e.target.checked },
                          })}
                        />
                        <span className="be-switch-track" aria-hidden="true" />
                      </label>
                    </div>
                  </div>

                  <div className="settings-group-block">
                    <div className={`settings-toggle-row${settingsDraft.startupPreset.skipDetectionPage ? " is-disabled" : ""}`}>
                      <div className="settings-toggle-copy">
                        <span className="settings-toggle-title">{t("Stay on the detection page by default after opening")}</span>
                        <span className="settings-toggle-desc">{t("If “Do not open detection page” is enabled, this setting will be disabled")}</span>
                      </div>
                      <label className={`settings-switch-control${settingsDraft.startupPreset.skipDetectionPage ? " is-disabled" : ""}`}>
                        <input
                          type="checkbox"
                          className="be-switch-input"
                          disabled={settingsDraft.startupPreset.skipDetectionPage}
                          checked={!settingsDraft.startupPreset.skipDetectionPage && settingsDraft.startupPreset.stayOnDetectionPage}
                          onChange={(e) => updateSettingsDraft({
                            startupPreset: { ...settingsDraft.startupPreset, stayOnDetectionPage: e.target.checked },
                          })}
                        />
                        <span className="be-switch-track" aria-hidden="true" />
                      </label>
                    </div>
                  </div>

                  <div className="settings-group-block">
                    <div className="settings-toggle-row">
                      <div className="settings-toggle-copy">
                        <span className="settings-toggle-title">{t("Do not open detection page")}</span>
                        <span className="settings-toggle-desc">{t("Chrome only. When enabled, proxy connectivity is checked before launching the profile, which may increase startup time.")}</span>
                      </div>
                      <label className="settings-switch-control">
                        <input
                          type="checkbox"
                          className="be-switch-input"
                          checked={settingsDraft.startupPreset.skipDetectionPage}
                          onChange={(e) => updateSettingsDraft({
                            startupPreset: { ...settingsDraft.startupPreset, skipDetectionPage: e.target.checked },
                          })}
                        />
                        <span className="be-switch-track" aria-hidden="true" />
                      </label>
                    </div>
                  </div>
                </div>
              </section>

              <section
                id="settings-browser-ui-locale"
                data-settings-section="settings-browser-ui-locale"
                ref={(el) => { settingsSectionRefs.current["settings-browser-ui-locale"] = el; }}
                className="settings-section"
              >
                <h2 className="sect-title">{t("Browser UI language")}</h2>
                <div className="settings-grouped-card">
                  <div className="settings-group-block">
                    <div className="settings-toggle-row">
                      <div className="settings-toggle-copy">
                        <span className="settings-toggle-title">{t("Browser menu & settings display language")}</span>
                        <span className="settings-toggle-desc">{t("Only changes Chrome's own UI menus, tabs, and settings pages. Webpage fingerprint languages (navigator.language, Intl, Accept-Language, WebWorker) continue matching each profile's IP/locale. Takes effect after restarting the profile (requires MlioNix Chromium 155 kernel with UI locale patch).")}</span>
                      </div>
                      <select
                        className="select"
                        style={{ width: 220, flex: "none" }}
                        aria-label={t("Browser UI language")}
                        value={
                          settingsDraft.browserUiLocaleSettings.mode === "follow_fingerprint"
                            ? "follow_fingerprint"
                            : `fixed:${settingsDraft.browserUiLocaleSettings.locale}`
                        }
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === "follow_fingerprint") {
                            updateSettingsDraft({
                              browserUiLocaleSettings: {
                                mode: "follow_fingerprint",
                                locale: settingsDraft.browserUiLocaleSettings.locale || "zh-CN",
                              },
                            });
                            return;
                          }
                          const locale = raw.startsWith("fixed:") ? raw.slice("fixed:".length) : "zh-CN";
                          updateSettingsDraft({
                            browserUiLocaleSettings: { mode: "fixed", locale },
                          });
                        }}
                      >
                        <option value="fixed:zh-CN">简体中文 (zh-CN)</option>
                        <option value="fixed:zh-TW">繁體中文 (zh-TW)</option>
                        <option value="follow_fingerprint">{t("Follow profile fingerprint language")}</option>
                        <option value="fixed:en-US">English (en-US)</option>
                        <option value="fixed:en-GB">English (en-GB)</option>
                        <option value="fixed:ja">日本語 (ja)</option>
                        <option value="fixed:ko">한국어 (ko)</option>
                        <option value="fixed:de">Deutsch (de)</option>
                        <option value="fixed:fr">Français (fr)</option>
                        <option value="fixed:es">Español (es)</option>
                        <option value="fixed:ru">Русский (ru)</option>
                        <option value="fixed:pt-BR">Português (pt-BR)</option>
                      </select>
                    </div>
                  </div>
                </div>
              </section>

              <section
                id="settings-translate"
                data-settings-section="settings-translate"
                ref={(el) => { settingsSectionRefs.current["settings-translate"] = el; }}
                className="settings-section"
              >
                <h2 className="sect-title">{t("Webpage translation")}</h2>
                <div className="settings-grouped-card">
                  <div className="settings-group-block">
                    <div className="settings-toggle-row">
                      <div className="settings-toggle-copy">
                        <span className="settings-toggle-title">{t("Google webpage translation prompt")}</span>
                        <span className="settings-toggle-desc">{t("When enabled, Chrome asks whether to translate pages written in languages other than the profile language.")}</span>
                      </div>
                      <label className="settings-switch-control">
                        <input
                          type="checkbox"
                          className="be-switch-input"
                          checked={settingsDraft.translateSettings.googleTranslatePrompt}
                          onChange={(e) => updateSettingsDraft({
                            translateSettings: { googleTranslatePrompt: e.target.checked },
                          })}
                        />
                        <span className="be-switch-track" aria-hidden="true" />
                      </label>
                    </div>
                  </div>
                </div>
              </section>

              <section
                id="settings-access-control"
                data-settings-section="settings-access-control"
                ref={(el) => { settingsSectionRefs.current["settings-access-control"] = el; }}
                className="settings-section"
              >
                <h2 className="sect-title">{t("Media resource control")}</h2>
                <div className="settings-grouped-card">
                  <div className="settings-group-block">
                    <div className="settings-toggle-row">
                      <div className="settings-toggle-copy">
                        <span className="settings-toggle-title">{t("Mute audio playback")}</span>
                        <span className="settings-toggle-desc">{t("Audio and video playback will be muted by default")}</span>
                      </div>
                      <label className="settings-switch-control">
                        <input
                          type="checkbox"
                          className="be-switch-input"
                          checked={settingsDraft.accessControlPreset.muteAudio}
                          onChange={(e) => updateSettingsDraft({
                            accessControlPreset: { ...settingsDraft.accessControlPreset, muteAudio: e.target.checked },
                          })}
                        />
                        <span className="be-switch-track" aria-hidden="true" />
                      </label>
                    </div>
                  </div>

                  <div className="settings-group-block">
                    <div className="settings-toggle-row">
                      <div className="settings-toggle-copy">
                        <span className="settings-toggle-title">{t("Disable video loading")}</span>
                        <span className="settings-toggle-desc">{t("Browser profiles will stop loading videos to improve speed and save traffic")}</span>
                      </div>
                      <label className="settings-switch-control">
                        <input
                          type="checkbox"
                          className="be-switch-input"
                          checked={settingsDraft.accessControlPreset.blockVideo}
                          onChange={(e) => updateSettingsDraft({
                            accessControlPreset: { ...settingsDraft.accessControlPreset, blockVideo: e.target.checked },
                          })}
                        />
                        <span className="be-switch-track" aria-hidden="true" />
                      </label>
                    </div>
                  </div>

                  <div className="settings-group-block">
                    <div className="settings-toggle-row">
                      <div className="settings-toggle-copy">
                        <span className="settings-toggle-title">
                          <span>{t("Block images larger than")}</span>
                          <input
                            type="number"
                            min={1}
                            max={102400}
                            className="be-input settings-kb-input"
                            value={settingsDraft.accessControlPreset.blockImagesOverKb}
                            onChange={(e) => {
                              const parsed = Math.max(1, Math.min(102400, Math.round(Number(e.target.value) || 10)));
                              updateSettingsDraft({
                                accessControlPreset: { ...settingsDraft.accessControlPreset, blockImagesOverKb: parsed },
                              });
                            }}
                          />
                          <span>{t("KB")}</span>
                        </span>
                        <span className="settings-toggle-desc">{t("Browser profiles will stop loading images above this size to improve speed and save traffic. Recommended >= 10 KB so image CAPTCHAs still load")}</span>
                      </div>
                      <label className="settings-switch-control">
                        <input
                          type="checkbox"
                          className="be-switch-input"
                          checked={settingsDraft.accessControlPreset.blockImagesOverKbEnabled}
                          onChange={(e) => updateSettingsDraft({
                            accessControlPreset: { ...settingsDraft.accessControlPreset, blockImagesOverKbEnabled: e.target.checked },
                          })}
                        />
                        <span className="be-switch-track" aria-hidden="true" />
                      </label>
                    </div>
                  </div>
                </div>
              </section>

              <section
                id="settings-simulated-paste"
                data-settings-section="settings-simulated-paste"
                ref={(el) => { settingsSectionRefs.current["settings-simulated-paste"] = el; }}
                className="settings-section"
              >
                <div className="settings-title-with-tip">
                  <h2 className="sect-title">{t("Simulated paste settings (randomly operates within the configured delay range)")}</h2>
                  <span className="settings-help-tip-wrap">
                    <button
                      type="button"
                      className="settings-help-btn"
                      aria-label={t("Simulated paste settings")}
                    >?</button>
                    <div className="settings-help-bubble" role="tooltip">
                      <div className="settings-help-bubble-sec">
                        <div className="settings-help-bubble-title">{t("[Warm Tips]")}</div>
                        <div>{t("1. Turn on the \"Simulated paste\" switch first before using it inside browser profiles;")}</div>
                        <div>{t("2. Larger delay values mean slower typing; <= 500 ms is recommended (1000 ms = 1 second);")}</div>
                        <div>{t("3. Firefox browser is not supported yet.")}</div>
                      </div>
                      <div className="settings-help-bubble-sec">
                        <div className="settings-help-bubble-title">{t("[Usage]")}</div>
                        <div>{t("In any webpage input box, right-click \"Simulated paste\" or press Ctrl+Shift+Y to type clipboard text character by character with a random delay selected from your configured range.")}</div>
                      </div>
                    </div>
                  </span>
                </div>
                <div className="settings-grouped-card">
                  <div className="settings-group-block">
                    <div className="settings-toggle-row">
                      <div className="settings-toggle-copy">
                        <span className="settings-toggle-title">{t("Simulated paste")}</span>
                      </div>
                      <label className="settings-switch-control">
                        <input
                          type="checkbox"
                          className="be-switch-input"
                          checked={settingsDraft.simulatedPasteSettings.enabled}
                          onChange={(e) => updateSettingsDraft({
                            simulatedPasteSettings: {
                              ...settingsDraft.simulatedPasteSettings,
                              enabled: e.target.checked,
                            },
                          })}
                        />
                        <span className="be-switch-track" aria-hidden="true" />
                      </label>
                    </div>
                  </div>

                  <div className="settings-group-block">
                    <div className="settings-delay-row">
                      <span className="settings-delay-label">{t("Simulated paste delay")}</span>
                      <div className="settings-delay-range">
                        <input
                          type="number"
                          min={0}
                          max={10000}
                          className="be-input settings-delay-input"
                          value={settingsDraft.simulatedPasteSettings.minDelayMs}
                          onChange={(e) => {
                            const val = Math.max(0, Math.min(10000, Math.round(Number(e.target.value) || 0)));
                            updateSettingsDraft({
                              simulatedPasteSettings: {
                                ...settingsDraft.simulatedPasteSettings,
                                minDelayMs: val,
                                maxDelayMs: Math.max(val, settingsDraft.simulatedPasteSettings.maxDelayMs),
                              },
                            });
                          }}
                        />
                        <span className="settings-delay-dash">—</span>
                        <input
                          type="number"
                          min={0}
                          max={10000}
                          className="be-input settings-delay-input"
                          value={settingsDraft.simulatedPasteSettings.maxDelayMs}
                          onChange={(e) => {
                            const val = Math.max(0, Math.min(10000, Math.round(Number(e.target.value) || 0)));
                            updateSettingsDraft({
                              simulatedPasteSettings: {
                                ...settingsDraft.simulatedPasteSettings,
                                maxDelayMs: val,
                              },
                            });
                          }}
                        />
                        <span className="settings-delay-unit">{t("ms")}</span>
                      </div>
                    </div>
                  </div>

                  <div className="settings-paste-guide">
                    <div>
                      <div className="settings-paste-guide-title">{t("[Warm Tips]")}</div>
                      <ul className="settings-paste-guide-list">
                        <li>{t("1. Turn on the \"Simulated paste\" switch first before using it inside browser profiles;")}</li>
                        <li>{t("2. Larger delay values mean slower typing; <= 500 ms is recommended (1000 ms = 1 second);")}</li>
                        <li>{t("3. Firefox browser is not supported yet.")}</li>
                      </ul>
                    </div>
                    <div>
                      <div className="settings-paste-guide-title">{t("[Usage]")}</div>
                      <div>{t("In any webpage input box, right-click \"Simulated paste\" or press Ctrl+Shift+Y to type clipboard text character by character with a random delay selected from your configured range.")}</div>
                    </div>
                  </div>
                </div>
              </section>

              <section
                id="settings-ip-channel"
                data-settings-section="settings-ip-channel"
                ref={(el) => { settingsSectionRefs.current["settings-ip-channel"] = el; }}
                className="settings-section"
              >
                <h2 className="sect-title">{t("IP lookup channel")}</h2>
                <div className="settings-two-line-sub">
                  <div>{t("1. Set the default IP lookup channel. You can still override it per profile in proxy settings.")}</div>
                  <div>{t("2. Different IP lookup channels may return slightly different results. If the proxy check result does not match actual info, switch channels for better accuracy.")}</div>
                </div>
                <div className="settings-grouped-card">
                  <div className="settings-group-block">
                    <div className="be-radio-stack settings-ip-radio-stack" role="radiogroup" aria-label={t("IP lookup channel")}>
                      {IP_CHANNEL_OPTIONS.map((opt) => (
                        <label className="be-radio-row" key={opt.value}>
                          <input
                            type="radio"
                            name="settings-ip-lookup-channel"
                            checked={settingsDraft.ipChannelSettings.channel === opt.value}
                            onChange={() => updateSettingsDraft({
                              ipChannelSettings: { channel: opt.value },
                            })}
                          />
                          <span>{opt.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <div className="settings-group-block">
                    <div className="settings-group-title">{t("Default WebRTC policy (Proxied profiles)")}</div>
                    <div className="settings-hint">
                      {t("Applies when a profile uses a proxy and does not override WebRTC individually. QUIC/UDP bypass is disabled for proxied profiles.")}
                    </div>
                    <div className="be-radio-stack settings-ip-radio-stack" role="radiogroup" aria-label={t("Default WebRTC policy (Proxied profiles)")}>
                      {WEBRTC_MODE_OPTIONS.map((opt) => (
                        <label className="be-radio-row" key={opt.value}>
                          <input
                            type="radio"
                            name="settings-webrtc-mode"
                            checked={settingsDraft.webRtcSettings.mode === opt.value}
                            onChange={() => updateSettingsDraft({
                              webRtcSettings: { mode: opt.value },
                            })}
                          />
                          <span>{t(opt.label)}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              </section>

              <section
                id="settings-download-behavior"
                data-settings-section="settings-download-behavior"
                ref={(el) => { settingsSectionRefs.current["settings-download-behavior"] = el; }}
                className="settings-section"
              >
                <h2 className="sect-title">{t("Profile file save location")}</h2>
                <div className="settings-grouped-card">
                  <div className="settings-group-block">
                    <div className="settings-toggle-row">
                      <div className="settings-toggle-copy">
                        <span className="settings-toggle-title">{t("Ask where to save each file before downloading")}</span>
                      </div>
                      <label className="settings-switch-control">
                        <input
                          type="checkbox"
                          className="be-switch-input"
                          checked={settingsDraft.downloadSettings.askBeforeDownload}
                          onChange={(e) => updateSettingsDraft({
                            downloadSettings: { askBeforeDownload: e.target.checked },
                          })}
                        />
                        <span className="be-switch-track" aria-hidden="true" />
                      </label>
                    </div>
                  </div>
                </div>
              </section>

              <section
                id="settings-cache-management"
                data-settings-section="settings-cache-management"
                ref={(el) => { settingsSectionRefs.current["settings-cache-management"] = el; }}
                className="settings-section"
              >
                <h2 className="sect-title">{t("Cache management")}</h2>
                <div className="settings-grouped-card">
                  <div className="settings-group-block">
                    <div className="settings-cache-action-row">
                      <div className="settings-cache-action-copy">
                        {t("Regularly performing")}
                        <span className="settings-inline-highlight">{t("file cleanup")}</span>
                        {t("can effectively save hard disk space")}
                      </div>
                      <button
                        type="button"
                        className="settings-secondary-action-btn"
                        disabled={cacheActionBusy !== null}
                        aria-busy={cacheActionBusy === "clean"}
                        onClick={() => void handleCleanCacheNow()}
                      >
                        {cacheActionBusy === "clean" ? t("Cleaning…") : t("Clean now")}
                      </button>
                    </div>
                  </div>

                  <div className="settings-group-block">
                    <div className="settings-cache-block">
                      <div className="settings-cache-label">{t("Default temporary cache files are saved in this folder:")}</div>
                      <div className="settings-cache-path-row">
                        <div className="settings-cache-input-wrap">
                          <input
                            type="text"
                            readOnly
                            className="be-input settings-cache-path-input"
                            value={settingsDraft.cacheSettings.cacheDir}
                            title={settingsDraft.cacheSettings.cacheDir}
                            aria-label={t("Default temporary cache files are saved in this folder:")}
                          />
                          <button
                            type="button"
                            className="settings-cache-change-btn"
                            disabled={cacheActionBusy !== null}
                            onClick={() => void handlePickCacheDir()}
                          >
                            {cacheActionBusy === "pick" ? t("Selecting…") : t("Change")}
                          </button>
                        </div>
                        <button
                          type="button"
                          className="settings-folder-icon-btn"
                          disabled={cacheActionBusy !== null}
                          aria-label={t("Open cache folder")}
                          title={t("Open cache folder")}
                          onClick={() => void handleOpenCacheFolder()}
                        >
                          <Icon name="folder" className="sm" />
                        </button>
                      </div>
                      <div className="settings-cache-auto-row">
                        <label className="settings-cache-auto-check">
                          <input
                            type="checkbox"
                            checked={settingsDraft.cacheSettings.autoCleanEnabled}
                            onChange={(e) => updateSettingsDraft({
                              cacheSettings: {
                                ...settingsDraft.cacheSettings,
                                autoCleanEnabled: e.target.checked,
                              },
                            })}
                          />
                          <span>{t("Auto-clean cache data older than")}</span>
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={3650}
                          disabled={!settingsDraft.cacheSettings.autoCleanEnabled}
                          className="be-input settings-cache-days-input"
                          value={settingsDraft.cacheSettings.autoCleanDays}
                          onChange={(e) => {
                            const val = Math.max(1, Math.min(3650, Math.round(Number(e.target.value) || 30)));
                            updateSettingsDraft({
                              cacheSettings: {
                                ...settingsDraft.cacheSettings,
                                autoCleanDays: val,
                              },
                            });
                          }}
                        />
                        <span className="settings-cache-auto-unit">{t("days")}</span>
                      </div>
                    </div>
                  </div>

                  <div className="settings-group-block">
                    <div className="settings-cache-action-row">
                      <div className="settings-cache-action-copy">
                        {t("If you manually migrated old data into the current client cache directory, run [Data repair] first to ensure new environments work properly.")}
                      </div>
                      <button
                        type="button"
                        className="settings-secondary-action-btn"
                        disabled={cacheActionBusy !== null}
                        aria-busy={cacheActionBusy === "repair"}
                        onClick={() => void handleRepairCacheData()}
                      >
                        {cacheActionBusy === "repair" ? t("Repairing…") : t("Data repair")}
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              <section
                id="settings-direct-bypass"
                data-settings-section="settings-direct-bypass"
                ref={(el) => { settingsSectionRefs.current["settings-direct-bypass"] = el; }}
                className="settings-section"
              >
                <DirectBypassCard ref={directBypassDraftRef} onDirtyChange={setDirectBypassDirty} />
              </section>

              <section
                id="settings-workspace"
                data-settings-section="settings-workspace"
                ref={(el) => { settingsSectionRefs.current["settings-workspace"] = el; }}
                className="settings-section"
              >
                <h2 className="sect-title">{isCloudMode ? t("Team and folder access") : t("Workspace & Mode")}</h2>
                <section className="settings-card">
                  <header><Icon name="folders" className="sm" /><h2>{isCloudMode ? t("Team") : t("Workspace")}</h2></header>
                  <div className="card-body">
                  {isCloudMode ? (
                    <>
                      <div className="settings-row"><span>{t("Workspace")}</span><strong>{cloudAuth?.workspace?.name ?? t("Cloud workspace")}</strong></div>
                      <div className="settings-row"><span>{t("Role")}</span><strong>{t(cloudAuth?.workspace?.role ?? "member")}</strong></div>
                      {teamBusy && !team && <p className="hint" role="status">{t("Loading team…")}</p>}
                      <h3 className="settings-subhead">{t("Members")}</h3>
                      {team?.members.map((member) => (
                        <div className="team-member" key={member.accountId}>
                          <div className="settings-row">
                            <span>{member.email}<small> · {member.grants.map((grant) => `${grant.folderName}: ${grant.permission}`).join(", ") || t("No folder access")}</small></span>
                            {member.role === "owner" || cloudAuth?.workspace?.role !== "owner" ? <strong>{t(member.role)}</strong> : (
                              <select className="select" aria-label={t("Role for {email}", { email: member.email })} value={member.role} disabled={teamBusy} onChange={(event) => void runTeamAction("role", { accountId: member.accountId, role: event.target.value })}>
                                <option value="member">{t("member")}</option><option value="admin">{t("admin")}</option>
                              </select>
                            )}
                            {member.role !== "owner" && (cloudAuth?.workspace?.role === "owner" || (cloudAuth?.workspace?.role === "admin" && member.role === "member")) && (
                              <button className="btn xs" type="button" aria-label={t("Send password reset to {email}", { email: member.email })} disabled={teamBusy} onClick={() => void runTeamAction("reset-password", { accountId: member.accountId }, t("Password reset email sent to {email}", { email: member.email }))}>{t("Reset password")}</button>
                            )}
                          </div>
                          {member.role === "member" && (cloudAuth?.workspace?.role === "owner" || cloudAuth?.workspace?.role === "admin") && (
                            <div className="team-grants">
                              {team.folders.filter((folder) => !folder.archivedAt).map((folder) => {
                                const permission = member.grants.find((grant) => grant.folderName === folder.name)?.permission ?? "";
                                return <GrantControl key={folder.name} label={t("{folder} access for {email}", { folder: folder.name, email: member.email })} direct={permission} inherited={folderGrantPermission(team.folders, member.grants, folder.name, false)} busy={teamBusy} onChange={(permission) => void runTeamAction(permission ? "grant" : "remove-grant", { folderName: folder.name, accountId: member.accountId, permission })} />;
                              })}
                              <button className="btn xs danger" type="button" aria-label={t("Remove {email}", { email: member.email })} disabled={teamBusy} onClick={() => void runTeamAction("remove-member", { accountId: member.accountId }, t("Removed {email}", { email: member.email }))}>{t("Remove")}</button>
                            </div>
                          )}
                        </div>
                      ))}
                      {(cloudAuth?.workspace?.role === "owner" || cloudAuth?.workspace?.role === "admin") && (
                        <>
                          <h3 className="settings-subhead">{t("Invitations")}</h3>
                          <form className="team-code" onSubmit={(event) => { event.preventDefault(); void inviteTeamMember(); }}>
                            <input className="input" type="email" aria-label={t("Invite email")} aria-describedby="invite-team-help" placeholder={t("Staff email address")} value={teamEmail} disabled={teamBusy} onChange={(event) => setTeamEmail(event.target.value)} />
                            {cloudAuth?.workspace?.role === "owner" && <select className="select" aria-label={t("Invitation role")} value={teamRole} disabled={teamBusy} onChange={(event) => setTeamRole(event.target.value as "admin" | "member")}><option value="member">{t("Member")}</option><option value="admin">{t("Admin")}</option></select>}
                            <button className="btn primary" type="submit" disabled={teamBusy || !teamEmail.trim()}>{t("Send invite")}</button>
                          </form>
                          <p className="hint" id="invite-team-help">{t("Invitations go to that exact verified email. New members see no folders until you grant access here.")}</p>
                          {team?.invitations.filter((invite) => !invite.acceptedAt && !invite.revokedAt).map((invite) => {
                            const statusCode = invite.expiresAt <= Date.now() ? "expired" : "pending";
                            const status = t(statusCode === "expired" ? "Expired" : "Pending");
                            return <div className="settings-row" key={invite.id}>
                              <span>{invite.email}<small>{invite.role}</small></span>
                              <span>
                                <span className={`team-tag ${statusCode}`}>{status}</span>
                                {(cloudAuth?.workspace?.role === "owner" || invite.role === "member") && <> <button className="btn xs" type="button" aria-label={t("Resend invitation to {email}", { email: invite.email })} disabled={teamBusy} onClick={() => void runTeamAction("resend", { id: invite.id }, t("Invitation resent"))}>{t("Resend")}</button> <button className="btn xs danger" type="button" aria-label={t("Revoke invitation to {email}", { email: invite.email })} disabled={teamBusy} onClick={() => void runTeamAction("revoke", { id: invite.id }, t("Invitation revoked"))}>{t("Revoke")}</button></>}
                              </span>
                            </div>;
                          })}
                        </>
                      )}
                      {teamErr && <p className="modal-err" role="alert">{t(teamErr)}</p>}
                      <h3 className="settings-subhead">{t("Join another workspace")}</h3>
                      <form className="team-code" onSubmit={(event) => { event.preventDefault(); void acceptInvitation(); }}>
                        <input className="input" aria-label={t("Invitation code")} placeholder={t("Paste invitation code")} value={invitationCode} onChange={(event) => setInvitationCode(event.target.value)} />
                        <button className="btn primary" type="submit" disabled={authBusy || !invitationCode.trim()}>{t("Accept")}</button>
                      </form>
                      <p className="hint">{t("Paste the code from your invitation email. It works only for the email you signed in with.")}</p>
                      {authNotice && <p className="hint" role="status">{t(authNotice)}</p>}
                      {authErr && <p className="modal-err" role="alert">{t(authErr)}</p>}
                    </>
                  ) : <p>{t("Local mode has no Cloud workspace.")}</p>}
                  </div>
                </section>
                <section className="settings-card">
                  <header><Icon name={isCloudMode ? "laptop" : "cloud"} className="sm" /><h2>{t("Switch mode")}</h2></header>
                  <div className="card-body settings-mode">
                    <p>{isCloudMode ? t("Local mode keeps this installation offline from MlioNix Cloud.") : t("Cloud mode requires an account and does not upload Local profiles automatically.")}</p>
                    <button className="btn" type="button" disabled={modeBusy || desktopUpdateInstalling} onClick={() => requestModeSwitch(isCloudMode ? "local" : "cloud")}>
                      <Icon name={isCloudMode ? "laptop" : "cloud"} className="sm" />
                      {t("Switch to {target}", { target: isCloudMode ? t("Local") : t("Cloud") })}
                    </button>
                  </div>
                </section>
                {modeErr && <div className="modal-err" role="alert"><Icon name="alert" className="sm" />{t(modeErr)}</div>}
              </section>

              <section
                id="settings-updates"
                data-settings-section="settings-updates"
                ref={(el) => { settingsSectionRefs.current["settings-updates"] = el; }}
                className="settings-section"
              >
                <h2 className="sect-title">{t("Updates and diagnostics")}</h2>
                <KernelManagerCard />
                <section className="settings-card update-settings">
                  <header><Icon name="import" className="sm" /><h2>{t("Updates")}</h2></header>
                  <div className="card-body">
                    <div className="settings-row"><span>{t("Installed version")}</span><strong className="mono">{appVersion || desktopUpdate?.currentVersion || "—"}</strong></div>
                    {desktopUpdateResultSummary && (
                      <div
                        className={`update-last-result ${desktopUpdateResultSummary.tone}`}
                        role={desktopUpdateResultSummary.tone === "success" ? "status" : "alert"}
                      >
                        <strong>{t(desktopUpdateResultSummary.title)}</strong>
                        <span>{t(desktopUpdateResultSummary.detail)}</span>
                      </div>
                    )}
                    {desktopUpdate?.state === "upToDate" && <p role="status">{t("MlioNix is up to date.")}</p>}
                    {desktopUpdate?.state === "available" && (
                      <>
                        <p role="status">{t("Version {version} is ready. Active browsers will be saved and closed.", { version: desktopUpdate.version })}</p>
                        <UpdateHighlights version={desktopUpdate.version} highlights={desktopUpdate.highlights} />
                      </>
                    )}
                    {!desktopUpdate && !desktopUpdateChecking && <p>{t("MlioNix checks for updates when it starts.")}</p>}
                    {desktopUpdateProgress && <DesktopUpdateProgressView progress={desktopUpdateProgress} />}
                    {desktopUpdateErr && <div className="modal-err" role="alert">{t(desktopUpdateErr)}</div>}
                    <div className="update-actions">
                      <button className="btn" type="button" disabled={desktopUpdateChecking || desktopUpdateInstalling} onClick={() => void checkDesktopUpdate(true)}>
                        <Icon name="refresh" className="sm" />{desktopUpdateChecking ? t("Checking…") : t("Check for updates")}
                      </button>
                      {desktopUpdate?.state === "available" && (
                        <button className="btn primary" type="button" disabled={desktopUpdateChecking || desktopUpdateInstalling} onClick={() => void installDesktopUpdate()}>
                          {desktopUpdateInstalling ? t("Updating…") : t("Update now")}
                        </button>
                      )}
                    </div>
                  </div>
                </section>
                {isCloudMode && (
                  <section className="settings-card diagnostics-section">
                    <header>
                      <Icon name="activity" className="sm" /><h2>{t("Recent diagnostics")}</h2>
                      <button className="btn xs" type="button" disabled={cloudEventsBusy} onClick={() => void loadCloudEvents()}>
                        {cloudEventsBusy ? t("Loading…") : t("Refresh")}
                      </button>
                    </header>
                    <div className="card-body">
                      {cloudEventsErr && <div className="diagnostics-error" role="alert">{t(cloudEventsErr)}</div>}
                      {!cloudEventsErr && cloudEvents.length === 0 && (
                        <p>{cloudEventsBusy ? t("Loading recent Cloud events…") : t("No Cloud lifecycle events in this run.")}</p>
                      )}
                      {cloudEvents.length > 0 && (
                        <div className="diagnostics-list" role="log" aria-label={t("Recent Cloud diagnostics")}>
                          {cloudEvents.map((event, index) => (
                            <div className={`diagnostics-row${cloudDiagnosticFailed(event.type) ? " failed" : ""}`} key={`${event.timestamp}-${index}`}>
                              <time dateTime={new Date(event.timestamp).toISOString()}>{new Date(event.timestamp).toLocaleTimeString()}</time>
                              <span>{t(CLOUD_DIAGNOSTIC_LABELS[event.type])}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      <p>{t("Diagnostics contain fixed lifecycle labels only. They exclude profile data and credentials.")}</p>
                    </div>
                  </section>
                )}
              </section>

              <section
                id="settings-logs"
                data-settings-section="settings-logs"
                ref={(el) => { settingsSectionRefs.current["settings-logs"] = el; }}
                className="settings-section"
              >
                <section className="settings-card">
                  <header>
                    <Icon name="alert" className="sm" /><h2>{t("System error logs")}</h2>
                    <button type="button" className="btn xs" disabled={errorLogBusy} onClick={() => void loadErrorLogsSnapshot()}>
                      {errorLogBusy ? t("Loading…") : t("Refresh")}
                    </button>
                  </header>
                  <div className="card-body">
                    <p>{t("System error logs automatically record runtime exceptions and critical errors by date inside the installation directory.")}</p>
                    <div className="fld">
                      <span>{t("Error log folder")}</span>
                      <div className="error-log-path-box">{errorLogSnapshot?.dir || logDir || "—"}</div>
                    </div>
                    <div className="update-actions">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setErrorLogErr(null);
                          openErrorLogFolder()
                            .then((res) => setErrorLogSnapshot((prev) => (prev ? { ...prev, dir: res.dir } : prev)))
                            .catch((e) => setErrorLogErr(e instanceof Error ? e.message : String(e)));
                        }}
                      >
                        <Icon name="folder" className="sm" />{t("Open log folder")}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setLogErr(null);
                          fetchErrorLogs()
                            .then((snap) => {
                              setErrorLogSnapshot(snap);
                              setLogView({
                                file: snap.activeFile ? `${snap.dir}\\${snap.activeFile}` : snap.dir,
                                content: snap.content || t("No error logs recorded yet"),
                              });
                            })
                            .catch((e) => setLogErr(e instanceof Error ? e.message : String(e)));
                        }}
                      >
                        <Icon name="logs" className="sm" />{t("View error logs")}
                      </button>
                    </div>
                    {errorLogErr && <div className="modal-err" role="alert"><Icon name="alert" className="sm" />{errorLogErr}</div>}
                  </div>
                </section>

                <section className="settings-card">
                  <header><Icon name="logs" className="sm" /><h2>{t("Logs")}</h2></header>
                  <div className="card-body">
                    <p>{t("The detailed log records launches, proxy setup and browser lifecycle for this installation.")}</p>
                    <button type="button" className="btn" onClick={() => {
                      setLogErr(null);
                      fetchLogs().then(setLogView).catch((e) => setLogErr(e instanceof Error ? e.message : String(e)));
                    }}><Icon name="logs" className="sm" />{t("View detailed logs")}</button>
                    {logErr && <p className="cardnote">{t("Logs")}: {t(logErr)}</p>}
                    {logDir && <p className="cardnote">{t("File")}: {logDir}</p>}
                  </div>
                </section>
              </section>
          </div>
        </div>
      </div>
      ) : null}
      </div>

      {unsavedExit.shouldRender && (
        <div
          className={unsavedExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"}
          onClick={() => {
            if (!savingSettings) {
              pendingLeaveActionRef.current = null;
              setUnsavedLeaveOpen(false);
            }
          }}
        >
          <div
            className="modal unsaved-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="unsaved-settings-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head" id="unsaved-settings-title">
              <Icon name="alert" />
              {t("Unsaved settings reminder")}
              <button
                type="button"
                className="modal-close"
                aria-label={t("Close")}
                disabled={savingSettings}
                onClick={() => {
                  pendingLeaveActionRef.current = null;
                  setUnsavedLeaveOpen(false);
                }}
              >
                <Icon name="close" className="sm" />
              </button>
            </div>
            <div className="modal-body">
              <div className="unsaved-modal-lead">
                <span className="unsaved-modal-icon"><Icon name="alert" /></span>
                <span>{t("You have unsaved changes in Settings. Leaving now will discard your changes. Do you want to save them before leaving?")}</span>
              </div>
            </div>
            <div className="modal-foot">
              <button
                className="btn ghost"
                type="button"
                disabled={savingSettings}
                onClick={() => {
                  pendingLeaveActionRef.current = null;
                  setUnsavedLeaveOpen(false);
                }}
              >
                {t("Cancel")}
              </button>
              <button
                className="btn danger"
                type="button"
                disabled={savingSettings}
                onClick={() => {
                  discardAllSettings();
                  setUnsavedLeaveOpen(false);
                  const nextAction = pendingLeaveActionRef.current;
                  pendingLeaveActionRef.current = null;
                  nextAction?.();
                }}
              >
                {t("Discard changes")}
              </button>
              <button
                className="btn primary"
                type="button"
                disabled={savingSettings}
                onClick={async () => {
                  const ok = await commitAllSettings();
                  if (!ok) return;
                  setUnsavedLeaveOpen(false);
                  const nextAction = pendingLeaveActionRef.current;
                  pendingLeaveActionRef.current = null;
                  nextAction?.();
                }}
              >
                {savingSettings ? t("Saving…") : t("Save and leave")}
              </button>
            </div>
          </div>
        </div>
      )}

      {logExit.shouldRender && (
        <div className={logExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"} onClick={() => { setLogView(null); setLogErr(null); }}>
          <div className="modal" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">{t("Detailed logs")}<button type="button" className="modal-close" aria-label={t("Close")} onClick={() => { setLogView(null); setLogErr(null); }}><Icon name="close" className="sm" /></button></div>
            <div className="modal-body">
              {typeof shownLog === "string" ? (
                <p className="hint">{shownLog}</p>
              ) : shownLog ? (
                <pre className="logpre">
                  {shownLog.file + "\n" + shownLog.content}
                </pre>
              ) : null}
            </div>
            <div className="modal-foot"><button className="btn ghost" type="button" onClick={() => { setLogView(null); setLogErr(null); }}>{t("Close")}</button></div>
          </div>
        </div>
      )}

      {modeExit.shouldRender && (
        <ModeSwitchConfirmation
          mode={(pendingMode ?? modeExit.snapshot)!}
          busy={modeBusy}
          error={modeErr}
          onConfirm={() => void confirmModeSwitch()}
          onCancel={() => { if (!modeBusy) setPendingMode(null); }}
        />
      )}

      {pendingViewExit.shouldRender && shownPendingView && (
        <div className={pendingViewExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"} onClick={() => { if (!shownPendingView!.busy) setPendingView(null); }}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="pending-cookie-title" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head" id="pending-cookie-title">
              <Icon name="cookie" />{t("Cookies at next start")}<span className="mono muted">{shownPendingView!.profile.name}</span>
              <button type="button" className="modal-close" aria-label={t("Close")} disabled={shownPendingView!.busy} onClick={() => setPendingView(null)}><Icon name="close" className="sm" /></button>
            </div>
            <div className="modal-body">
              {shownPendingView!.error && <div className="modal-err"><Icon name="alert" className="sm" />{shownPendingView!.error}</div>}
              <p className="hint">{t("The browser sets these cookies the next time it starts, before the first page opens.")}</p>
              {shownPendingView!.cookies === null
                ? <p className="muted">{t("Loading…")}</p>
                : <ul className="pending-cookies">{shownPendingView!.cookies.map((cookie, index) => (
                  <li key={index}><span className="mono">{cookie.domain}</span><span className="mono muted">{cookie.name}</span></li>
                ))}</ul>}
            </div>
            <div className="modal-foot">
              <button className="btn ghost" type="button" disabled={shownPendingView!.busy} onClick={() => setPendingView(null)}>{t("Close")}</button>
              <button className="btn danger" type="button" disabled={shownPendingView!.busy || !shownPendingView!.cookies?.length} onClick={() => void removePendingCookies()}>
                <Icon name="trash" className="sm" />{t("Remove pending cookies")}
              </button>
            </div>
          </div>
        </div>
      )}

      {cookieExit.shouldRender && shownCookieTargets && (
        <div className={cookieExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"}>
          <form
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-cookie-title"
            onSubmit={(event) => { event.preventDefault(); void submitCookie(); }}
          >
            <div className="modal-head" id="add-cookie-title">
              <Icon name="cookie" />{t("Add cookies")}
              <span className="mono muted">{shownCookieTargets!.length === 1 ? shownCookieTargets![0]!.name : t("{count} profiles", { count: String(shownCookieTargets!.length) })}</span>
              <button type="button" className="modal-close" aria-label={t("Close")} disabled={cookieSaving} onClick={closeCookie}><Icon name="close" className="sm" /></button>
            </div>
            <div className="modal-body">
              {cookieErr && <div className="modal-err" style={{ whiteSpace: "pre-line" }}><Icon name="alert" className="sm" />{cookieErr}</div>}
              <p className="hint">{shownCookieTargets!.length > 1
                ? t("Open browsers get the cookies now. Closed profiles get them the next time they start, before the first page opens.")
                : shownCookieTargets![0]!.running
                  ? t("The open browser gets the cookies now.")
                  : t("The browser sets these cookies the next time it starts, before the first page opens.")}</p>
              <label className="fld">
                <span>{t("Paste cookies (JSON export or cookies.txt)")}</span>
                <textarea rows={5} spellCheck={false} autoComplete="off" value={cookieText} placeholder={'[{"name":"auth_token","value":"…","domain":".x.com","path":"/"}]'} onChange={(event) => setCookieText(event.target.value)} />
              </label>
              {!cookieText.trim() && <>
                <p className="hint">{t("Or add one cookie:")}</p>
                <div className="fld-row">
                  <label className="fld grow">
                    <span>{t("Name")}</span>
                    <input value={cookieForm.name} onChange={(event) => setCookieField("name", event.target.value)} />
                  </label>
                  <label className="fld grow">
                    <span>{t("Value")}</span>
                    <input type="password" autoComplete="off" value={cookieForm.value} onChange={(event) => setCookieField("value", event.target.value)} />
                  </label>
                </div>
                <div className="fld-row">
                  <label className="fld grow">
                    <span>{t("Domain")}</span>
                    <input value={cookieForm.domain} placeholder="example.com" onChange={(event) => setCookieField("domain", event.target.value)} />
                  </label>
                  <label className="fld port">
                    <span>{t("Path")}</span>
                    <input value={cookieForm.path} onChange={(event) => setCookieField("path", event.target.value)} />
                  </label>
                </div>
              </>}
            </div>
            <div className="modal-foot">
              <button className="btn ghost" type="button" disabled={cookieSaving} onClick={closeCookie}>{t("Cancel")}</button>
              <button className="btn primary" type="submit" disabled={cookieSaving || (!cookieText.trim() && (!cookieForm.name || !cookieForm.domain.trim() || !cookieForm.path.startsWith("/")))}>
                {cookieSaving ? t("Adding…") : t("Add cookies")}
              </button>
            </div>
          </form>
        </div>
      )}

      {movingFolderExit.shouldRender && shownMovingFolder && <div className={movingFolderExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"} onClick={() => { if (!folderMoveBusy) setMovingFolder(null); }}>
        <div className="modal mode-confirm" role="dialog" aria-modal="true" aria-labelledby="folder-move-title" onClick={(event) => event.stopPropagation()}>
          <div className="modal-head" id="folder-move-title">{t("Move {folder}", { folder: shownMovingFolder! })}</div>
          <div className="modal-body">
            <label className="fld"><span>{t("Parent folder")}</span><select value={folderParent} disabled={folderMoveBusy} onChange={(event) => setFolderParent(event.target.value)}>
              <option value="">{t("Top level")}</option>
              {tree.filter((folder) => folder.name !== shownMovingFolder! && !folder.ancestors.includes(shownMovingFolder!)).map((folder) => <option key={folder.name} value={folder.name}>{folder.name}</option>)}
            </select></label>
            {isCloudMode && <p className="hint">{t("Inherited access follows the new parent folder.")}</p>}
            {folderMoveErr && <div className="modal-err" role="alert">{folderMoveErr}</div>}
          </div>
          <div className="modal-foot"><button className="btn ghost" disabled={folderMoveBusy} onClick={() => setMovingFolder(null)}>{t("Cancel")}</button><button className="btn primary" disabled={folderMoveBusy} onClick={() => void commitFolderMove()}>{t("Move")}</button></div>
        </div>
      </div>}

      {accessExit.shouldRender && shownAccessTarget && isCloudMode && canManageCloudFolders && <div className={accessExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"} onClick={() => { if (!teamBusy) setAccessTarget(null); }}>
        <div className="modal mode-confirm" role="dialog" aria-modal="true" aria-labelledby="manage-access-title" onClick={(event) => event.stopPropagation()}>
          <div className="modal-head" id="manage-access-title">{t("Manage access")} · {shownAccessTarget!.name}</div>
          <div className="modal-body">
            <p className="hint">{t("Owners and admins have access to all folders and profiles.")}</p>
            <p className="hint">{shownAccessTarget!.kind === "folder" ? t("Folder access includes all subfolders. The strongest grant applies.") : t("Profile access shares only this profile and follows it when moved.")}</p>
            {team?.members.filter((member) => member.role === "member").map((member) => {
              const profile = shownAccessTarget!.kind === "profile";
              const direct = profile ? member.profileGrants?.find((grant) => grant.profileId === shownAccessTarget!.id)?.permission ?? ""
                : member.grants.find((grant) => grant.folderName === shownAccessTarget!.id)?.permission ?? "";
              return <GrantControl key={member.accountId} label={member.email} direct={direct} inherited={folderGrantPermission(team.folders, member.grants, shownAccessTarget!.folder, profile)} busy={teamBusy} onChange={(permission) => void runTeamAction(profile ? permission ? "profile-grant" : "remove-profile-grant" : permission ? "grant" : "remove-grant", { ...(profile ? { profileId: shownAccessTarget!.id } : { folderName: shownAccessTarget!.id }), accountId: member.accountId, permission })} />;
            })}
            {team && !team.members.some((member) => member.role === "member") && <p>{t("Invite members in Settings → Team to share access.")}</p>}
            {teamErr && <div className="modal-err" role="alert">{teamErr}</div>}
          </div>
          <div className="modal-foot"><button className="btn" disabled={teamBusy} onClick={() => setAccessTarget(null)}>{t("Close")}</button></div>
        </div>
      </div>}

      {createExit.shouldRender && (
        /* Form dialog: a stray backdrop click must not discard typed input —
           close via Cancel, the X, or Escape (the backdrop has no onClick). */
        <div className={createExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="create-profile-title" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" id="create-profile-title">
              <Icon name="plus" />{createBatch ? t("Batch create") : t("New profile")}
              <button type="button" className="modal-close" aria-label={t("Close")} onClick={closeCreate}><Icon name="close" className="sm" /></button>
            </div>
            <div className="modal-body">
              {createErr && <div className="modal-err"><Icon name="alert" className="sm" />{createErr}</div>}
              <div className="fld-row">
                <label className="fld grow">
                  <span>{createBatch ? t("Name prefix") : t("Name")}</span>
                  <input value={form.name} placeholder={createBatch ? "Profile" : t("auto if blank")} onChange={(e) => setF("name", e.target.value)} />
                </label>
                {!isCloudMode && (
                  <label className="fld no">
                    <span>{t("Custom NO.")}</span>
                    <input
                      value={form.customNo}
                      inputMode="numeric"
                      maxLength={MAX_CUSTOM_NO}
                      placeholder={t("Auto")}
                      onChange={(e) => setF("customNo", e.target.value.replace(/\D/g, "").slice(0, MAX_CUSTOM_NO))}
                    />
                    {createBatch && <small>{t("Increments for each profile.")}</small>}
                  </label>
                )}
              </div>
              {createBatch && (
                <>
                  <p className="hint">{t("Each profile gets its own fingerprint. Names are the prefix plus a number.")}</p>
                  <div className="fld-row">
                    <label className="fld grow">
                      <span>{t("Quantity")}</span>
                      <input value={batchCount} inputMode="numeric" placeholder="2" onChange={(e) => setBatchCount(e.target.value.replace(/\D/g, "").slice(0, 3))} />
                    </label>
                    <label className="fld grow">
                      <span>{t("Starting number")}</span>
                      <input value={batchStart} inputMode="numeric" placeholder="1" onChange={(e) => setBatchStart(e.target.value.replace(/\D/g, "").slice(0, 7))} />
                    </label>
                  </div>
                  <label className="fld">
                    <span>{t("One proxy per profile")}</span>
                    <textarea value={batchProxies} spellCheck={false} placeholder="host:port:user:pass" onChange={(e) => setBatchProxies(e.target.value)} />
                    <small>{t("Optional. One proxy per line, in profile order. Blank lines are skipped.")}</small>
                  </label>
                </>
              )}
              <div className="fld-row">
                <label className="fld grow">
                  <span>{t("Folder")}</span>
                  <GroupPicker value={form.group} onChange={(v) => setF("group", v)} groups={editableGroups} allowCreate={!isCloudMode} />
                </label>
                <label className="fld grow">
                  <span>{t("Platform")}</span>
                  <PlatformPicker value={form.platform} onChange={(v) => setF("platform", v)} />
                </label>
              </div>
              <label className="fld">
                <span>{t("Notes")}</span>
                <input value={form.notes} placeholder={t("Optional remarks…")} onChange={(e) => setF("notes", e.target.value)} />
              </label>
              <div className="browser-options" role="radiogroup" aria-label={t("Browser")}>
                {([
                  {
                    engine: "chromium", label: "Chrome",
                    path: "M12 0C8.21 0 4.831 1.757 2.632 4.501l3.953 6.848A5.454 5.454 0 0 1 12 6.545h10.691A12 12 0 0 0 12 0zM1.931 5.47A11.943 11.943 0 0 0 0 12c0 6.012 4.42 10.991 10.189 11.864l3.953-6.847a5.45 5.45 0 0 1-6.865-2.29zm13.342 2.166a5.446 5.446 0 0 1 1.45 7.09l.002.001h-.002l-5.344 9.257c.206.01.413.016.621.016 6.627 0 12-5.373 12-12 0-1.54-.29-3.011-.818-4.364zM12 16.364a4.364 4.364 0 1 1 0-8.728 4.364 4.364 0 0 1 0 8.728Z",
                  },
                  {
                    engine: "firefox", label: "Firefox",
                    path: "M8.824 7.287c.008 0 .004 0 0 0zm-2.8-1.4c.006 0 .003 0 0 0zm16.754 2.161c-.505-1.215-1.53-2.528-2.333-2.943.654 1.283 1.033 2.57 1.177 3.53l.002.02c-1.314-3.278-3.544-4.6-5.366-7.477-.091-.147-.184-.292-.273-.446a3.545 3.545 0 01-.13-.24 2.118 2.118 0 01-.172-.46.03.03 0 00-.027-.03.038.038 0 00-.021 0l-.006.001a.037.037 0 00-.01.005L15.624 0c-2.585 1.515-3.657 4.168-3.932 5.856a6.197 6.197 0 00-2.305.587.297.297 0 00-.147.37c.057.162.24.24.396.17a5.622 5.622 0 012.008-.523l.067-.005a5.847 5.847 0 011.957.222l.095.03a5.816 5.816 0 01.616.228c.08.036.16.073.238.112l.107.055a5.835 5.835 0 01.368.211 5.953 5.953 0 012.034 2.104c-.62-.437-1.733-.868-2.803-.681 4.183 2.09 3.06 9.292-2.737 9.02a5.164 5.164 0 01-1.513-.292 4.42 4.42 0 01-.538-.232c-1.42-.735-2.593-2.121-2.74-3.806 0 0 .537-2 3.845-2 .357 0 1.38-.998 1.398-1.287-.005-.095-2.029-.9-2.817-1.677-.422-.416-.622-.616-.8-.767a3.47 3.47 0 00-.301-.227 5.388 5.388 0 01-.032-2.842c-1.195.544-2.124 1.403-2.8 2.163h-.006c-.46-.584-.428-2.51-.402-2.913-.006-.025-.343.176-.389.206-.406.29-.787.616-1.136.974-.397.403-.76.839-1.085 1.303a9.816 9.816 0 00-1.562 3.52c-.003.013-.11.487-.19 1.073-.013.09-.026.181-.037.272a7.8 7.8 0 00-.069.667l-.002.034-.023.387-.001.06C.386 18.795 5.593 24 12.016 24c5.752 0 10.527-4.176 11.463-9.661.02-.149.035-.298.052-.448.232-1.994-.025-4.09-.753-5.844z",
                  },
                ] as const).map(({ engine, label, path }) => {
                  // The help text names the engine that this computer and this form create.
                  const runtime = browserLabel(engine, appMode?.legacyRemote ? "" : appMode?.chromiumRuntime ?? form.chromiumRuntime);
                  return (
                  <div className="browser-option" key={engine}>
                    <label className="browser-card">
                      <input type="radio" name="browser-engine" value={engine} checked={form.engine === engine} onChange={() => setF("engine", engine)} />
                      <svg className="browser-logo" viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>
                      <span>{label}</span>
                    </label>
                    <button type="button" className="browser-info tip" data-tip={runtime} aria-label={`${label}: ${runtime}`}><Icon name="help" className="sm" /></button>
                  </div>
                  );
                })}
              </div>
              {form.engine === "chromium" && !appMode?.legacyRemote && !appMode?.chromiumRuntime && (
                <label className="fld">
                  <span>{t("Chrome version")}</span>
                  <select value={form.chromiumRuntime} onChange={(e) => setF("chromiumRuntime", e.target.value as "" | "mlionix")}>
                    {appMode?.defaultChromiumRuntime
                      ? <><option value="mlionix">{t("MlioNix Chromium 155 (default)")}</option><option value="">{t("CloakBrowser 146")}</option></>
                      : <><option value="">{t("CloakBrowser 146 (default)")}</option><option value="mlionix">{t("MlioNix Chromium 155")}</option></>}
                  </select>
                  <small>{!form.chromiumRuntime
                    ? t(CLOAKBROWSER_NOTE)
                    : t("Downloads once (about 190 MB) on each computer that opens it.")}</small>
                </label>
              )}
              <details className="fingerprint-settings" open={createProxyOpen} onToggle={(event) => setCreateProxyOpen(event.currentTarget.open)}>
                <summary>
                  <span>{t("Proxy")}</span>
                  <span className="automatic-badge">{createHasProxy ? `${form.host}${form.port ? `:${form.port}` : ""}` : t("Optional")}</span>
                </summary>
                <div className="proxy-settings">
                  <div className="proxy-paste-row">
                    <label className="fld grow">
                      <span>{t("Paste proxy to autofill")} <span className="muted">{t("(select type first · host:port:username:password)")}</span></span>
                      <input
                        type="password"
                        autoComplete="off"
                        value={proxyPaste}
                        placeholder={t("Paste here — credentials stay hidden")}
                        onChange={(e) => { setProxyPaste(e.target.value); setProxyPasteOk(null); }}
                        onPaste={(e) => {
                          const pasted = e.clipboardData.getData("text");
                          if (pasted) { e.preventDefault(); applyProxyPaste(pasted); }
                        }}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyProxyPaste(proxyPaste); } }}
                      />
                    </label>
                    <button type="button" className="btn accent" disabled={!proxyPaste.trim()} onClick={() => applyProxyPaste(proxyPaste)}>{t("Autofill")}</button>
                  </div>
                  {proxyPasteOk && <div className="proxy-paste-ok"><Icon name="check" className="sm" />{proxyPasteOk}</div>}
                  <div className="fld-row">
                    <label className="fld type">
                      <span>{t("Proxy type")}</span>
                      <select value={form.proxyType} onChange={(e) => setF("proxyType", e.target.value)}>
                        <option value="http">http</option>
                        <option value="https">https</option>
                        <option value="socks5">socks5</option>
                      </select>
                    </label>
                    <label className="fld grow">
                      <span>{t("Host")}</span>
                      <input value={form.host} placeholder={t("blank = no proxy")} onChange={(e) => setF("host", e.target.value)} />
                    </label>
                    <label className="fld port">
                      <span>{t("Port")}</span>
                      <input value={form.port} inputMode="numeric" placeholder="8080" onChange={(e) => setF("port", e.target.value)} />
                    </label>
                  </div>
                  <div className="fld-row">
                    <label className="fld grow"><span>{t("Proxy user")}</span><input value={form.user} onChange={(e) => setF("user", e.target.value)} /></label>
                    <label className="fld grow"><span>{t("Proxy pass")}</span><input type="password" value={form.pass} onChange={(e) => setF("pass", e.target.value)} /></label>
                  </div>
                  <div className="proxy-check-actions">
                    <button
                      type="button"
                      className="btn proxy-check-btn"
                      disabled={createProxyCheck.checking || !createHasProxy}
                      aria-busy={createProxyCheck.checking}
                      onClick={checkCreateProxy}
                    >
                      <Icon name="activity" className="sm" />
                      {createProxyCheck.checking ? t("Checking…") : t("Check proxy")}
                    </button>
                  </div>
                </div>
              </details>
              <ProxyCheckFeedback hasProxy={createHasProxy} state={createProxyCheck} />
              <FingerprintSettings engine={form.engine} chromiumRuntime={appMode?.legacyRemote ? "" : appMode?.chromiumRuntime ?? form.chromiumRuntime} screen={form.screen} onScreenChange={(value) => setF("screen", value)} platformOs={form.platformOs} onPlatformOsChange={(value) => setF("platformOs", value)} />
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={closeCreate}>{t("Cancel")}</button>
              <button className="btn primary" disabled={creating} onClick={createBatch ? submitBatch : submitCreate}>{creating ? t("Creating…") : createBatch ? t("Create {count} profiles", { count: Number(batchCount) || 0 }) : t("Create profile")}</button>
            </div>
          </div>
        </div>
      )}

      {editExit.shouldRender && (
        /* Form dialog: a stray backdrop click must not discard typed input —
           close via Cancel, the X, or Escape (the backdrop has no onClick). */
        <div className={editExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="edit-profile-title" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" id="edit-profile-title">
              <Icon name="edit" />{t("Edit profile")}<span className="mono muted">{shownEditId}</span>
              <button type="button" className="modal-close" aria-label="Close" onClick={closeEdit}><Icon name="close" className="sm" /></button>
            </div>
            <div className="modal-body">
              {editErr && <div className="modal-err"><Icon name="alert" className="sm" />{editErr}</div>}
              {editLoading ? (
                <p className="hint" role="status">{t("Loading profile…")}</p>
              ) : (
                <div className="fade-col">
                  {editForm.proxyError && <div className="modal-err"><Icon name="alert" className="sm" />Stored proxy quarantined: {editForm.proxyError}. Replace it below or clear the field.</div>}
                  {(editLive || (!isCloudMode && editRunning)) && (
                    <p className="hint" role="status">
                      {editLive
                        ? t("This browser is open. Changes save to this device now and sync to Cloud when it closes. Proxy and fingerprint changes apply at the next start.")
                        : t("This browser is open. Changes save now. Proxy and fingerprint changes apply at the next start.")}
                    </p>
                  )}
                  {!isCloudMode && editMobile && (
                    <div className="persona-warning">
                      <strong><Icon name="warning" className="sm" />{t("Imported mobile persona cannot open safely")}</strong>
                      <span>
                        Older MlioNix opened it as a desktop browser anyway: Android became Windows; iPhone/iPad became macOS. That looked usable, but it was not coherent mobile emulation.
                      </span>
                      <span>
                        Convert it once to {editMobile.platform === "macos" ? "macOS" : "Windows"} desktop. Cookies, login/session, proxy, timezone, credentials and fingerprint seed stay intact
                        {editMobile.screenChanged ? `; the mobile-sized screen becomes ${editMobile.resolution}` : t("; the existing desktop-sized screen stays intact")}.
                      </span>
                      <button className="btn persona-convert" disabled={editSaving} onClick={convertEditedMobile}>
                        {editSaving ? t("Converting…") : `Convert to ${editMobile.platform === "macos" ? "macOS" : "Windows"} desktop`}
                      </button>
                    </div>
                  )}
                  <div className="fld-row">
                    <label className="fld grow">
                      <span>{t("Name")}</span>
                      <input value={editForm.name ?? ""} onChange={(e) => setEF("name", e.target.value)} />
                    </label>
                    {!isCloudMode && (
                      <label className="fld no">
                        <span>{t("Custom NO.")}</span>
                        <input
                          value={editForm.customNo ?? ""}
                          inputMode="numeric"
                          maxLength={MAX_CUSTOM_NO}
                          placeholder={editSerial != null ? String(editSerial) : "auto"}
                          onChange={(e) => setEF("customNo", e.target.value.replace(/\D/g, "").slice(0, MAX_CUSTOM_NO))}
                        />
                        <small>{t("Digits only · blank uses the serial")}</small>
                      </label>
                    )}
                  </div>
                  <div className="fld-row">
                    <label className="fld grow">
                      <span>{t("Folder")}</span>
                      {canEditGroup(profiles.find((profile) => profile.id === shownEditId)?.group ?? "")
                        ? <GroupPicker value={editForm.group ?? ""} onChange={(v) => setEF("group", v)} groups={editableGroups} allowCreate={!isCloudMode} />
                        : <input value={editForm.group ?? ""} readOnly />}
                    </label>
                    <label className="fld grow">
                      <span>{t("Platform")}</span>
                      <PlatformPicker value={editForm.platform ?? ""} onChange={(v) => setEF("platform", v)} />
                    </label>
                  </div>
                  {!outreachOfferDismissed && ["x.com", "linkedin.com", "telegram.org"].includes(editForm.platform ?? "") && (
                    <div className="outreach-offer hint">
                      <span>{t("Need outreach campaigns?")}</span>
                      <a href="https://xreacher.com/?utm_source=mlionix&utm_medium=app&utm_campaign=outreach&utm_content=profile-editor" target="_blank" rel="noreferrer">{t("Run outreach with Xreacher ↗")}</a>
                      <button type="button" className="btn xs ghost" aria-label={t("Dismiss Xreacher offer")} onClick={() => {
                        setOutreachOfferDismissed(true);
                        writeSetting("mlionix.offers.xreacherDismissed", "1");
                      }}><Icon name="close" className="sm" /></button>
                    </div>
                  )}
                  <label className="fld">
                    <span>{t("Browser")}</span>
                    <input value={editEngine ? browserLabel(editEngine, editChromiumRuntime) : ""} readOnly className="ro" />
                    {editEngine && <small>{editEngine === "firefox"
                      ? t("Native Firefox profile · Playwright, MCP, and Firefox add-ons.")
                      : t("CDP, PDF, and Chrome extensions are available.")}</small>}
                    {editEngine === "chromium" && !editChromiumRuntime && <small>{t(CLOAKBROWSER_NOTE)}</small>}
                  </label>
                  <label className="fld">
                    <span>{t("Tags")} <span className="muted">{t("(comma-separated)")}</span></span>
                    <input value={editForm.tags ?? ""} placeholder="warmup, us, priority" onChange={(e) => setEF("tags", e.target.value)} />
                  </label>
                  <label className="fld">
                    <span>{t("Notes")}</span>
                    <input value={editForm.notes ?? ""} placeholder={t("Optional remarks…")} onChange={(e) => setEF("notes", e.target.value)} />
                  </label>
                  <div className="fld-row">
                    <label className="fld type">
                      <span>{t("Proxy type")}</span>
                      <select value={editForm.proxyType ?? "http"} onChange={(e) => setEF("proxyType", e.target.value)}>
                        <option value="http">http</option>
                        <option value="https">https</option>
                        <option value="socks5">socks5</option>
                      </select>
                    </label>
                    <label className="fld grow">
                      <span>Proxy</span>
                      <input value={editForm.proxy ?? ""} placeholder="host:port:username:password" onChange={(e) => setEF("proxy", e.target.value)} />
                      <small>{t("Leave blank to launch on a direct connection.")}</small>
                    </label>
                  </div>
                  <div className="fld-row">
                    <label className="fld grow">
                      <span>{t("IP lookup channel override")}</span>
                      <select value={editForm.ipChannel ?? ""} onChange={(e) => setEF("ipChannel", e.target.value)}>
                        <option value="">
                          {t("Follow global setting ({channel})", {
                            channel: IP_CHANNEL_OPTIONS.find((opt) => opt.value === ipChannelSettings.channel)?.label ?? "IP2Location",
                          })}
                        </option>
                        {IP_CHANNEL_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="fld grow">
                      <span>{t("WebRTC policy override")}</span>
                      <select value={editForm.webRtcMode ?? ""} onChange={(e) => setEF("webRtcMode", e.target.value)}>
                        <option value="">
                          {t("Follow global setting ({mode})", {
                            mode: t(WEBRTC_MODE_OPTIONS.find((opt) => opt.value === webRtcSettings.mode)?.label ?? WEBRTC_MODE_OPTIONS[0]!.label),
                          })}
                        </option>
                        {WEBRTC_MODE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>{t(opt.label)}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="proxy-check-actions">
                    <button
                      type="button"
                      className="btn proxy-check-btn"
                      disabled={editProxyCheck.checking || timezoneBusy || !editHasProxy}
                      aria-busy={editProxyCheck.checking}
                      onClick={checkEditedProxy}
                    >
                      <Icon name="activity" className="sm" />
                      {editProxyCheck.checking ? "Checking…" : t("Check proxy")}
                    </button>
                  </div>
                  <ProxyCheckFeedback hasProxy={editHasProxy} state={editProxyCheck} />
                  {!isCloudMode && !appMode?.legacyRemote && (
                    <>
                      <div className="proxy-check-actions">
                        <button
                          type="button"
                          className="btn proxy-check-btn"
                          disabled={timezoneBusy || editSaving || editProxyChanged || !!editForm.proxyError || editLive}
                          onClick={refreshEditedTimezone}
                        >
                          <Icon name="activity" className="sm" />
                          {timezoneBusy ? t("Looking up timezone and language…") : editHasProxy ? t("Set timezone and language from proxy") : t("Use current connection timezone and language")}
                        </button>
                      </div>
                      <p className="hint">{editProxyChanged
                        ? t("Save proxy changes before setting the timezone.")
                        : t("This action saves the timezone immediately. It applies the next time this profile opens.")}</p>
                    </>
                  )}
                  {editForm.locale && localeTimezoneMismatch(editForm.locale, editForm.timezone ?? "") && (
                    <p className="hint">{t("This language does not match the timezone's country. Use “Set timezone and language from proxy” to match them.")}</p>
                  )}
                  <div className="fld-row">
                    <CopyField label={t("Username")} value={editForm.username ?? ""} onChange={(value) => setEF("username", value)} />
                    <CopyField label={t("Password")} value={editForm.password ?? ""} onChange={(value) => setEF("password", value)} />
                  </div>
                  <div className="fld-row">
                    <CopyField label={t("Email")} value={editForm.email ?? ""} onChange={(value) => setEF("email", value)} />
                    <CopyField label={t("Email password")} value={editForm.emailPassword ?? ""} onChange={(value) => setEF("emailPassword", value)} />
                  </div>
                  <CopyField label={t("2FA secret")} value={editForm.twofa ?? ""} onChange={(value) => setEF("twofa", value)} />
                  {!isCloudMode && editTotp && (
                    <div className="authrow">
                      <span className="authlabel">{t("Authenticator")}</span>
                      <span className="authcode">{editTotp.code.slice(0, 3)} {editTotp.code.slice(3)}</span>
                      <span className="authsecs" title={t("seconds until it refreshes")}>{editTotp.secs}s</span>
                      <button className="btn xs" onClick={() => navigator.clipboard?.writeText(editTotp.code)}>
                        <Icon name="copy" className="sm" />Copy
                      </button>
                    </div>
                  )}
                  {editEngine === "chromium" && editChromiumRuntime === "mlionix" && editKernels.length > 0 && !isCloudMode && (
                    <div className="fld" style={{ marginBottom: 12 }}>
                      <span>浏览器内核版本（新的在上，老的在下 · 自动匹配 UA）</span>
                      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <select
                          value={(() => {
                            const raw = editChromiumVersion || editKernels[0]?.id || "";
                            if (raw && !editKernels.some((k) => k.id === raw) && /^155\.0\.8059\.85-mlionix\.\d+$/.test(raw)) {
                              const merged155 = editKernels.find((k) => k.id === "155.0.8059.85-mlionix.5" || k.major === 155);
                              if (merged155) return merged155.id;
                            }
                            return raw;
                          })()}
                          onChange={(e) => setEditChromiumVersion(e.target.value)}
                          disabled={editKernelBusy || editSaving}
                          style={{ flex: 1 }}
                        >
                          {editKernels.map((k) => (
                            <option key={k.id} value={k.id}>
                              {k.major}（{k.version}）{k.isLatest ? " · 最新" : ""}{k.installed ? " · 已安装" : " · 启动时自动下载"}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn xs"
                          disabled={editKernelBusy || editSaving || !editId}
                          onClick={async () => {
                            if (!editId) return;
                            const targetVer = editChromiumVersion || editKernels[0]?.id || "";
                            setEditKernelBusy(true);
                            try {
                              await batchUpdateProfiles([editId], {
                                kind: "kernel",
                                engine: "chromium",
                                chromiumRuntime: "mlionix",
                                chromiumVersion: targetVer,
                              });
                              await load();
                              flash("已更换该环境内核并智能匹配 UA，重启环境后生效");
                            } catch (e) {
                              flash(e instanceof Error ? e.message : "更换内核失败");
                            } finally {
                              setEditKernelBusy(false);
                            }
                          }}
                        >
                          {editKernelBusy ? "更换中…" : "更换内核"}
                        </button>
                      </div>
                    </div>
                  )}
                  {editEngine && <FingerprintSettings
                    engine={editEngine} chromiumRuntime={editChromiumRuntime} screen={editForm.resolution ?? ""} onScreenChange={(value) => setEF("resolution", value)}
                    platformOs={editForm.platformOs ?? ""} onPlatformOsChange={editEngine === "chromium" ? (value) => setEF("platformOs", value) : undefined}
                    timezone={editForm.timezone ?? ""} onTimezoneChange={(value) => setEF("timezone", value)}
                    locale={editForm.locale ?? ""} onLocaleChange={(value) => setEF("locale", value)}
                    cores={editForm.cores ?? ""} onCoresChange={(value) => setEF("cores", value)}
                    seed={editForm.fingerprintSeed ?? ""} onSeedChange={(value) => setEF("fingerprintSeed", value)}
                    disabled={editSaving || timezoneBusy}
                    onUndo={() => setEditForm((form) => ({ ...form, ...editInitialFingerprint }))}
                    hardware={editHardware}
                  />}
                  {editExtensionChoices.length > 0 && (
                    <div className="fld">
                      <span>{t("Extensions")}</span>
                      <div className="extassign">
                        {editExtensionChoices.map((x) => (
                          <label key={x.id} className="extchk">
                            <input type="checkbox" checked={editExts.includes(x.id)} onChange={() => toggleEditExt(x.id)} />
                            <span>{x.name}{x.missing && <span className="muted">{t(" · Not installed on this device")}</span>}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                  <p className="formnote">
                    {t("Cookies and locked fingerprint values are preserved. Only editable fields change.")}
                    {t(" Extensions load when the browser opens.")}
                  </p>
                </div>
              )}
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={closeEdit}>{t("Cancel")}</button>
              <button className="btn primary" disabled={editSaving || editLoading || timezoneBusy} onClick={saveEdit}>{editSaving ? t("Saving…") : t("Save changes")}</button>
            </div>
          </div>
        </div>
      )}

      {bulkExit.shouldRender && (
        /* Form dialog: a stray backdrop click must not discard typed input —
           close via Cancel, the X, or Escape (the backdrop has no onClick). */
        <div className={bulkExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <Icon name="fileImport" />Import profiles
              <button type="button" className="modal-close" aria-label={t("Close")} onClick={closeBulk}><Icon name="close" className="sm" /></button>
            </div>
            <div className="modal-body">
              {bulkErr && <div className="modal-err"><Icon name="alert" className="sm" />{bulkErr}</div>}
              <ol className="steps">
                <li>{t("Export profiles from your previous browser as TXT, CSV, JSON, or XLSX.")}</li>
                <li>{t("Add the files below and choose a destination group.")}</li>
                <li>{t("Click Import profiles. Only data included in the export can transfer.")}</li>
              </ol>
              <p className="hint">{t("Encrypted or proprietary profile archives cannot be imported. Use a readable export instead.")}</p>

              <div className="segmented" ref={importSourceSegRef} role="tablist" aria-label={t("Import source")}>
                <span className="seg-pill" aria-hidden="true" />
                <button
                  type="button"
                  role="tab"
                  aria-selected={bulkSource === "file"}
                  className={bulkSource === "file" ? "active" : ""}
                  onClick={() => { setBulkSource("file"); setBulkText(""); }}
                >
                  <Icon name="fileImport" className="sm" />{t("From file")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={bulkSource === "paste"}
                  className={bulkSource === "paste" ? "active" : ""}
                  onClick={() => { setBulkSource("paste"); setBulkFiles([]); }}
                >
                  <Icon name="copy" className="sm" />{t("Paste text")}
                </button>
              </div>

              {bulkSource === "file" ? (
                <>
                  <div
                    className={`bulkdrop${bulkOver ? " over" : ""}`}
                    onClick={() => bulkFileRef.current?.click()}
                    onDragOver={(e) => { e.preventDefault(); if (!bulkOver) setBulkOver(true); }}
                    onDragLeave={(e) => { e.preventDefault(); setBulkOver(false); }}
                    onDrop={(e) => { e.preventDefault(); setBulkOver(false); if (e.dataTransfer.files?.length) setBulkFiles(Array.from(e.dataTransfer.files)); }}
                  >
                    <Icon name="fileImport" />
                    <b>{t("Drag &amp; drop files, or click to choose")}</b>
                    <div className="sub">{t("Readable TXT, CSV, JSON, or XLSX exports from AdsPower, GoLogin, Multilogin, Dolphin Anty, HideMyAcc, Incogniton, Donut, and similar browsers")}</div>
                  </div>
                  {bulkFiles.length > 0 && (
                    <div className="filelist">
                      {bulkFiles.map((file) => (
                        <span className="filechip" key={file.name}>
                          <Icon name="file" className="sm" />
                          <span className="fname">{file.name}</span>
                          <button
                            type="button"
                            aria-label={`Remove ${file.name}`}
                            onClick={() => setBulkFiles((files) => files.filter((candidate) => candidate !== file))}
                          ><Icon name="close" className="sm" /></button>
                        </span>
                      ))}
                      <button type="button" className="btn xs ghost" onClick={() => setBulkFiles([])}>{t("Clear all")}</button>
                    </div>
                  )}
                </>
              ) : (
                <label className="fld">
                  <span>{t("AdsPower TXT records")}</span>
                  <textarea
                    rows={9}
                    value={bulkText}
                    placeholder={"id=k1example01\ngroup=Warmup\nname=alice\n…"}
                    onChange={(event) => setBulkText(event.target.value)}
                  />
                  <small>{pastedRecordCount === null
                    ? t("Paste one or more key=value records, separated by a line of asterisks.")
                    : pastedRecordCount === 1
                      ? t("1 record detected — each one starts with its own id= line.")
                      : t("{count} records detected — each one starts with its own id= line.", { count: pastedRecordCount })}</small>
                </label>
              )}

              <input
                ref={bulkFileRef}
                type="file"
                multiple
                accept=".csv,.txt,.json,.xlsx,text/plain,text/csv,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                style={{ display: "none" }}
                onChange={(e) => { if (e.target.files) setBulkFiles(Array.from(e.target.files)); e.target.value = ""; }}
              />

              <div className="fld-row">
                <label className="fld grow">
                  <span>{isCloudMode ? t("Destination folder") : t("Assign to group")}</span>
                  <GroupPicker value={bulkGroup} onChange={setBulkGroup} groups={isCloudMode ? editableGroups : existingGroups} allowCreate={!isCloudMode} />
                </label>
                <label className="fld grow">
                  <span>{t("Platform")}</span>
                  <select value={bulkPlatform} onChange={(e) => setBulkPlatform(e.target.value)}>
                    {KNOWN_PLATFORMS.map((platform) => <option key={platform.value} value={platform.value}>{platform.label}</option>)}
                  </select>
                </label>
              </div>
              <p className="formnote">
                {t("Anything chosen above overrides that field on every imported record, including provider exports that already carry a group.")}
              </p>
              <p className="formnote">
                {t("An MlioNix export also carries")} <code>seed</code>{t("(seed)")}、<code>timezone</code>{t("(timezone)")}{t(" and ")}{" "}
                <code>platform_os</code>{t("(operating system)")}{t(", which recreate the exact browser fingerprint. Its")}{" "}
                <code>fp_*</code> {t("columns are a")} <b>{t("record")}</b>{" "}
                {t("of the fingerprint that was measured, not settings — they are checked after the browser opens, never applied to it.")}
              </p>
            </div>
            <div className="modal-foot">
              <button className="tlink" onClick={() => downloadText("mlionix-template.csv", CSV_TEMPLATE, "text/csv")}>
                <Icon name="export" className="sm" />{t("CSV template")}
              </button>
              <button className="tlink" onClick={() => downloadText("mlionix-example.txt", TXT_EXAMPLE, "text/plain")}>
                <Icon name="export" className="sm" />{t(".txt example")}
              </button>
              <span className="spacer" />
              <button className="btn ghost" onClick={closeBulk}>{t("Cancel")}</button>
              <button className="btn primary" disabled={bulkBusy || (!bulkFiles.length && !bulkText.trim()) || (isCloudMode && !bulkGroup)} onClick={submitBulk}>
                <Icon name="fileImport" className="sm" />{bulkBusy ? t("Importing…") : t("Import profiles")}
              </button>
            </div>
          </div>
        </div>
      )}

      {updateExit.shouldRender && (
        /* Form dialog: a stray backdrop click must not discard typed input —
           close via Cancel, the X, or Escape (the backdrop has no onClick). */
        <div className={updateExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">{t("Update profiles from file")}<button type="button" className="modal-close" aria-label={t("Close")} onClick={() => setShowUpdate(false)}><Icon name="close" className="sm" /></button></div>
            <div className="modal-body">
              {updateErr && <div className="modal-err"><Icon name="alert" className="sm" />{updateErr}</div>}
              {updateResult && <div className="modal-ok"><Icon name="check" className="sm" />{updateResult}</div>}
              <ol className="steps">
                <li><b>{t("Export")}</b> {t("the profiles you want to change — that gives you a file with each profile's")} — that gives you a file with each profile's <code>id</code> {t("(how rows are matched).")}</li>
                <li><b>{t("Edit")}</b> {t("the columns you want (name, username, password, 2FA, proxy…). Keep the")} <code>id</code> {t("column; delete any column you don't want to touch.")}</li>
                {!isCloudMode && <li>{t("Add a")} <code>custom_no</code> {t("column to renumber profiles in bulk — that number shows in the roster and in the launched browser's window title.")}</li>}
                <li><b>{t("Re-upload")}</b> {t("the edited file below. IDs in the file determine which profiles change, not the current selection. Cookies &amp; fingerprints are preserved — editing a")} <code>cookie</code> or <code>ua</code> {t("column has no effect.")}</li>
                {isCloudMode && <li>{t("Close profiles before updating. Each Cloud profile saves separately; successful updates remain saved if other profiles fail.")}</li>}
              </ol>
              <div className="updexport">
                {selected.size > 0 ? (
                  <span>
                    {t("Export {count} selected:", { count: selected.size })}&nbsp;
                    <button className="tlink" onClick={() => exportSelected("csv")}><Icon name="export" className="sm" />{t("CSV")}</button>
                    &nbsp;·&nbsp;
                    <button className="tlink" onClick={() => exportSelected("txt")}><Icon name="export" className="sm" />{t(".txt")}</button>
                    &nbsp;·&nbsp;
                    <button className="tlink" onClick={() => exportSelected("xlsx")}><Icon name="export" className="sm" />{t("Excel")}</button>
                  </span>
                ) : (
                  <span className="hint">{t("Tip: select profiles first, then export here to get an editable file.")}</span>
                )}
                <span className="grow" />
                <button className="tlink" onClick={() => downloadText("mlionix-update-template.csv", UPDATE_TEMPLATE_CSV, "text/csv")}><Icon name="export" className="sm" />{t("example sheet")}</button>
              </div>
              <div
                className={`bulkdrop${updateOver ? " over" : ""}`}
                onClick={() => updateFileRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); if (!updateOver) setUpdateOver(true); }}
                onDragLeave={(e) => { e.preventDefault(); setUpdateOver(false); }}
                onDrop={(e) => { e.preventDefault(); setUpdateOver(false); if (e.dataTransfer.files?.[0]) setUpdateFile(e.dataTransfer.files[0]); }}
              >
                <Icon name="export" />
                <b>{t("Drag &amp; drop the edited file, or click to choose")}</b>
                <div className="sub">CSV, <code>.txt</code> or Excel <code>.xlsx</code> with an <code>id</code> column</div>
              </div>
              <input
                ref={updateFileRef}
                type="file"
                accept=".csv,.txt,.xlsx,text/plain,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                style={{ display: "none" }}
                onChange={(e) => { if (e.target.files?.[0]) setUpdateFile(e.target.files[0]); e.target.value = ""; }}
              />
              {updateFile && <div className="bulkfiles"><Icon name="file" className="sm" />{t("Selected:")} <b>{updateFile.name}</b></div>}
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setShowUpdate(false)}>Close</button>
              <button className="btn primary" disabled={updateBusy || !updateFile} onClick={submitUpdate}>{updateBusy ? t("Updating…") : t("Update profiles")}</button>
            </div>
          </div>
        </div>
      )}
      <ScriptRunPanel
        open={scriptRunOpen}
        selectedProfiles={scriptRunProfiles}
        onClose={() => setScriptRunOpen(false)}
      />

      {/* F2: Batch launch progress indicator */}
      {batchLaunchProgress && (
        <div className="batch-launch-float" role="status">
          <span>
            {t("Launching {current} / {total}…", {
              current: batchLaunchProgress.current,
              total: batchLaunchProgress.total,
            })}
          </span>
          <progress max={batchLaunchProgress.total} value={batchLaunchProgress.current} style={{ width: 120 }} />
          <button className="btn xs danger" type="button" onClick={() => batchLaunchAbort.current?.abort()}>{t("Cancel")}</button>
        </div>
      )}

      {/* F4: Batch proxy modify dialog (MoreLogin 1:1 style: "Same proxy" / "Different proxy" tabs) */}
      <BatchEditModals
        kind={batchEditModal}
        selectedIds={selectedProfilesInOrder.map((p) => p.id)}
        totalCount={profiles.length}
        onClose={() => setBatchEditModal(null)}
        onSuccess={async (message) => {
          await load();
          flash(message);
        }}
      />
      {platformPicker && (
        <PlatformQuickPopover
          anchorRect={platformPicker.rect}
          currentPlatform={platformPicker.profile.platform}
          onSelect={(value) => saveInlinePlatform(platformPicker.profile, value)}
          onClose={() => setPlatformPicker(null)}
        />
      )}
      {proxyEditExit.shouldRender && shownProxyEditProfile && (
        <div
          className={proxyEditExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"}
          onClick={() => { if (!proxyEditSaving) setProxyEditProfile(null); }}
        >
          <div className="modal single-proxy-modal" role="dialog" aria-modal="true" aria-labelledby="single-proxy-title" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" id="single-proxy-title">
              <Icon name="edit" />
              <span>{t("Edit proxy")}</span>
              <span className="mono">{shownProxyEditProfile.name}</span>
              <button
                type="button"
                className="modal-close"
                aria-label={t("Close")}
                disabled={proxyEditSaving}
                onClick={() => setProxyEditProfile(null)}
              ><Icon name="close" className="sm" /></button>
            </div>
            <div className="modal-body">
              <div className="fld-row">
                <label className="fld type">
                  <span>{t("Proxy type")}</span>
                  <select
                    disabled={proxyEditLoading || proxyEditSaving}
                    value={proxyEditType}
                    onChange={(e) => {
                      proxyEditCheckGenRef.current += 1;
                      setProxyEditType(e.target.value);
                      setProxyEditCheck(EMPTY_PROXY_CHECK);
                    }}
                  >
                    <option value="http">http</option>
                    <option value="https">https</option>
                    <option value="socks5">socks5</option>
                  </select>
                </label>
                <label className="fld grow">
                  <span>{t("Proxy")}</span>
                  <input
                    autoFocus
                    disabled={proxyEditLoading || proxyEditSaving}
                    value={proxyEditVal}
                    placeholder="host:port:username:password"
                    onChange={(e) => {
                      proxyEditCheckGenRef.current += 1;
                      setProxyEditVal(e.target.value);
                      setProxyEditCheck(EMPTY_PROXY_CHECK);
                      setProxyEditErr(null);
                    }}
                  />
                  <small>{t("Leave blank to launch on a direct connection.")}</small>
                </label>
              </div>
              <div className="proxy-check-actions">
                <button
                  type="button"
                  className="btn proxy-check-btn"
                  disabled={proxyEditLoading || proxyEditCheck.checking || proxyEditSaving || !proxyEditVal.trim()}
                  aria-busy={proxyEditCheck.checking}
                  onClick={() => void checkQuickProxy()}
                >
                  <Icon name="activity" className="sm" />
                  {proxyEditCheck.checking ? t("Checking…") : t("Check proxy")}
                </button>
              </div>
              <ProxyCheckFeedback hasProxy={!!proxyEditVal.trim()} state={proxyEditCheck} showOffer={false} />
              {proxyEditErr && <div className="modal-err" role="alert">{proxyEditErr}</div>}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setProxyEditProfile(null)} disabled={proxyEditSaving}>{t("Cancel")}</button>
              <button type="button" className="btn primary" onClick={() => void saveQuickProxy()} disabled={proxyEditLoading || proxyEditSaving}>
                {proxyEditSaving ? t("Saving…") : t("Save")}
              </button>
            </div>
          </div>
        </div>
      )}
      {batchProxyExit.shouldRender && (
        <div className={batchProxyExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"}>
          <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <Icon name="edit" />{t("Modify proxy")}
              <button type="button" className="modal-close" aria-label={t("Close")} disabled={batchProxyModifyBusy} onClick={() => { setBatchProxyHelpTip(null); resetBatchProxyDiffChecks(); setBatchProxyModifyOpen(false); }}><Icon name="close" className="sm" /></button>
            </div>
            <div className="modal-body">
              <div className="tabs" role="tablist" style={{ marginBottom: 8 }}>
                <button type="button" role="tab" aria-selected={batchProxyModifyTab === "same"} className={`tab${batchProxyModifyTab === "same" ? " active" : ""}`} onClick={() => { setBatchProxyModifyTab("same"); setBatchProxyModalErr(null); setBatchProxyModalCheckMsg(null); setBatchProxyHelpTip(null); resetBatchProxyDiffChecks(); }}>{t("Same proxy")}</button>
                <button type="button" role="tab" aria-selected={batchProxyModifyTab === "different"} className={`tab${batchProxyModifyTab === "different" ? " active" : ""}`} onClick={() => { setBatchProxyModifyTab("different"); setBatchProxyModalErr(null); setBatchProxyModalCheckMsg(null); setBatchProxyHelpTip(null); resetBatchProxyDiffChecks(); }}>{t("Different proxy")}</button>
              </div>
              <p className="hint">{t("Selected profiles:")} <b style={{ color: "var(--accent)" }}>{selectedProfilesInOrder.length}</b></p>

              {batchProxyModalErr && <div className="modal-err" role="alert"><Icon name="alert" className="sm" />{batchProxyModalErr}</div>}
              {batchProxyModalCheckMsg && <div className="proxy-paste-ok" role="status"><Icon name="check" className="sm" />{batchProxyModalCheckMsg}</div>}

              {batchProxyModifyTab === "same" ? (
                <div className="fade-col">
                  <div className="segmented" ref={proxySourceSegRef} role="radiogroup" aria-label={t("Proxy source")}>
                    <span className="seg-pill" aria-hidden="true" />
                    <button type="button" role="radio" aria-checked={batchProxySameSource === "new"} className={batchProxySameSource === "new" ? "active" : ""} onClick={() => setBatchProxySameSource("new")}>{t("New proxy")}</button>
                    <button type="button" role="radio" aria-checked={batchProxySameSource === "saved"} className={batchProxySameSource === "saved" ? "active" : ""} onClick={() => setBatchProxySameSource("saved")}>{t("Select saved proxy")}</button>
                    <button type="button" role="radio" aria-checked={batchProxySameSource === "clear"} className={batchProxySameSource === "clear" ? "active" : ""} onClick={() => setBatchProxySameSource("clear")}>{t("No proxy (direct)")}</button>
                  </div>

                  {batchProxySameSource === "new" && (
                    <>
                      <label className="fld">
                        <span>{t("Paste proxy to autofill")}</span>
                        <input
                          value={batchProxySamePaste}
                          placeholder="http://host:port:username:password  /  socks5://user:pass@host:port"
                          onChange={(e) => {
                            const val = e.target.value;
                            setBatchProxySamePaste(val);
                            try {
                              const parsed = parseMoreLoginProxy(val, "auto");
                              setBatchProxySameType(parsed.type);
                              setBatchProxySameHost(parsed.host);
                              setBatchProxySamePort(parsed.port);
                              setBatchProxySameUser(parsed.user);
                              setBatchProxySamePass(parsed.pass);
                              setBatchProxyModalErr(null);
                            } catch {}
                          }}
                        />
                      </label>
                      <div className="fld-row">
                        <label className="fld type">
                          <span>{t("Proxy type")}</span>
                          <select value={batchProxySameType} onChange={(e) => setBatchProxySameType(e.target.value as "http" | "https" | "socks5")}>
                            <option value="http">HTTP</option>
                            <option value="https">HTTPS</option>
                            <option value="socks5">SOCKS5</option>
                          </select>
                        </label>
                        <label className="fld grow">
                          <span>{t("Host")}</span>
                          <input value={batchProxySameHost} placeholder="1.2.3.4" onChange={(e) => setBatchProxySameHost(e.target.value)} />
                        </label>
                        <label className="fld port">
                          <span>{t("Port")}</span>
                          <input value={batchProxySamePort} inputMode="numeric" placeholder="8080" onChange={(e) => setBatchProxySamePort(e.target.value)} />
                        </label>
                      </div>
                      <div className="fld-row">
                        <label className="fld grow">
                          <span>{t("Proxy user")}</span>
                          <input value={batchProxySameUser} onChange={(e) => setBatchProxySameUser(e.target.value)} />
                        </label>
                        <label className="fld grow">
                          <span>{t("Proxy pass")}</span>
                          <input type="password" value={batchProxySamePass} onChange={(e) => setBatchProxySamePass(e.target.value)} />
                        </label>
                      </div>
                    </>
                  )}

                  {batchProxySameSource === "saved" && (
                    batchProxySavedList.length > 0 ? (
                      <label className="fld">
                        <span>{t("Select saved proxy")}</span>
                        <select value={batchProxySavedId} onChange={(e) => setBatchProxySavedId(e.target.value)}>
                          {batchProxySavedList.map((px) => (
                            <option key={px.id} value={px.id}>
                              {px.display}{px.country ? ` (${px.country})` : ""}{px.status === "working" ? " · Alive" : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <p className="hint">{t("No proxies saved in Proxy library yet. Import proxies in the left sidebar Proxies page first.")}</p>
                    )
                  )}

                  {batchProxySameSource === "clear" && (
                    <p className="hint">{t("Clears the proxy on all selected profiles so they connect directly.")}</p>
                  )}
                </div>
              ) : (
                <div className="fade-col">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 550 }}>
                      {t("Proxy info")}
                      <button
                        type="button"
                        className="proxy-help-icon-btn"
                        aria-label={t("Proxy format help")}
                        onMouseEnter={(e) => showBatchProxyHelpTip(e.currentTarget)}
                        onMouseLeave={() => setBatchProxyHelpTip(null)}
                        onFocus={(e) => showBatchProxyHelpTip(e.currentTarget)}
                        onBlur={() => setBatchProxyHelpTip(null)}
                      >
                        <Icon name="help" className="sm" />
                      </button>
                    </span>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                      <span>{t("Protocol type")}</span>
                      <select
                        className="select"
                        value={batchProxyDiffType}
                        onChange={(e) => { setBatchProxyDiffType(e.target.value as ProxyProtocolChoice); resetBatchProxyDiffChecks(); }}
                      >
                        <option value="auto">{t("Auto detect")}</option>
                        <option value="http">HTTP</option>
                        <option value="https">HTTPS</option>
                        <option value="socks5">SOCKS5</option>
                      </select>
                    </label>
                  </div>

                  {/* MoreLogin-style synchronized numbered gutter + per-row click-to-edit inputs */}
                  {(() => {
                    const rawRows = batchProxyDiffInput ? batchProxyDiffInput.split(/\r?\n/) : [];
                    const totalEditorRows = Math.max(selectedProfilesInOrder.length, rawRows.length + 1, 12);
                    const contentHeight = totalEditorRows * 24 + 16;
                    const hasLineStatuses = Object.keys(batchProxyDiffLineChecks).length > 0;
                    return (
                      <div className="morelogin-editor">
                        <div
                          className="morelogin-gutter"
                          ref={batchDiffGutterRef}
                          aria-hidden="true"
                          style={{ height: contentHeight }}
                        >
                          {Array.from({ length: totalEditorRows }, (_, idx) => {
                            const targetProfile = selectedProfilesInOrder[idx];
                            const profileNo = targetProfile
                              ? (numbering.get(targetProfile.id)?.value ?? String(idx + 1)).padStart(2, "0")
                              : "--";
                            return (
                              <div
                                className="morelogin-gutter-row"
                                key={idx}
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  batchDiffRowInputRefs.current[idx]?.focus();
                                }}
                              >
                                <span className="morelogin-gutter-idx">{idx + 1}</span>
                                <span className="morelogin-gutter-no">{profileNo}</span>
                                <span>:</span>
                              </div>
                            );
                          })}
                        </div>
                        <div className="morelogin-lines" style={{ height: contentHeight }}>
                          {Array.from({ length: totalEditorRows }, (_, idx) => (
                            <input
                              key={idx}
                              ref={(el) => { batchDiffRowInputRefs.current[idx] = el; }}
                              type="text"
                              className="morelogin-line-input"
                              spellCheck={false}
                              aria-label={`${t("Proxy info")} #${idx + 1}`}
                              placeholder={idx === 0 && !batchProxyDiffInput ? t("Enter or paste proxies, one per line") : undefined}
                              value={rawRows[idx] ?? ""}
                              onChange={(e) => updateBatchDiffRow(idx, e.target.value)}
                              onPaste={(e) => handleBatchDiffPaste(idx, e)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === "ArrowDown") {
                                  if (idx + 1 < totalEditorRows) {
                                    e.preventDefault();
                                    batchDiffRowInputRefs.current[idx + 1]?.focus();
                                  }
                                } else if (e.key === "ArrowUp") {
                                  if (idx > 0) {
                                    e.preventDefault();
                                    batchDiffRowInputRefs.current[idx - 1]?.focus();
                                  }
                                }
                              }}
                            />
                          ))}
                        </div>
                        {hasLineStatuses && (
                          <div className="morelogin-status-col" style={{ height: contentHeight }}>
                            {Array.from({ length: totalEditorRows }, (_, idx) => {
                              const st = batchProxyDiffLineChecks[idx];
                              return (
                                <div className="morelogin-status-row" key={idx}>
                                  {(st?.status === "queued" || st?.status === "checking") && (
                                    <span
                                      className={`morelogin-line-spinner${st.status === "queued" ? " queued" : ""}`}
                                      aria-label={t("Checking…")}
                                      title={t("Checking…")}
                                    />
                                  )}
                                  {st?.status === "working" && (
                                    <span className="morelogin-line-result ok" title={[st.country, st.ip || t("Alive")].filter(Boolean).join(" · ")}>
                                      {st.country && (
                                        <span className="morelogin-line-geo">
                                          <CountryFlagBadge country={st.country} />
                                          <span className="morelogin-line-cc">{st.country}</span>
                                        </span>
                                      )}
                                      <svg className="morelogin-line-mark ok" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-label={t("Alive")}>
                                        <path d="M3.2 8.4l3.1 3.1L12.8 4.8" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
                                      </svg>
                                    </span>
                                  )}
                                  {st?.status === "failed" && (
                                    <span className="morelogin-line-result fail" title={st.reason || t("Proxy status: Failed")}>
                                      <svg className="morelogin-line-mark fail" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-label={t("Dead")}>
                                        <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
                                      </svg>
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {t("{lines} proxy line(s) · {profiles} selected profile(s)", {
                        lines: batchProxyDiffInput.split(/\r?\n/).filter((l) => l.trim()).length,
                        profiles: selectedProfilesInOrder.length,
                      })}
                    </span>
                    <button type="button" className="btn xs ghost" onClick={() => { setBatchProxyDiffInput(""); resetBatchProxyDiffChecks(); }}>{t("Clear")}</button>
                  </div>

                  <label className="fld">
                    <span>{t("IP lookup channel")}</span>
                    <select
                      className="select"
                      value={batchProxyIpChannel}
                      onChange={(e) => { setBatchProxyIpChannel(e.target.value as IpLookupChannel); resetBatchProxyDiffChecks(); }}
                    >
                      {IP_CHANNEL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </label>

                  <label className="extchk">
                    <input type="checkbox" checked={batchProxySkipDup} onChange={(e) => setBatchProxySkipDup(e.target.checked)} />
                    <span>{t("Skip duplicate proxies")}</span>
                  </label>
                </div>
              )}
            </div>
            <div className="modal-foot">
              {(() => {
                const isDiffTab = batchProxyModifyTab === "different";
                const hasBatchDiffProxy = batchProxyDiffInput.trim().length > 0;
                const checkDisabled = batchProxyModifyBusy || batchProxyModalChecking || (isDiffTab && !hasBatchDiffProxy);
                const checkClassName = isDiffTab
                  ? (hasBatchDiffProxy ? "btn primary" : "btn batch-proxy-check-empty")
                  : "btn ghost";
                return (
                  <button
                    className={checkClassName}
                    type="button"
                    disabled={checkDisabled}
                    onClick={() => void checkModalBatchProxies()}
                  >
                    {batchProxyModalChecking ? t("Checking…") : t("Check proxy")}
                  </button>
                );
              })()}
              <span className="spacer" />
              <button className="btn ghost" type="button" disabled={batchProxyModifyBusy} onClick={() => { setBatchProxyHelpTip(null); resetBatchProxyDiffChecks(); setBatchProxyModifyOpen(false); }}>{t("Cancel")}</button>
              <button className="btn primary" type="button" disabled={batchProxyModifyBusy} onClick={() => void applyBatchProxyModify()}>
                {batchProxyModifyBusy ? t("Applying…") : t("Confirm")}
              </button>
            </div>
          </div>
          {batchProxyModifyTab === "different" && proxyHelpExit.shouldRender && shownProxyHelp && (
            <div
              className={`proxy-format-popover is-${shownProxyHelp!.placement}${proxyHelpExit.isExiting ? " is-exiting" : ""}`}
              role="tooltip"
              style={{
                left: shownProxyHelp!.left,
                width: shownProxyHelp!.width,
                ...(shownProxyHelp!.top !== undefined ? { top: shownProxyHelp!.top } : { bottom: shownProxyHelp!.bottom }),
                ["--arrow-left" as string]: `${shownProxyHelp!.arrowLeft}px`,
              }}
            >
              <div className="proxy-format-popover-head">
                <span className="proxy-format-popover-dot" aria-hidden="true" />
                <span>{t("Only HTTP, HTTPS, SSH, and SOCKS5 proxy types are supported")}</span>
              </div>
              <div className="proxy-format-popover-sub">
                {t("Format (IPv6 host must be enclosed in []):")}
              </div>
              <div className="proxy-format-popover-list">
                <div className="proxy-format-popover-item">
                  {t("1.type://host:port:username:password[refreshURL]")}
                </div>
                <div className="proxy-format-popover-item">
                  {t("2.type://username:password@host:port[refreshURL]")}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {proxyHoverTip && (() => {
        const prof = profiles.find((item) => item.id === proxyHoverTip.id);
        const live = rowProxyChecks[proxyHoverTip.id];
        const saved = prof?.proxyCheck;
        const st = live?.status ?? saved?.status;
        const ip = live?.ip ?? saved?.ip;
        const tipText = !st
          ? t("Click to check proxy")
          : st === "checking"
            ? t("Proxy status: Checking…")
            : st === "working"
              ? `${t("Proxy status: Normal")}${ip ? `\n${ip}` : ""}`
              : st === "unstable"
                ? `${t("Proxy status: Unstable")}${ip ? `\n${ip}` : ""}`
                : t("Proxy status: Failed");
        return (
          <div
            className="morelogin-proxy-float-tip"
            role="tooltip"
            style={{ left: proxyHoverTip.x, top: proxyHoverTip.y }}
          >
            {tipText}
          </div>
        );
      })()}
      {rowActionTip && createPortal(
        <div
          className={`row-action-float-tip ${rowActionTip.placement}`}
          role="tooltip"
          style={{ left: rowActionTip.x, top: rowActionTip.y }}
        >
          {rowActionTip.text}
        </div>,
        document.body,
      )}
      <CreateEphemeralModal
        open={ephemeralCreateOpen}
        burnSecrets={burnSecrets}
        onClose={() => setEphemeralCreateOpen(false)}
        onCreate={async (input) => {
          await createEphemeralSession(input);
          setRosterScope("ephemeral");
          setView("profiles");
          setNotice(input.autoStart ? "临时环境已创建并启动" : "临时环境已创建");
          await refreshEphemeralAndBurn();
        }}
      />
      <CreateBurnSecretModal
        open={burnCreateOpen}
        onClose={() => setBurnCreateOpen(false)}
        onCreate={async (input) => {
          await createBurnSecret(input);
          setRosterScope("burn");
          setView("profiles");
          setNotice("即焚对象已安全存入内存");
          await refreshEphemeralAndBurn();
        }}
      />
      <InjectSecretModal
        state={activeInjectModal}
        runningMainProfiles={profiles.filter((p) => p.running)}
        runningEphemerals={ephemeralSessions.filter((s) => s.status === "RUNNING")}
        availableCookieSecrets={burnSecrets.filter((s) => s.type === "cookie" && s.status === "AVAILABLE")}
        onClose={() => setActiveInjectModal(null)}
        onInject={async (secretId, targetKind, targetId) => {
          await injectBurnSecret(secretId, targetKind, targetId);
          setNotice("即焚 Cookie 已注入目标环境");
          await refreshEphemeralAndBurn();
        }}
      />
      <CleanupReceiptModal
        receipt={activeReceiptModal}
        onClose={() => setActiveReceiptModal(null)}
      />
      <SecretAuditModal
        secret={activeAuditModal?.secret ?? null}
        events={activeAuditModal?.events ?? []}
        onClose={() => setActiveAuditModal(null)}
      />
      <ConfirmDialogHost />
    </div>
    </ProxyStoreContext.Provider>
  );
}

function MoreLoginProxyStatusSvg({ status }: { status: "idle" | "working" | "unstable" | "failed" | "unavailable" }) {
  if (status === "idle") {
    return (
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="7.8" stroke="currentColor" strokeWidth="1.6" />
        <path d="M13.2 7.5A4.3 4.3 0 1 0 14.1 10.9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="10" cy="10" r="1.7" fill="currentColor" />
      </svg>
    );
  }
  if (status === "working") {
    return (
      <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="8.2" stroke="#16a34a" strokeWidth="1.7" />
        <path d="M13.5 7.4A4.6 4.6 0 1 0 14.4 11" stroke="#16a34a" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="10" cy="10" r="1.9" fill="#16a34a" />
      </svg>
    );
  }
  if (status === "unstable") {
    return (
      <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="8.2" stroke="#d97706" strokeWidth="1.7" />
        <path d="M10 6v4.6M10 13.5h.01" stroke="#d97706" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8.2" stroke="#dc2626" strokeWidth="1.7" />
      <path d="M7.3 7.3l5.4 5.4M12.7 7.3l-5.4 5.4" stroke="#dc2626" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  "united states": "US",
  "united states of america": "US",
  "usa": "US",
  "japan": "JP",
  "united kingdom": "GB",
  "great britain": "GB",
  "germany": "DE",
  "france": "FR",
  "singapore": "SG",
  "hong kong": "HK",
  "taiwan": "TW",
  "china": "CN",
  "south korea": "KR",
  "korea": "KR",
  "republic of korea": "KR",
  "netherlands": "NL",
  "russia": "RU",
  "russian federation": "RU",
  "canada": "CA",
  "australia": "AU",
  "vietnam": "VN",
  "turkey": "TR",
  "india": "IN",
  "brazil": "BR",
  "indonesia": "ID",
  "italy": "IT",
  "spain": "ES",
  "sweden": "SE",
  "switzerland": "CH",
  "poland": "PL",
};

function normalizeCountryCode(country?: string): string {
  const raw = (country ?? "").trim();
  if (!raw) return "";
  if (/^[A-Za-z]{2}$/.test(raw)) return raw.toUpperCase();
  const mapped = COUNTRY_NAME_TO_CODE[raw.toLowerCase()];
  if (mapped) return mapped;
  return raw.slice(0, 2).toUpperCase();
}

function CountryFlagBadge({ country }: { country?: string }) {
  const cc = normalizeCountryCode(country);
  if (!cc) return null;
  if (cc === "JP") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#ffffff" />
          <circle cx="7" cy="5" r="2.6" fill="#bc002d" />
        </svg>
      </span>
    );
  }
  if (cc === "US") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#b22234" />
          <path d="M0 1.5h14M0 3.8h14M0 6.1h14M0 8.4h14" stroke="#ffffff" strokeWidth="1.1" />
          <rect width="6.2" height="5.4" fill="#3c3b6e" />
        </svg>
      </span>
    );
  }
  if (cc === "GB" || cc === "UK") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#012169" />
          <path d="M0 0l14 10M14 0L0 10" stroke="#ffffff" strokeWidth="1.8" />
          <path d="M7 0v10M0 5h14" stroke="#ffffff" strokeWidth="2.6" />
          <path d="M7 0v10M0 5h14" stroke="#c8102e" strokeWidth="1.4" />
        </svg>
      </span>
    );
  }
  if (cc === "DE") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="3.4" fill="#111111" />
          <rect y="3.3" width="14" height="3.4" fill="#dd0000" />
          <rect y="6.6" width="14" height="3.4" fill="#ffce00" />
        </svg>
      </span>
    );
  }
  if (cc === "FR") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="4.7" height="10" fill="#002395" />
          <rect x="4.7" width="4.6" height="10" fill="#ffffff" />
          <rect x="9.3" width="4.7" height="10" fill="#ed2939" />
        </svg>
      </span>
    );
  }
  if (cc === "SG") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="5" fill="#ef3340" />
          <rect y="5" width="14" height="5" fill="#ffffff" />
        </svg>
      </span>
    );
  }
  if (cc === "HK" || cc === "CN" || cc === "VN" || cc === "TW" || cc === "TR") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#de2910" />
          <circle cx="4.5" cy="4" r="1.6" fill="#ffde00" />
        </svg>
      </span>
    );
  }
  if (cc === "KR") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#ffffff" />
          <circle cx="7" cy="5" r="2.4" fill="#cd2e3a" />
          <path d="M4.6 5a2.4 2.4 0 0 0 4.8 0z" fill="#0047a0" />
        </svg>
      </span>
    );
  }
  if (cc === "NL" || cc === "RU") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="3.4" fill={cc === "NL" ? "#ae1c28" : "#ffffff"} />
          <rect y="3.3" width="14" height="3.4" fill={cc === "NL" ? "#ffffff" : "#0039a6"} />
          <rect y="6.6" width="14" height="3.4" fill={cc === "NL" ? "#21468b" : "#d52b1e"} />
        </svg>
      </span>
    );
  }
  if (cc === "CA") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="3.5" height="10" fill="#d80621" />
          <rect x="3.5" width="7" height="10" fill="#ffffff" />
          <rect x="10.5" width="3.5" height="10" fill="#d80621" />
          <circle cx="7" cy="5" r="1.8" fill="#d80621" />
        </svg>
      </span>
    );
  }
  if (cc === "AU") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#00008b" />
          <rect width="6.5" height="5" fill="#012169" />
          <path d="M3.25 0v5M0 2.5h6.5" stroke="#ffffff" strokeWidth="1.2" />
          <path d="M3.25 0v5M0 2.5h6.5" stroke="#e4002b" strokeWidth="0.6" />
          <circle cx="10.5" cy="3.2" r="0.9" fill="#ffffff" />
          <circle cx="10.2" cy="7.2" r="1.1" fill="#ffffff" />
        </svg>
      </span>
    );
  }
  if (cc === "IT" || cc === "ES" || cc === "SE" || cc === "CH" || cc === "PL" || cc === "IN" || cc === "BR" || cc === "ID") {
    const tri: Record<string, [string, string, string]> = {
      IT: ["#009246", "#ffffff", "#ce2b37"],
      ES: ["#aa151b", "#f1bf00", "#aa151b"],
      SE: ["#006aa7", "#fecc00", "#006aa7"],
      CH: ["#d52b1e", "#ffffff", "#d52b1e"],
      PL: ["#ffffff", "#ffffff", "#dc143c"],
      IN: ["#ff9933", "#ffffff", "#138808"],
      BR: ["#009c3b", "#ffdf00", "#009c3b"],
      ID: ["#ce1126", "#ce1126", "#ffffff"],
    };
    const [c1, c2, c3] = tri[cc]!;
    if (cc === "IT") {
      return (
        <span className="morelogin-flag">
          <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
            <rect width="4.7" height="10" fill={c1} />
            <rect x="4.7" width="4.6" height="10" fill={c2} />
            <rect x="9.3" width="4.7" height="10" fill={c3} />
          </svg>
        </span>
      );
    }
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="3.4" fill={c1} />
          <rect y="3.3" width="14" height="3.4" fill={c2} />
          <rect y="6.6" width="14" height="3.4" fill={c3} />
        </svg>
      </span>
    );
  }
  return <span className="morelogin-flag">{cc.slice(0, 2)}</span>;
}

const rootElement = document.getElementById("root")!;
// The desktop shell opens outside links itself, from its allowlist. Its shell plugin also listens on
// <body>: it cancels the click and asks for a command that MlioNix does not grant, so the link does
// nothing. Stop the click here, so every outside link takes the allowlist path.
document.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});
rootElement.addEventListener("click", (event) => {
  if (event.target instanceof Element && event.target.closest('a[target="_blank"]')) event.stopPropagation();
});
const root = createRoot(rootElement);
root.render(
  <I18nProvider>
    <App />
  </I18nProvider>
);
