import { useLayoutEffect, type RefObject } from "react";
import { isReducedMotionActive } from "./motion-prefs.ts";

/**
 * Elastic sliding-pill positioning for `.segmented` controls (Stage 2 A7,
 * built on the 2026-12-03 JS-measured transform pill).
 *
 * Uses `offsetLeft` / `offsetWidth` (immune to ancestor transforms) and
 * stretches the pill proportionally to travel distance before snapping back
 * to the active tab's exact width. Tab text never moves; rapid clicks cancel
 * any in-flight stretch timer immediately.
 */
const stretchTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
const prevGeometry = new WeakMap<HTMLElement, { x: number; w: number }>();

export function positionSegmentedPill(container: HTMLElement | null): boolean {
  if (!container) return false;
  const active = container.querySelector<HTMLElement>(
    'button.active, button[aria-selected="true"], button[aria-checked="true"]',
  );
  if (!active || active.offsetWidth === 0) {
    container.classList.remove("has-pill", "is-stretching");
    return false;
  }

  const nextX = active.offsetLeft;
  const nextW = active.offsetWidth;
  const prev = prevGeometry.get(container);

  const existingTimer = stretchTimers.get(container);
  if (existingTimer !== undefined) {
    clearTimeout(existingTimer);
    stretchTimers.delete(container);
  }

  prevGeometry.set(container, { x: nextX, w: nextW });

  if (prev && Math.abs(nextX - prev.x) > 2 && !isReducedMotionActive()) {
    const dx = nextX - prev.x;
    const absDx = Math.abs(dx);
    const extra = Math.min(absDx * 0.42, Math.max(nextW, prev.w) * 0.95);
    const stretchW = nextW + extra;
    const stretchX = dx > 0 ? Math.max(prev.x, nextX - extra * 0.72) : Math.min(prev.x, nextX);
    container.classList.add("has-pill", "is-stretching");
    container.style.setProperty("--seg-x", `${stretchX}px`);
    container.style.setProperty("--seg-scale", `${stretchW / 100}`);

    const timer = setTimeout(() => {
      stretchTimers.delete(container);
      container.classList.remove("is-stretching");
      container.style.setProperty("--seg-x", `${nextX}px`);
      container.style.setProperty("--seg-scale", `${nextW / 100}`);
    }, 75);
    stretchTimers.set(container, timer);
    return true;
  }

  container.classList.remove("is-stretching");
  container.style.setProperty("--seg-x", `${nextX}px`);
  container.style.setProperty("--seg-scale", `${nextW / 100}`);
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
