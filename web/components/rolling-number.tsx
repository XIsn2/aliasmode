import { useEffect, useRef, useState } from "react";
import { isReducedMotionActive } from "../motion-prefs.ts";

interface RollingNumberProps {
  value: number;
  className?: string;
  format?: (n: number) => string;
}

const RAPID_TICK_MS = 600;

/**
 * Per-digit rolling counter (Stage 2 A12).
 * - Only digits that changed animate; unchanged digits stay static.
 * - Direction reflects increment (roll up) vs decrement (roll down).
 * - Rapid updates (<600ms apart) snap directly per global redline.
 * - Respects user/OS reduced-motion preference.
 */
export function RollingNumber({
  value,
  className,
  format = (n) => n.toLocaleString(),
}: RollingNumberProps) {
  const prevValueRef = useRef<number>(value);
  const lastChangeTsRef = useRef<number>(0);
  const [anim, setAnim] = useState<{
    prevText: string;
    nextText: string;
    dir: "up" | "down";
    seq: number;
  } | null>(null);

  const nextText = format(value);

  useEffect(() => {
    const prev = prevValueRef.current;
    if (prev === value) return;
    const now = Date.now();
    const rapid = now - lastChangeTsRef.current < RAPID_TICK_MS;
    lastChangeTsRef.current = now;
    prevValueRef.current = value;

    if (rapid || isReducedMotionActive()) {
      setAnim(null);
      return;
    }

    const dir: "up" | "down" = value > prev ? "up" : "down";
    setAnim((cur) => ({
      prevText: format(prev),
      nextText,
      dir,
      seq: (cur?.seq ?? 0) + 1,
    }));

    const timer = window.setTimeout(() => {
      setAnim(null);
    }, 380);
    return () => window.clearTimeout(timer);
  }, [value, nextText]);

  const chars = nextText.split("");
  const prevChars = anim ? anim.prevText.split("") : chars;
  // Right-align comparison so ones/tens/hundreds compare cleanly even when digit count changes
  const offset = chars.length - prevChars.length;

  return (
    <span className={`rolling-num${className ? ` ${className}` : ""}`} aria-label={nextText}>
      {chars.map((ch, idx) => {
        const prevIdx = idx - offset;
        const prevCh = prevIdx >= 0 && prevIdx < prevChars.length ? prevChars[prevIdx] : "";
        const isDigit = ch >= "0" && ch <= "9";
        const changed = Boolean(anim && isDigit && prevCh !== ch);
        if (!changed) {
          return (
            <span key={`s-${chars.length - idx}`} className="rolling-char">
              {ch}
            </span>
          );
        }
        return (
          <span
            key={`d-${chars.length - idx}-${anim!.seq}`}
            className={`rolling-digit is-rolling-${anim!.dir}`}
          >
            <span className="rolling-digit-prev" aria-hidden="true">{prevCh || " "}</span>
            <span className="rolling-digit-curr">{ch}</span>
          </span>
        );
      })}
    </span>
  );
}
