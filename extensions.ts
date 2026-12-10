/**
 * Per-profile browser extensions. An uploaded .zip/.crx is extracted under the
 * extensions data root; at launch the assigned extensions are passed to
 * CloakBrowser via --load-extension (unpacked). The SQLite `extensions` table
 * (see store.ts) is the registry; the files live on disk here.
 */

import { join, resolve, sep, extname } from "node:path";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, statSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extractZipTo, parseArchive, zipEntries } from "./unzip.ts";

export const DEFAULT_EXTENSIONS_ROOT = "extensions";

const EXTENSION_ID = /^[a-p]{32}$/;
const WEB_STORE_DOWNLOAD_URL = "https://clients2.google.com/service/update2/crx";
const WEB_STORE_PRODUCT_VERSION = "9999.0.0.0";

export type ExtensionFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Extract an extension ID from a bare ID or an official Chrome Web Store detail URL. */
export function parseWebStoreExtensionId(source: string): string {
  const value = source.trim();
  if (EXTENSION_ID.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") throw new Error();
    const parts = url.pathname.split("/").filter(Boolean);
    const current = url.hostname === "chromewebstore.google.com"
      && parts[0] === "detail"
      && (parts.length === 2 || parts.length === 3);
    const legacy = url.hostname === "chrome.google.com"
      && parts[0] === "webstore"
      && parts[1] === "detail"
      && (parts.length === 3 || parts.length === 4);
    const id = parts.at(-1) ?? "";
    if ((current || legacy) && EXTENSION_ID.test(id)) return id;
  } catch {}
  throw new Error("enter a Chrome Web Store extension URL or 32-character ID");
}

function webStoreDownloadUrl(id: string): string {
  const url = new URL(WEB_STORE_DOWNLOAD_URL);
  url.searchParams.set("response", "redirect");
  url.searchParams.set("prodversion", WEB_STORE_PRODUCT_VERSION);
  url.searchParams.set("acceptformat", "crx2,crx3");
  url.searchParams.set("x", `id=${id}&uc`);
  return url.toString();
}

/**
 * The directory to hand to --load-extension: the one containing manifest.json.
 * Zips are sometimes flat (manifest at root) and sometimes wrap a single folder
 * (manifest one level down) — handle both. Returns null if no manifest is found.
 */
export function findManifestDir(root: string): string | null {
  if (existsSync(join(root, "manifest.json"))) return root;
  let only: string | null = null;
  for (const entry of readdirSync(root)) {
    const sub = join(root, entry);
    try {
      if (statSync(sub).isDirectory() && existsSync(join(sub, "manifest.json"))) {
        if (only) return null; // ambiguous: more than one candidate
        only = sub;
      }
    } catch {}
  }
  return only;
}

/** Derive a 32-char Chrome extension ID (`a`..`p`) from a raw digest or SPKI key. */
function digestToChromiumId(bytes: Uint8Array): string {
  const digest = createHash("sha256").update(bytes).digest();
  return [...digest.subarray(0, 16)]
    .map((b) => String.fromCharCode(97 + (b >> 4), 97 + (b & 15)))
    .join("");
}

/** Derive Chrome's 32-char extension ID from a base64 `manifest.key` string. */
export function computeChromiumExtensionIdFromKey(manifestKeyBase64: string): string {
  try {
    const raw = Buffer.from(manifestKeyBase64.trim(), "base64");
    if (!raw.length) return "";
    return digestToChromiumId(new Uint8Array(raw));
  } catch {
    return "";
  }
}

/**
 * Derive Chrome's unpacked extension ID from its directory path, matching
 * Chromium's `ExtensionId` generation (UTF-16LE normalized path on Windows,
 * UTF-8 normalized path on POSIX).
 */
export function computeChromiumExtensionIdFromPath(loadDir: string): string {
  let normalized = resolve(loadDir);
  if (process.platform === "win32") {
    normalized = normalized.replace(/^[a-z]:/, (m) => m.toUpperCase());
    return digestToChromiumId(new Uint8Array(Buffer.from(normalized, "utf16le")));
  }
  return digestToChromiumId(new Uint8Array(Buffer.from(normalized, "utf8")));
}

function resolveManifestMessage(dir: string, raw: unknown, defaultLocale = ""): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return "";
  if (!value.startsWith("__MSG_")) return value;
  const messageKey = /^__MSG_(.+)__$/.exec(value)?.[1];
  if (!messageKey) return "";
  const locales: string[] = [];
  for (const loc of ["zh_CN", "zh", defaultLocale.trim(), "en", "en_US"]) {
    if (loc && /^[a-zA-Z0-9_-]+$/.test(loc) && !locales.includes(loc)) locales.push(loc);
  }
  for (const locale of locales) {
    try {
      const p = join(dir, "_locales", locale, "messages.json");
      if (!existsSync(p)) continue;
      const messages = JSON.parse(readFileSync(p, "utf8"));
      const localized = typeof messages?.[messageKey]?.message === "string"
        ? messages[messageKey].message.trim()
        : "";
      if (localized) return localized;
    } catch {}
  }
  return "";
}

function safeContainedPath(rootDir: string, relPath: string): string | undefined {
  const clean = relPath.replace(/^[/\\]+/, "");
  if (!clean) return undefined;
  const base = resolve(rootDir);
  const target = resolve(base, clean);
  if (target !== base && !target.startsWith(base.endsWith(sep) ? base : base + sep)) return undefined;
  return existsSync(target) && statSync(target).isFile() ? target : undefined;
}

function pickManifestIconRel(manifest: any): string | undefined {
  const candidates = [manifest?.icons, manifest?.action?.default_icon, manifest?.browser_action?.default_icon];
  for (const item of candidates) {
    if (!item) continue;
    if (typeof item === "string" && item.trim()) return item.trim();
    if (typeof item === "object" && !Array.isArray(item)) {
      const entries = Object.entries(item)
        .filter(([, v]) => typeof v === "string" && v.trim())
        .sort((a, b) => (Number(b[0]) || 0) - (Number(a[0]) || 0));
      if (entries.length) return String(entries[0]![1]).trim();
    }
  }
  return undefined;
}

function iconMimeForPath(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".svg": return "image/svg+xml";
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".webp": return "image/webp";
    case ".ico": return "image/x-icon";
    default: return "image/png";
  }
}

export interface ExtensionManifestMeta {
  name: string;
  version: string;
  description: string;
  chromiumId?: string;
  iconPath?: string;
}

/** Read display name, version, description, icon path, and Chromium ID from an unpacked manifest.json. */
export function readManifestMeta(dir: string, fallback: string): ExtensionManifestMeta {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    const locale = typeof manifest.default_locale === "string" ? manifest.default_locale.trim() : "";
    const name = resolveManifestMessage(dir, manifest.name, locale) || fallback;
    const version = typeof manifest.version === "string" ? manifest.version.trim() : "";
    const description = resolveManifestMessage(dir, manifest.description, locale);
    const keyId = typeof manifest.key === "string" ? computeChromiumExtensionIdFromKey(manifest.key) : "";
    const chromiumId = keyId || computeChromiumExtensionIdFromPath(dir);
    const iconRel = pickManifestIconRel(manifest);
    const iconPath = iconRel ? safeContainedPath(dir, iconRel) : undefined;
    return { name, version, description, chromiumId, ...(iconPath ? { iconPath } : {}) };
  } catch {
    return { name: fallback, version: "", description: "", chromiumId: computeChromiumExtensionIdFromPath(dir) };
  }
}

/** Read the extension's display name from its manifest, falling back to `fallback`. */
export function readManifestName(dir: string, fallback: string): string {
  return readManifestMeta(dir, fallback).name;
}

/** Inspect a Firefox signed `.xpi` archive to read version, description, and icon bytes. */
export async function readFirefoxAddonMeta(
  xpiPath: string,
  fallback: string,
): Promise<{ name: string; version: string; description: string; iconBytes?: Uint8Array; iconMime?: string }> {
  try {
    const bytes = new Uint8Array(readFileSync(xpiPath));
    let manifest: any = null;
    const entryMap = new Map<string, () => Promise<Uint8Array>>();
    for await (const entry of zipEntries(bytes)) {
      entryMap.set(entry.name.replace(/^\/+/, ""), entry.bytes);
      if (entry.name === "manifest.json") {
        manifest = JSON.parse(new TextDecoder().decode(await entry.bytes()));
      }
    }
    if (!manifest) return { name: fallback, version: "", description: "" };
    const locale = typeof manifest.default_locale === "string" ? manifest.default_locale.trim() : "";
    const resolveFromZip = async (raw: unknown): Promise<string> => {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (!value) return "";
      if (!value.startsWith("__MSG_")) return value;
      const key = /^__MSG_(.+)__$/.exec(value)?.[1];
      if (!key) return "";
      for (const loc of ["zh_CN", "zh", locale, "en", "en_US"]) {
        if (!loc || !/^[a-zA-Z0-9_-]+$/.test(loc)) continue;
        const getter = entryMap.get(`_locales/${loc}/messages.json`);
        if (!getter) continue;
        try {
          const msgs = JSON.parse(new TextDecoder().decode(await getter()));
          const msg = typeof msgs?.[key]?.message === "string" ? msgs[key].message.trim() : "";
          if (msg) return msg;
        } catch {}
      }
      return "";
    };
    const name = (await resolveFromZip(manifest.name)) || fallback;
    const version = typeof manifest.version === "string" ? manifest.version.trim() : "";
    const description = await resolveFromZip(manifest.description);
    const iconRel = pickManifestIconRel(manifest)?.replace(/^[/\\]+/, "");
    const iconGetter = iconRel ? entryMap.get(iconRel) : undefined;
    if (iconGetter && iconRel) {
      return {
        name,
        version,
        description,
        iconBytes: await iconGetter(),
        iconMime: iconMimeForPath(iconRel),
      };
    }
    return { name, version, description };
  } catch {
    return { name: fallback, version: "", description: "" };
  }
}

/** Read raw icon bytes + MIME type for an installed Chromium or Firefox extension. */
export async function readExtensionIcon(
  loadDir: string,
  isFirefox: boolean,
): Promise<{ bytes: Uint8Array; mime: string } | null> {
  if (!loadDir || !existsSync(loadDir)) return null;
  if (isFirefox) {
    const meta = await readFirefoxAddonMeta(loadDir, "");
    return meta.iconBytes ? { bytes: meta.iconBytes, mime: meta.iconMime ?? "image/png" } : null;
  }
  const meta = readManifestMeta(loadDir, "");
  if (!meta.iconPath || !existsSync(meta.iconPath)) return null;
  return { bytes: new Uint8Array(readFileSync(meta.iconPath)), mime: iconMimeForPath(meta.iconPath) };
}

export interface InstalledExtension {
  /** Directory passed to --load-extension (contains manifest.json). */
  loadDir: string;
  name: string;
  extensionId?: string;
  version?: string;
  description?: string;
  chromiumId?: string;
}

/** Compare dotted numeric extension versions (`1` if a > b, `-1` if a < b, `0` if equal). */
export function compareExtensionVersions(a: string, b: string): number {
  const ta = a.trim();
  const tb = b.trim();
  if (ta === tb) return 0;
  const pa = ta.split(".").map((n) => parseInt(n, 10));
  const pb = tb.split(".").map((n) => parseInt(n, 10));
  if (pa.some(Number.isNaN) || pb.some(Number.isNaN)) {
    return ta > tb ? 1 : -1;
  }
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

/**
 * Install an uploaded extension archive into `<root>/<id>/` and return where to
 * load it from plus its manifest name. Throws if the archive has no manifest.
 */
export async function installExtension(
  bytes: Uint8Array,
  id: string,
  fallbackName: string,
  root = DEFAULT_EXTENSIONS_ROOT,
): Promise<InstalledExtension> {
  const dest = resolve(root, id); // absolute, so --load-extension works from any cwd
  const archive = parseArchive(bytes);
  rmSync(dest, { recursive: true, force: true }); // clean any partial prior attempt
  try {
    await extractZipTo(archive.zip, dest);
    const loadDir = findManifestDir(dest);
    if (!loadDir) throw new Error("no manifest.json found in the uploaded extension");
    if (archive.manifestKey) {
      const manifestPath = join(loadDir, "manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.key = archive.manifestKey;
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    }
    const meta = readManifestMeta(loadDir, fallbackName);
    return {
      loadDir,
      name: meta.name,
      version: meta.version,
      description: meta.description,
      chromiumId: archive.extensionId ?? meta.chromiumId,
      ...(archive.extensionId ? { extensionId: archive.extensionId } : {}),
    };
  } catch (error) {
    rmSync(dest, { recursive: true, force: true });
    throw error;
  }
}

/** Download and install a public Chrome Web Store extension as unpacked files. */
export async function installWebStoreExtension(
  source: string,
  root = DEFAULT_EXTENSIONS_ROOT,
  fetcher: ExtensionFetch = fetch,
): Promise<InstalledExtension & { id: string }> {
  const id = parseWebStoreExtensionId(source);
  const response = await fetcher(webStoreDownloadUrl(id), { redirect: "follow" });
  if (!response.ok) throw new Error(`Chrome Web Store download failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const archive = parseArchive(bytes);
  if (!archive.extensionId) throw new Error("Chrome Web Store returned an unsigned extension archive");
  if (archive.extensionId !== id) throw new Error("downloaded extension identity does not match the requested Chrome Web Store ID");
  const installed = await installExtension(bytes, id, id, root);
  return { id, ...installed, chromiumId: id };
}

export interface ExtensionUpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
}

/** Check Chrome Web Store for a newer version of an installed extension ID without altering disk files. */
export async function checkWebStoreUpdate(
  id: string,
  currentVersion: string,
  fetcher: ExtensionFetch = fetch,
): Promise<ExtensionUpdateCheckResult> {
  const safeId = parseWebStoreExtensionId(id);
  const response = await fetcher(webStoreDownloadUrl(safeId), { redirect: "follow" });
  if (!response.ok) throw new Error(`Chrome Web Store lookup failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const archive = parseArchive(bytes);
  if (!archive.extensionId || archive.extensionId !== safeId) {
    throw new Error("downloaded extension identity does not match the requested Chrome Web Store ID");
  }
  let latestVersion = "";
  for await (const entry of zipEntries(archive.zip)) {
    const clean = entry.name.replace(/^\/+/, "");
    if (clean === "manifest.json" || /^[^/]+\/manifest\.json$/.test(clean)) {
      try {
        const manifest = JSON.parse(new TextDecoder().decode(await entry.bytes()));
        if (typeof manifest.version === "string" && manifest.version.trim()) {
          latestVersion = manifest.version.trim();
          break;
        }
      } catch {}
    }
  }
  if (!latestVersion) throw new Error("unable to read version from Chrome Web Store package");
  const cur = currentVersion.trim();
  const hasUpdate = !cur || compareExtensionVersions(latestVersion, cur) > 0;
  return { currentVersion: cur, latestVersion, hasUpdate };
}

// Firefox add-on IDs are `name@domain` or `{uuid}`. Chrome IDs never contain `@` or braces,
// so an assignment's engine follows from the ID alone, also on devices without the add-on.
const FIREFOX_ADDON_ID = /^(?:[a-z0-9._+-]*@[a-z0-9._-]+|\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\})$/i;
const AMO_API = "https://addons.mozilla.org/api/v5/addons/addon/";

export function isFirefoxAddonId(id: string): boolean {
  return FIREFOX_ADDON_ID.test(id);
}

/** Extract the add-on slug from an addons.mozilla.org detail URL. */
export function parseAmoSlug(source: string): string {
  try {
    const url = new URL(source.trim());
    const parts = url.pathname.split("/").filter(Boolean);
    const at = parts.indexOf("addon");
    const slug = at >= 0 ? parts[at + 1] ?? "" : "";
    if (url.protocol === "https:" && url.hostname === "addons.mozilla.org" && parts.includes("firefox") && /^[\w.@{}%-]+$/.test(slug)) {
      return decodeURIComponent(slug);
    }
  } catch {}
  throw new Error("enter an addons.mozilla.org add-on URL");
}

export function isAmoSource(source: string): boolean {
  try { return new URL(source.trim()).hostname === "addons.mozilla.org"; } catch { return false; }
}

/**
 * Store a signed Firefox add-on as `<root>/<id>/<id>.xpi`; the launcher copies it into each
 * assigned profile's extensions folder. `knownId` comes from addons.mozilla.org, whose signed
 * files may carry the ID only in their signature. Uploads must name their ID in manifest.json.
 */
export async function installFirefoxAddon(
  bytes: Uint8Array,
  fallbackName: string,
  root = DEFAULT_EXTENSIONS_ROOT,
  knownId?: string,
): Promise<InstalledExtension & { id: string }> {
  let manifest: any = null;
  let signed = false;
  for await (const entry of zipEntries(bytes)) {
    if (entry.name === "manifest.json") manifest = JSON.parse(new TextDecoder().decode(await entry.bytes()));
    if (/^META-INF\/mozilla\.rsa$/i.test(entry.name)) signed = true;
  }
  if (!manifest) throw new Error("no manifest.json found in the add-on");
  if (!signed) throw new Error("this add-on is not signed by Mozilla; install it from its addons.mozilla.org link");
  const gecko = manifest.browser_specific_settings?.gecko ?? manifest.applications?.gecko;
  const id = knownId ?? (typeof gecko?.id === "string" ? gecko.id : "");
  if (!id) throw new Error("this add-on file has no ID; install it from its addons.mozilla.org link");
  if (!isFirefoxAddonId(id)) throw new Error("this add-on has an invalid ID");
  const dir = resolve(root, id);
  const loadDir = join(dir, `${id}.xpi`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(loadDir, bytes);
  const meta = await readFirefoxAddonMeta(loadDir, fallbackName);
  return {
    id,
    loadDir,
    name: meta.name,
    ...(meta.version ? { version: meta.version } : {}),
    ...(meta.description ? { description: meta.description } : {}),
  };
}

/** Check addons.mozilla.org for the latest signed version of a Firefox add-on. */
export async function checkAmoUpdate(
  sourceOrId: string,
  currentVersion: string,
  fetcher: ExtensionFetch = fetch,
): Promise<ExtensionUpdateCheckResult> {
  const key = sourceOrId.includes("addons.mozilla.org") ? parseAmoSlug(sourceOrId) : sourceOrId.trim();
  const response = await fetcher(`${AMO_API}${encodeURIComponent(key)}/`);
  if (!response.ok) throw new Error(`addons.mozilla.org lookup failed (${response.status})`);
  const addon = (await response.json()) as any;
  const latestVersion = typeof addon?.current_version?.version === "string" ? addon.current_version.version.trim() : "";
  if (!latestVersion) throw new Error("unable to determine latest version from addons.mozilla.org");
  const cur = currentVersion.trim();
  const hasUpdate = !cur || compareExtensionVersions(latestVersion, cur) > 0;
  return { currentVersion: cur, latestVersion, hasUpdate };
}

/** Overwrite-upgrade a locally uploaded extension (.zip/.crx or .xpi) under `<root>/<id>/`. */
export async function upgradeLocalExtension(
  id: string,
  bytes: Uint8Array,
  fallbackName: string,
  expectFirefox: boolean,
  root = DEFAULT_EXTENSIONS_ROOT,
): Promise<InstalledExtension> {
  if (expectFirefox) {
    let manifest: any = null;
    let signed = false;
    for await (const entry of zipEntries(bytes)) {
      if (entry.name === "manifest.json") manifest = JSON.parse(new TextDecoder().decode(await entry.bytes()));
      if (/^META-INF\/mozilla\.rsa$/i.test(entry.name)) signed = true;
    }
    if (!manifest) throw new Error("no manifest.json found in the add-on");
    if (!signed) throw new Error("this add-on is not signed by Mozilla; install it from its addons.mozilla.org link");
    const gecko = manifest.browser_specific_settings?.gecko ?? manifest.applications?.gecko;
    const pkgId = typeof gecko?.id === "string" ? gecko.id : "";
    if (pkgId && pkgId !== id) throw new Error("the uploaded add-on ID does not match the selected add-on");
    const dir = resolve(root, id);
    const loadDir = join(dir, `${id}.xpi`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(loadDir, bytes);
    const meta = await readFirefoxAddonMeta(loadDir, fallbackName);
    return { loadDir, name: meta.name, version: meta.version, description: meta.description };
  }
  return installExtension(bytes, id, fallbackName, root);
}

/** Download and store the current signed version of an addons.mozilla.org add-on. */
export async function installAmoAddon(
  source: string,
  root = DEFAULT_EXTENSIONS_ROOT,
  fetcher: ExtensionFetch = fetch,
): Promise<InstalledExtension & { id: string }> {
  const slug = parseAmoSlug(source);
  const response = await fetcher(`${AMO_API}${encodeURIComponent(slug)}/`);
  if (!response.ok) throw new Error(`addons.mozilla.org lookup failed (${response.status})`);
  const addon = await response.json() as any;
  const file = addon?.current_version?.file;
  if (addon?.type !== "extension" || typeof addon.guid !== "string" || typeof file?.url !== "string") {
    throw new Error("addons.mozilla.org has no installable extension at this link");
  }
  const download = await fetcher(file.url, { redirect: "follow" });
  if (!download.ok) throw new Error(`addons.mozilla.org download failed (${download.status})`);
  const bytes = new Uint8Array(await download.arrayBuffer());
  const expected = typeof file.hash === "string" && file.hash.startsWith("sha256:") ? file.hash.slice(7) : "";
  if (!expected || createHash("sha256").update(bytes).digest("hex") !== expected) {
    throw new Error("the downloaded add-on does not match addons.mozilla.org");
  }
  const names = addon.name && typeof addon.name === "object" ? addon.name : {};
  const name = names["en-US"] ?? names[addon.default_locale] ?? Object.values(names)[0] ?? slug;
  return installFirefoxAddon(bytes, String(name), root, addon.guid);
}

/** Remove an installed extension's files. `id` must be the install id (a path segment). */
export function removeExtensionFiles(id: string, root = DEFAULT_EXTENSIONS_ROOT): void {
  if (!id || id.includes("/") || id.includes("\\") || id.includes("..")) return; // never escape root
  rmSync(resolve(root, id), { recursive: true, force: true });
}
