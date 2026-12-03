import { useLayoutEffect, type RefObject } from "react";

/**
 * Sliding-pill positioning for `.segmented` controls (option ①, 2026-12-03:
 * JS measure + CSS vars driving the pill).
 *
 * Deliberately uses `offsetLeft` / `offsetWidth` — layout values that are
 * immune to ancestor `transform`s. `getBoundingClientRect()` would drift
 * while a modal is still scaling in from its enter animation, and the pill
 * would land in the wrong place for one frame.
 *
 * The hook re-measures after every render (cheap: one querySelector + two
 * style writes, no React state so no render loop), on container resize via
 * ResizeObserver, on window resize, and once webfonts settle (font swaps
 * change button widths).
 *
 * The pill is a fixed 100px wide and is sized with scaleX, not width:
 * animating width is a layout property (every frame re-lays out), while
 * transform is compositor-only. With transform-origin: left center the pill
 * spans exactly [offsetLeft, offsetLeft + offsetWidth], the same geometry
 * as the old width-driven version.
 */
export function positionSegmentedPill(container: HTMLElement | null): boolean {
  if (!container) return false;
  const active = container.querySelector<HTMLElement>(
    'button.active, button[aria-selected="true"], button[aria-checked="true"]',
  );
  if (!active || active.offsetWidth === 0) {
    container.classList.remove("has-pill");
    return false;
  }
  container.style.setProperty("--seg-x", `${active.offsetLeft}px`);
  container.style.setProperty("--seg-scale", `${active.offsetWidth / 100}`);
  container.classList.add("has-pill");
  return true;
}

export function useSegmentedPill(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    positionSegmentedPill(el);
    const ro = new ResizeObserver(() => positionSegmentedPill(el));
    ro.observe(el);
    const onResize = () => positionSegmentedPill(el);
    window.addEventListener("resize", onResize);
    if (typeof document !== "undefined" && document.fonts) {
      void document.fonts.ready.then(() => positionSegmentedPill(el));
    }
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", onResize);
    };
  });
}
