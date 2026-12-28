import type { UiProfile } from "./api.ts";

/**
 * Parse numeric profile range expressions like "11-13", "11~13", "1-5,11-13", "3, 5-8", or "12".
 * Returns null if the query is empty or not a pure number/range expression.
 */
export function parseProfileNumberRanges(raw: string): Set<number> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/[,，;；\s]+/).filter(Boolean);
  if (!parts.length) return null;
  const result = new Set<number>();
  for (const part of parts) {
    const m = part.match(/^(\d+)(?:\s*[-~～]\s*(\d+))?$/);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] !== undefined ? Number(m[2]) : a;
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return null;
    const start = Math.min(a, b);
    const end = Math.max(a, b);
    if (end - start > 5000) return null;
    for (let n = start; n <= end; n++) result.add(n);
  }
  return result.size > 0 ? result : null;
}

export function getProfileNumericNo(
  p: Pick<UiProfile, "customNo" | "serial" | "name">,
): number | null {
  const custom = (p.customNo ?? "").trim();
  if (/^\d+$/.test(custom)) return Number(custom);
  if (typeof p.serial === "number" && Number.isFinite(p.serial) && p.serial > 0) {
    return p.serial;
  }
  const name = (p.name ?? "").trim();
  if (/^\d+$/.test(name)) return Number(name);
  const pm = name.match(/^Profile\s+(\d+)$/i);
  if (pm) return Number(pm[1]);
  return null;
}

export function getProfileDisplayNo(p: Pick<UiProfile, "customNo" | "serial">): string {
  const custom = (p.customNo ?? "").trim();
  if (custom) return custom;
  if (typeof p.serial === "number" && Number.isFinite(p.serial)) return String(p.serial);
  return "";
}

export function compareProfilesNaturally(a: UiProfile, b: UiProfile): number {
  const na = getProfileNumericNo(a);
  const nb = getProfileNumericNo(b);
  if (na !== null && nb !== null && na !== nb) return na - nb;
  if (na !== null && nb === null) return -1;
  if (na === null && nb !== null) return 1;
  return (a.name || a.id).localeCompare(b.name || b.id, undefined, { numeric: true });
}

export function filterProfilesWithRange(
  profiles: readonly UiProfile[],
  query: string,
): { matched: UiProfile[]; isRangeQuery: boolean } {
  const trimmed = query.trim();
  if (!trimmed) {
    return { matched: [...profiles], isRangeQuery: false };
  }
  const rangeSet = parseProfileNumberRanges(trimmed);
  if (rangeSet) {
    const matched = profiles.filter((p) => {
      const no = getProfileNumericNo(p);
      return no !== null && rangeSet.has(no);
    });
    return { matched, isRangeQuery: true };
  }
  const needle = trimmed.toLowerCase();
  const matched = profiles.filter((p) => {
    const displayNo = getProfileDisplayNo(p);
    const hay = [
      displayNo,
      p.customNo ?? "",
      p.serial != null ? String(p.serial) : "",
      p.name ?? "",
      p.id ?? "",
      p.group ?? "",
      p.platform ?? "",
      ...(p.tags ?? []),
      p.notes ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(needle);
  });
  return { matched, isRangeQuery: false };
}
