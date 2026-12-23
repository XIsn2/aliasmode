import { useCallback, useEffect, useState } from "react";

export const APP_VIEWS = [
  "profiles",
  "scripts",
  "rpa",
  "settings",
  "extensions",
  "proxies",
  "trash",
  "services",
  "agent",
  "ai-workbench",
  "sync",
] as const;

export type AppView = (typeof APP_VIEWS)[number];

const VIEW_SET = new Set<string>(APP_VIEWS);

export interface ParsedHashRoute {
  view: AppView | null;
  params: Record<string, string>;
}

/** Parse a location.hash string like "#/agent?tab=developer" into { view, params }. */
export function parseHashRoute(hash: string): ParsedHashRoute {
  const cleaned = (hash || "").replace(/^#\/?/, "").trim();
  if (!cleaned) return { view: null, params: {} };
  const qIdx = cleaned.indexOf("?");
  const rawPath = (qIdx === -1 ? cleaned : cleaned.slice(0, qIdx)).replace(/\/+$/, "");
  const rawQuery = qIdx === -1 ? "" : cleaned.slice(qIdx + 1);
  const seg = rawPath.split("/")[0]?.trim() ?? "";
  const view = VIEW_SET.has(seg) ? (seg as AppView) : null;
  const params: Record<string, string> = {};
  if (rawQuery) {
    const sp = new URLSearchParams(rawQuery);
    sp.forEach((v, k) => {
      if (k) params[k] = v;
    });
  }
  return { view, params };
}

/** Format a view + optional query params into a normalized hash string like "#/agent?tab=developer". */
export function formatHashRoute(view: AppView, params?: Record<string, string | undefined | null>): string {
  const sp = new URLSearchParams();
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && String(v).length > 0) {
        sp.set(k, String(v));
      }
    }
  }
  const qs = sp.toString();
  return qs ? `#/${view}?${qs}` : `#/${view}`;
}

export function getHashParam(key: string): string | undefined {
  if (typeof window === "undefined") return undefined;
  return parseHashRoute(window.location.hash).params[key];
}

export function setHashParams(view: AppView, params?: Record<string, string | undefined | null>, replace = true): void {
  if (typeof window === "undefined") return;
  const nextHash = formatHashRoute(view, params);
  if (window.location.hash === nextHash) return;
  try {
    if (replace && window.history?.replaceState) {
      window.history.replaceState(null, "", nextHash);
    } else {
      window.location.hash = nextHash;
    }
  } catch {
    try {
      window.location.hash = nextHash;
    } catch {}
  }
}

export function useHashRoute(defaultView: AppView = "profiles") {
  const readInitial = (): { view: AppView; params: Record<string, string> } => {
    if (typeof window === "undefined") return { view: defaultView, params: {} };
    const parsed = parseHashRoute(window.location.hash);
    return { view: parsed.view ?? defaultView, params: parsed.params };
  };

  const [route, setRoute] = useState(readInitial);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onHashChange = () => {
      const parsed = parseHashRoute(window.location.hash);
      setRoute((prev) => {
        const nextView = parsed.view ?? defaultView;
        const sameView = prev.view === nextView;
        const sameParams = JSON.stringify(prev.params) === JSON.stringify(parsed.params);
        return sameView && sameParams ? prev : { view: nextView, params: parsed.params };
      });
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [defaultView]);

  const setView = useCallback(
    (next: AppView | ((prev: AppView) => AppView), params?: Record<string, string | undefined | null>) => {
      setRoute((prev) => {
        const nextView = typeof next === "function" ? next(prev.view) : next;
        const cleanParams: Record<string, string> = {};
        if (params) {
          for (const [k, v] of Object.entries(params)) {
            if (v !== undefined && v !== null && String(v).length > 0) cleanParams[k] = String(v);
          }
        }
        if (typeof window !== "undefined") {
          const nextHash = formatHashRoute(nextView, cleanParams);
          if (window.location.hash !== nextHash) {
            try {
              if (window.history?.pushState) {
                window.history.pushState(null, "", nextHash);
              } else {
                window.location.hash = nextHash;
              }
            } catch {
              try { window.location.hash = nextHash; } catch {}
            }
          }
        }
        return { view: nextView, params: cleanParams };
      });
    },
    [],
  );

  return {
    view: route.view,
    params: route.params,
    setView,
  };
}
