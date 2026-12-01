/**
 * F6: Windows Taskbar Numbered Badge Icon Generator & Native Win32 HWND Applier.
 *
 * Generates a MoreLogin-style multi-size (16, 24, 32, 48, 64) 32-bit BGRA .ico
 * badge with the profile's display number ("01", "26", "150", etc.) on top and
 * the browser emblem below, then compiles (once, cached on disk) a tiny 8 KB
 * native Win32 GUI-subsystem helper via Windows' built-in .NET Framework csc.exe
 * to apply both IPropertyStore (24-byte x64 PROPVARIANT: clear + commit + set
 * RelaunchIconResource & AppUserModelID) and SetClassLongPtrW / WM_SETICON on
 * the launched browser's top-level HWND(s).
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Format a profile display number like MoreLogin: 1 -> "01", 26 -> "26", 150 -> "150". */
export function formatBadgeNumber(displayNo: string | number | null | undefined): string {
  const raw = String(displayNo ?? "").trim();
  if (!raw) return "00";
  if (/^\d+$/.test(raw) && raw.length === 1) return `0${raw}`;
  return raw.slice(0, 4);
}

/**
 * Analytical Signed Distance Field (SDF) geometric sans-serif numerals ('0'-'9').
 * Coordinates live in normalized glyph space: x in [0, 0.66], y in [0, 1.0].
 * Smooth circular/elliptical arcs and straight segments eliminate all 7x11 bitmap
 * stair-stepping and stay razor-sharp across 16px-128px at any Windows DPI scale.
 */
const GLYPH_WIDTH = 0.66;

function sdSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp01((pax * bax + pay * bay) / (bax * bax + bay * bay || 1));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

/**
 * Distance to an elliptical arc centered at (cx, cy) with radii (rx, ry),
 * sweeping clockwise from startDeg to endDeg (screen coords: 0 = right, 90 = down, -90 = up).
 * Sampled analytically via polyline/exact angular projection (fast and exact to <0.002).
 */
function sdEllipticalArc(
  px: number,
  py: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startDeg: number,
  endDeg: number,
): number {
  const toRad = Math.PI / 180;
  const a0 = startDeg * toRad;
  const a1 = endDeg * toRad;
  const steps = Math.max(8, Math.ceil(Math.abs(endDeg - startDeg) / 15));
  let minD = 1e9;
  let prevX = cx + Math.cos(a0) * rx;
  let prevY = cy + Math.sin(a0) * ry;
  for (let i = 1; i <= steps; i++) {
    const t = a0 + ((a1 - a0) * i) / steps;
    const nx = cx + Math.cos(t) * rx;
    const ny = cy + Math.sin(t) * ry;
    const d = sdSegment(px, py, prevX, prevY, nx, ny);
    if (d < minD) minD = d;
    prevX = nx;
    prevY = ny;
  }
  return minD;
}

/** Return unsigned distance to the skeleton centerline of a modern geometric sans-serif digit. */
function digitSkeletonDist(ch: string, x: number, y: number): number {
  switch (ch) {
    case "0": {
      // Smooth rounded stadium/oval (Inter / SF Pro style tabular 0)
      const d = roundedRectSdf(x, y, 0.33, 0.50, 0.235, 0.405, 0.23);
      return Math.abs(d);
    }
    case "1": {
      // Clean vertical stem with sleek modern angled top beak (no clunky wide serif)
      const stem = sdSegment(x, y, 0.37, 0.11, 0.37, 0.90);
      const beak = sdSegment(x, y, 0.37, 0.11, 0.18, 0.25);
      return Math.min(stem, beak);
    }
    case "2": {
      const topArc = sdEllipticalArc(x, y, 0.33, 0.30, 0.23, 0.205, -165, 32);
      const diag = sdSegment(x, y, 0.525, 0.41, 0.11, 0.895);
      const base = sdSegment(x, y, 0.11, 0.895, 0.56, 0.895);
      return Math.min(topArc, diag, base);
    }
    case "3": {
      const topArc = sdEllipticalArc(x, y, 0.32, 0.295, 0.215, 0.20, -155, 88);
      const mid = sdSegment(x, y, 0.27, 0.495, 0.33, 0.495);
      const botArc = sdEllipticalArc(x, y, 0.32, 0.70, 0.235, 0.205, -88, 160);
      return Math.min(topArc, mid, botArc);
    }
    case "4": {
      const diag = sdSegment(x, y, 0.43, 0.105, 0.095, 0.65);
      const bar = sdSegment(x, y, 0.095, 0.65, 0.575, 0.65);
      const stem = sdSegment(x, y, 0.445, 0.105, 0.445, 0.90);
      return Math.min(diag, bar, stem);
    }
    case "5": {
      const top = sdSegment(x, y, 0.535, 0.105, 0.15, 0.105);
      const left = sdSegment(x, y, 0.15, 0.105, 0.135, 0.455);
      const bowl = sdEllipticalArc(x, y, 0.33, 0.665, 0.235, 0.24, -142, 158);
      return Math.min(top, left, bowl);
    }
    case "6": {
      const bowl = sdEllipticalArc(x, y, 0.335, 0.67, 0.235, 0.235, 0, 360);
      const stem = sdEllipticalArc(x, y, 0.42, 0.56, 0.32, 0.465, -108, -195);
      return Math.min(bowl, stem);
    }
    case "7": {
      const top = sdSegment(x, y, 0.105, 0.105, 0.56, 0.105);
      const diag = sdSegment(x, y, 0.56, 0.105, 0.255, 0.90);
      return Math.min(top, diag);
    }
    case "8": {
      const topBowl = sdEllipticalArc(x, y, 0.33, 0.295, 0.205, 0.195, 0, 360);
      const botBowl = sdEllipticalArc(x, y, 0.33, 0.695, 0.235, 0.21, 0, 360);
      return Math.min(topBowl, botBowl);
    }
    case "9": {
      const bowl = sdEllipticalArc(x, y, 0.325, 0.33, 0.235, 0.235, 0, 360);
      const tail = sdEllipticalArc(x, y, 0.24, 0.44, 0.32, 0.465, 72, -15);
      return Math.min(bowl, tail);
    }
    default:
      return 1e9;
  }
}

const SUPPORTED_DIGITS = new Set(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function roundedRectSdf(px: number, py: number, cx: number, cy: number, halfW: number, halfH: number, radius: number): number {
  const dx = Math.abs(px - cx) - (halfW - radius);
  const dy = Math.abs(py - cy) - (halfH - radius);
  const outDist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inDist = Math.min(Math.max(dx, dy), 0);
  return outDist + inDist - radius;
}

function blendPixel(buf: Uint8Array, idx: number, r: number, g: number, b: number, alpha: number): void {
  if (alpha <= 0) return;
  const a = clamp01(alpha);
  const dstB = buf[idx]! / 255;
  const dstG = buf[idx + 1]! / 255;
  const dstR = buf[idx + 2]! / 255;
  const dstA = buf[idx + 3]! / 255;
  const outA = a + dstA * (1 - a);
  if (outA <= 0) return;
  const srcR = r / 255;
  const srcG = g / 255;
  const srcB = b / 255;
  buf[idx] = Math.round(((srcB * a + dstB * dstA * (1 - a)) / outA) * 255);
  buf[idx + 1] = Math.round(((srcG * a + dstG * dstA * (1 - a)) / outA) * 255);
  buf[idx + 2] = Math.round(((srcR * a + dstR * dstA * (1 - a)) / outA) * 255);
  buf[idx + 3] = Math.round(outA * 255);
}

/** Render one square 32-bit BGRA frame (top-down) of the MoreLogin-style badge icon. */
export function renderBadgeFrameBgra(size: number, text: string, engine: "chromium" | "firefox" = "chromium"): Uint8Array {
  const pixels = new Uint8Array(size * size * 4);
  const half = size / 2;
  const pad = size * 0.03;
  const halfBox = half - pad;
  const cornerR = size * 0.22;

  const logoCx = half;
  const logoCy = size * 0.68;
  const logoOuterR = size * 0.205;
  const logoWhiteR = size * 0.105;
  const logoInnerR = size * 0.082;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const cardDist = roundedRectSdf(px, py, half, half, halfBox, halfBox, cornerR);
      const cardAlpha = clamp01(0.6 - cardDist);
      if (cardAlpha <= 0) continue;

      let r = 255, g = 255, b = 255;
      if (cardDist > -1.1) {
        const edgeMix = clamp01(cardDist + 1.1);
        r = Math.round(255 * (1 - edgeMix * 0.15));
        g = Math.round(255 * (1 - edgeMix * 0.12));
        b = Math.round(255 * (1 - edgeMix * 0.08));
      }

      const idx = (y * size + x) * 4;
      blendPixel(pixels, idx, r, g, b, cardAlpha);

      // MoreLogin-style bottom green/blue hills
      const leftHillDist = Math.abs(px - size * 0.26) * 0.62 + (size * 0.81 - py);
      if (leftHillDist < 0) {
        blendPixel(pixels, idx, 46, 213, 152, clamp01(-leftHillDist) * cardAlpha * 0.92);
      }
      const rightHillDist = Math.abs(px - size * 0.74) * 0.62 + (size * 0.81 - py);
      if (rightHillDist < 0) {
        blendPixel(pixels, idx, 79, 134, 247, clamp01(-rightHillDist) * cardAlpha * 0.92);
      }

      // Browser emblem circle in lower-center
      const dx = px - logoCx;
      const dy = py - logoCy;
      const dist = Math.hypot(dx, dy);
      if (dist <= logoOuterR + 0.8) {
        const outerCov = clamp01(logoOuterR + 0.5 - dist) * cardAlpha;
        if (engine === "firefox") {
          const t = clamp01((dy / logoOuterR + 1) * 0.5);
          const fr = Math.round(255 - t * 65);
          const fg = Math.round(135 - t * 75);
          const fb = Math.round(35 + t * 185);
          blendPixel(pixels, idx, fr, fg, fb, outerCov);
          if (dist <= logoInnerR + 0.6) {
            blendPixel(pixels, idx, 124, 58, 237, clamp01(logoInnerR + 0.5 - dist) * cardAlpha);
          }
        } else {
          const angle = Math.atan2(dy, dx) * (180 / Math.PI);
          let cr = 234, cg = 67, cb = 53;
          if (angle >= -30 && angle < 90) {
            cr = 251; cg = 188; cb = 5;
          } else if (angle >= 90 || angle < -150) {
            cr = 52; cg = 168; cb = 83;
          }
          blendPixel(pixels, idx, cr, cg, cb, outerCov);
          if (dist <= logoWhiteR + 0.6) {
            blendPixel(pixels, idx, 255, 255, 255, clamp01(logoWhiteR + 0.5 - dist) * cardAlpha);
          }
          if (dist <= logoInnerR + 0.6) {
            blendPixel(pixels, idx, 37, 99, 235, clamp01(logoInnerR + 0.5 - dist) * cardAlpha);
          }
        }
      }
    }
  }

  // Crisp geometric sans-serif vector SDF digits ("01", "26", "150") across the top half
  const chars = [...text].filter((ch) => SUPPORTED_DIGITS.has(ch));
  if (chars.length > 0) {
    const gap = chars.length >= 4 ? 0.08 : chars.length === 3 ? 0.10 : 0.12;
    const totalLogicalW = chars.length * GLYPH_WIDTH + (chars.length - 1) * gap;
    // Slightly compact, well-proportioned height (32.5% of icon) for crisp legibility
    const maxDrawW = size * 0.76;
    const maxDrawH = size * 0.325;
    const scale = Math.min(maxDrawW / totalLogicalW, maxDrawH / 1.0);
    const drawW = totalLogicalW * scale;
    const drawH = 1.0 * scale;
    const startX = (size - drawW) / 2;
    const startY = size * 0.115;

    // Optical stroke thickness: slightly bolder at tiny 16-24px sizes, sleek Semibold at 32px+
    const strokeRadius = size <= 24 ? 0.095 : 0.084;
    const aaWidth = Math.max(0.55 / scale, 0.012);
    const slotW = GLYPH_WIDTH + gap;

    const minPx = Math.max(0, Math.floor(startX - 2));
    const maxPx = Math.min(size - 1, Math.ceil(startX + drawW + 2));
    const minPy = Math.max(0, Math.floor(startY - 2));
    const maxPy = Math.min(size - 1, Math.ceil(startY + drawH + 2));

    for (let py = minPy; py <= maxPy; py++) {
      for (let px = minPx; px <= maxPx; px++) {
        // 2x2 analytical SDF supersampling for ultra-clean curves and sharp stems
        let covSum = 0;
        for (const oy of [0.25, 0.75]) {
          for (const ox of [0.25, 0.75]) {
            const lx = (px + ox - startX) / scale;
            const ly = (py + oy - startY) / scale;
            if (ly < -0.15 || ly > 1.15) continue;
            const approxIdx = Math.floor(lx / slotW);
            let minSignedDist = 1e9;
            for (let ci = Math.max(0, approxIdx - 1); ci <= Math.min(chars.length - 1, approxIdx + 1); ci++) {
              const cx = lx - ci * slotW;
              if (cx < -0.25 || cx > GLYPH_WIDTH + 0.25) continue;
              const d = digitSkeletonDist(chars[ci]!, cx, ly) - strokeRadius;
              if (d < minSignedDist) minSignedDist = d;
            }
            if (minSignedDist < aaWidth) {
              covSum += clamp01(0.5 - minSignedDist / aaWidth);
            }
          }
        }
        if (covSum > 0) {
          const idx = (py * size + px) * 4;
          blendPixel(pixels, idx, 15, 23, 42, covSum / 4); // #0F172A deep crisp ink
        }
      }
    }
  }

  return pixels;
}

/** Encode a top-down 32-bit BGRA frame into a standard Windows ICO DIB entry. */
function encodeBmpDibForIco(size: number, topDownBgra: Uint8Array): Buffer {
  const headerSize = 40;
  const xorSize = size * size * 4;
  const andRowBytes = Math.ceil(size / 32) * 4;
  const andSize = andRowBytes * size;
  const dib = Buffer.alloc(headerSize + xorSize + andSize);

  dib.writeUInt32LE(headerSize, 0);
  dib.writeInt32LE(size, 4);
  dib.writeInt32LE(size * 2, 8);
  dib.writeUInt16LE(1, 12);
  dib.writeUInt16LE(32, 14);
  dib.writeUInt32LE(0, 16);
  dib.writeUInt32LE(xorSize + andSize, 20);

  for (let y = 0; y < size; y++) {
    const srcRow = size - 1 - y;
    const srcOffset = srcRow * size * 4;
    const dstOffset = headerSize + y * size * 4;
    dib.set(topDownBgra.subarray(srcOffset, srcOffset + size * 4), dstOffset);

    const andRowOffset = headerSize + xorSize + y * andRowBytes;
    for (let x = 0; x < size; x++) {
      const alpha = topDownBgra[srcOffset + x * 4 + 3]!;
      if (alpha === 0) {
        const byteIdx = andRowOffset + (x >> 3);
        dib[byteIdx] = dib[byteIdx]! | (0x80 >> (x & 7));
      }
    }
  }
  return dib;
}

/** Build a complete multi-resolution Windows .ico file (16, 20, 24, 32, 40, 48, 64, 96, 128) for all DPI scales. */
export function buildNumberedIcoBuffer(
  displayNo: string | number | null | undefined,
  engine: "chromium" | "firefox" = "chromium",
): Buffer {
  const badgeText = formatBadgeNumber(displayNo);
  const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128];
  const dibs = sizes.map((sz) => encodeBmpDibForIco(sz, renderBadgeFrameBgra(sz, badgeText, engine)));

  const dirHeaderSize = 6;
  const entrySize = 16;
  const headerTotal = dirHeaderSize + sizes.length * entrySize;
  const totalBytes = headerTotal + dibs.reduce((sum, d) => sum + d.length, 0);
  const ico = Buffer.alloc(totalBytes);

  ico.writeUInt16LE(0, 0);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(sizes.length, 4);

  let dataOffset = headerTotal;
  sizes.forEach((sz, i) => {
    const entryOffset = dirHeaderSize + i * entrySize;
    const dib = dibs[i]!;
    ico.writeUInt8(sz >= 256 ? 0 : sz, entryOffset);
    ico.writeUInt8(sz >= 256 ? 0 : sz, entryOffset + 1);
    ico.writeUInt8(0, entryOffset + 2);
    ico.writeUInt8(0, entryOffset + 3);
    ico.writeUInt16LE(1, entryOffset + 4);
    ico.writeUInt16LE(32, entryOffset + 6);
    ico.writeUInt32LE(dib.length, entryOffset + 8);
    ico.writeUInt32LE(dataOffset, entryOffset + 12);
    dib.copy(ico, dataOffset);
    dataOffset += dib.length;
  });

  return ico;
}

/** Ensure the cached numbered .ico file exists on disk and return its path. */
export function ensureNumberedIconFile(
  cacheDir: string,
  displayNo: string | number | null | undefined,
  engine: "chromium" | "firefox" = "chromium",
): string {
  const badgeText = formatBadgeNumber(displayNo);
  const safeTag = badgeText.replace(/[^A-Za-z0-9_-]/g, "_");
  mkdirSync(cacheDir, { recursive: true });
  const icoPath = join(cacheDir, `aliasmode-taskbar-${engine}-${safeTag}-v5.ico`);
  if (!existsSync(icoPath)) {
    writeFileSync(icoPath, buildNumberedIcoBuffer(badgeText, engine));
  }
  return icoPath;
}

/**
 * Native C# Win32 single-instance resident helper compiled once by Windows' built-in
 * Framework64 csc.exe into a zero-window GUI executable (`aliasmode-taskbar-helper-v4.exe`).
 *
 * Why a single-instance resident daemon is required on Windows 11:
 * - HICON handles created via LoadImage(..., LR_LOADFROMFILE) are owned by the creating
 *   process and immediately destroyed by win32k.sys when that process exits.
 * - If a short-lived helper exits after sending WM_SETICON, Chromium's HWND ends up with
 *   a dangling HICON and Windows 11 Taskbar falls back to chrome.exe's default icon.
 * - Keeping ONE lightweight (~5 MB) daemon alive while any tracked browser window exists
 *   keeps every cached HICON 100% valid, re-applies WM_SETICON if Chromium overwrites it,
 *   and cleanly exits once all tracked browser windows close.
 */
const HELPER_CS_SOURCE = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class Program {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadImage(IntPtr hInst, string lpszName, uint uType, int cx, int cy, uint fuLoad);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr hIcon);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [Out, MarshalAs(UnmanagedType.Interface)] out IPropertyStore propertyStore);
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pvar);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool Process32First(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool Process32Next(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr hObject);

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct PROCESSENTRY32 {
    public uint dwSize;
    public uint cntUsage;
    public uint th32ProcessID;
    public IntPtr th32DefaultHeapID;
    public uint th32ModuleID;
    public uint cntThreads;
    public uint th32ParentProcessID;
    public int pcPriClassBase;
    public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
    public string szExeFile;
  }

  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  public struct PROPERTYKEY {
    public Guid fmtid;
    public uint pid;
  }

  [StructLayout(LayoutKind.Explicit, Size = 24)]
  public struct PROPVARIANT {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr pszVal;
    [FieldOffset(8)] public short boolVal;
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    int GetCount(out uint cProps);
    int GetAt(uint iProp, out PROPERTYKEY pkey);
    int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
    int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
    int Commit();
  }

  sealed class IconPair {
    public IntPtr Big;
    public IntPtr Small;
  }

  sealed class TrackedJob {
    public uint Pid;
    public string IcoPath;
    public string AppId;
    public string TitleNeedle;
    public DateTime CreatedUtc;
    public HashSet<IntPtr> MatchedHwnds = new HashSet<IntPtr>();
  }

  static readonly object JobsLock = new object();
  static readonly List<TrackedJob> Jobs = new List<TrackedJob>();
  static readonly Dictionary<string, IconPair> IconCache = new Dictionary<string, IconPair>(StringComparer.OrdinalIgnoreCase);
  static readonly AutoResetEvent WakeEvent = new AutoResetEvent(false);
  static volatile bool Stopping = false;

  static IconPair GetOrLoadIcons(string icoPath) {
    IconPair pair;
    if (IconCache.TryGetValue(icoPath, out pair)) return pair;
    if (!File.Exists(icoPath)) return null;
    int bigSize = GetSystemMetrics(11);   // SM_CXICON (32@100%, 40@125%, 48@150%, 64@200%)
    int smallSize = GetSystemMetrics(49); // SM_CXSMICON (16@100%, 20@125%, 24@150%, 32@200%)
    if (bigSize < 32) bigSize = 48;
    if (smallSize < 16) smallSize = 16;
    IntPtr hBig = LoadImage(IntPtr.Zero, icoPath, 1, bigSize, bigSize, 0x0010);
    if (hBig == IntPtr.Zero) hBig = LoadImage(IntPtr.Zero, icoPath, 1, 48, 48, 0x0010);
    if (hBig == IntPtr.Zero) hBig = LoadImage(IntPtr.Zero, icoPath, 1, 32, 32, 0x0010);
    IntPtr hSmall = LoadImage(IntPtr.Zero, icoPath, 1, smallSize, smallSize, 0x0010);
    if (hSmall == IntPtr.Zero) hSmall = LoadImage(IntPtr.Zero, icoPath, 1, 16, 16, 0x0010);
    if (hBig == IntPtr.Zero && hSmall == IntPtr.Zero) return null;
    pair = new IconPair { Big = hBig, Small = hSmall };
    IconCache[icoPath] = pair;
    return pair;
  }

  static bool IsPidAlive(uint pid) {
    if (pid == 0) return false;
    try {
      using (var p = Process.GetProcessById((int)pid)) {
        return !p.HasExited;
      }
    } catch {
      return false;
    }
  }

  static Dictionary<uint, List<uint>> SnapshotParentMap() {
    var children = new Dictionary<uint, List<uint>>();
    IntPtr snap = CreateToolhelp32Snapshot(0x00000002, 0);
    if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return children;
    try {
      PROCESSENTRY32 pe = new PROCESSENTRY32();
      pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
      if (Process32First(snap, ref pe)) {
        do {
          List<uint> list;
          if (!children.TryGetValue(pe.th32ParentProcessID, out list)) {
            list = new List<uint>();
            children[pe.th32ParentProcessID] = list;
          }
          list.Add(pe.th32ProcessID);
        } while (Process32Next(snap, ref pe));
      }
    } finally {
      CloseHandle(snap);
    }
    return children;
  }

  static HashSet<uint> CollectProcessTree(uint rootPid, Dictionary<uint, List<uint>> childrenMap) {
    var set = new HashSet<uint>();
    if (rootPid == 0) return set;
    var queue = new Queue<uint>();
    set.Add(rootPid);
    queue.Enqueue(rootPid);
    while (queue.Count > 0) {
      uint cur = queue.Dequeue();
      List<uint> kids;
      if (childrenMap.TryGetValue(cur, out kids)) {
        foreach (uint k in kids) {
          if (set.Add(k)) queue.Enqueue(k);
        }
      }
    }
    return set;
  }

  static void SetStringProp(IPropertyStore store, ref PROPERTYKEY key, string val) {
    PROPVARIANT pv = new PROPVARIANT();
    pv.vt = 31; // VT_LPWSTR
    pv.pszVal = Marshal.StringToCoTaskMemUni(val);
    try { store.SetValue(ref key, ref pv); }
    finally { PropVariantClear(ref pv); }
  }

  static void ApplyToWindow(IntPtr hWnd, TrackedJob job, IconPair pair) {
    Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
    Guid fmt = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    PROPERTYKEY pkRelaunchIcon = new PROPERTYKEY { fmtid = fmt, pid = 3 };
    PROPERTYKEY pkRelaunchName = new PROPERTYKEY { fmtid = fmt, pid = 4 };
    PROPERTYKEY pkAppId = new PROPERTYKEY { fmtid = fmt, pid = 5 };
    PROPERTYKEY pkPreventPin = new PROPERTYKEY { fmtid = fmt, pid = 9 };

    bool changed = false;
    IPropertyStore store;
    if (SHGetPropertyStoreForWindow(hWnd, ref iid, out store) == 0 && store != null) {
      try {
        PROPVARIANT cur = new PROPVARIANT();
        string curId = "";
        if (store.GetValue(ref pkAppId, out cur) == 0 && cur.vt == 31 && cur.pszVal != IntPtr.Zero) {
          curId = Marshal.PtrToStringUni(cur.pszVal) ?? "";
        }
        PropVariantClear(ref cur);

        if (curId != job.AppId) {
          PROPVARIANT empty = new PROPVARIANT { vt = 0 };
          store.SetValue(ref pkAppId, ref empty);
          store.Commit();

          PROPVARIANT pin = new PROPVARIANT { vt = 11, boolVal = -1 };
          store.SetValue(ref pkPreventPin, ref pin);
          SetStringProp(store, ref pkRelaunchIcon, job.IcoPath + ",0");
          SetStringProp(store, ref pkRelaunchName, string.IsNullOrEmpty(job.TitleNeedle) ? job.AppId : job.TitleNeedle);
          SetStringProp(store, ref pkAppId, job.AppId);
          store.Commit();
          changed = true;
        }
      } catch {}
    }

    IntPtr curBig = IntPtr.Zero;
    IntPtr curSmall = IntPtr.Zero;
    if (pair.Big != IntPtr.Zero) {
      SendMessageTimeout(hWnd, 0x007F, new IntPtr(1), IntPtr.Zero, 0x0002, 150, out curBig);
      if (curBig != pair.Big) {
        IntPtr res;
        SendMessageTimeout(hWnd, 0x0080, new IntPtr(1), pair.Big, 0x0002, 200, out res);
        changed = true;
      }
    }
    if (pair.Small != IntPtr.Zero) {
      SendMessageTimeout(hWnd, 0x007F, IntPtr.Zero, IntPtr.Zero, 0x0002, 150, out curSmall);
      if (curSmall != pair.Small) {
        IntPtr res;
        SendMessageTimeout(hWnd, 0x0080, IntPtr.Zero, pair.Small, 0x0002, 200, out res);
        changed = true;
      }
    }
    if (changed) {
      SetWindowPos(hWnd, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020);
    }
  }

  static void UpsertJob(uint pid, string icoPath, string appId, string titleNeedle) {
    if (string.IsNullOrEmpty(icoPath) || string.IsNullOrEmpty(appId)) return;
    lock (JobsLock) {
      for (int i = 0; i < Jobs.Count; i++) {
        if (string.Equals(Jobs[i].AppId, appId, StringComparison.OrdinalIgnoreCase)) {
          if (pid > 0) Jobs[i].Pid = pid;
          Jobs[i].IcoPath = icoPath;
          if (!string.IsNullOrEmpty(titleNeedle)) Jobs[i].TitleNeedle = titleNeedle;
          Jobs[i].CreatedUtc = DateTime.UtcNow;
          WakeEvent.Set();
          return;
        }
      }
      Jobs.Add(new TrackedJob {
        Pid = pid,
        IcoPath = icoPath,
        AppId = appId,
        TitleNeedle = titleNeedle ?? "",
        CreatedUtc = DateTime.UtcNow,
      });
      WakeEvent.Set();
    }
  }

  static void PipeServerLoop(string pipeName) {
    while (!Stopping) {
      try {
        using (var server = new NamedPipeServerStream(pipeName, PipeDirection.In, 4, PipeTransmissionMode.Byte, PipeOptions.None)) {
          server.WaitForConnection();
          if (Stopping) break;
          using (var reader = new StreamReader(server, Encoding.UTF8)) {
            string line = reader.ReadLine();
            if (!string.IsNullOrEmpty(line)) {
              string[] parts = line.Split('\\t');
              if (parts.Length >= 3) {
                uint pid = 0;
                uint.TryParse(parts[0], out pid);
                string icoPath = parts[1];
                string appId = parts[2];
                string titleNeedle = parts.Length >= 4 ? parts[3] : "";
                UpsertJob(pid, icoPath, appId, titleNeedle);
              }
            }
          }
        }
      } catch {
        Thread.Sleep(100);
      }
    }
  }

  static bool SendToDaemon(string pipeName, string payload) {
    for (int attempt = 0; attempt < 4; attempt++) {
      try {
        using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.Out)) {
          client.Connect(1200);
          byte[] bytes = Encoding.UTF8.GetBytes(payload + "\\n");
          client.Write(bytes, 0, bytes.Length);
          client.Flush();
          return true;
        }
      } catch {
        Thread.Sleep(150);
      }
    }
    return false;
  }

  struct TopWin {
    public IntPtr Hwnd;
    public uint Pid;
    public string Title;
  }

  static List<TopWin> EnumBrowserWindows() {
    var wins = new List<TopWin>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindow(hWnd) || GetWindow(hWnd, 4) != IntPtr.Zero) return true;
      StringBuilder clsSb = new StringBuilder(128);
      GetClassName(hWnd, clsSb, clsSb.Capacity);
      string cls = clsSb.ToString();
      if (cls != "Chrome_WidgetWin_1" && cls != "MozillaWindowClass") return true;
      StringBuilder titleSb = new StringBuilder(512);
      GetWindowText(hWnd, titleSb, titleSb.Capacity);
      string title = titleSb.ToString();
      if (title.Length == 0 && !IsWindowVisible(hWnd)) return true;
      uint winPid = 0;
      GetWindowThreadProcessId(hWnd, out winPid);
      wins.Add(new TopWin { Hwnd = hWnd, Pid = winPid, Title = title });
      return true;
    }, IntPtr.Zero);
    return wins;
  }

  static string CleanField(string s) {
    if (string.IsNullOrEmpty(s)) return "";
    return s.Replace('\\t', ' ').Replace('\\r', ' ').Replace('\\n', ' ');
  }

  [STAThread]
  public static int Main(string[] args) {
    // Enable Per-Monitor V2 DPI awareness so GetSystemMetrics(SM_CXICON / SM_CXSMICON)
    // loads native 40/48/64px HiDPI frames instead of blurry upscaled 32px icons.
    try {
      if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) {
        SetProcessDPIAware();
      }
    } catch {
      try { SetProcessDPIAware(); } catch {}
    }
    if (args.Length < 3) return 2;
    uint targetPid = 0;
    uint.TryParse(args[0], out targetPid);
    string icoPath = args[1];
    string appId = args[2];
    string titleNeedle = args.Length >= 4 ? args[3] : "";
    if (!File.Exists(icoPath)) return 3;

    int sessionId = Process.GetCurrentProcess().SessionId;
    string mutexName = "Local\\\\MlioNixTaskbarIconDaemonV5_" + sessionId;
    string pipeName = "MlioNixTaskbarIconDaemonV5_" + sessionId;
    string payload = targetPid.ToString() + "\\t" + CleanField(icoPath) + "\\t" + CleanField(appId) + "\\t" + CleanField(titleNeedle);

    bool createdNew = false;
    using (var mutex = new Mutex(true, mutexName, out createdNew)) {
      if (!createdNew) {
        return SendToDaemon(pipeName, payload) ? 0 : 1;
      }

      UpsertJob(targetPid, icoPath, appId, titleNeedle);
      var pipeThread = new Thread(() => PipeServerLoop(pipeName));
      pipeThread.IsBackground = true;
      pipeThread.Start();

      DateTime idleSinceUtc = DateTime.MinValue;
      while (true) {
        List<TrackedJob> snapshot;
        lock (JobsLock) {
          snapshot = new List<TrackedJob>(Jobs);
        }

        if (snapshot.Count == 0) {
          if (idleSinceUtc == DateTime.MinValue) idleSinceUtc = DateTime.UtcNow;
          if ((DateTime.UtcNow - idleSinceUtc).TotalSeconds >= 30) break;
          WakeEvent.WaitOne(1000);
          continue;
        }
        idleSinceUtc = DateTime.MinValue;

        var wins = EnumBrowserWindows();
        var childrenMap = SnapshotParentMap();
        bool anyFresh = false;
        var toRemove = new List<TrackedJob>();

        foreach (var job in snapshot) {
          double ageSec = (DateTime.UtcNow - job.CreatedUtc).TotalSeconds;
          if (ageSec < 8.0) anyFresh = true;

          IconPair pair = GetOrLoadIcons(job.IcoPath);
          if (pair == null) {
            toRemove.Add(job);
            continue;
          }

          var pids = CollectProcessTree(job.Pid, childrenMap);
          var aliveHwnds = new HashSet<IntPtr>();
          foreach (var h in job.MatchedHwnds) {
            if (IsWindow(h)) aliveHwnds.Add(h);
          }

          foreach (var w in wins) {
            bool pidMatch = pids.Contains(w.Pid);
            bool titleMatch = !string.IsNullOrEmpty(job.TitleNeedle) && w.Title.IndexOf(job.TitleNeedle, StringComparison.OrdinalIgnoreCase) >= 0;
            if (pidMatch || titleMatch) {
              aliveHwnds.Add(w.Hwnd);
            }
          }

          job.MatchedHwnds = aliveHwnds;
          foreach (var h in aliveHwnds) {
            ApplyToWindow(h, job, pair);
          }

          if (aliveHwnds.Count == 0) {
            bool pidDead = job.Pid > 0 && !IsPidAlive(job.Pid);
            if (ageSec > 20.0 || (pidDead && ageSec > 6.0)) {
              toRemove.Add(job);
            }
          }
        }

        if (toRemove.Count > 0) {
          lock (JobsLock) {
            foreach (var r in toRemove) Jobs.Remove(r);
          }
        }

        WakeEvent.WaitOne(anyFresh ? 250 : 1200);
      }

      Stopping = true;
      foreach (var kv in IconCache) {
        if (kv.Value.Big != IntPtr.Zero) DestroyIcon(kv.Value.Big);
        if (kv.Value.Small != IntPtr.Zero) DestroyIcon(kv.Value.Small);
      }
      return 0;
    }
  }
}
`;

let helperCompilePromise: Promise<string | null> | null = null;

/** Compile `aliasmode-taskbar-helper-v5.exe` once into `cacheDir` using Windows' built-in Framework64 csc.exe. */
export async function ensureTaskbarHelperExe(cacheDir: string): Promise<string | null> {
  if (process.platform !== "win32") return null;
  mkdirSync(cacheDir, { recursive: true });
  const exePath = join(cacheDir, "aliasmode-taskbar-helper-v5.exe");
  if (existsSync(exePath)) return exePath;

  if (helperCompilePromise) return helperCompilePromise;
  helperCompilePromise = (async () => {
    try {
      const windir = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
      const candidates = [
        join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
        join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
      ];
      const csc = candidates.find((p) => existsSync(p));
      if (!csc) return null;

      const csPath = join(cacheDir, "aliasmode-taskbar-helper-v5.cs");
      writeFileSync(csPath, HELPER_CS_SOURCE, "utf8");
      const proc = Bun.spawn(
        [csc, "/nologo", "/target:winexe", "/optimize+", "/r:System.Core.dll", `/out:${exePath}`, csPath],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      const code = await proc.exited;
      if (code === 0 && existsSync(exePath)) return exePath;
      return null;
    } catch {
      return null;
    } finally {
      helperCompilePromise = null;
    }
  })();
  return helperCompilePromise;
}

export interface TaskbarIconRequest {
  profileId: string;
  pid: number;
  displayNo: string | number | null;
  engine: "chromium" | "firefox";
  cacheDir: string;
  titleLabel?: string;
  singleShot?: boolean;
  log?: (msg: string) => void;
}

export type TaskbarIconApplier = (req: TaskbarIconRequest) => Promise<void>;

function isRealPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: string })?.code === "EPERM";
  }
}

/** Apply MoreLogin-style numbered taskbar badge to the launched browser window on Windows. */
export const applyWindowsTaskbarIcon: TaskbarIconApplier = async ({
  profileId,
  pid,
  displayNo,
  engine,
  cacheDir,
  titleLabel,
  log,
}) => {
  if (process.platform !== "win32") return;
  if (pid > 0 && !isRealPidAlive(pid)) return;
  if ((!Number.isInteger(pid) || pid <= 0) && !titleLabel) return;
  try {
    const icoPath = ensureNumberedIconFile(cacheDir, displayNo, engine);
    const helperExe = await ensureTaskbarHelperExe(cacheDir);
    if (!helperExe) {
      log?.(`taskbar helper unavailable for ${profileId}`);
      return;
    }
    const badge = formatBadgeNumber(displayNo);
    const appId = `AliasMode.Profile.${profileId}.${badge}.v5`;
    const args = [
      helperExe,
      String(pid > 0 ? pid : 0),
      icoPath,
      appId,
      titleLabel ?? "",
    ];
    // Fire-and-forget detached spawn: the first invocation stays resident as a
    // single-instance daemon holding the HICON handles alive until all tracked
    // browser windows close; subsequent invocations forward the request over the
    // named pipe and exit in < 20ms.
    const child = spawn(helperExe, args.slice(1), {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch (err) {
    log?.(`taskbar icon apply skipped for ${profileId}: ${err instanceof Error ? err.message : String(err)}`);
  }
};
