import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface PopoverPos {
  top: number;
  left: number;
  placement: "bottom" | "top";
}

const POPOVER_WIDTH = 310;
const VIEWPORT_MARGIN = 12;

export function HelpTip({
  lines,
  label = "Help",
  align = "left",
}: {
  lines: ReadonlyArray<string | null | undefined | false>;
  label?: string;
  align?: "left" | "center" | "right";
}) {
  const items = lines.filter((line): line is string => typeof line === "string" && line.trim().length > 0);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPos | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, 100);
  }, [cancelClose]);

  const computePos = useCallback((): PopoverPos | null => {
    const el = btnRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const flipTop = spaceBelow < 140 && rect.top > 140;
    const top = flipTop ? rect.top - 8 : rect.bottom + 8;

    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - POPOVER_WIDTH - VIEWPORT_MARGIN);
    let rawLeft = rect.left - 8;
    if (align === "center") rawLeft = rect.left + rect.width / 2 - POPOVER_WIDTH / 2;
    else if (align === "right") rawLeft = rect.right - POPOVER_WIDTH + 8;
    const left = Math.max(VIEWPORT_MARGIN, Math.min(maxLeft, rawLeft));

    return { top, left, placement: flipTop ? "top" : "bottom" };
  }, [align]);

  const show = useCallback(() => {
    cancelClose();
    const next = computePos();
    if (next) setPos(next);
    setOpen(true);
  }, [cancelClose, computePos]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onScroll = () => setOpen(false);
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (btnRef.current?.contains(target) || popRef.current?.contains(target))) return;
      setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open]);

  useEffect(() => () => cancelClose(), [cancelClose]);

  if (items.length === 0) return null;

  return (
    <span className="ui-help-tip-anchor">
      <button
        type="button"
        ref={btnRef}
        className="ui-help-tip-btn"
        aria-label={label}
        aria-expanded={open}
        onMouseEnter={show}
        onMouseLeave={scheduleClose}
        onFocus={show}
        onBlur={scheduleClose}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          cancelClose();
          if (open) {
            setOpen(false);
          } else {
            const next = computePos();
            if (next) setPos(next);
            setOpen(true);
          }
        }}
      >
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="10" cy="10" r="8.25" opacity="0.72" />
          <path d="M7.95 7.75a2.15 2.15 0 0 1 4.15.65c0 1.35-1.55 1.75-1.95 2.55-.1.2-.15.45-.15.7" />
          <circle cx="10" cy="14.15" r="0.78" fill="currentColor" stroke="none" />
        </svg>
      </button>
      {open && pos && createPortal(
        <div
          ref={popRef}
          className={`ui-help-tip-popover${pos.placement === "top" ? " is-top" : ""}`}
          role="tooltip"
          style={{ top: pos.top, left: pos.left }}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          onClick={(e) => e.stopPropagation()}
        >
          {items.map((text, idx) => (
            <p key={idx}>{text}</p>
          ))}
        </div>,
        document.body,
      )}
    </span>
  );
}
