import { describe, expect, test } from "bun:test";
import { reconcileRoster, type RosterSnapshot } from "./roster-diff.ts";
import type { UiProfile } from "./api.ts";

function profile(id: string, overrides: Partial<UiProfile> = {}): UiProfile {
  return {
    id,
    name: `Profile ${id}`,
    engine: "chromium",
    group: "",
    platform: "google.com",
    tags: ["a"],
    proxy: null,
    timezone: "Asia/Shanghai",
    cookieCount: 3,
    seeded: true,
    screen: "1920x1080",
    has2fa: false,
    running: false,
    ...overrides,
  };
}

function snapshot(profiles: UiProfile[], overrides: Partial<Omit<RosterSnapshot, "profiles">> = {}): RosterSnapshot {
  return {
    profiles,
    groups: ["g1"],
    folders: [{ name: "g1" }],
    healthSources: [{ sourceId: "s1", lastSnapshotAt: 100, stale: false }],
    ...overrides,
  };
}

describe("reconcileRoster", () => {
  test("unchanged content with fresh objects -> changed=false, identities preserved", () => {
    const prev = snapshot([profile("1"), profile("2")]);
    const next = snapshot([profile("1"), profile("2")]);
    const out = reconcileRoster(prev, next);
    expect(out.changed).toBe(false);
    expect(out.profiles).toBe(prev.profiles);
    expect(out.profiles[0]).toBe(prev.profiles[0]);
    expect(out.profiles[1]).toBe(prev.profiles[1]);
    expect(out.groups).toBe(prev.groups);
    expect(out.folders).toBe(prev.folders);
    expect(out.healthSources).toBe(prev.healthSources);
  });

  test("one scalar field changed -> only that profile replaced", () => {
    const prev = snapshot([profile("1"), profile("2")]);
    const next = snapshot([profile("1"), profile("2", { cookieCount: 9 })]);
    const out = reconcileRoster(prev, next);
    expect(out.changed).toBe(true);
    expect(out.profiles[0]).toBe(prev.profiles[0]);
    expect(out.profiles[1]).not.toBe(prev.profiles[1]);
    expect(out.profiles[1]?.cookieCount).toBe(9);
  });

  test("nested changes are detected (tags, proxyCheck, parkedSession)", () => {
    const base = { tags: ["a"], proxyCheck: { status: "working" as const, checkedAt: 1 }, parkedSession: { savedAt: 5, reason: null } };
    const prev = snapshot([profile("1", base)]);
    const byTags = snapshot([profile("1", { ...base, tags: ["a", "b"] })]);
    expect(reconcileRoster(prev, byTags).changed).toBe(true);
    const byProxy = snapshot([profile("1", { ...base, proxyCheck: { status: "failed" as const, checkedAt: 2 } })]);
    expect(reconcileRoster(prev, byProxy).changed).toBe(true);
    const byParked = snapshot([profile("1", { ...base, parkedSession: { savedAt: 5, reason: "x" } })]);
    expect(reconcileRoster(prev, byParked).changed).toBe(true);
  });

  test("profile added / removed / reordered -> changed=true", () => {
    const prev = snapshot([profile("1"), profile("2")]);
    expect(reconcileRoster(prev, snapshot([profile("1"), profile("2"), profile("3")])).changed).toBe(true);
    expect(reconcileRoster(prev, snapshot([profile("1")])).changed).toBe(true);
    expect(reconcileRoster(prev, snapshot([profile("2"), profile("1")])).changed).toBe(true);
  });

  test("groups / folders / healthSources changes detected", () => {
    const prev = snapshot([profile("1")]);
    expect(reconcileRoster(prev, snapshot([profile("1")], { groups: ["g1", "g2"] })).changed).toBe(true);
    expect(reconcileRoster(prev, snapshot([profile("1")], { folders: [{ name: "g1" }, { name: "g2" }] })).changed).toBe(true);
    expect(reconcileRoster(prev, snapshot([profile("1")], { healthSources: [{ sourceId: "s1", lastSnapshotAt: 101, stale: false }] })).changed).toBe(true);
  });

  test("null prev -> changed=true", () => {
    const next = snapshot([profile("1")]);
    const out = reconcileRoster(null, next);
    expect(out.changed).toBe(true);
    expect(out.profiles).toBe(next.profiles);
  });
});
