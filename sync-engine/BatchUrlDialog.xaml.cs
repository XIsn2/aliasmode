using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using MlioNixSync.Models;
using MlioNixSync.Services;

namespace MlioNixSync;

public partial class BatchUrlDialog : Window
{
    private readonly SyncConfig? _config;
    private readonly int _syncedWindowCount;
    private readonly List<BatchUrlPreset> _presets = new();
    private bool _perEnvMode;
    private int _intervalMs;
    private bool _isClosingAnimated;

    public List<string> Urls { get; private set; } = new();
    public bool PerEnvironmentMode { get; private set; }
    public bool OpenInNewTab { get; private set; } = true;
    public int IntervalMs { get; private set; }

    private static readonly SolidColorBrush ActivePillBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#FFFFFF"));
    private static readonly SolidColorBrush ActivePillFg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#2955E5"));
    private static readonly SolidColorBrush MutedFg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#64748B"));
    private static readonly SolidColorBrush ChipBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#F4F6FA"));
    private static readonly SolidColorBrush ChipHoverBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#EBF1FF"));
    private static readonly SolidColorBrush ChipBorder = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#E2E8F0"));
    private static readonly SolidColorBrush ChipHoverBorder = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#B8CEFF"));
    private static readonly SolidColorBrush ChipFg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#334155"));

    public BatchUrlDialog(SyncConfig? config = null, int syncedWindowCount = 0)
    {
        InitializeComponent();
        _config = config;
        _syncedWindowCount = Math.Max(0, syncedWindowCount);

        if (_syncedWindowCount > 0)
        {
            TxtWindowCount.Text = $"{_syncedWindowCount} 个同步窗口";
            BadgeWindowCount.Visibility = Visibility.Visible;
        }

        LoadPersistedState();
        RenderPresets();
        ApplyModeVisual();
        ApplyIntervalVisual();
        RefreshUrlStats();

        TxtPresetName.TextChanged += (_, _) =>
            PhPresetName.Visibility = string.IsNullOrEmpty(TxtPresetName.Text) ? Visibility.Visible : Visibility.Collapsed;
        TxtPresetUrl.TextChanged += (_, _) =>
            PhPresetUrl.Visibility = string.IsNullOrEmpty(TxtPresetUrl.Text) ? Visibility.Visible : Visibility.Collapsed;

        Loaded += (_, _) =>
        {
            UiMotion.PlayDialogEntrance(DialogRoot);
            TxtUrls.Focus();
            TxtUrls.CaretIndex = TxtUrls.Text.Length;
        };
    }

    private void LoadPersistedState()
    {
        if (_config != null)
        {
            _perEnvMode = _config.BatchUrlPerEnvMode;
            ChkOpenInNewTab.IsChecked = _config.BatchUrlOpenInNewTab;
            _intervalMs = _config.BatchUrlIntervalMs is 0 or 300 or 500 or 1000 ? _config.BatchUrlIntervalMs : 0;
            TxtUrls.Text = string.IsNullOrWhiteSpace(_config.BatchUrlLastText)
                ? "https://www.google.com"
                : _config.BatchUrlLastText;

            if (_config.BatchUrlPresets is { Count: > 0 })
            {
                _presets.AddRange(_config.BatchUrlPresets.Where(p => !string.IsNullOrWhiteSpace(p.Url)));
            }
        }
        else
        {
            TxtUrls.Text = "https://www.google.com";
        }

        if (_presets.Count == 0)
        {
            _presets.AddRange(new[]
            {
                new BatchUrlPreset { Name = "Google", Url = "https://www.google.com" },
                new BatchUrlPreset { Name = "X", Url = "https://x.com" },
                new BatchUrlPreset { Name = "Discord", Url = "https://discord.com/app" },
                new BatchUrlPreset { Name = "Telegram", Url = "https://web.telegram.org" },
                new BatchUrlPreset { Name = "Gmail", Url = "https://mail.google.com" },
            });
        }
    }

    private void SavePersistedState()
    {
        if (_config == null) return;
        _config.BatchUrlLastText = TxtUrls.Text ?? "";
        _config.BatchUrlPerEnvMode = _perEnvMode;
        _config.BatchUrlOpenInNewTab = ChkOpenInNewTab.IsChecked != false;
        _config.BatchUrlIntervalMs = _intervalMs;
        _config.BatchUrlPresets = _presets.Select(p => new BatchUrlPreset { Name = p.Name, Url = p.Url }).ToList();
        _config.SaveToDisk();
    }

    private void RenderPresets()
    {
        PresetChipsPanel.Children.Clear();
        for (int i = 0; i < _presets.Count; i++)
        {
            var preset = _presets[i];
            int idx = i;

            var chipBorder = new Border
            {
                Background = ChipBg,
                BorderBrush = ChipBorder,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(13),
                Padding = new Thickness(10, 4, 7, 4),
                Margin = new Thickness(0, 0, 6, 6),
                Cursor = System.Windows.Input.Cursors.Hand,
                ToolTip = $"点击填入：{preset.Url}",
            };

            var sp = new StackPanel { Orientation = System.Windows.Controls.Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            var lbl = new TextBlock
            {
                Text = string.IsNullOrWhiteSpace(preset.Name) ? preset.Url : preset.Name,
                FontSize = 12,
                Foreground = ChipFg,
                VerticalAlignment = VerticalAlignment.Center,
                MaxWidth = 110,
                TextTrimming = TextTrimming.CharacterEllipsis,
            };

            var delBtn = new System.Windows.Controls.Button
            {
                Content = "×",
                FontSize = 12,
                Foreground = MutedFg,
                Background = System.Windows.Media.Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Padding = new Thickness(4, 0, 1, 0),
                Margin = new Thickness(2, -1, 0, 0),
                Cursor = System.Windows.Input.Cursors.Hand,
                VerticalAlignment = VerticalAlignment.Center,
                ToolTip = "移除此常用标签",
                Opacity = 0.55,
            };
            delBtn.Click += (_, ev) =>
            {
                ev.Handled = true;
                if (idx >= 0 && idx < _presets.Count)
                {
                    _presets.RemoveAt(idx);
                    SavePersistedState();
                    RenderPresets();
                }
            };

            sp.Children.Add(lbl);
            sp.Children.Add(delBtn);
            chipBorder.Child = sp;

            chipBorder.MouseEnter += (_, _) =>
            {
                chipBorder.Background = ChipHoverBg;
                chipBorder.BorderBrush = ChipHoverBorder;
                lbl.Foreground = ActivePillFg;
                delBtn.Opacity = 1.0;
            };
            chipBorder.MouseLeave += (_, _) =>
            {
                chipBorder.Background = ChipBg;
                chipBorder.BorderBrush = ChipBorder;
                lbl.Foreground = ChipFg;
                delBtn.Opacity = 0.55;
            };
            chipBorder.MouseLeftButtonUp += (_, ev) =>
            {
                if (ev.OriginalSource is DependencyObject dep && IsInsideButton(dep)) return;
                InsertPresetUrl(preset.Url);
            };

            PresetChipsPanel.Children.Add(chipBorder);
        }

        // "+ 添加" chip
        var addChip = new Border
        {
            Background = System.Windows.Media.Brushes.Transparent,
            BorderBrush = ChipHoverBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(13),
            Padding = new Thickness(9, 4, 9, 4),
            Margin = new Thickness(0, 0, 6, 6),
            Cursor = System.Windows.Input.Cursors.Hand,
            ToolTip = "添加自定义常用网址",
        };
        var addTxt = new TextBlock
        {
            Text = "+ 添加",
            FontSize = 11.5,
            FontWeight = FontWeights.Medium,
            Foreground = ActivePillFg,
            VerticalAlignment = VerticalAlignment.Center,
        };
        addChip.Child = addTxt;
        addChip.MouseEnter += (_, _) => addChip.Background = ChipHoverBg;
        addChip.MouseLeave += (_, _) => addChip.Background = System.Windows.Media.Brushes.Transparent;
        addChip.MouseLeftButtonUp += (_, _) =>
        {
            bool willShow = AddPresetPanel.Visibility != Visibility.Visible;
            AddPresetPanel.Visibility = willShow ? Visibility.Visible : Visibility.Collapsed;
            if (willShow)
            {
                TxtPresetName.Text = "";
                TxtPresetUrl.Text = "";
                UiMotion.PlayToastEntrance(AddPresetPanel, 150);
                TxtPresetName.Focus();
            }
        };
        PresetChipsPanel.Children.Add(addChip);
    }

    private static bool IsInsideButton(DependencyObject dep)
    {
        while (dep != null)
        {
            if (dep is System.Windows.Controls.Primitives.ButtonBase) return true;
            dep = VisualTreeHelper.GetParent(dep);
        }
        return false;
    }

    private void InsertPresetUrl(string rawUrl)
    {
        string normalized = NormalizeUrl(rawUrl);
        if (string.IsNullOrEmpty(normalized)) return;

        string current = (TxtUrls.Text ?? "").TrimEnd('\r', '\n');
        if (string.IsNullOrWhiteSpace(current))
        {
            TxtUrls.Text = normalized;
        }
        else
        {
            var existing = ParseUrls(current);
            // If exact same URL is already the last line, just focus without duplicating
            if (existing.Count > 0 && string.Equals(existing[^1], normalized, StringComparison.OrdinalIgnoreCase))
            {
                TxtUrls.Focus();
                return;
            }
            TxtUrls.Text = current + Environment.NewLine + normalized;
        }

        TxtUrls.CaretIndex = TxtUrls.Text.Length;
        TxtUrls.ScrollToEnd();
        TxtUrls.Focus();
    }

    private static string NormalizeUrl(string raw)
    {
        string s = (raw ?? "").Trim();
        if (string.IsNullOrEmpty(s)) return "";
        if (s.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
            s.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
            s.StartsWith("chrome://", StringComparison.OrdinalIgnoreCase) ||
            s.StartsWith("edge://", StringComparison.OrdinalIgnoreCase) ||
            s.StartsWith("about:", StringComparison.OrdinalIgnoreCase) ||
            s.StartsWith("file://", StringComparison.OrdinalIgnoreCase))
        {
            return s;
        }
        return "https://" + s;
    }

    private static List<string> ParseUrls(string text)
    {
        return (text ?? "")
            .Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries)
            .Select(NormalizeUrl)
            .Where(s => !string.IsNullOrEmpty(s))
            .ToList();
    }

    private void ApplyModeVisual()
    {
        StylePill(BtnModeSame, !_perEnvMode);
        StylePill(BtnModePerEnv, _perEnvMode);
        TxtModeHint.Text = _perEnvMode
            ? "按行依次分配：第 1 行对应第 1 个同步窗口，第 2 行对应第 2 个窗口，依此类推"
            : "每行一个网址，所有同步窗口将同时打开列表中的全部网址（自动补全 https://）";
        RefreshUrlStats();
    }

    private void ApplyIntervalVisual()
    {
        StyleMiniPill(BtnInt0, _intervalMs == 0);
        StyleMiniPill(BtnInt300, _intervalMs == 300);
        StyleMiniPill(BtnInt500, _intervalMs == 500);
        StyleMiniPill(BtnInt1000, _intervalMs == 1000);
    }

    private static void StylePill(System.Windows.Controls.Button btn, bool active)
    {
        btn.Background = active ? ActivePillBg : System.Windows.Media.Brushes.Transparent;
        btn.Foreground = active ? ActivePillFg : MutedFg;
        btn.FontWeight = active ? FontWeights.SemiBold : FontWeights.Medium;
        btn.Effect = active
            ? new DropShadowEffect { BlurRadius = 5, ShadowDepth = 1, Opacity = 0.08, Color = System.Windows.Media.Color.FromRgb(15, 23, 42) }
            : null;
    }

    private static void StyleMiniPill(System.Windows.Controls.Button btn, bool active)
    {
        btn.Background = active ? ActivePillBg : System.Windows.Media.Brushes.Transparent;
        btn.Foreground = active ? ActivePillFg : MutedFg;
        btn.FontWeight = active ? FontWeights.SemiBold : FontWeights.Medium;
        btn.Effect = active
            ? new DropShadowEffect { BlurRadius = 3, ShadowDepth = 1, Opacity = 0.07, Color = System.Windows.Media.Color.FromRgb(15, 23, 42) }
            : null;
    }

    private void RefreshUrlStats()
    {
        bool empty = string.IsNullOrWhiteSpace(TxtUrls.Text);
        TxtUrlPlaceholder.Visibility = string.IsNullOrEmpty(TxtUrls.Text) ? Visibility.Visible : Visibility.Collapsed;
        BtnClearUrls.Visibility = empty ? Visibility.Collapsed : Visibility.Visible;

        var list = ParseUrls(TxtUrls.Text ?? "");
        int count = list.Count;
        TxtUrlCount.Text = $"{count} 个网址";
        BtnSubmit.IsEnabled = count > 0;
        BtnSubmit.Content = count > 0 ? $"立即打开 ({count} 个网址)" : "立即打开";

        if (_perEnvMode && _syncedWindowCount > 0 && count > 0)
        {
            if (count < _syncedWindowCount)
            {
                TxtMatchHint.Text = $"将分配给前 {count} / {_syncedWindowCount} 个窗口";
                TxtMatchHint.Visibility = Visibility.Visible;
            }
            else if (count > _syncedWindowCount)
            {
                TxtMatchHint.Text = $"超出窗口数，后 {count - _syncedWindowCount} 行将忽略";
                TxtMatchHint.Visibility = Visibility.Visible;
            }
            else
            {
                TxtMatchHint.Visibility = Visibility.Collapsed;
            }
        }
        else
        {
            TxtMatchHint.Visibility = Visibility.Collapsed;
        }
    }

    private void CloseWithAnimation(bool? result)
    {
        if (_isClosingAnimated) return;
        _isClosingAnimated = true;
        UiMotion.PlayDialogExit(DialogRoot, () =>
        {
            try { DialogResult = result; }
            catch { Close(); }
        });
    }

    private void Header_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ChangedButton == MouseButton.Left && e.ButtonState == MouseButtonState.Pressed)
            try { DragMove(); } catch { }
    }

    private void BtnModeSame_Click(object sender, RoutedEventArgs e)
    {
        _perEnvMode = false;
        ApplyModeVisual();
    }

    private void BtnModePerEnv_Click(object sender, RoutedEventArgs e)
    {
        _perEnvMode = true;
        ApplyModeVisual();
    }

    private void BtnInterval_Click(object sender, RoutedEventArgs e)
    {
        if (sender is System.Windows.Controls.Button b && int.TryParse(b.Tag?.ToString(), out int ms))
        {
            _intervalMs = ms;
            ApplyIntervalVisual();
        }
    }

    private void BtnSavePreset_Click(object sender, RoutedEventArgs e)
    {
        string rawUrl = (TxtPresetUrl.Text ?? "").Trim();
        if (string.IsNullOrEmpty(rawUrl))
        {
            TxtPresetUrl.Focus();
            return;
        }
        string url = NormalizeUrl(rawUrl);
        string name = (TxtPresetName.Text ?? "").Trim();
        if (string.IsNullOrEmpty(name))
        {
            try
            {
                var uri = new Uri(url);
                name = uri.Host.StartsWith("www.", StringComparison.OrdinalIgnoreCase) ? uri.Host[4..] : uri.Host;
            }
            catch { name = rawUrl; }
        }
        _presets.Add(new BatchUrlPreset { Name = name, Url = url });
        SavePersistedState();
        RenderPresets();
        AddPresetPanel.Visibility = Visibility.Collapsed;
    }

    private void BtnCancelPreset_Click(object sender, RoutedEventArgs e)
    {
        AddPresetPanel.Visibility = Visibility.Collapsed;
    }

    private void BtnClearUrls_Click(object sender, RoutedEventArgs e)
    {
        TxtUrls.Clear();
        TxtUrls.Focus();
    }

    private void TxtUrls_TextChanged(object sender, TextChangedEventArgs e)
    {
        RefreshUrlStats();
    }

    private void Window_PreviewKeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        if (e.Key == Key.Escape)
        {
            e.Handled = true;
            if (AddPresetPanel.Visibility == Visibility.Visible)
            {
                AddPresetPanel.Visibility = Visibility.Collapsed;
                return;
            }
            CloseWithAnimation(false);
        }
        else if (e.Key == Key.Enter && (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control)
        {
            e.Handled = true;
            if (BtnSubmit.IsEnabled) BtnOpen_Click(sender, e);
        }
    }

    private void BtnClose_Click(object sender, RoutedEventArgs e)
    {
        SavePersistedState();
        CloseWithAnimation(false);
    }

    private void BtnOpen_Click(object sender, RoutedEventArgs e)
    {
        Urls = ParseUrls(TxtUrls.Text ?? "");
        if (Urls.Count == 0) return;
        PerEnvironmentMode = _perEnvMode;
        OpenInNewTab = ChkOpenInNewTab.IsChecked != false;
        IntervalMs = _intervalMs;
        SavePersistedState();
        CloseWithAnimation(true);
    }
}
