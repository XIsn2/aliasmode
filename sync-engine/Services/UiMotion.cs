using System;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Animation;

namespace MlioNixSync.Services;

/// <summary>
/// Unified silky-smooth WPF motion primitives (160–200ms snappy CubicEase/QuarticEase EaseOut).
/// GPU-accelerated via RenderTransform (ScaleTransform + TranslateTransform) + Opacity.
/// </summary>
public static class UiMotion
{
    private static readonly IEasingFunction EaseOutCubic = new CubicEase { EasingMode = EasingMode.EaseOut };
    private static readonly IEasingFunction EaseOutQuart = new QuarticEase { EasingMode = EasingMode.EaseOut };

    private static (ScaleTransform scale, TranslateTransform translate) EnsureCompositeTransform(UIElement target, double originX = 0.5, double originY = 0.5)
    {
        target.RenderTransformOrigin = new System.Windows.Point(originX, originY);
        if (target.RenderTransform is TransformGroup tg &&
            tg.Children.Count == 2 &&
            tg.Children[0] is ScaleTransform s &&
            tg.Children[1] is TranslateTransform t)
        {
            return (s, t);
        }

        var scale = new ScaleTransform(1.0, 1.0);
        var translate = new TranslateTransform(0.0, 0.0);
        var group = new TransformGroup();
        group.Children.Add(scale);
        group.Children.Add(translate);
        target.RenderTransform = group;
        return (scale, translate);
    }

    /// <summary>
    /// Synchronizer main window entrance: slides smoothly from the left sidebar direction + fades in + subtle scale polish.
    /// </summary>
    public static void PlaySlideFromLeftEntrance(UIElement target, double fromOffsetX = -32, int durationMs = 210)
    {
        if (target == null) return;
        var (scale, translate) = EnsureCompositeTransform(target, 0.35, 0.5);
        var dur = TimeSpan.FromMilliseconds(durationMs);

        target.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0.0, 1.0, TimeSpan.FromMilliseconds(Math.Max(120, durationMs - 20)))
        {
            EasingFunction = EaseOutCubic,
        });
        translate.BeginAnimation(TranslateTransform.XProperty, new DoubleAnimation(fromOffsetX, 0.0, dur)
        {
            EasingFunction = EaseOutQuart,
        });
        translate.BeginAnimation(TranslateTransform.YProperty, null);
        translate.Y = 0;

        scale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(0.965, 1.0, dur)
        {
            EasingFunction = EaseOutCubic,
        });
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(0.965, 1.0, dur)
        {
            EasingFunction = EaseOutCubic,
        });
    }

    /// <summary>
    /// Warm re-activation entrance when clicking the main UI left sidebar "Synchronizer" button while already open.
    /// </summary>
    public static void PlaySlideFromLeftReActivate(UIElement target, double fromOffsetX = -20, int durationMs = 185)
    {
        if (target == null) return;
        var (scale, translate) = EnsureCompositeTransform(target, 0.35, 0.5);
        var dur = TimeSpan.FromMilliseconds(durationMs);

        target.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0.68, 1.0, TimeSpan.FromMilliseconds(150))
        {
            EasingFunction = EaseOutCubic,
        });
        translate.BeginAnimation(TranslateTransform.XProperty, new DoubleAnimation(fromOffsetX, 0.0, dur)
        {
            EasingFunction = EaseOutQuart,
        });
        scale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(0.975, 1.0, dur)
        {
            EasingFunction = EaseOutCubic,
        });
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(0.975, 1.0, dur)
        {
            EasingFunction = EaseOutCubic,
        });
    }

    /// <summary>
    /// Crisp dialog / floating card entrance (fade + subtle 0.95 -> 1.0 scale + gentle 10px lift).
    /// </summary>
    public static void PlayDialogEntrance(UIElement target, int durationMs = 180)
    {
        if (target == null) return;
        var (scale, translate) = EnsureCompositeTransform(target, 0.5, 0.5);
        var dur = TimeSpan.FromMilliseconds(durationMs);

        target.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0.0, 1.0, TimeSpan.FromMilliseconds(Math.Max(110, durationMs - 25)))
        {
            EasingFunction = EaseOutCubic,
        });
        translate.BeginAnimation(TranslateTransform.XProperty, null);
        translate.X = 0;
        translate.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(10.0, 0.0, dur)
        {
            EasingFunction = EaseOutQuart,
        });
        scale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(0.95, 1.0, dur)
        {
            EasingFunction = EaseOutCubic,
        });
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(0.95, 1.0, dur)
        {
            EasingFunction = EaseOutCubic,
        });
    }

    /// <summary>
    /// Smooth dialog exit (fade out + subtle 0.96 shrink + 6px drop), then invokes onCompleted once.
    /// </summary>
    public static void PlayDialogExit(UIElement target, Action onCompleted, int durationMs = 135)
    {
        if (target == null)
        {
            onCompleted();
            return;
        }
        var (scale, translate) = EnsureCompositeTransform(target, 0.5, 0.5);
        var dur = TimeSpan.FromMilliseconds(durationMs);

        bool finished = false;
        void Finish()
        {
            if (finished) return;
            finished = true;
            onCompleted();
        }

        var fade = new DoubleAnimation(target.Opacity, 0.0, dur) { EasingFunction = EaseOutCubic };
        fade.Completed += (_, _) => Finish();

        target.BeginAnimation(UIElement.OpacityProperty, fade);
        translate.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(0.0, 6.0, dur) { EasingFunction = EaseOutCubic });
        scale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1.0, 0.96, dur) { EasingFunction = EaseOutCubic });
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1.0, 0.96, dur) { EasingFunction = EaseOutCubic });
    }

    /// <summary>
    /// Dropdown / Popup menu entrance (top-anchored slight scale + gentle 8px drop + fade).
    /// </summary>
    public static void PlayPopupEntrance(UIElement target, int durationMs = 165)
    {
        if (target == null) return;
        var (scale, translate) = EnsureCompositeTransform(target, 0.5, 0.0);
        var dur = TimeSpan.FromMilliseconds(durationMs);

        target.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0.0, 1.0, TimeSpan.FromMilliseconds(Math.Max(100, durationMs - 25)))
        {
            EasingFunction = EaseOutCubic,
        });
        translate.BeginAnimation(TranslateTransform.XProperty, null);
        translate.X = 0;
        translate.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(-8.0, 0.0, dur)
        {
            EasingFunction = EaseOutQuart,
        });
        scale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(0.97, 1.0, dur)
        {
            EasingFunction = EaseOutCubic,
        });
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(0.96, 1.0, dur)
        {
            EasingFunction = EaseOutCubic,
        });
    }

    /// <summary>
    /// Smoothly rotates a chevron/pin icon to targetAngle degrees.
    /// </summary>
    public static void AnimateRotation(RotateTransform? transform, double targetAngle, int durationMs = 170)
    {
        if (transform == null) return;
        transform.BeginAnimation(RotateTransform.AngleProperty, new DoubleAnimation(targetAngle, TimeSpan.FromMilliseconds(durationMs))
        {
            EasingFunction = EaseOutCubic,
        });
    }

    /// <summary>
    /// Smoothly fades and slides in a toast / inline banner.
    /// </summary>
    public static void PlayToastEntrance(UIElement target, int durationMs = 170)
    {
        if (target == null) return;
        var (_, translate) = EnsureCompositeTransform(target, 0.5, 0.0);
        var dur = TimeSpan.FromMilliseconds(durationMs);
        target.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0.0, 1.0, dur) { EasingFunction = EaseOutCubic });
        translate.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(-8.0, 0.0, dur) { EasingFunction = EaseOutQuart });
    }
}
