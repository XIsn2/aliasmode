import type { UiProfile, UiRoster } from "./api.ts";

/**
 * A roster snapshot with `folders` normalized to a plain array (`UiRoster`
 * leaves it optional; loadRoster stores `?? []`).
 */
export interface RosterSnapshot {
  profiles: UiProfile[];
  groups: string[];
  folders: NonNullable<UiRoster["folders"]>;
  healthSources: UiRoster["healthSources"];
}

export interface ReconciledRoster extends RosterSnapshot {
  /**
   * False only when every profile is content-identical (same order) and the
   * other lists are equal. Then every returned object is the previous one,
   * so a render driven by this result is a no-op.
   */
  changed: boolean;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Reconcile a freshly fetched roster against the previous one, reusing the
 * previous object wherever the content is identical (structural sharing).
 *
 * Comparing via JSON.stringify is sound here: equal strings imply equal
 * content, so the UI can never go stale. A key-order difference can only
 * make two equal-content objects look different (one safe extra render),
 * never the reverse. Profiles come from JSON.parse, so there are no cycles,
 * functions, or other values JSON.stringify cannot handle.
 *
 * Order matters: a reorder is a change, because the visible list order
 * changes with it.
 */
export function reconcileRoster(prev: RosterSnapshot | null, next: RosterSnapshot): ReconciledRoster {
  if (!prev) {
    return { ...next, changed: true };
  }
  let profilesChanged = prev.profiles.length !== next.profiles.length;
  const profiles = next.profiles.map((profile, i) => {
    const prevProfile = prev.profiles[i];
    if (prevProfile !== undefined && sameJson(prevProfile, profile)) return prevProfile;
    profilesChanged = true;
    return profile;
  });
  const groupsChanged = !sameJson(prev.groups, next.groups);
  const foldersChanged = !sameJson(prev.folders, next.folders);
  const healthChanged = !sameJson(prev.healthSources, next.healthSources);
  const changed = profilesChanged || groupsChanged || foldersChanged || healthChanged;
  return {
    profiles: profilesChanged ? profiles : prev.profiles,
    groups: groupsChanged ? next.groups : prev.groups,
    folders: foldersChanged ? next.folders : prev.folders,
    healthSources: healthChanged ? next.healthSources : prev.healthSources,
    changed,
  };
}
