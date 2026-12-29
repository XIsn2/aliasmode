export const REDUCED_MOTION_KEY = "mlionix.shell.reducedMotion";
export const BACKDROP_BLUR_KEY = "mlionix.shell.backdropBlur";

export type ReducedMotionPref = "system" | "reduce" | "normal";
export type BackdropBlurPref = "auto" | "on" | "off";

const VALID_REDUCED_MOTION: ReadonlySet<string> = new Set<ReducedMotionPref>(["system", "reduce", "normal"]);
const VALID_BACKDROP_BLUR: ReadonlySet<string> = new Set<BackdropBlurPref>(["auto", "on", "off"]);

export function parseReducedMotionPref(value: string | null | undefined): ReducedMotionPref {
  return typeof value === "string" && VALID_REDUCED_MOTION.has(value)
    ? (value as ReducedMotionPref)
    : "system";
}

export function parseBackdropBlurPref(value: string | null | undefined): BackdropBlurPref {
  return typeof value === "string" && VALID_BACKDROP_BLUR.has(value)
    ? (value as BackdropBlurPref)
    : "auto";
}

export function readReducedMotionPref(): ReducedMotionPref {
  try {
    return parseReducedMotionPref(localStorage.getItem(REDUCED_MOTION_KEY));
  } catch {
    return "system";
  }
}

export function writeReducedMotionPref(pref: ReducedMotionPref): void {
  try {
    localStorage.setItem(REDUCED_MOTION_KEY, pref);
  } catch {}
}

export function readBackdropBlurPref(): BackdropBlurPref {
  try {
    return parseBackdropBlurPref(localStorage.getItem(BACKDROP_BLUR_KEY));
  } catch {
    return "auto";
  }
}

export function writeBackdropBlurPref(pref: BackdropBlurPref): void {
  try {
    localStorage.setItem(BACKDROP_BLUR_KEY, pref);
  } catch {}
}

export function detectLowEndDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const cores = typeof navigator.hardwareConcurrency === "number" ? navigator.hardwareConcurrency : 8;
  const mem = typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === "number"
    ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory!
    : 8;
  return cores <= 4 || mem <= 4;
}

export function resolveReducedMotion(pref: ReducedMotionPref, systemMatches: boolean): boolean {
  if (pref === "reduce") return true;
  if (pref === "normal") return false;
  return systemMatches;
}

export function resolveBackdropBlur(pref: BackdropBlurPref, lowEnd: boolean): boolean {
  if (pref === "on") return true;
  if (pref === "off") return false;
  return !lowEnd;
}

export function isReducedMotionActive(): boolean {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.reducedMotion;
    if (attr === "true") return true;
    if (attr === "false") return false;
  }
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function applyMotionAndBlurPrefs(
  reducedPref: ReducedMotionPref,
  blurPref: BackdropBlurPref,
): { reducedMotion: boolean; backdropBlur: boolean } {
  const systemMatches =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const reducedMotion = resolveReducedMotion(reducedPref, systemMatches);
  const backdropBlur = resolveBackdropBlur(blurPref, detectLowEndDevice());
  if (typeof document !== "undefined") {
    document.documentElement.dataset.reducedMotion = reducedMotion ? "true" : "false";
    document.documentElement.dataset.backdropBlur = backdropBlur ? "on" : "off";
  }
  return { reducedMotion, backdropBlur };
}
