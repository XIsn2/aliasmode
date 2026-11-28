using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Input;
using System.Windows.Interop;
using AliasModeSync.Native;

namespace AliasModeSync.Services;

public enum SyncHotkeyAction
{
    StartPause = 9101,
    StopSync = 9102,
    ToggleBar = 9103,
    ShowWindows = 9104,
}

public readonly record struct HotkeyChord(bool Ctrl, bool Alt, bool Shift, uint VirtualKey)
{
    public bool IsValid => VirtualKey != 0;

    public uint Win32Modifiers =>
        (Ctrl ? Win32.MOD_CONTROL : 0u) |
        (Alt ? Win32.MOD_ALT : 0u) |
        (Shift ? Win32.MOD_SHIFT : 0u) |
        Win32.MOD_NOREPEAT;

    public string ToDisplayString()
    {
        if (!IsValid) return "未设置";
        var parts = new List<string>(4);
        if (Ctrl) parts.Add("Ctrl");
        if (Alt) parts.Add("Alt");
        if (Shift) parts.Add("Shift");
        parts.Add(FormatVirtualKey(VirtualKey));
        return string.Join(" + ", parts);
    }

    public bool Matches(bool ctrl, bool alt, bool shift, uint vk)
        => IsValid && Ctrl == ctrl && Alt == alt && Shift == shift && VirtualKey == vk;

    public static bool TryParse(string? text, out HotkeyChord chord)
    {
        chord = default;
        if (string.IsNullOrWhiteSpace(text)) return false;

        bool ctrl = false, alt = false, shift = false;
        uint vk = 0;

        foreach (string raw in text.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            string token = raw.Trim();
            if (token.Length == 0) continue;

            if (token.Equals("Ctrl", StringComparison.OrdinalIgnoreCase) ||
                token.Equals("Control", StringComparison.OrdinalIgnoreCase))
            {
                ctrl = true;
            }
            else if (token.Equals("Alt", StringComparison.OrdinalIgnoreCase) ||
                     token.Equals("Menu", StringComparison.OrdinalIgnoreCase))
            {
                alt = true;
            }
            else if (token.Equals("Shift", StringComparison.OrdinalIgnoreCase))
            {
                shift = true;
            }
            else if (TryParseKeyToken(token, out uint parsedVk))
            {
                vk = parsedVk;
            }
            else
            {
                return false;
            }
        }

        if (vk == 0) return false;
        // Require at least one modifier unless it's a Function key (F1..F12) or Pause/Scroll/Insert/Home/End
        if (!ctrl && !alt && !shift && !IsStandaloneAllowedVk(vk))
            return false;

        chord = new HotkeyChord(ctrl, alt, shift, vk);
        return true;
    }

    public static bool TryFromWpfKey(Key key, ModifierKeys modifiers, out HotkeyChord chord)
    {
        chord = default;
        Key realKey = key == Key.System ? Key.None : key;
        if (realKey == Key.None) return false;

        if (realKey is Key.LeftCtrl or Key.RightCtrl or Key.LeftAlt or Key.RightAlt
            or Key.LeftShift or Key.RightShift or Key.LWin or Key.RWin
            or Key.System or Key.DeadCharProcessed or Key.ImeProcessed)
        {
            return false;
        }

        int vkInt = KeyInterop.VirtualKeyFromKey(realKey);
        if (vkInt <= 0 || vkInt > 0xFF) return false;
        uint vk = (uint)vkInt;

        bool ctrl = (modifiers & ModifierKeys.Control) == ModifierKeys.Control;
        bool alt = (modifiers & ModifierKeys.Alt) == ModifierKeys.Alt;
        bool shift = (modifiers & ModifierKeys.Shift) == ModifierKeys.Shift;

        if (!ctrl && !alt && !shift && !IsStandaloneAllowedVk(vk))
            return false;

        chord = new HotkeyChord(ctrl, alt, shift, vk);
        return true;
    }

    private static bool IsStandaloneAllowedVk(uint vk)
        => (vk >= 0x70 && vk <= 0x7B) // F1..F12
           || vk is 0x13 or 0x2D or 0x24 or 0x23 or 0x21 or 0x22 or 0x91;

    private static bool TryParseKeyToken(string token, out uint vk)
    {
        vk = 0;
        if (token.Length == 1)
        {
            char c = char.ToUpperInvariant(token[0]);
            if (c >= 'A' && c <= 'Z') { vk = c; return true; }
            if (c >= '0' && c <= '9') { vk = c; return true; }
            switch (c)
            {
                case '-': vk = 0xBD; return true;
                case '=': vk = 0xBB; return true;
                case '[': vk = 0xDB; return true;
                case ']': vk = 0xDD; return true;
                case '\\': vk = 0xDC; return true;
                case ';': vk = 0xBA; return true;
                case '\'': vk = 0xDE; return true;
                case ',': vk = 0xBC; return true;
                case '.': vk = 0xBE; return true;
                case '/': vk = 0xBF; return true;
                case '`': vk = 0xC0; return true;
            }
        }

        if ((token.StartsWith("F", StringComparison.OrdinalIgnoreCase) && token.Length is 2 or 3)
            && int.TryParse(token.AsSpan(1), out int fNum) && fNum is >= 1 and <= 12)
        {
            vk = (uint)(0x70 + (fNum - 1));
            return true;
        }

        switch (token.ToUpperInvariant())
        {
            case "SPACE": vk = 0x20; return true;
            case "ENTER": case "RETURN": vk = 0x0D; return true;
            case "TAB": vk = 0x09; return true;
            case "BACKSPACE": case "BACK": vk = 0x08; return true;
            case "DELETE": case "DEL": vk = 0x2E; return true;
            case "INSERT": case "INS": vk = 0x2D; return true;
            case "HOME": vk = 0x24; return true;
            case "END": vk = 0x23; return true;
            case "PAGEUP": case "PGUP": vk = 0x21; return true;
            case "PAGEDOWN": case "PGDN": vk = 0x22; return true;
            case "UP": vk = 0x26; return true;
            case "DOWN": vk = 0x28; return true;
            case "LEFT": vk = 0x25; return true;
            case "RIGHT": vk = 0x27; return true;
            case "PAUSE": vk = 0x13; return true;
        }

        if (Enum.TryParse<Key>(token, ignoreCase: true, out Key wpfKey) && wpfKey != Key.None)
        {
            int converted = KeyInterop.VirtualKeyFromKey(wpfKey);
            if (converted > 0 && converted <= 0xFF)
            {
                vk = (uint)converted;
                return true;
            }
        }
        return false;
    }

    public static string FormatVirtualKey(uint vk)
    {
        if (vk >= 'A' && vk <= 'Z') return ((char)vk).ToString();
        if (vk >= '0' && vk <= '9') return ((char)vk).ToString();
        if (vk >= 0x70 && vk <= 0x7B) return $"F{vk - 0x70 + 1}";
        return vk switch
        {
            0x20 => "Space",
            0x0D => "Enter",
            0x09 => "Tab",
            0x08 => "Backspace",
            0x2E => "Delete",
            0x2D => "Insert",
            0x24 => "Home",
            0x23 => "End",
            0x21 => "PageUp",
            0x22 => "PageDown",
            0x26 => "Up",
            0x28 => "Down",
            0x25 => "Left",
            0x27 => "Right",
            0x13 => "Pause",
            0xBD => "-",
            0xBB => "=",
            0xDB => "[",
            0xDD => "]",
            0xDC => "\\",
            0xBA => ";",
            0xDE => "'",
            0xBC => ",",
            0xBE => ".",
            0xBF => "/",
            0xC0 => "`",
            _ => KeyInterop.KeyFromVirtualKey((int)vk).ToString(),
        };
    }
}

/// <summary>
/// Reliable global hotkey engine combining:
/// 1) Persistent HWND_MESSAGE RegisterHotKey (survives MainWindow.Hide/Minimize)
/// 2) Lightweight WH_KEYBOARD_LL fallback hook so hotkeys STILL work even when another app
///    (QQ/WeChat/IME/GPU overlay) already claimed RegisterHotKey on Windows!
/// </summary>
public sealed class GlobalHotkeyManager : IDisposable
{
    private static readonly IntPtr HWND_MESSAGE = new(-3);

    private readonly Action<SyncHotkeyAction> _onTriggered;
    private readonly System.Windows.Threading.Dispatcher _dispatcher;
    private readonly Win32.LowLevelProc _llKeyboardProc;
    private readonly object _lock = new();

    private HwndSource? _sink;
    private IntPtr _llHook = IntPtr.Zero;
    private readonly Dictionary<SyncHotkeyAction, HotkeyChord> _bindings = new();
    private readonly HashSet<SyncHotkeyAction> _registeredViaWin32 = new();
    private readonly Dictionary<SyncHotkeyAction, long> _lastFiredMs = new();
    private readonly HashSet<uint> _heldActionVks = new();
    private volatile bool _isSuspended;
    private bool _disposed;

    public bool IsSuspended
    {
        get => _isSuspended;
        set => _isSuspended = value;
    }

    public GlobalHotkeyManager(System.Windows.Threading.Dispatcher dispatcher, Action<SyncHotkeyAction> onTriggered)
    {
        _dispatcher = dispatcher;
        _onTriggered = onTriggered;
        _llKeyboardProc = LowLevelKeyboardCallback;
        CreateMessageSink();
        InstallLowLevelHook();
    }

    public void UpdateBindings(
        string? startPause,
        string? stopSync,
        string? toggleBar,
        string? showWindows)
    {
        lock (_lock)
        {
            UnregisterAllWin32Locked();
            _bindings.Clear();

            TryAddBindingLocked(SyncHotkeyAction.StartPause, startPause);
            TryAddBindingLocked(SyncHotkeyAction.StopSync, stopSync);
            TryAddBindingLocked(SyncHotkeyAction.ToggleBar, toggleBar);
            TryAddBindingLocked(SyncHotkeyAction.ShowWindows, showWindows);

            RegisterAllWin32Locked();
        }
    }

    private void TryAddBindingLocked(SyncHotkeyAction action, string? raw)
    {
        if (HotkeyChord.TryParse(raw, out var chord))
        {
            _bindings[action] = chord;
        }
    }

    private void CreateMessageSink()
    {
        try
        {
            var parameters = new HwndSourceParameters("MlioNixSyncHotkeySink")
            {
                Width = 0,
                Height = 0,
                WindowStyle = 0,
                ParentWindow = HWND_MESSAGE,
            };
            _sink = new HwndSource(parameters);
            _sink.AddHook(SinkWndProc);
        }
        catch { }
    }

    private void InstallLowLevelHook()
    {
        try
        {
            IntPtr hMod = Win32.GetModuleHandle(Process.GetCurrentProcess().MainModule?.ModuleName);
            _llHook = Win32.SetWindowsHookEx(Win32.WH_KEYBOARD_LL, _llKeyboardProc, hMod, 0);
        }
        catch { }
    }

    private void RegisterAllWin32Locked()
    {
        if (_sink == null || _sink.Handle == IntPtr.Zero) return;
        IntPtr hwnd = _sink.Handle;
        foreach (var kv in _bindings)
        {
            if (Win32.RegisterHotKey(hwnd, (int)kv.Key, kv.Value.Win32Modifiers, kv.Value.VirtualKey))
            {
                _registeredViaWin32.Add(kv.Key);
            }
        }
    }

    private void UnregisterAllWin32Locked()
    {
        if (_sink != null && _sink.Handle != IntPtr.Zero)
        {
            IntPtr hwnd = _sink.Handle;
            foreach (SyncHotkeyAction action in Enum.GetValues<SyncHotkeyAction>())
            {
                Win32.UnregisterHotKey(hwnd, (int)action);
            }
        }
        _registeredViaWin32.Clear();
    }

    private IntPtr SinkWndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == Win32.WM_HOTKEY && !_disposed && !_isSuspended)
        {
            int id = wParam.ToInt32();
            if (Enum.IsDefined(typeof(SyncHotkeyAction), id))
            {
                FireActionDebounced((SyncHotkeyAction)id);
                handled = true;
            }
        }
        return IntPtr.Zero;
    }

    private IntPtr LowLevelKeyboardCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && !_disposed && !_isSuspended)
        {
            int msg = wParam.ToInt32();
            bool isDown = msg == Win32.WM_KEYDOWN || msg == Win32.WM_SYSKEYDOWN;
            bool isUp = msg == Win32.WM_KEYUP || msg == Win32.WM_SYSKEYUP;

            if (isDown || isUp)
            {
                var info = Marshal.PtrToStructure<Win32.KBDLLHOOKSTRUCT>(lParam);
                uint vk = info.vkCode;

                if (isUp)
                {
                    lock (_lock) _heldActionVks.Remove(vk);
                    return Win32.CallNextHookEx(_llHook, nCode, wParam, lParam);
                }

                // Ignore pure modifier keys
                if (vk is 0x10 or 0x11 or 0x12 or 0xA0 or 0xA1 or 0xA2 or 0xA3 or 0xA4 or 0xA5 or 0x5B or 0x5C)
                {
                    return Win32.CallNextHookEx(_llHook, nCode, wParam, lParam);
                }

                bool ctrl = (Win32.GetAsyncKeyState(Win32.VK_CONTROL) & 0x8000) != 0;
                bool alt = (Win32.GetAsyncKeyState(Win32.VK_MENU) & 0x8000) != 0;
                bool shift = (Win32.GetAsyncKeyState(Win32.VK_SHIFT) & 0x8000) != 0;

                SyncHotkeyAction? matched = null;
                bool alreadyHeld = false;
                lock (_lock)
                {
                    foreach (var kv in _bindings)
                    {
                        if (kv.Value.Matches(ctrl, alt, shift, vk))
                        {
                            matched = kv.Key;
                            alreadyHeld = !_heldActionVks.Add(vk);
                            break;
                        }
                    }
                }

                if (matched.HasValue)
                {
                    if (!alreadyHeld)
                    {
                        FireActionDebounced(matched.Value);
                    }
                    // Swallow the key so browsers never receive stray letters or trigger browser shortcuts
                    return (IntPtr)1;
                }
            }
        }
        return Win32.CallNextHookEx(_llHook, nCode, wParam, lParam);
    }

    private void FireActionDebounced(SyncHotkeyAction action)
    {
        long now = Environment.TickCount64;
        lock (_lock)
        {
            if (_lastFiredMs.TryGetValue(action, out long prev) && (now - prev) < 220)
                return;
            _lastFiredMs[action] = now;
        }
        _dispatcher.BeginInvoke(() =>
        {
            if (!_disposed && !_isSuspended)
            {
                _onTriggered(action);
            }
        });
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;

        if (_llHook != IntPtr.Zero)
        {
            Win32.UnhookWindowsHookEx(_llHook);
            _llHook = IntPtr.Zero;
        }

        lock (_lock)
        {
            UnregisterAllWin32Locked();
            _bindings.Clear();
        }

        if (_sink != null)
        {
            try
            {
                _sink.RemoveHook(SinkWndProc);
                _sink.Dispose();
            }
            catch { }
            _sink = null;
        }
    }
}
