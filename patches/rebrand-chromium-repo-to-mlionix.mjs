#!/usr/bin/env bun
/**
 * Automated Chromium 155 fork/patch-repo rebrand & MlioNix patch installer.
 *
 * Usage:
 *   bun patches/rebrand-chromium-repo-to-mlionix.mjs <path-to-chromium-patch-repo> [--dry-run]
 *
 * What it does:
 *   1. Replaces every legacy AliasMode trace across patches, sources, workflows, and scripts:
 *      - "AliasMode Chromium"               -> "MlioNix Chrome"
 *      - "AliasMode Firefox voice manifest" -> "MlioNix Firefox voice manifest"
 *      - "aliasmode-window-label"           -> "mlionix-window-label"
 *      - "aliasmode-keep-alive"             -> "mlionix-keep-alive"
 *      - "aliasmode/" (font/data asset dir) -> "mlionix/"
 *      - Remaining AliasMode / aliasmode brand strings in code/patch/branding/CI files
 *        (while preserving https://github.com/aliasmode/... remote clone/fetch URLs unless needed,
 *        and reporting any remaining matches explicitly at the end).
 *   2. Copies the 4 MlioNix Chromium 155 patches from patches/ into the target patch directory:
 *      - chromium-155-mlionix-branding.patch         (MlioNix / MlioNix Chrome branding)
 *      - chromium-155-mlionix-hide-omnibox-brand.patch (remove left chrome:// brand chip)
 *      - chromium-155-mlionix-toolbar-no.patch       (--mlionix-toolbar-no badge)
 *      - chromium-155-mlionix-ui-locale.patch        (--mlionix-ui-locale zero-leak UI locale)
 *   3. Removes any stale chromium-155-mlionix-omnibox-label.patch (replaces it with hide-omnibox-brand).
 *   4. Registers the active MlioNix patches in the target repo's `series` file (if present).
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import process from "node:process";

const PATCHES_TO_INSTALL = [
  "chromium-155-mlionix-branding.patch",
  "chromium-155-mlionix-hide-omnibox-brand.patch",
  "chromium-155-mlionix-toolbar-no.patch",
  "chromium-155-mlionix-ui-locale.patch",
];

const OBSOLETE_PATCHES = [
  "chromium-155-mlionix-omnibox-label.patch",
];

const TEXT_EXTENSIONS = new Set([
  ".patch",
  ".diff",
  ".cc",
  ".cpp",
  ".c",
  ".h",
  ".hpp",
  ".mm",
  ".gn",
  ".gni",
  ".grd",
  ".grdp",
  ".xtb",
  ".json",
  ".py",
  ".sh",
  ".ps1",
  ".yml",
  ".yaml",
  ".toml",
  ".md",
  ".txt",
  ".in",
  ".rc",
]);

const TEXT_FILENAMES = new Set([
  "BRANDING",
  "series",
  "Makefile",
  "Dockerfile",
  ".gitignore",
]);

/** @param {string} filePath */
function isTextCandidate(filePath) {
  const name = basename(filePath);
  if (TEXT_FILENAMES.has(name)) return true;
  return TEXT_EXTENSIONS.has(extname(name).toLowerCase());
}

/** @param {string} dir @param {string[]} out */
function walkFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === "node_modules" || name === "out") continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

/**
 * Replace AliasMode branding/identifiers while preserving external GitHub clone URLs.
 * @param {string} content
 */
function transformContent(content) {
  /** @type {string[]} */
  const stashedUrls = [];
  let next = content.replace(/https?:\/\/github\.com\/aliasmode\/[^\s'")`">]+/gi, (url) => {
    const idx = stashedUrls.push(url) - 1;
    return `__MLIONIX_PRESERVED_URL_${idx}__`;
  });

  next = next
    .replace(/AliasMode\s+Chromium/g, "MlioNix Chrome")
    .replace(/aliasmode\s+chromium/gi, "MlioNix Chrome")
    .replace(/AliasMode\s+Firefox\s+voice\s+manifest/gi, "MlioNix Firefox voice manifest")
    .replace(/aliasmode-window-label/g, "mlionix-window-label")
    .replace(/aliasmode-keep-alive/g, "mlionix-keep-alive")
    .replace(/aliasmode-chromium/g, "mlionix-chrome")
    .replace(/\baliasmode\//g, "mlionix/")
    .replace(/\bcom\.aliasmode\./g, "com.mlionix.")
    .replace(/AliasMode/g, "MlioNix")
    .replace(/\baliasmode\b/g, "mlionix")
    .replace(/ALIASMODE/g, "MLIONIX");

  next = next.replace(/__MLIONIX_PRESERVED_URL_(\d+)__/g, (_, i) => stashedUrls[Number(i)] ?? "");
  return next;
}

/** @param {string} repoRoot @param {string[]} files */
function findSeriesFile(repoRoot, files) {
  const candidates = files.filter((f) => basename(f) === "series");
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.length - b.length);
  const patchesSeries = candidates.find((c) => c.toLowerCase().includes(join("patches", "series").toLowerCase()));
  return patchesSeries ?? candidates[0] ?? null;
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const targetArg = args.find((a) => !a.startsWith("-"));
  if (!targetArg) {
    console.error("Usage: bun patches/rebrand-chromium-repo-to-mlionix.mjs <target-repo-dir> [--dry-run]");
    process.exit(1);
  }

  const repoRoot = resolve(targetArg);
  if (!existsSync(repoRoot) || !statSync(repoRoot).isDirectory()) {
    console.error(`Target directory does not exist: ${repoRoot}`);
    process.exit(1);
  }

  const sourcePatchesDir = dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
  const files = walkFiles(repoRoot);
  /** @type {string[]} */
  const modifiedFiles = [];

  for (const file of files) {
    if (!isTextCandidate(file)) continue;
    const raw = readFileSync(file, "utf8");
    const updated = transformContent(raw);
    if (updated !== raw) {
      modifiedFiles.push(relative(repoRoot, file));
      if (!dryRun) writeFileSync(file, updated, "utf8");
    }
  }

  const refreshedFiles = dryRun ? files : walkFiles(repoRoot);
  const seriesPath = findSeriesFile(repoRoot, refreshedFiles);
  const targetPatchSubdir = seriesPath
    ? join(dirname(seriesPath), "mlionix")
    : existsSync(join(repoRoot, "patches"))
      ? join(repoRoot, "patches", "mlionix")
      : join(repoRoot, "mlionix-patches");

  if (!dryRun) mkdirSync(targetPatchSubdir, { recursive: true });

  /** @type {string[]} */
  const removedPatches = [];
  for (const file of refreshedFiles) {
    const base = basename(file);
    if (OBSOLETE_PATCHES.includes(base)) {
      removedPatches.push(relative(repoRoot, file));
      if (!dryRun) rmSync(file, { force: true });
    }
  }

  /** @type {string[]} */
  const copiedPatches = [];
  for (const patchName of PATCHES_TO_INSTALL) {
    const src = join(sourcePatchesDir, patchName);
    if (!existsSync(src)) {
      console.error(`Missing source patch: ${src}`);
      process.exit(1);
    }
    const dst = join(targetPatchSubdir, patchName);
    copiedPatches.push(relative(repoRoot, dst));
    if (!dryRun) copyFileSync(src, dst);
  }

  let seriesUpdated = false;
  if (seriesPath) {
    const seriesDir = dirname(seriesPath);
    const rawSeries = readFileSync(seriesPath, "utf8");
    const lines = rawSeries
      .split(/\r?\n/)
      .filter((line) => !OBSOLETE_PATCHES.some((obs) => line.includes(obs)));

    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();

    for (const patchName of PATCHES_TO_INSTALL) {
      const relPatch = relative(seriesDir, join(targetPatchSubdir, patchName)).replace(/\\/g, "/");
      if (!lines.some((line) => line.trim() === relPatch || line.endsWith(`/${patchName}`) || line.trim() === patchName)) {
        lines.push(relPatch);
      }
    }
    const nextSeries = `${lines.join("\n")}\n`;
    if (nextSeries !== rawSeries) {
      seriesUpdated = true;
      if (!dryRun) writeFileSync(seriesPath, nextSeries, "utf8");
    }
  }

  /** @type {Array<{ file: string; line: number; preview: string }>} */
  const remainingHits = [];
  const auditFiles = dryRun ? files : walkFiles(repoRoot);
  for (const file of auditFiles) {
    if (!isTextCandidate(file)) continue;
    const content = dryRun ? transformContent(readFileSync(file, "utf8")) : readFileSync(file, "utf8");
    const fileLines = content.split(/\r?\n/);
    fileLines.forEach((line, idx) => {
      const stripped = line.replace(/https?:\/\/github\.com\/aliasmode\/[^\s'")`">]+/gi, "");
      if (/aliasmode/i.test(stripped)) {
        remainingHits.push({
          file: relative(repoRoot, file),
          line: idx + 1,
          preview: stripped.trim().slice(0, 100),
        });
      }
    });
  }

  console.log(JSON.stringify({
    dryRun,
    repoRoot,
    modifiedFilesCount: modifiedFiles.length,
    modifiedFiles,
    removedObsoletePatches: removedPatches,
    installedPatches: copiedPatches,
    seriesPath: seriesPath ? relative(repoRoot, seriesPath) : null,
    seriesUpdated,
    remainingNonUrlAliasModeHits: remainingHits,
  }, null, 2));
}

main();
