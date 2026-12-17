import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../i18n.tsx";

export interface ConfirmDialogOptions {
  title?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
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

export function ConfirmDialogHost() {
  const { t } = useTranslation();
  const [, setTick] = useState(0);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const onChange = () => setTick((n) => n + 1);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  const active = getActiveDialogRequest();

  useEffect(() => {
    if (!active) return;
    confirmBtnRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        resolveActiveDialog(active.kind === "alert");
      } else if (e.key === "Enter" && document.activeElement?.tagName !== "BUTTON") {
        e.preventDefault();
        resolveActiveDialog(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);

  if (!active) return null;

  return (
    <div
      className="mlnx-dialog-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          resolveActiveDialog(active.kind === "alert");
        }
      }}
    >
      <div
        className="mlnx-dialog-card"
        role={active.kind === "confirm" ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby="mlnx-dialog-title"
      >
        <div className="mlnx-dialog-head">
          <h3 id="mlnx-dialog-title">{t(active.title)}</h3>
        </div>
        <div className="mlnx-dialog-body">{active.message}</div>
        <div className="mlnx-dialog-foot">
          {active.kind === "confirm" && (
            <button
              type="button"
              className="btn"
              onClick={() => resolveActiveDialog(false)}
            >
              {t(active.cancelText)}
            </button>
          )}
          <button
            ref={confirmBtnRef}
            type="button"
            className={`btn ${active.danger ? "danger" : "primary"}`}
            onClick={() => resolveActiveDialog(true)}
          >
            {t(active.confirmText)}
          </button>
        </div>
      </div>
    </div>
  );
}
