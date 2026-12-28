/**
 * F6: Windows Taskbar Numbered Badge Icon Generator & Native Win32 HWND Applier.
 *
 * Generates a MoreLogin-style multi-size (16..128) 32-bit BGRA .ico badge with
 * the profile's display number ("01", "26", "150", etc.) on top and the browser
 * emblem below, then compiles (once, cached on disk) a v6 native Win32 GUI
 * helper via Windows' built-in .NET Framework csc.exe to apply both
 * IPropertyStore (24-byte x64 PROPVARIANT: clear + commit + set
 * RelaunchIconResource & AppUserModelID) and WM_SETICON on the launched
 * browser's top-level HWND(s) — gated by strict (PID + CreationTime + FullExePath
 * + WindowClass) verification so unrelated Electron/Chromium apps are never touched.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
  const icoPath = join(cacheDir, `mlionix-taskbar-${engine}-${safeTag}-v5.ico`);
  if (!existsSync(icoPath)) {
    writeFileSync(icoPath, buildNumberedIcoBuffer(badgeText, engine));
  }
  return icoPath;
}

/**
 * Native C# Win32 single-instance resident helper compiled once by Windows' built-in
 * Framework64 csc.exe into a zero-window GUI executable (`mlionix-taskbar-helper-v6.exe`).
 *
 * Why a single-instance resident daemon is required on Windows 11:
 * - HICON handles created via LoadImage(..., LR_LOADFROMFILE) are owned by the creating
 *   process and immediately destroyed by win32k.sys when that process exits.
 * - Keeping ONE lightweight daemon alive while any tracked browser window exists keeps
 *   every cached HICON valid and re-applies WM_SETICON if Chromium overwrites it.
 *
 * Strict v6 Isolation Rules (prevents touching unrelated Electron apps like Docker Desktop / Antigravity):
 * 1. Every TrackedJob is bound to an exact normalized executable path + expected window class
 *    ("Chrome_WidgetWin_1" for Chromium, "MozillaWindowClass" for Firefox).
 * 2. Processes are identified by (PID, GetProcessTimes CreationTime, QueryFullProcessImageName),
 *    never by raw PID alone or parent-PID ghosting across PID reuse.
 * 3. TitleNeedle is NEVER used when job.Pid > 0, and even when job.Pid == 0 is only evaluated
 *    after exact ExePath + WindowClass match.
 * 4. No sticky MatchedHwnds set: every tick re-verifies every candidate HWND's live PID, creation time,
 *    exe path, and window class right before touching SHGetPropertyStoreForWindow / WM_SETICON.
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
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref uint lpdwSize);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr hProcess, out FILETIME lpCreationTime, out FILETIME lpExitTime, out FILETIME lpKernelTime, out FILETIME lpUserTime);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr hObject);

  const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const uint STILL_ACTIVE = 259;

  [StructLayout(LayoutKind.Sequential)]
  public struct FILETIME {
    public uint dwLowDateTime;
    public uint dwHighDateTime;
  }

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

  sealed class ProcIdentity {
    public bool Alive;
    public string ExePath;
    public long CreationTime;
  }

  sealed class TrackedJob {
    public uint Pid;
    public long PidCreationTime;
    public string ExpectedExePath;
    public string ExpectedClass;
    public string IcoPath;
    public string AppId;
    public string TitleNeedle;
    public DateTime CreatedUtc;
    public Dictionary<uint, long> VerifiedPids = new Dictionary<uint, long>();
  }

  static readonly object JobsLock = new object();
  static readonly List<TrackedJob> Jobs = new List<TrackedJob>();
  static readonly Dictionary<string, IconPair> IconCache = new Dictionary<string, IconPair>(StringComparer.OrdinalIgnoreCase);
  static readonly AutoResetEvent WakeEvent = new AutoResetEvent(false);
  static volatile bool Stopping = false;

  static string NormalizePath(string path) {
    if (string.IsNullOrEmpty(path)) return "";
    string s = path.Trim().Replace('/', (char)92);
    string uncPrefix = new string(new char[] { (char)92, (char)92, '?', (char)92 });
    if (s.StartsWith(uncPrefix, StringComparison.Ordinal)) {
      s = s.Substring(4);
    }
    try {
      if (Path.IsPathRooted(s)) {
        s = Path.GetFullPath(s);
      }
    } catch {}
    return s.TrimEnd((char)92);
  }

  static bool IsAllowedFallbackBrowserExe(string normalizedExePath) {
    if (string.IsNullOrEmpty(normalizedExePath)) return false;
    string name = "";
    try { name = Path.GetFileName(normalizedExePath) ?? ""; } catch { return false; }
    return string.Equals(name, "chrome.exe", StringComparison.OrdinalIgnoreCase)
      || string.Equals(name, "chromium.exe", StringComparison.OrdinalIgnoreCase)
      || string.Equals(name, "firefox.exe", StringComparison.OrdinalIgnoreCase)
      || string.Equals(name, "mlionix.exe", StringComparison.OrdinalIgnoreCase)
      || string.Equals(name, "cloakbrowser.exe", StringComparison.OrdinalIgnoreCase);
  }

  static bool TryGetProcessIdentity(uint pid, out string exePath, out long creationTime) {
    exePath = "";
    creationTime = 0;
    if (pid == 0) return false;
    IntPtr hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (hProc == IntPtr.Zero) return false;
    try {
      uint exitCode = 0;
      if (!GetExitCodeProcess(hProc, out exitCode) || exitCode != STILL_ACTIVE) return false;

      FILETIME ftCreate, ftExit, ftKernel, ftUser;
      if (!GetProcessTimes(hProc, out ftCreate, out ftExit, out ftKernel, out ftUser)) return false;
      creationTime = (((long)ftCreate.dwHighDateTime) << 32) | (uint)ftCreate.dwLowDateTime;
      if (creationTime <= 0) return false;

      StringBuilder sb = new StringBuilder(1024);
      uint sz = (uint)sb.Capacity;
      if (!QueryFullProcessImageName(hProc, 0, sb, ref sz) || sz == 0) return false;
      exePath = NormalizePath(sb.ToString(0, (int)sz));
      return !string.IsNullOrEmpty(exePath);
    } catch {
      return false;
    } finally {
      CloseHandle(hProc);
    }
  }

  static ProcIdentity GetCachedIdentity(uint pid, Dictionary<uint, ProcIdentity> cache) {
    ProcIdentity cached;
    if (cache.TryGetValue(pid, out cached)) return cached;
    string exe;
    long createTime;
    bool alive = TryGetProcessIdentity(pid, out exe, out createTime);
    cached = new ProcIdentity {
      Alive = alive,
      ExePath = exe ?? "",
      CreationTime = createTime,
    };
    cache[pid] = cached;
    return cached;
  }

  static bool IsValidDescendant(long parentCreateTime, long childCreateTime, string childExe, string expectedExe) {
    if (parentCreateTime <= 0 || childCreateTime <= 0) return false;
    if (childCreateTime < parentCreateTime) return false;
    string normExpected = NormalizePath(expectedExe);
    string normChild = NormalizePath(childExe);
    if (string.IsNullOrEmpty(normExpected) || string.IsNullOrEmpty(normChild)) return false;
    return string.Equals(normChild, normExpected, StringComparison.OrdinalIgnoreCase);
  }

  static bool ShouldMatchWindow(
    uint jobPid,
    string expectedExe,
    string expectedClass,
    string titleNeedle,
    Dictionary<uint, long> verifiedPids,
    uint winPid,
    long winCreateTime,
    string winExe,
    string winClass,
    string winTitle
  ) {
    if (winPid == 0 || winCreateTime <= 0) return false;
    string normExpectedExe = NormalizePath(expectedExe);
    string normWinExe = NormalizePath(winExe);
    if (string.IsNullOrEmpty(normExpectedExe) || string.IsNullOrEmpty(normWinExe)) return false;
    if (!string.Equals(normWinExe, normExpectedExe, StringComparison.OrdinalIgnoreCase)) return false;
    if (!string.IsNullOrEmpty(expectedClass) && !string.Equals(winClass, expectedClass, StringComparison.Ordinal)) {
      return false;
    }

    if (jobPid > 0) {
      long pinnedCreate;
      if (verifiedPids == null || !verifiedPids.TryGetValue(winPid, out pinnedCreate)) return false;
      return pinnedCreate > 0 && pinnedCreate == winCreateTime;
    }

    if (string.IsNullOrEmpty(titleNeedle) || string.IsNullOrEmpty(winTitle)) return false;
    return winTitle.IndexOf(titleNeedle, StringComparison.OrdinalIgnoreCase) >= 0;
  }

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

  static void UpsertJob(uint pid, string icoPath, string appId, string titleNeedle, string expectedExePath, string expectedClass) {
    if (string.IsNullOrEmpty(icoPath) || string.IsNullOrEmpty(appId)) return;
    string normExpected = NormalizePath(expectedExePath);
    string winClass = string.IsNullOrEmpty(expectedClass) ? "Chrome_WidgetWin_1" : expectedClass;

    long createTime = 0;
    var verified = new Dictionary<uint, long>();
    if (pid > 0) {
      string actualExe;
      if (!TryGetProcessIdentity(pid, out actualExe, out createTime)) return;
      if (!string.IsNullOrEmpty(normExpected)) {
        if (!string.Equals(actualExe, normExpected, StringComparison.OrdinalIgnoreCase)) return;
      } else {
        if (!IsAllowedFallbackBrowserExe(actualExe)) return;
        normExpected = actualExe;
      }
      verified[pid] = createTime;
    } else {
      if (string.IsNullOrEmpty(normExpected) || string.IsNullOrEmpty(titleNeedle)) return;
    }

    lock (JobsLock) {
      for (int i = 0; i < Jobs.Count; i++) {
        if (string.Equals(Jobs[i].AppId, appId, StringComparison.OrdinalIgnoreCase)) {
          Jobs[i].Pid = pid;
          Jobs[i].PidCreationTime = createTime;
          Jobs[i].ExpectedExePath = normExpected;
          Jobs[i].ExpectedClass = winClass;
          Jobs[i].IcoPath = icoPath;
          Jobs[i].TitleNeedle = titleNeedle ?? "";
          Jobs[i].CreatedUtc = DateTime.UtcNow;
          Jobs[i].VerifiedPids = verified;
          WakeEvent.Set();
          return;
        }
      }
      Jobs.Add(new TrackedJob {
        Pid = pid,
        PidCreationTime = createTime,
        ExpectedExePath = normExpected,
        ExpectedClass = winClass,
        IcoPath = icoPath,
        AppId = appId,
        TitleNeedle = titleNeedle ?? "",
        CreatedUtc = DateTime.UtcNow,
        VerifiedPids = verified,
      });
      WakeEvent.Set();
    }
  }

  static void RemoveJobsByPrefix(string appIdPrefix) {
    if (string.IsNullOrEmpty(appIdPrefix)) return;
    lock (JobsLock) {
      for (int i = Jobs.Count - 1; i >= 0; i--) {
        if (Jobs[i].AppId.StartsWith(appIdPrefix, StringComparison.OrdinalIgnoreCase)) {
          Jobs.RemoveAt(i);
        }
      }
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
              if (parts.Length >= 2 && parts[0] == "REMOVE") {
                RemoveJobsByPrefix(parts[1]);
              } else if (parts.Length >= 7 && parts[0] == "SET") {
                uint pid = 0;
                uint.TryParse(parts[1], out pid);
                UpsertJob(pid, parts[2], parts[3], parts[4], parts[5], parts[6]);
              } else if (parts.Length >= 3 && parts[0] != "SET" && parts[0] != "REMOVE") {
                uint pid = 0;
                uint.TryParse(parts[0], out pid);
                string icoPath = parts[1];
                string appId = parts[2];
                string titleNeedle = parts.Length >= 4 ? parts[3] : "";
                string expectedExe = parts.Length >= 5 ? parts[4] : "";
                string expectedClass = parts.Length >= 6 ? parts[5] : "";
                UpsertJob(pid, icoPath, appId, titleNeedle, expectedExe, expectedClass);
              }
            }
          }
        }
      } catch {
        Thread.Sleep(100);
      }
    }
  }

  static bool SendToDaemon(string pipeName, string payload, int maxAttempts, int connectTimeoutMs) {
    for (int attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.Out)) {
          client.Connect(connectTimeoutMs);
          byte[] bytes = Encoding.UTF8.GetBytes(payload + "\\n");
          client.Write(bytes, 0, bytes.Length);
          client.Flush();
          return true;
        }
      } catch {
        if (attempt + 1 < maxAttempts) Thread.Sleep(150);
      }
    }
    return false;
  }

  static void StopLegacyHelperDaemons(int sessionId) {
    try {
      Process[] all = Process.GetProcesses();
      foreach (Process p in all) {
        try {
          if (p.SessionId != sessionId) continue;
          string name = p.ProcessName ?? "";
          if (string.Equals(name, "aliasmode-taskbar-helper-v4", StringComparison.OrdinalIgnoreCase)
            || string.Equals(name, "aliasmode-taskbar-helper-v5", StringComparison.OrdinalIgnoreCase)) {
            p.Kill();
          }
        } catch {} finally {
          try { p.Dispose(); } catch {}
        }
      }
    } catch {}
  }

  struct TopWin {
    public IntPtr Hwnd;
    public uint Pid;
    public string ClassName;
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
      wins.Add(new TopWin { Hwnd = hWnd, Pid = winPid, ClassName = cls, Title = title });
      return true;
    }, IntPtr.Zero);
    return wins;
  }

  static string CleanField(string s) {
    if (string.IsNullOrEmpty(s)) return "";
    return s.Replace('\\t', ' ').Replace('\\r', ' ').Replace('\\n', ' ');
  }

  static void Assert(bool cond, string message) {
    if (!cond) throw new Exception("Self-test assertion failed: " + message);
  }

  static int RunSelfTest() {
    try {
      string b = new string((char)92, 1);
      string unc = b + b + "?" + b;
      Assert(
        string.Equals(NormalizePath(unc + "E:/MlioNix/bin/chrome.exe/"), "E:" + b + "MlioNix" + b + "bin" + b + "chrome.exe", StringComparison.Ordinal),
        "NormalizePath strips UNC prefix and trailing slash"
      );

      string chromeExe = "E:" + b + "MlioNix" + b + "chrome.exe";
      string dockerExe = "C:" + b + "Program Files" + b + "Docker" + b + "Docker" + b + "frontend" + b + "Docker Desktop.exe";
      string antigravityExe = "C:" + b + "Users" + b + "ZhiHao" + b + "AppData" + b + "Local" + b + "Programs" + b + "Antigravity" + b + "Antigravity.exe";

      // 1. Parent-PID ghosting: child existed before parent started
      Assert(!IsValidDescendant(2000, 1000, chromeExe, chromeExe), "Reject child older than parent");
      // 2. Different executable on descendant PID
      Assert(!IsValidDescendant(1000, 1500, dockerExe, chromeExe), "Reject Docker Desktop descendant");
      Assert(!IsValidDescendant(1000, 1500, antigravityExe, chromeExe), "Reject Antigravity descendant");
      // 3. Valid descendant
      Assert(IsValidDescendant(1000, 1500, "e:/MlioNix/chrome.exe", chromeExe), "Accept genuine browser child");

      var verified = new Dictionary<uint, long>();
      verified[101] = 1000;

      // 4. Title match on Antigravity / Docker must NEVER match
      Assert(!ShouldMatchWindow(101, chromeExe, "Chrome_WidgetWin_1", "Account #12", verified, 202, 500, antigravityExe, "Chrome_WidgetWin_1", "Account #12 - Antigravity"), "Reject title collision on Antigravity");
      Assert(!ShouldMatchWindow(0, chromeExe, "Chrome_WidgetWin_1", "Account #12", null, 202, 500, dockerExe, "Chrome_WidgetWin_1", "Account #12 - Docker Desktop"), "Reject pid=0 title collision on Docker Desktop");

      // 5. Recycled PID with newer creation time must NEVER match
      Assert(!ShouldMatchWindow(101, chromeExe, "Chrome_WidgetWin_1", "Account #12", verified, 101, 2000, chromeExe, "Chrome_WidgetWin_1", "Account #12"), "Reject recycled PID");

      // 6. When jobPid > 0, never fall back to TitleNeedle on another PID even with same exe
      Assert(!ShouldMatchWindow(101, chromeExe, "Chrome_WidgetWin_1", "Account #12", verified, 999, 1000, chromeExe, "Chrome_WidgetWin_1", "Account #12"), "Reject unverified PID title fallback");

      // 7. Window class mismatch rejected
      Assert(!ShouldMatchWindow(101, chromeExe, "Chrome_WidgetWin_1", "Account #12", verified, 101, 1000, chromeExe, "MozillaWindowClass", "Account #12"), "Reject class mismatch");

      // 8. Valid Chrome profile window accepted
      Assert(ShouldMatchWindow(101, chromeExe, "Chrome_WidgetWin_1", "Account #12", verified, 101, 1000, chromeExe, "Chrome_WidgetWin_1", "New Tab"), "Accept valid tracked Chromium window");

      // 9. pid==0 with matching exe + class + title accepted
      Assert(ShouldMatchWindow(0, chromeExe, "Chrome_WidgetWin_1", "Account #12", null, 303, 1200, chromeExe, "Chrome_WidgetWin_1", "Account #12 - Chromium"), "Accept pid=0 exact exe + class + title");

      // 10. Allowed fallback exe list
      Assert(IsAllowedFallbackBrowserExe(chromeExe), "Allow chrome.exe fallback");
      Assert(!IsAllowedFallbackBrowserExe(dockerExe), "Reject Docker Desktop.exe fallback");
      Assert(!IsAllowedFallbackBrowserExe(antigravityExe), "Reject Antigravity.exe fallback");

      // 11. Live GetProcessTimes + QueryFullProcessImageName on current process
      string selfExe;
      long selfCreate;
      Assert(TryGetProcessIdentity((uint)Process.GetCurrentProcess().Id, out selfExe, out selfCreate), "Query self process identity");
      Assert(selfCreate > 0 && !string.IsNullOrEmpty(selfExe), "Self process identity populated");
      return 0;
    } catch (Exception ex) {
      Console.Error.WriteLine(ex.Message);
      return 1;
    }
  }

  [STAThread]
  public static int Main(string[] args) {
    if (args.Length >= 1 && string.Equals(args[0], "--self-test", StringComparison.OrdinalIgnoreCase)) {
      return RunSelfTest();
    }

    // Enable Per-Monitor V2 DPI awareness so GetSystemMetrics(SM_CXICON / SM_CXSMICON)
    // loads native 40/48/64px HiDPI frames instead of blurry upscaled 32px icons.
    try {
      if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) {
        SetProcessDPIAware();
      }
    } catch {
      try { SetProcessDPIAware(); } catch {}
    }

    int sessionId = Process.GetCurrentProcess().SessionId;
    string mutexName = "Local\\\\MlioNixTaskbarIconDaemonV6_" + sessionId;
    string pipeName = "MlioNixTaskbarIconDaemonV6_" + sessionId;

    if (args.Length >= 2 && string.Equals(args[0], "--remove", StringComparison.OrdinalIgnoreCase)) {
      string removePayload = "REMOVE\\t" + CleanField(args[1]);
      SendToDaemon(pipeName, removePayload, 1, 250);
      return 0;
    }

    if (args.Length < 3) return 2;
    uint targetPid = 0;
    uint.TryParse(args[0], out targetPid);
    string icoPath = args[1];
    string appId = args[2];
    string titleNeedle = args.Length >= 4 ? args[3] : "";
    string expectedExePath = args.Length >= 5 ? args[4] : "";
    string expectedClass = args.Length >= 6 ? args[5] : "";
    if (!File.Exists(icoPath)) return 3;

    string payload = "SET\\t"
      + targetPid.ToString() + "\\t"
      + CleanField(icoPath) + "\\t"
      + CleanField(appId) + "\\t"
      + CleanField(titleNeedle) + "\\t"
      + CleanField(expectedExePath) + "\\t"
      + CleanField(expectedClass);

    bool createdNew = false;
    using (var mutex = new Mutex(true, mutexName, out createdNew)) {
      if (!createdNew) {
        return SendToDaemon(pipeName, payload, 4, 1200) ? 0 : 1;
      }

      StopLegacyHelperDaemons(sessionId);
      UpsertJob(targetPid, icoPath, appId, titleNeedle, expectedExePath, expectedClass);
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
          if ((DateTime.UtcNow - idleSinceUtc).TotalSeconds >= 20) break;
          WakeEvent.WaitOne(1000);
          continue;
        }
        idleSinceUtc = DateTime.MinValue;

        var wins = EnumBrowserWindows();
        var childrenMap = SnapshotParentMap();
        var procCache = new Dictionary<uint, ProcIdentity>();
        bool anyFresh = false;
        bool anyUltraFresh = false;
        var toRemove = new List<TrackedJob>();

        foreach (var job in snapshot) {
          double ageSec = (DateTime.UtcNow - job.CreatedUtc).TotalSeconds;
          if (ageSec < 3.0) anyUltraFresh = true;
          if (ageSec < 8.0) anyFresh = true;

          IconPair pair = GetOrLoadIcons(job.IcoPath);
          if (pair == null || string.IsNullOrEmpty(job.ExpectedExePath)) {
            toRemove.Add(job);
            continue;
          }

          if (job.Pid > 0) {
            // Re-verify all pinned PIDs against live creation time and executable path
            var surviving = new Dictionary<uint, long>();
            foreach (var kv in job.VerifiedPids) {
              ProcIdentity id = GetCachedIdentity(kv.Key, procCache);
              if (id.Alive
                && id.CreationTime == kv.Value
                && string.Equals(id.ExePath, job.ExpectedExePath, StringComparison.OrdinalIgnoreCase)) {
                surviving[kv.Key] = kv.Value;
              }
            }

            // Expand child processes ONLY when created >= parent and running the exact same browser binary
            var queue = new Queue<uint>(surviving.Keys);
            while (queue.Count > 0) {
              uint cur = queue.Dequeue();
              long curCreate = surviving[cur];
              List<uint> kids;
              if (childrenMap.TryGetValue(cur, out kids)) {
                foreach (uint k in kids) {
                  if (surviving.ContainsKey(k)) continue;
                  ProcIdentity kidId = GetCachedIdentity(k, procCache);
                  if (kidId.Alive && IsValidDescendant(curCreate, kidId.CreationTime, kidId.ExePath, job.ExpectedExePath)) {
                    surviving[k] = kidId.CreationTime;
                    queue.Enqueue(k);
                  }
                }
              }
            }

            job.VerifiedPids = surviving;
            if (job.VerifiedPids.Count == 0) {
              // Tracked browser process exited or PID was recycled -> evict immediately
              toRemove.Add(job);
              continue;
            }
          }

          bool matchedAny = false;
          foreach (var w in wins) {
            if (w.Pid == 0) continue;
            ProcIdentity wId = GetCachedIdentity(w.Pid, procCache);
            if (!wId.Alive) continue;

            if (!ShouldMatchWindow(
              job.Pid,
              job.ExpectedExePath,
              job.ExpectedClass,
              job.TitleNeedle,
              job.VerifiedPids,
              w.Pid,
              wId.CreationTime,
              wId.ExePath,
              w.ClassName,
              w.Title
            )) {
              continue;
            }

            if (job.Pid == 0) {
              job.Pid = w.Pid;
              job.PidCreationTime = wId.CreationTime;
              job.VerifiedPids[w.Pid] = wId.CreationTime;
            }

            // Defense-in-depth re-check immediately before touching HWND properties/icon
            uint livePid = 0;
            if (!IsWindow(w.Hwnd)) continue;
            GetWindowThreadProcessId(w.Hwnd, out livePid);
            if (livePid != w.Pid) continue;
            StringBuilder clsNow = new StringBuilder(128);
            GetClassName(w.Hwnd, clsNow, clsNow.Capacity);
            if (!string.IsNullOrEmpty(job.ExpectedClass) && clsNow.ToString() != job.ExpectedClass) continue;
            ProcIdentity liveId = GetCachedIdentity(livePid, procCache);
            if (!liveId.Alive || liveId.CreationTime != wId.CreationTime || !string.Equals(liveId.ExePath, job.ExpectedExePath, StringComparison.OrdinalIgnoreCase)) continue;

            ApplyToWindow(w.Hwnd, job, pair);
            matchedAny = true;
          }

          if (job.Pid == 0 && !matchedAny && ageSec > 20.0) {
            toRemove.Add(job);
          }
        }

        if (toRemove.Count > 0) {
          lock (JobsLock) {
            foreach (var r in toRemove) Jobs.Remove(r);
          }
        }

        WakeEvent.WaitOne(anyUltraFresh ? 25 : anyFresh ? 250 : 1200);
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

/** Compile `mlionix-taskbar-helper-v6.exe` once into `cacheDir` using Windows' built-in Framework64 csc.exe. */
export async function ensureTaskbarHelperExe(cacheDir: string): Promise<string | null> {
  if (process.platform !== "win32") return null;
  mkdirSync(cacheDir, { recursive: true });
  for (const stale of [
    "aliasmode-taskbar-helper-v4.exe",
    "aliasmode-taskbar-helper-v4.cs",
    "aliasmode-taskbar-helper-v5.exe",
    "aliasmode-taskbar-helper-v5.cs",
  ]) {
    try { rmSync(join(cacheDir, stale), { force: true }); } catch {}
  }
  const exePath = join(cacheDir, "mlionix-taskbar-helper-v6.exe");
  const csPathCheck = join(cacheDir, "mlionix-taskbar-helper-v6.cs");
  if (existsSync(exePath)) {
    try {
      if (existsSync(csPathCheck) && Bun.file(csPathCheck).size === Buffer.byteLength(HELPER_CS_SOURCE, "utf8")) {
        const currentSrc = await Bun.file(csPathCheck).text();
        if (currentSrc === HELPER_CS_SOURCE) return exePath;
      }
    } catch {
      return exePath;
    }
  }

  if (helperCompilePromise) return helperCompilePromise;
  helperCompilePromise = (async () => {
    try {
      const windir = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
      const candidates = [
        join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
        join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
      ];
      const csc = candidates.find((p) => existsSync(p));
      if (!csc) return existsSync(exePath) ? exePath : null;

      const csPath = join(cacheDir, "mlionix-taskbar-helper-v6.cs");
      writeFileSync(csPath, HELPER_CS_SOURCE, "utf8");
      const tmpExePath = join(cacheDir, "mlionix-taskbar-helper-v6.tmp.exe");
      try { rmSync(tmpExePath, { force: true }); } catch {}
      const proc = Bun.spawn(
        [csc, "/nologo", "/target:winexe", "/optimize+", "/r:System.Core.dll", `/out:${tmpExePath}`, csPath],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      const code = await proc.exited;
      if (code === 0 && existsSync(tmpExePath)) {
        try {
          rmSync(exePath, { force: true });
          const { renameSync } = await import("node:fs");
          renameSync(tmpExePath, exePath);
        } catch {
          // If the resident daemon currently locks exePath, keep using it safely.
          try { rmSync(tmpExePath, { force: true }); } catch {}
        }
      }
      if (existsSync(exePath)) return exePath;
      return null;
    } catch {
      return existsSync(exePath) ? exePath : null;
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
  binaryPath?: string;
  titleLabel?: string;
  singleShot?: boolean;
  log?: (msg: string) => void;
}

export type TaskbarIconApplier = (req: TaskbarIconRequest) => Promise<void>;

export function expectedWindowClassForEngine(engine: "chromium" | "firefox"): string {
  return engine === "firefox" ? "MozillaWindowClass" : "Chrome_WidgetWin_1";
}

export function buildTaskbarHelperArgs(req: TaskbarIconRequest, icoPath: string): string[] {
  const badge = formatBadgeNumber(req.displayNo);
  const appId = `MlioNix.Profile.${req.profileId}.${badge}.v6`;
  const pidArg = Number.isInteger(req.pid) && req.pid > 0 ? req.pid : 0;
  return [
    String(pidArg),
    icoPath,
    appId,
    req.titleLabel ?? "",
    req.binaryPath ? req.binaryPath.trim() : "",
    expectedWindowClassForEngine(req.engine),
  ];
}

function isRealPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: string })?.code === "EPERM";
  }
}

/** Notify the running v6 taskbar icon helper to stop tracking a closed profile immediately. */
export function removeWindowsTaskbarIcon(cacheDir: string, profileId: string): void {
  if (process.platform !== "win32") return;
  try {
    const helperExe = join(cacheDir, "mlionix-taskbar-helper-v6.exe");
    if (!existsSync(helperExe)) return;
    const child = spawn(helperExe, ["--remove", `MlioNix.Profile.${profileId}.`], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch {}
}

/** Apply MoreLogin-style numbered taskbar badge to the launched browser window on Windows. */
export const applyWindowsTaskbarIcon: TaskbarIconApplier = async (req) => {
  const { profileId, pid, displayNo, engine, cacheDir, binaryPath, titleLabel, log } = req;
  if (process.platform !== "win32") return;
  if (pid > 0 && !isRealPidAlive(pid)) return;
  const hasValidPid = Number.isInteger(pid) && pid > 0;
  if (!hasValidPid && (!titleLabel || !binaryPath)) return;
  try {
    const icoPath = ensureNumberedIconFile(cacheDir, displayNo, engine);
    const helperExe = await ensureTaskbarHelperExe(cacheDir);
    if (!helperExe) {
      log?.(`taskbar helper unavailable for ${profileId}`);
      return;
    }
    const helperArgs = buildTaskbarHelperArgs(req, icoPath);
    // Fire-and-forget detached spawn: the first invocation stays resident as a
    // single-instance daemon holding the HICON handles alive until all tracked
    // browser windows close; subsequent invocations forward the request over the
    // named pipe and exit in < 20ms.
    const child = spawn(helperExe, helperArgs, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch (err) {
    log?.(`taskbar icon apply skipped for ${profileId}: ${err instanceof Error ? err.message : String(err)}`);
  }
};
