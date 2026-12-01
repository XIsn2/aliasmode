using System.Collections.Concurrent;
using System.Windows;
using System.Windows.Automation;
using AliasModeSync.Native;

namespace AliasModeSync.Services;

/// <summary>
/// Fast, thread-safe Windows UI Automation helper for Chromium's native Omnibox (OmniboxViewViews).
/// Eliminates Win32 clipboard lock contention, coordinate misses on site-info chips (e.g. chrome://settings),
/// zoom/DPI drift, and physical Ctrl-key interference during Ctrl+V address-bar synchronization.
/// </summary>
public static class OmniboxAutomationHelper
{
    private static readonly ConcurrentDictionary<IntPtr, AutomationElement> _cache = new();

    public static void Evict(IntPtr hwnd)
    {
        if (hwnd != IntPtr.Zero)
            _cache.TryRemove(hwnd, out _);
    }

    public static bool IsOmniboxFocused(IntPtr mainHwnd)
    {
        if (mainHwnd == IntPtr.Zero || !Win32.IsWindow(mainHwnd)) return false;

        for (int attempt = 0; attempt < 2; attempt++)
        {
            var edit = GetOrFindOmniboxElement(mainHwnd, forceRefresh: attempt > 0);
            if (edit == null) return false;
            try
            {
                return edit.Current.HasKeyboardFocus;
            }
            catch (ElementNotAvailableException)
            {
                _cache.TryRemove(mainHwnd, out _);
            }
            catch
            {
                return false;
            }
        }
        return false;
    }

    public static bool TryGetOmniboxText(IntPtr mainHwnd, out string text)
    {
        text = string.Empty;
        if (mainHwnd == IntPtr.Zero || !Win32.IsWindow(mainHwnd)) return false;

        for (int attempt = 0; attempt < 2; attempt++)
        {
            var edit = GetOrFindOmniboxElement(mainHwnd, forceRefresh: attempt > 0);
            if (edit == null) return false;
            try
            {
                if (edit.TryGetCurrentPattern(ValuePattern.Pattern, out object? patObj) && patObj is ValuePattern vp)
                {
                    text = vp.Current.Value ?? string.Empty;
                    return true;
                }
            }
            catch (ElementNotAvailableException)
            {
                _cache.TryRemove(mainHwnd, out _);
            }
            catch
            {
                return false;
            }
        }
        return false;
    }

    public static bool TrySetOmniboxText(IntPtr mainHwnd, string text)
    {
        if (mainHwnd == IntPtr.Zero || !Win32.IsWindow(mainHwnd)) return false;
        string safeText = text ?? string.Empty;

        for (int attempt = 0; attempt < 2; attempt++)
        {
            var edit = GetOrFindOmniboxElement(mainHwnd, forceRefresh: attempt > 0);
            if (edit == null) return false;
            try
            {
                if (edit.TryGetCurrentPattern(ValuePattern.Pattern, out object? patObj) && patObj is ValuePattern vp)
                {
                    if (vp.Current.IsReadOnly) return false;
                    Win32.SendMessageTimeout(mainHwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, 0x0002, 120, out _);
                    vp.SetValue(safeText);
                    return true;
                }
            }
            catch (ElementNotAvailableException)
            {
                _cache.TryRemove(mainHwnd, out _);
            }
            catch
            {
                if (attempt == 0) _cache.TryRemove(mainHwnd, out _);
                else return false;
            }
        }
        return false;
    }

    /// <summary>
    /// Resolves the exact physical client coordinates of the Omnibox editable text area inside mainHwnd,
    /// avoiding any left-side Page Info / site chip (such as "AliasMode Chromium" on chrome://settings).
    /// </summary>
    public static bool TryGetOmniboxClientRect(IntPtr mainHwnd, out Win32.RECT clientRect)
    {
        clientRect = default;
        if (mainHwnd == IntPtr.Zero || !Win32.IsWindow(mainHwnd)) return false;

        for (int attempt = 0; attempt < 2; attempt++)
        {
            var edit = GetOrFindOmniboxElement(mainHwnd, forceRefresh: attempt > 0);
            if (edit == null) return false;
            try
            {
                Rect br = edit.Current.BoundingRectangle;
                if (br.IsEmpty || br.Width < 16 || br.Height < 8)
                {
                    _cache.TryRemove(mainHwnd, out _);
                    continue;
                }
                var tl = new Win32.POINT { X = (int)Math.Round(br.Left), Y = (int)Math.Round(br.Top) };
                var brPt = new Win32.POINT { X = (int)Math.Round(br.Right), Y = (int)Math.Round(br.Bottom) };
                if (!Win32.ScreenToClient(mainHwnd, ref tl) || !Win32.ScreenToClient(mainHwnd, ref brPt))
                    return false;
                if (brPt.X <= tl.X + 8 || brPt.Y <= tl.Y + 4)
                    return false;
                clientRect = new Win32.RECT { Left = tl.X, Top = tl.Y, Right = brPt.X, Bottom = brPt.Y };
                return true;
            }
            catch (ElementNotAvailableException)
            {
                _cache.TryRemove(mainHwnd, out _);
            }
            catch
            {
                return false;
            }
        }
        return false;
    }

    private static AutomationElement? GetOrFindOmniboxElement(IntPtr mainHwnd, bool forceRefresh)
    {
        if (!forceRefresh && _cache.TryGetValue(mainHwnd, out var cached))
        {
            try
            {
                Rect r = cached.Current.BoundingRectangle;
                if (!r.IsEmpty && r.Width >= 16 && r.Height >= 8)
                    return cached;
            }
            catch { }
            _cache.TryRemove(mainHwnd, out _);
        }

        try
        {
            if (!Win32.GetWindowRect(mainHwnd, out var winRc))
                return null;
            double dpiScale = Math.Max(1.0, Win32.GetDpiForWindow(mainHwnd) / 96.0);
            double maxToolbarBottom = winRc.Top + 170 * dpiScale;
            double maxEditHeight = 68 * dpiScale;

            var root = AutomationElement.FromHandle(mainHwnd);
            if (root == null) return null;

            // Fast path: Chromium Views Omnibox directly has ClassName == "OmniboxViewViews"
            var classCond = new AndCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
                new PropertyCondition(AutomationElement.ClassNameProperty, "OmniboxViewViews"));
            var direct = root.FindFirst(TreeScope.Descendants, classCond);
            if (direct != null)
            {
                _cache[mainHwnd] = direct;
                return direct;
            }

            // Fallback: find the Edit control sitting inside the top Chrome toolbar band (never a webpage <input>!)
            var editCond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit);
            var edits = root.FindAll(TreeScope.Descendants, editCond);
            AutomationElement? best = null;
            double bestScore = double.MinValue;
            foreach (AutomationElement el in edits)
            {
                try
                {
                    Rect br = el.Current.BoundingRectangle;
                    if (br.IsEmpty || br.Width < 20 || br.Height < 8 || br.Height > maxEditHeight)
                        continue;
                    if (br.Top < winRc.Top || br.Bottom > maxToolbarBottom)
                        continue;
                    if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out _))
                        continue;

                    double score = br.Width - Math.Abs((br.Top - winRc.Top) - 52 * dpiScale) * 4.0;
                    if (score > bestScore)
                    {
                        bestScore = score;
                        best = el;
                    }
                }
                catch { }
            }

            if (best != null)
                _cache[mainHwnd] = best;
            return best;
        }
        catch
        {
            return null;
        }
    }
}
