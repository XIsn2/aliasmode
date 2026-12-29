import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../i18n.tsx";
import { isReducedMotionActive } from "../motion-prefs.ts";

export interface ConfirmActionOutcome {
  ok: boolean;
  message?: string;
  error?: string;
}

export interface ConfirmDialogOptions {
  title?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  /**
   * Optional async action (Stage 2 A4: modal morphs into success check or stays
   * open with red error X + reason for user retry/dismiss).
   */
  onConfirm?: () => Promise<ConfirmActionOutcome | void>;
}

export interface AlertDialogOptions {
  title?: string;
  confirmText?: string;
}

interface DialogRequest {
  id: number;
  kind: "confirm" | "alert";
  message: string;
  title: string;
  confirmText: string;
  cancelText: string;
  danger: boolean;
  onConfirm?: () => Promise<ConfirmActionOutcome | void>;
  resolve: (value: boolean) => void;
}

let nextId = 1;
const queue: DialogRequest[] = [];
const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

export function hasConfirmDialogHost(): boolean {
  return listeners.size > 0;
}

export function getActiveDialogRequest(): DialogRequest | null {
  return queue[0] ?? null;
}

export function resolveActiveDialog(accepted: boolean): void {
  const current = queue.shift();
  if (current) {
    current.resolve(accepted);
    notify();
  }
}

/**
 * Show an in-app confirmation modal matching MlioNix UI styling.
 * Falls back to native confirm() only if <ConfirmDialogHost /> is not mounted (e.g. isolated tests).
 */
export function confirmDialog(message: string, opts: ConfirmDialogOptions = {}): Promise<boolean> {
  if (listeners.size === 0) {
    if (typeof globalThis.confirm === "function") {
      return Promise.resolve(Boolean(globalThis.confirm(message)));
    }
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    queue.push({
      id: nextId++,
      kind: "confirm",
      message,
      title: opts.title ?? "Confirm Action",
      confirmText: opts.confirmText ?? "Confirm",
      cancelText: opts.cancelText ?? "Cancel",
      danger: opts.danger ?? /删除|移除|吊销|解除|不可撤销|delete|remove|permanently|disable/i.test(message),
      onConfirm: opts.onConfirm,
      resolve,
    });
    notify();
  });
}

/**
 * Show an in-app alert modal matching MlioNix UI styling.
 * Falls back to native alert() only if <ConfirmDialogHost /> is not mounted (e.g. isolated tests).
 */
export function alertDialog(message: string, opts: AlertDialogOptions = {}): Promise<void> {
  if (listeners.size === 0) {
    if (typeof globalThis.alert === "function") {
      globalThis.alert(message);
    }
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    queue.push({
      id: nextId++,
      kind: "alert",
      message,
      title: opts.title ?? "Notice",
      confirmText: opts.confirmText ?? "Got it",
      cancelText: "",
      danger: false,
      resolve: () => resolve(),
    });
    notify();
  });
}

type DialogPhase = "idle" | "running" | "success" | "error";

export function ConfirmDialogHost() {
  const { t } = useTranslation();
  const [, setTick] = useState(0);
  const [phase, setPhase] = useState<DialogPhase>("idle");
  const [feedback, setFeedback] = useState<string>("");
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onChange = () => setTick((n) => n + 1);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  const active = getActiveDialogRequest();
  const activeId = active?.id ?? null;

  useEffect(() => {
    setPhase("idle");
    setFeedback("");
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, [activeId]);

  const handleConfirm = async () => {
    if (!active || phase === "running" || phase === "success") return;
    if (!active.onConfirm) {
      resolveActiveDialog(true);
      return;
    }
    setPhase("running");
    setFeedback("");
    try {
      const outcome = await active.onConfirm();
      if (outcome && outcome.ok === false) {
        setPhase("error");
        setFeedback(outcome.error || t("Action failed"));
        return;
      }
      setPhase("success");
      setFeedback(outcome?.message || t("Completed"));
      const delay = isReducedMotionActive() ? 180 : 760;
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        resolveActiveDialog(true);
      }, delay);
    } catch (err) {
      setPhase("error");
      setFeedback(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (!active) return;
    confirmBtnRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (phase === "running") return;
      if (e.key === "Escape") {
        e.preventDefault();
        resolveActiveDialog(active.kind === "alert");
      } else if (e.key === "Enter" && document.activeElement?.tagName !== "BUTTON") {
        e.preventDefault();
        void handleConfirm();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, phase]);

  if (!active) return null;

  const isSuccess = phase === "success";
  const isError = phase === "error";
  const isRunning = phase === "running";

  return (
    <div
      className="mlnx-dialog-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isRunning) {
          resolveActiveDialog(active.kind === "alert");
        }
      }}
    >
      <div
        className={`mlnx-dialog-card${isSuccess ? " is-morph-success" : ""}${isError ? " is-morph-error" : ""}`}
        role={active.kind === "confirm" ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby="mlnx-dialog-title"
      >
        {isSuccess ? (
          <div className="mlnx-dialog-success-strip" role="status">
            <span className="mlnx-morph-circle is-success" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                <path className="mlnx-check-path" d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            </span>
            <span className="mlnx-dialog-success-text">{feedback}</span>
          </div>
        ) : (
          <>
            <div className="mlnx-dialog-head">
              <h3 id="mlnx-dialog-title">{t(active.title)}</h3>
            </div>
            <div className="mlnx-dialog-body">
              {active.message}
              {isError && (
                <div className="mlnx-dialog-error-box" role="alert">
                  <span className="mlnx-morph-circle is-error" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
                      <path d="M7 7l10 10M17 7L7 17" />
                    </svg>
                  </span>
                  <span>{feedback}</span>
                </div>
              )}
            </div>
            <div className="mlnx-dialog-foot">
              {active.kind === "confirm" && (
                <button
                  type="button"
                  className="btn"
                  disabled={isRunning}
                  onClick={() => resolveActiveDialog(false)}
                >
                  {t(active.cancelText)}
                </button>
              )}
              <button
                ref={confirmBtnRef}
                type="button"
                className={`btn ${active.danger ? "danger" : "primary"}${isRunning ? " is-morph-running" : ""}`}
                disabled={isRunning}
                onClick={() => void handleConfirm()}
              >
                {isRunning ? (
                  <span className="mlnx-btn-spinner" aria-hidden="true" />
                ) : isError ? (
                  t("Retry")
                ) : (
                  t(active.confirmText)
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
