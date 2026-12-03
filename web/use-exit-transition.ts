import { useEffect, useReducer, useRef } from "react";

/**
 * Exit-transition state machine for overlays (modal / popover / notice /
 * drawer). Every overlay today unmounts the instant it closes; this hook
 * keeps it mounted for one short exit animation first.
 *
 * Three hard requirements (2026-12-03):
 * 1. Interruptible reopen — reopening during `.is-exiting` cancels the
 *    pending unmount immediately; the old timer can never close the fresh
 *    overlay. Enforced by the effect cleanup + the reducer below.
 * 2. No double-clicks during exit — the exiting root gets `.is-exiting`
 *    (see styles.css), which sets `pointer-events: none`.
 * 3. No exit flash / null deref — closing must not blank the overlay while
 *    it fades out. The hook keeps the last non-null content as `snapshot`
 *    and callers render that during the exit.
 */
export type ExitTransitionState = { render: boolean; exiting: boolean };

export type ExitTransitionAction =
  | { type: "open" }
  | { type: "close" }
  | { type: "finish" };

export function exitTransitionReducer(
  state: ExitTransitionState,
  action: ExitTransitionAction,
): ExitTransitionState {
  switch (action.type) {
    case "open":
      // Reopening wins immediately, even mid-exit.
      return { render: true, exiting: false };
    case "close":
      return state.render ? { render: true, exiting: true } : state;
    case "finish":
      // Only the exit timer may unmount, and only from the exiting state.
      return state.exiting ? { render: false, exiting: false } : state;
  }
}

const DEFAULT_EXIT_MS = 120;

/**
 * Drive an overlay from a nullable value (e.g. the notice string, the modal
 * kind, the selected profile). Returns whether to render at all, whether the
 * exit animation is playing, and the last non-null value to render with.
 */
export function useExitTransition<T>(value: T | null, durationMs: number = DEFAULT_EXIT_MS) {
  const [state, dispatch] = useReducer(exitTransitionReducer, {
    render: value !== null,
    exiting: false,
  });
  const snapshotRef = useRef(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (value !== null) {
      snapshotRef.current = value;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      dispatch({ type: "open" });
      return;
    }
    if (!state.render) return;
    dispatch({ type: "close" });
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const delay = reduced ? 0 : durationMs;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      dispatch({ type: "finish" });
    }, delay);
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [value, durationMs, state.render]);

  return { shouldRender: state.render, isExiting: state.exiting, snapshot: snapshotRef.current };
}
