using System.Drawing;

namespace MlioNixSync.Models;

public static class DisplaySelectModes
{
    public const string Single = "single";
    public const string Multiple = "multiple";
    public const string AllDisplaysSentinel = "-2";

    public static string Normalize(string? raw)
        => string.Equals(raw?.Trim(), Multiple, StringComparison.OrdinalIgnoreCase)
            ? Multiple
            : Single;
}

public sealed record DisplayInfo(
    string Id,
    string DeviceName,
    int X,
    int Y,
    int Width,
    int Height,
    int RealWidth,
    int RealHeight,
    double ScaleFactor,
    bool IsInternal,
    bool IsPrimary,
    int DepthPerComponent = 0)
{
    public string DisplayLabel => $"{(IsInternal ? "内建显示器" : "外接显示器")}（{Width}x{Height}）";

    public Rectangle WorkingArea => new(X, Y, Math.Max(1, RealWidth), Math.Max(1, RealHeight));
}
