using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Text;

namespace MlioNixSync.Native;

public static class Win32
{
    private static readonly ConcurrentDictionary<IntPtr, object> s_hwndInputLocks = new();
    public static object GetHwndInputLock(IntPtr hwnd) => s_hwndInputLocks.GetOrAdd(hwnd, _ => new object());

    // O12: diagnostic sink for SendWindowModifiedKey. Assigned by the
    // GlobalInputSyncService constructor to a lambda that routes through
    // DiagLog (timestamp + file sink); null means no logging. Win32 never
    // writes files directly: it has no access to DiagLog, and a file write
    // here could run on a hook thread.
    internal static Action<string>? DiagLogSink;

    public const int WH_KEYBOARD_LL = 13;
    public const int WH_MOUSE_LL = 14;

    public const int WM_ACTIVATE = 0x0006;
    public const int WM_SETFOCUS = 0x0007;
    public const int WM_CLOSE = 0x0010;
    public const int WM_CANCELMODE = 0x001F;
    public const int WM_CONTEXTMENU = 0x007B;
    public const int WM_NCHITTEST = 0x0084;
    public const int WA_INACTIVE = 0;
    public const int WA_ACTIVE = 1;

    public const int HTMINBUTTON = 8;
    public const int HTMAXBUTTON = 9;
    public const int HTCLOSE = 20;

    public const int WM_KEYDOWN = 0x0100;
    public const int WM_KEYUP = 0x0101;
    public const int WM_CHAR = 0x0102;
    public const int WM_SYSKEYDOWN = 0x0104;
    public const int WM_SYSKEYUP = 0x0105;

    public const int WM_MOUSEMOVE = 0x0200;
    public const int WM_LBUTTONDOWN = 0x0201;
    public const int WM_LBUTTONUP = 0x0202;
    public const int WM_LBUTTONDBLCLK = 0x0203;
    public const int WM_RBUTTONDOWN = 0x0204;
    public const int WM_RBUTTONUP = 0x0205;
    public const int WM_MBUTTONDOWN = 0x0207;
    public const int WM_MBUTTONUP = 0x0208;
    public const int WM_MOUSEWHEEL = 0x020A;
    public const int WM_MOUSEHWHEEL = 0x020E;
    public const int WM_HOTKEY = 0x0312;

    public const int MK_LBUTTON = 0x0001;
    public const int MK_RBUTTON = 0x0002;
    public const int MK_MBUTTON = 0x0010;

    public const int SW_RESTORE = 9;
    public const int SW_SHOWNOACTIVATE = 4;
    public const int SW_MINIMIZE = 6;
    public const int SW_MAXIMIZE = 3;
    public const int SW_SHOW = 5;

    public static readonly IntPtr HWND_TOP = IntPtr.Zero;
    public static readonly IntPtr HWND_TOPMOST = new(-1);
    public static readonly IntPtr HWND_NOTOPMOST = new(-2);

    public const uint SWP_NOACTIVATE = 0x0010;
    public const uint SWP_NOZORDER = 0x0004;
    public const uint SWP_SHOWWINDOW = 0x0040;
    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_NOMOVE = 0x0002;

    public const uint WPF_RESTORETOMAXIMIZED = 0x0002;

    public const uint GA_ROOT = 2;
    public const uint GW_HWNDNEXT = 2;
    public const uint GW_HWNDPREV = 3;
    public const long WS_EX_TOPMOST = 0x00000008L;

    public const uint MOD_ALT = 0x0001;
    public const uint MOD_CONTROL = 0x0002;
    public const uint MOD_SHIFT = 0x0004;
    public const uint MOD_NOREPEAT = 0x4000;

    public const int VK_LBUTTON = 0x01;
    public const int VK_SHIFT = 0x10;
    public const int VK_CONTROL = 0x11;
    public const int VK_MENU = 0x12; // Alt
    public const int VK_CAPITAL = 0x14;
    public const int VK_PROCESSKEY = 0xE5;
    public const int VK_PACKET = 0xE7;

    public const uint EVENT_SYSTEM_MOVESIZESTART = 0x000A;
    public const uint EVENT_SYSTEM_MOVESIZEEND = 0x000B;
    public const uint WINEVENT_OUTOFCONTEXT = 0x0000;
    public const uint WINEVENT_SKIPOWNPROCESS = 0x0002;

    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const int ProcessCommandLineInformation = 60;

    public delegate IntPtr LowLevelProc(int nCode, IntPtr wParam, IntPtr lParam);
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    public delegate void WinEventDelegate(
        IntPtr hWinEventHook,
        uint eventType,
        IntPtr hwnd,
        int idObject,
        int idChild,
        uint dwEventThread,
        uint dwmsEventTime);

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
        public int Width => Right - Left;
        public int Height => Bottom - Top;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct WINDOWPLACEMENT
    {
        public int length;
        public uint flags;
        public int showCmd;
        public POINT ptMinPosition;
        public POINT ptMaxPosition;
        public RECT rcNormalPosition;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MSLLHOOKSTRUCT
    {
        public POINT pt;
        public uint mouseData;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct UNICODE_STRING
    {
        public ushort Length;
        public ushort MaximumLength;
        public IntPtr Buffer;
    }

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SetWindowsHookEx(int idHook, LowLevelProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    public static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr GetModuleHandle(string? lpModuleName);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, [MarshalAs(UnmanagedType.Bool)] bool fAttach);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsGUIThread([MarshalAs(UnmanagedType.Bool)] bool bConvert);

    [DllImport("user32.dll")]
    public static extern IntPtr GetFocus();

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT lpwndpl);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetWindowPlacement(IntPtr hWnd, [In] ref WINDOWPLACEMENT lpwndpl);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern IntPtr WindowFromPoint(POINT Point);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool PostMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);

    // Unicode PostMessage entry point. Required for WM_CHAR with non-ANSI Unicode code units:
    // the ANSI-imported PostMessage truncates wParam to the low byte (0x4E2D becomes 0x2D '-').
    [DllImport("user32.dll", EntryPoint = "PostMessageW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool PostMessageW(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern IntPtr SendMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SendMessageTimeout(
        IntPtr hWnd,
        int Msg,
        IntPtr wParam,
        IntPtr lParam,
        uint fuFlags,
        uint uTimeout,
        out IntPtr lpdwResult);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetKeyboardState(byte[] lpKeyState);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetKeyboardState(byte[] lpKeyState);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool OpenClipboard(IntPtr hWndNewOwner);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseClipboard();

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool EmptyClipboard();

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsClipboardFormatAvailable(uint format);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr GetClipboardData(uint uFormat);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalFree(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalLock(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalUnlock(IntPtr hMem);

    private const uint CF_UNICODETEXT = 13;
    private const uint GMEM_MOVEABLE = 0x0002;
    public const uint SMTO_ABORTIFHUNG = 0x0002;

    [DllImport("user32.dll")]
    public static extern uint MapVirtualKey(uint uCode, uint uMapType);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll")]
    public static extern short GetKeyState(int nVirtKey);

    [DllImport("user32.dll")]
    public static extern IntPtr SetWinEventHook(
        uint eventMin,
        uint eventMax,
        IntPtr hmodWinEventProc,
        WinEventDelegate lpfnWinEventProc,
        uint idProcess,
        uint idThread,
        uint dwFlags);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool UnhookWinEvent(IntPtr hWinEventHook);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll")]
    public static extern uint GetDoubleClickTime();

    [DllImport("user32.dll")]
    public static extern uint GetDpiForWindow(IntPtr hwnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int ToUnicode(
        uint wVirtKey,
        uint wScanCode,
        byte[] lpKeyState,
        [Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pwszBuff,
        int cchBuff,
        uint wFlags);

    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    private const uint TH32CS_SNAPPROCESS = 0x00000002;
    private const uint STILL_ACTIVE = 259;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PROCESSENTRY32W
    {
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

    public static bool IsProcessAlive(uint pid)
    {
        if (pid == 0) return false;
        IntPtr hProcess = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (hProcess == IntPtr.Zero) return false;
        try
        {
            return GetExitCodeProcess(hProcess, out uint code) && code == STILL_ACTIVE;
        }
        finally
        {
            CloseHandle(hProcess);
        }
    }

    public static HashSet<uint> FindDescendantPids(uint rootPid)
    {
        var result = new HashSet<uint>();
        if (rootPid == 0) return result;

        IntPtr snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snap == IntPtr.Zero || snap == new IntPtr(-1))
            return result;

        try
        {
            var childrenByParent = new Dictionary<uint, List<uint>>();
            var entry = new PROCESSENTRY32W { dwSize = (uint)Marshal.SizeOf<PROCESSENTRY32W>() };
            if (Process32FirstW(snap, ref entry))
            {
                do
                {
                    if (entry.th32ProcessID != 0 && entry.th32ProcessID != entry.th32ParentProcessID)
                    {
                        if (!childrenByParent.TryGetValue(entry.th32ParentProcessID, out var list))
                        {
                            list = new List<uint>();
                            childrenByParent[entry.th32ParentProcessID] = list;
                        }
                        list.Add(entry.th32ProcessID);
                    }
                } while (Process32NextW(snap, ref entry));
            }

            var queue = new Queue<uint>();
            queue.Enqueue(rootPid);
            while (queue.Count > 0)
            {
                uint cur = queue.Dequeue();
                if (!childrenByParent.TryGetValue(cur, out var kids)) continue;
                foreach (uint kid in kids)
                {
                    if (result.Add(kid))
                        queue.Enqueue(kid);
                }
            }
        }
        finally
        {
            CloseHandle(snap);
        }

        return result;
    }

    [DllImport("ntdll.dll")]
    private static extern int NtQueryInformationProcess(
        IntPtr processHandle,
        int processInformationClass,
        IntPtr processInformation,
        int processInformationLength,
        out int returnLength);

    private const uint SPI_GETWHEELSCROLLLINES = 0x0068;
    private const uint WHEEL_PAGESCROLL = uint.MaxValue;

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SystemParametersInfo(uint uiAction, uint uiParam, out uint pvParam, uint fWinIni);

    /// <summary>
    /// Converts a Win32 WM_MOUSEWHEEL delta (+120 up / -120 down) into the exact CSS pixel
    /// deltaY that Chromium computes internally on Windows: (-wheelDelta / 120) * lines * (100 / 3).
    /// With default Windows setting SPI_GETWHEELSCROLLLINES=3, one notch (+120/-120) equals 100 CSS px
    /// instead of raw 120 px.
    /// </summary>
    public static double WheelDeltaToCssPixels(short wheelDelta, double viewportCssHeight = 600.0)
    {
        if (wheelDelta == 0) return 0.0;
        uint scrollLines = 3;
        if (!SystemParametersInfo(SPI_GETWHEELSCROLLLINES, 0, out scrollLines, 0))
            scrollLines = 3;

        double notches = -wheelDelta / 120.0;
        if (scrollLines == WHEEL_PAGESCROLL)
        {
            double pagePx = Math.Max(100.0, viewportCssHeight * 0.875);
            return notches * pagePx;
        }
        if (scrollLines == 0) return 0.0;

        // Blink ui/events/blink/web_input_event_builders_win.cc: kWheelScrollLinesMultiplier = 100 / 3.0f
        return notches * scrollLines * (100.0 / 3.0);
    }

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT
    {
        public uint type; // 0=MOUSE, 1=KEYBOARD
        public InputUnion U;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [DllImport("user32.dll")]
    public static extern int GetSystemMetrics(int nIndex);

    public static void SimulateRealMouseClick(int screenX, int screenY)
    {
        int sw = Math.Max(1, GetSystemMetrics(0));
        int sh = Math.Max(1, GetSystemMetrics(1));
        int absX = (int)Math.Round(screenX * 65535.0 / (sw - 1));
        int absY = (int)Math.Round(screenY * 65535.0 / (sh - 1));

        var inputs = new INPUT[3];
        inputs[0].type = 0;
        inputs[0].U.mi = new MOUSEINPUT { dx = absX, dy = absY, dwFlags = 0x8001 }; // MOVE | ABSOLUTE
        inputs[1].type = 0;
        inputs[1].U.mi = new MOUSEINPUT { dx = absX, dy = absY, dwFlags = 0x8002 }; // LEFTDOWN | ABSOLUTE
        inputs[2].type = 0;
        inputs[2].U.mi = new MOUSEINPUT { dx = absX, dy = absY, dwFlags = 0x8004 }; // LEFTUP | ABSOLUTE
        SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
    }

    public static void SimulateRealKeyTap(ushort vk)
    {
        ushort scan = (ushort)MapVirtualKey(vk, 0);
        var inputs = new INPUT[2];
        inputs[0].type = 1;
        inputs[0].U.ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = 0 };
        inputs[1].type = 1;
        inputs[1].U.ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = 0x0002 }; // KEYUP
        SendInput(2, inputs, Marshal.SizeOf<INPUT>());
    }

    public static IntPtr MakeLParam(int loWord, int hiWord)
        => (IntPtr)(((hiWord & 0xFFFF) << 16) | (loWord & 0xFFFF));

    public static IntPtr BuildKeyLParam(uint scanCode, bool keyUp, bool extended = false)
    {
        long v = 1L | ((long)(scanCode & 0xFF) << 16);
        if (extended) v |= 1L << 24;
        if (keyUp) v |= (1L << 30) | (1L << 31);
        return (IntPtr)unchecked((int)v);
    }

    public static string GetWindowClass(IntPtr hWnd)
    {
        var sb = new StringBuilder(128);
        int len = GetClassName(hWnd, sb, sb.Capacity);
        return len > 0 ? sb.ToString() : string.Empty;
    }

    public static string GetWindowTitle(IntPtr hWnd)
    {
        var sb = new StringBuilder(256);
        int len = GetWindowText(hWnd, sb, sb.Capacity);
        return len > 0 ? sb.ToString() : string.Empty;
    }

    public static string? TryGetProcessCommandLine(uint pid)
    {
        IntPtr hProcess = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (hProcess == IntPtr.Zero) return null;
        IntPtr buffer = IntPtr.Zero;
        try
        {
            const int MaxBufBytes = 1024 * 1024;
            const int StatusInfoLengthMismatch = unchecked((int)0xC0000004);
            const int StatusBufferTooSmall = unchecked((int)0xC0000023);
            const int StatusBufferOverflow = unchecked((int)0x80000005);

            int status = NtQueryInformationProcess(hProcess, ProcessCommandLineInformation, IntPtr.Zero, 0, out int needed);
            int allocSize = (needed > 0 && needed <= MaxBufBytes) ? needed : 8192;
            buffer = Marshal.AllocHGlobal(allocSize);
            status = NtQueryInformationProcess(hProcess, ProcessCommandLineInformation, buffer, allocSize, out needed);
            if (status != 0)
            {
                bool isSizeError = status == StatusInfoLengthMismatch || status == StatusBufferTooSmall || status == StatusBufferOverflow;
                if (!isSizeError || needed <= 0 || needed > MaxBufBytes)
                    return null;

                Marshal.FreeHGlobal(buffer);
                buffer = IntPtr.Zero;
                allocSize = needed;
                buffer = Marshal.AllocHGlobal(allocSize);
                status = NtQueryInformationProcess(hProcess, ProcessCommandLineInformation, buffer, allocSize, out _);
                if (status != 0) return null;
            }
            if (allocSize < Marshal.SizeOf<UNICODE_STRING>()) return null;
            var us = Marshal.PtrToStructure<UNICODE_STRING>(buffer);
            if (us.Buffer == IntPtr.Zero || us.Length == 0) return string.Empty;
            long bufStart = buffer.ToInt64();
            long bufEnd = bufStart + allocSize;
            long strStart = us.Buffer.ToInt64();
            long strEnd = strStart + us.Length;
            if (strStart < bufStart || strEnd > bufEnd || strEnd < strStart) return null;
            return Marshal.PtrToStringUni(us.Buffer, us.Length / 2);
        }
        catch
        {
            return null;
        }
        finally
        {
            if (buffer != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(buffer);
                buffer = IntPtr.Zero;
            }
            CloseHandle(hProcess);
        }
    }

    public static string? TranslateVirtualKeyToChar(uint vkCode, uint scanCode, bool shift, bool capsLock)
    {
        var keyState = new byte[256];
        if (shift) keyState[VK_SHIFT] = 0x80;
        if (capsLock) keyState[VK_CAPITAL] = 0x01;
        var sb = new StringBuilder(8);
        int rc = ToUnicode(vkCode, scanCode, keyState, sb, sb.Capacity, 0x4);
        if (rc > 0)
        {
            string s = sb.ToString(0, rc);
            if (!char.IsControl(s[0])) return s;
        }
        return null;
    }

    /// <summary>
    /// Pure Win32 clipboard reader (zero OLE/COM RPC marshaling).
    /// Safe inside WH_KEYBOARD_LL synchronous input callbacks where WPF Clipboard.GetText throws RPC_E_CANTCALLOUT_ININPUTSYNCCALL (0x8001010D).
    /// </summary>
    public static string? TryGetClipboardUnicodeText()
    {
        try
        {
            if (!IsClipboardFormatAvailable(CF_UNICODETEXT))
                return null;

            for (int attempt = 0; attempt < 4; attempt++)
            {
                if (OpenClipboard(IntPtr.Zero))
                {
                    try
                    {
                        IntPtr hData = GetClipboardData(CF_UNICODETEXT);
                        if (hData == IntPtr.Zero) return null;
                        IntPtr locked = GlobalLock(hData);
                        if (locked == IntPtr.Zero) return null;
                        try
                        {
                            return Marshal.PtrToStringUni(locked);
                        }
                        finally
                        {
                            GlobalUnlock(hData);
                        }
                    }
                    finally
                    {
                        CloseClipboard();
                    }
                }
                Thread.SpinWait(250);
            }
        }
        catch { }
        return null;
    }

    public static bool TrySetClipboardUnicodeText(string text)
    {
        try
        {
            byte[] bytes = Encoding.Unicode.GetBytes((text ?? string.Empty) + "\0");
            for (int attempt = 0; attempt < 5; attempt++)
            {
                if (OpenClipboard(IntPtr.Zero))
                {
                    IntPtr hGlobal = IntPtr.Zero;
                    try
                    {
                        EmptyClipboard();
                        hGlobal = GlobalAlloc(GMEM_MOVEABLE, (UIntPtr)bytes.Length);
                        if (hGlobal == IntPtr.Zero) return false;
                        IntPtr target = GlobalLock(hGlobal);
                        if (target == IntPtr.Zero)
                        {
                            GlobalFree(hGlobal);
                            return false;
                        }
                        try
                        {
                            Marshal.Copy(bytes, 0, target, bytes.Length);
                        }
                        finally
                        {
                            GlobalUnlock(hGlobal);
                        }
                        if (SetClipboardData(CF_UNICODETEXT, hGlobal) != IntPtr.Zero)
                        {
                            hGlobal = IntPtr.Zero; // Owned by OS clipboard now
                            return true;
                        }
                        GlobalFree(hGlobal);
                        hGlobal = IntPtr.Zero;
                        return false;
                    }
                    finally
                    {
                        if (hGlobal != IntPtr.Zero) GlobalFree(hGlobal);
                        CloseClipboard();
                    }
                }
                Thread.Sleep(10);
            }
        }
        catch { }
        return false;
    }

    /// <summary>
    /// Sends a modifier-chord key (such as Ctrl+L, Ctrl+A, Ctrl+Z, Ctrl+X, Ctrl+Backspace) to an unfocused Chromium Views window
    /// by temporarily syncing the target UI thread's Win32 keyboard state table during SendMessageTimeout.
    /// </summary>
    /// <returns>
    /// True when the synthetic modifier state was actually shared with the target UI
    /// thread (AttachThreadInput succeeded, or the key was sent on the same thread).
    /// False means the target may have seen a BARE key instead of the chord: e.g. a
    /// Ctrl+'=' zoom key (vk 0xBB) arriving without Ctrl is typed as '=' into whatever
    /// has focus. Callers must log a false return instead of silently assuming the
    /// chord landed (O11 diagnostic: this is the prime suspect for the stray '=' in
    /// the slave Omnibox after paste+Enter; the ';' half has no proven in-code source
    /// yet and must be pinned by the per-key diagnostic log, not guessed).
    /// </returns>
    public static bool SendWindowModifiedKey(IntPtr hwnd, int vk, bool ctrl, bool shift = false, bool alt = false, bool activateWindow = true)
    {
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) return false;

        uint targetTid = GetWindowThreadProcessId(hwnd, out _);
        uint curTid = GetCurrentThreadId();
        bool attached = false;
        var orig = new byte[256];
        var mod = new byte[256];

        lock (GetHwndInputLock(hwnd))
        try
        {
            // Convert ThreadPool worker threads to Win32 GUI threads BEFORE AttachThreadInput;
            // otherwise AttachThreadInput fails when curTid has no Win32 message queue yet!
            IsGUIThread(true);

            if (activateWindow)
                SendMessageTimeout(hwnd, WM_ACTIVATE, (IntPtr)WA_ACTIVE, IntPtr.Zero, SMTO_ABORTIFHUNG, 200, out _);
            SendMessageTimeout(hwnd, WM_SETFOCUS, IntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, 200, out _);

            if (targetTid != 0 && targetTid != curTid)
                attached = AttachThreadInput(curTid, targetTid, true);

            GetKeyboardState(orig);
            Array.Copy(orig, mod, 256);
            mod[VK_CONTROL] = ctrl ? (byte)0x80 : (byte)0;
            mod[0xA2] = ctrl ? (byte)0x80 : (byte)0; // VK_LCONTROL
            mod[VK_SHIFT] = shift ? (byte)0x80 : (byte)0;
            mod[0xA0] = shift ? (byte)0x80 : (byte)0; // VK_LSHIFT
            mod[VK_MENU] = alt ? (byte)0x80 : (byte)0;
            mod[0xA4] = alt ? (byte)0x80 : (byte)0; // VK_LMENU
            SetKeyboardState(mod);

            uint sc = MapVirtualKey((uint)vk, 0);
            int downMsg = alt && !ctrl ? WM_SYSKEYDOWN : WM_KEYDOWN;
            int upMsg = alt && !ctrl ? WM_SYSKEYUP : WM_KEYUP;
            long lpDown = BuildKeyLParam(sc, keyUp: false).ToInt64();
            long lpUp = BuildKeyLParam(sc, keyUp: true).ToInt64();
            if (alt)
            {
                lpDown |= 1L << 29;
                lpUp |= 1L << 29;
            }

            bool isOmniboxFocusShortcut = (ctrl && !alt && !shift && vk is 0x4C or 0x4B or 0x45) ||
                                          (!ctrl && !alt && vk == 0x75) ||
                                          (!ctrl && alt && vk == 0x44);
            if (attached && isOmniboxFocusShortcut)
            {
                IntPtr focusedChild = GetFocus();
                if (focusedChild != IntPtr.Zero && focusedChild != hwnd && GetAncestor(focusedChild, GA_ROOT) == hwnd)
                {
                    SendMessageTimeout(focusedChild, downMsg, (IntPtr)vk, (IntPtr)unchecked((int)lpDown), SMTO_ABORTIFHUNG, 200, out _);
                    SendMessageTimeout(focusedChild, upMsg, (IntPtr)vk, (IntPtr)unchecked((int)lpUp), SMTO_ABORTIFHUNG, 200, out _);
                }
            }

            SendMessageTimeout(hwnd, downMsg, (IntPtr)vk, (IntPtr)unchecked((int)lpDown), SMTO_ABORTIFHUNG, 250, out _);
            SendMessageTimeout(hwnd, upMsg, (IntPtr)vk, (IntPtr)unchecked((int)lpUp), SMTO_ABORTIFHUNG, 250, out _);

            SetKeyboardState(orig);
        }
        catch { }
        finally
        {
            if (attached)
                AttachThreadInput(curTid, targetTid, false);
        }
        // O12: per-key diagnostic via the sink (see DiagLogSink). The value
        // logged as "attached" is this method's return value: AttachThreadInput
        // success, or true when the key was sent on the target thread itself.
        bool attachedOk = attached || targetTid == curTid;
        try { DiagLogSink?.Invoke($"0x{hwnd.ToInt64():X}|vk=0x{vk:X2} ctrl={ctrl} shift={shift} alt={alt} attached={attachedOk}"); }
        catch { }
        return attachedOk;
    }

    // ==================== DISPLAY / MONITOR ENUMERATION & DPI ====================

    public const uint MONITOR_DEFAULTTONULL = 0x00000000;
    public const uint MONITOR_DEFAULTTOPRIMARY = 0x00000001;
    public const uint MONITOR_DEFAULTTONEAREST = 0x00000002;
    public const uint MONITORINFOF_PRIMARY = 0x00000001;
    public const int MDT_EFFECTIVE_DPI = 0;

    public const uint QDC_ONLY_ACTIVE_PATHS = 0x00000002;
    public const int DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME = 1;
    public const uint DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS = 6;
    public const uint DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED = 11;
    public const uint DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED = 13;
    public const uint DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL = 0x80000000;

    public delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdcMonitor, ref RECT lprcMonitor, IntPtr dwData);

    [DllImport("user32.dll")]
    public static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFOEX lpmi);

    [DllImport("user32.dll")]
    public static extern IntPtr MonitorFromPoint(POINT pt, uint dwFlags);

    [DllImport("user32.dll")]
    public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);

    [DllImport("shcore.dll")]
    public static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern bool EnumDisplayDevices(string? lpDevice, uint iDevNum, ref DISPLAY_DEVICE lpDisplayDevice, uint dwFlags);

    [DllImport("user32.dll")]
    public static extern int GetDisplayConfigBufferSizes(uint flags, out uint numPathArrayElements, out uint numModeInfoArrayElements);

    [DllImport("user32.dll")]
    public static extern int QueryDisplayConfig(
        uint flags,
        ref uint numPathArrayElements,
        [Out] DISPLAYCONFIG_PATH_INFO[] pathArray,
        ref uint numModeInfoArrayElements,
        [Out] DISPLAYCONFIG_MODE_INFO[] modeInfoArray,
        IntPtr currentTopologyId);

    [DllImport("user32.dll")]
    public static extern int DisplayConfigGetDeviceInfo(ref DISPLAYCONFIG_SOURCE_DEVICE_NAME requestPacket);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct MONITORINFOEX
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string szDevice;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct DISPLAY_DEVICE
    {
        public int cb;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string DeviceName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string DeviceString;
        public uint StateFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string DeviceID;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string DeviceKey;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct LUID
    {
        public uint LowPart;
        public int HighPart;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_RATIONAL
    {
        public uint Numerator;
        public uint Denominator;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_PATH_SOURCE_INFO
    {
        public LUID adapterId;
        public uint id;
        public uint modeInfoIdx;
        public uint statusFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_PATH_TARGET_INFO
    {
        public LUID adapterId;
        public uint id;
        public uint modeInfoIdx;
        public uint outputTechnology;
        public uint rotation;
        public uint scaling;
        public DISPLAYCONFIG_RATIONAL refreshRate;
        public uint scanLineOrdering;
        [MarshalAs(UnmanagedType.Bool)]
        public bool targetAvailable;
        public uint statusFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_PATH_INFO
    {
        public DISPLAYCONFIG_PATH_SOURCE_INFO sourceInfo;
        public DISPLAYCONFIG_PATH_TARGET_INFO targetInfo;
        public uint flags;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_MODE_INFO
    {
        public uint infoType;
        public uint id;
        public LUID adapterId;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 48)]
        public byte[] modeInfoData;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_DEVICE_INFO_HEADER
    {
        public int type;
        public int size;
        public LUID adapterId;
        public uint id;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct DISPLAYCONFIG_SOURCE_DEVICE_NAME
    {
        public DISPLAYCONFIG_DEVICE_INFO_HEADER header;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string viewGdiDeviceName;
    }
}
