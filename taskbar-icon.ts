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
 * Crisp 7x11 bitmap glyphs for digits '0'-'9' (1 = ink, ' ' = transparent).
 * High-legibility bold proportions tuned specifically for 16px-64px taskbar icons.
 */
const GLYPHS_7X11: Record<string, string[]> = {
  "0": [
    " 11111 ",
    "1111111",
    "11   11",
    "11   11",
    "11   11",
    "11   11",
    "11   11",
    "11   11",
    "11   11",
    "1111111",
    " 11111 ",
  ],
  "1": [
    "   11  ",
    " 1111  ",
    "11111  ",
    "   11  ",
    "   11  ",
    "   11  ",
    "   11  ",
    "   11  ",
    "   11  ",
    "1111111",
    "1111111",
  ],
  "2": [
    " 11111 ",
    "1111111",
    "11   11",
    "     11",
    "    11 ",
    "  111  ",
    " 111   ",
    "11     ",
    "11     ",
    "1111111",
    "1111111",
  ],
  "3": [
    " 11111 ",
    "1111111",
    "11   11",
    "     11",
    "  1111 ",
    "  1111 ",
    "     11",
    "     11",
    "11   11",
    "1111111",
    " 11111 ",
  ],
  "4": [
    "   111 ",
    "  1111 ",
    " 11 11 ",
    " 11 11 ",
    "11  11 ",
    "11  11 ",
    "1111111",
    "1111111",
    "    11 ",
    "    11 ",
    "    11 ",
  ],
  "5": [
    "1111111",
    "1111111",
    "11     ",
    "11     ",
    "111111 ",
    "1111111",
    "     11",
    "     11",
    "11   11",
    "1111111",
    " 11111 ",
  ],
  "6": [
    " 11111 ",
    "1111111",
    "11     ",
    "11     ",
    "111111 ",
    "1111111",
    "11   11",
    "11   11",
    "11   11",
    "1111111",
    " 11111 ",
  ],
  "7": [
    "1111111",
    "1111111",
    "     11",
    "    11 ",
    "    11 ",
    "   11  ",
    "   11  ",
    "  11   ",
    "  11   ",
    "  11   ",
    "  11   ",
  ],
  "8": [
    " 11111 ",
    "1111111",
    "11   11",
    "11   11",
    " 11111 ",
    " 11111 ",
    "11   11",
    "11   11",
    "11   11",
    "1111111",
    " 11111 ",
  ],
  "9": [
    " 11111 ",
    "1111111",
    "11   11",
    "11   11",
    "11   11",
    "1111111",
    " 111111",
    "     11",
    "     11",
    "1111111",
    " 11111 ",
  ],
};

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

  // Bold dark digits ("01", "26", "150") across the top half
  const chars = [...text].filter((ch) => GLYPHS_7X11[ch]);
  if (chars.length > 0) {
    const glyphW = 7;
    const glyphH = 11;
    const gap = chars.length >= 4 ? 1 : 1.5;
    const totalLogicalW = chars.length * glyphW + (chars.length - 1) * gap;
    const maxDrawW = size * 0.82;
    const maxDrawH = size * 0.37;
    const scale = Math.min(maxDrawW / totalLogicalW, maxDrawH / glyphH);
    const drawW = totalLogicalW * scale;
    const drawH = glyphH * scale;
    const startX = (size - drawW) / 2;
    const startY = size * 0.09;

    const minPx = Math.max(0, Math.floor(startX - 1));
    const maxPx = Math.min(size - 1, Math.ceil(startX + drawW + 1));
    const minPy = Math.max(0, Math.floor(startY - 1));
    const maxPy = Math.min(size - 1, Math.ceil(startY + drawH + 1));

    for (let py = minPy; py <= maxPy; py++) {
      for (let px = minPx; px <= maxPx; px++) {
        let hits = 0;
        for (const oy of [0.25, 0.75]) {
          for (const ox of [0.25, 0.75]) {
            const lx = (px + ox - startX) / scale;
            const ly = (py + oy - startY) / scale;
            if (lx < 0 || ly < 0 || ly >= glyphH) continue;
            const slotW = glyphW + gap;
            const charIdx = Math.floor(lx / slotW);
            const inCharX = lx - charIdx * slotW;
            if (charIdx >= 0 && charIdx < chars.length && inCharX >= 0 && inCharX < glyphW) {
              const glyph = GLYPHS_7X11[chars[charIdx]!]!;
              const row = glyph[Math.floor(ly)];
              if (row?.[Math.floor(inCharX)] === "1") hits++;
            }
          }
        }
        if (hits > 0) {
          const idx = (py * size + px) * 4;
          blendPixel(pixels, idx, 15, 23, 42, hits / 4); // #0F172A ultra-crisp dark slate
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

/** Build a complete multi-resolution Windows .ico file (16, 24, 32, 48, 64) for all DPI scales. */
export function buildNumberedIcoBuffer(
  displayNo: string | number | null | undefined,
  engine: "chromium" | "firefox" = "chromium",
): Buffer {
  const badgeText = formatBadgeNumber(displayNo);
  const sizes = [16, 24, 32, 48, 64];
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
  const icoPath = join(cacheDir, `aliasmode-taskbar-${engine}-${safeTag}-v3.ico`);
  if (!existsSync(icoPath)) {
    writeFileSync(icoPath, buildNumberedIcoBuffer(badgeText, engine));
  }
  return icoPath;
}

/**
 * Native C# Win32 helper compiled once by Windows' built-in Framework64 csc.exe into a
 * zero-window GUI executable (`aliasmode-taskbar-helper-v3.exe`).
 *
 * Key Windows 11 Taskbar guarantees:
 * 1. Exact 24-byte x64 PROPVARIANT layout so SHGetPropertyStoreForWindow SetValue/Commit succeeds.
 * 2. Cycles PKEY_AppUserModel_ID (VT_EMPTY -> Commit -> RelaunchIconResource + AppID -> Commit)
 *    so Explorer.exe immediately invalidates Chromium's cached blue icon and loads our .ico.
 * 3. Sets both SetClassLongPtrW (GCLP_HICON / GCLP_HICONSM) and WM_SETICON (ICON_BIG / ICON_SMALL).
 * 4. Walks process tree (targetPid + child processes) AND optional title label match, re-applying
 *    over the first ~4.5s so Chromium's own startup icon initialization cannot overwrite our badge.
 */
const HELPER_CS_SOURCE = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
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
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadImage(IntPtr hInst, string lpszName, uint uType, int cx, int cy, uint fuLoad);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);
  [DllImport("user32.dll", EntryPoint = "SetClassLongPtrW")] static extern IntPtr SetClassLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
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

  static HashSet<uint> CollectProcessTree(uint rootPid) {
    var set = new HashSet<uint>();
    if (rootPid == 0) return set;
    set.Add(rootPid);
    IntPtr snap = CreateToolhelp32Snapshot(0x00000002, 0);
    if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return set;
    try {
      var list = new List<KeyValuePair<uint, uint>>();
      PROCESSENTRY32 pe = new PROCESSENTRY32();
      pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
      if (Process32First(snap, ref pe)) {
        do {
          list.Add(new KeyValuePair<uint, uint>(pe.th32ProcessID, pe.th32ParentProcessID));
        } while (Process32Next(snap, ref pe));
      }
      bool added = true;
      while (added) {
        added = false;
        foreach (var kv in list) {
          if (!set.Contains(kv.Key) && set.Contains(kv.Value)) {
            set.Add(kv.Key);
            added = true;
          }
        }
      }
    } finally {
      CloseHandle(snap);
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

  static int ApplyOnce(uint rootPid, string icoPath, string appId, string titleNeedle, IntPtr hBig, IntPtr hSmall) {
    var pids = CollectProcessTree(rootPid);
    int count = 0;
    Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
    Guid fmt = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    PROPERTYKEY pkRelaunchCmd = new PROPERTYKEY { fmtid = fmt, pid = 2 };
    PROPERTYKEY pkRelaunchIcon = new PROPERTYKEY { fmtid = fmt, pid = 3 };
    PROPERTYKEY pkRelaunchName = new PROPERTYKEY { fmtid = fmt, pid = 4 };
    PROPERTYKEY pkAppId = new PROPERTYKEY { fmtid = fmt, pid = 5 };
    PROPERTYKEY pkPreventPin = new PROPERTYKEY { fmtid = fmt, pid = 9 };

    EnumWindows((hWnd, lParam) => {
      if (!IsWindow(hWnd) || GetWindow(hWnd, 4) != IntPtr.Zero) return true;
      StringBuilder clsSb = new StringBuilder(128);
      GetClassName(hWnd, clsSb, clsSb.Capacity);
      string cls = clsSb.ToString();
      if (cls != "Chrome_WidgetWin_1" && cls != "MozillaWindowClass") return true;

      uint winPid = 0;
      GetWindowThreadProcessId(hWnd, out winPid);
      StringBuilder titleSb = new StringBuilder(512);
      GetWindowText(hWnd, titleSb, titleSb.Capacity);
      string title = titleSb.ToString();
      if (title.Length == 0 && !IsWindowVisible(hWnd)) return true;

      bool pidMatch = pids.Contains(winPid);
      bool titleMatch = !string.IsNullOrEmpty(titleNeedle) && title.IndexOf(titleNeedle, StringComparison.OrdinalIgnoreCase) >= 0;
      if (!pidMatch && !titleMatch) return true;

      IPropertyStore store;
      if (SHGetPropertyStoreForWindow(hWnd, ref iid, out store) == 0 && store != null) {
        try {
          PROPVARIANT cur = new PROPVARIANT();
          string curId = "";
          if (store.GetValue(ref pkAppId, out cur) == 0 && cur.vt == 31 && cur.pszVal != IntPtr.Zero) {
            curId = Marshal.PtrToStringUni(cur.pszVal) ?? "";
          }
          PropVariantClear(ref cur);

          // If Chromium still has its default AppUserModelID, cycle through VT_EMPTY first
          // so Windows 11 Taskbar immediately drops the cached chrome.exe icon and reloads ours.
          if (curId != appId) {
            PROPVARIANT empty = new PROPVARIANT { vt = 0 };
            store.SetValue(ref pkAppId, ref empty);
            store.Commit();

            PROPVARIANT pin = new PROPVARIANT { vt = 11, boolVal = -1 };
            store.SetValue(ref pkPreventPin, ref pin);
            SetStringProp(store, ref pkRelaunchIcon, icoPath + ",0");
            SetStringProp(store, ref pkRelaunchName, appId);
            SetStringProp(store, ref pkRelaunchCmd, icoPath);
            SetStringProp(store, ref pkAppId, appId);
            store.Commit();
          } else {
            SetStringProp(store, ref pkRelaunchIcon, icoPath + ",0");
            store.Commit();
          }
        } catch {}
      }

      IntPtr res;
      if (hBig != IntPtr.Zero) {
        SetClassLongPtr(hWnd, -14, hBig);
        SendMessageTimeout(hWnd, 0x0080, new IntPtr(1), hBig, 0x0002, 200, out res);
      }
      if (hSmall != IntPtr.Zero) {
        SetClassLongPtr(hWnd, -34, hSmall);
        SendMessageTimeout(hWnd, 0x0080, IntPtr.Zero, hSmall, 0x0002, 200, out res);
      }
      // Trigger non-client frame refresh
      SetWindowPos(hWnd, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020);
      count++;
      return true;
    }, IntPtr.Zero);

    return count;
  }

  [STAThread]
  public static int Main(string[] args) {
    if (args.Length < 3) return 2;
    uint targetPid = 0;
    uint.TryParse(args[0], out targetPid);
    string icoPath = args[1];
    string appId = args[2];
    string titleNeedle = args.Length >= 4 ? args[3] : "";
    bool singleShot = args.Length >= 5 && args[4] == "--once";

    if (!File.Exists(icoPath)) return 3;
    IntPtr hBig = LoadImage(IntPtr.Zero, icoPath, 1, 48, 48, 0x0010);
    IntPtr hSmall = LoadImage(IntPtr.Zero, icoPath, 1, 16, 16, 0x0010);
    if (hBig == IntPtr.Zero) hBig = LoadImage(IntPtr.Zero, icoPath, 1, 32, 32, 0x0010);
    if (hBig == IntPtr.Zero) return 4;

    if (singleShot) {
      return ApplyOnce(targetPid, icoPath, appId, titleNeedle, hBig, hSmall) > 0 ? 0 : 1;
    }

    // Multi-pass loop: wait up to 5s for window mapping, then re-assert over 3.5s
    // so Chromium's own post-launch UpdateWindowIcon never overwrites our numbered badge.
    int matched = 0;
    for (int i = 0; i < 16; i++) {
      matched = ApplyOnce(targetPid, icoPath, appId, titleNeedle, hBig, hSmall);
      if (matched > 0) break;
      Thread.Sleep(300);
    }
    if (matched > 0) {
      int[] delays = new int[] { 500, 900, 1500 };
      foreach (int d in delays) {
        Thread.Sleep(d);
        ApplyOnce(targetPid, icoPath, appId, titleNeedle, hBig, hSmall);
      }
      return 0;
    }
    return 1;
  }
}
`;

let helperCompilePromise: Promise<string | null> | null = null;

/** Compile `aliasmode-taskbar-helper-v3.exe` once into `cacheDir` using Windows' built-in Framework64 csc.exe. */
export async function ensureTaskbarHelperExe(cacheDir: string): Promise<string | null> {
  if (process.platform !== "win32") return null;
  mkdirSync(cacheDir, { recursive: true });
  const exePath = join(cacheDir, "aliasmode-taskbar-helper-v3.exe");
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

      const csPath = join(cacheDir, "aliasmode-taskbar-helper-v3.cs");
      writeFileSync(csPath, HELPER_CS_SOURCE, "utf8");
      const proc = Bun.spawn(
        [csc, "/nologo", "/target:winexe", "/optimize+", `/out:${exePath}`, csPath],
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
  singleShot,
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
    const appId = `AliasMode.Profile.${profileId}.${badge}.v3`;
    const args = [
      helperExe,
      String(pid > 0 ? pid : 0),
      icoPath,
      appId,
      titleLabel ?? "",
      ...(singleShot ? ["--once"] : []),
    ];
    const child = Bun.spawn(args, { stdout: "ignore", stderr: "ignore", windowsHide: true });
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
    }, 10_000);
    await child.exited.finally(() => clearTimeout(timer));
  } catch (err) {
    log?.(`taskbar icon apply skipped for ${profileId}: ${err instanceof Error ? err.message : String(err)}`);
  }
};
