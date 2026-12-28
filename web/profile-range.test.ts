import { describe, expect, test } from "bun:test";
import type { UiProfile } from "./api.ts";
import {
  compareProfilesNaturally,
  filterProfilesWithRange,
  getProfileDisplayNo,
  parseProfileNumberRanges,
} from "./profile-range.ts";

function mockProfile(id: string, serial: number | null, name: string, extra: Partial<UiProfile> = {}): UiProfile {
  return {
    id,
    name,
    engine: "chromium",
    group: "",
    platform: "",
    tags: [],
    proxy: null,
    timezone: "Asia/Shanghai",
    cookieCount: 0,
    seeded: false,
    screen: "1920x1080",
    has2fa: false,
    serial,
    running: false,
    fpVerdict: null,
    ...extra,
  };
}

describe("profile-range helpers", () => {
  test("parses numeric range expressions and rejects non-range text", () => {
    expect([...(parseProfileNumberRanges("11-13") ?? [])]).toEqual([11, 12, 13]);
    expect([...(parseProfileNumberRanges("11~13") ?? [])]).toEqual([11, 12, 13]);
    expect([...(parseProfileNumberRanges("13-11") ?? [])]).toEqual([11, 12, 13]);
    expect([...(parseProfileNumberRanges("1-3, 11-13") ?? [])]).toEqual([1, 2, 3, 11, 12, 13]);
    expect([...(parseProfileNumberRanges("5，7") ?? [])]).toEqual([5, 7]);
    expect([...(parseProfileNumberRanges("12") ?? [])]).toEqual([12]);
    expect(parseProfileNumberRanges("")).toBeNull();
    expect(parseProfileNumberRanges("Profile 11")).toBeNull();
    expect(parseProfileNumberRanges("shop-11")).toBeNull();
  });

  test("sorts profiles naturally by numeric display number", () => {
    const list = [
      mockProfile("p182", 182, "Profile 182"),
      mockProfile("p10", 10, "10"),
      mockProfile("p1", 1, "1"),
      mockProfile("p2", 2, "2"),
      mockProfile("p100", 100, "100"),
    ];
    list.sort(compareProfilesNaturally);
    expect(list.map((p) => getProfileDisplayNo(p))).toEqual(["1", "2", "10", "100", "182"]);
  });

  test("filters exact range queries and fuzzy text queries", () => {
    const list = [
      mockProfile("p1", 1, "Alpha", { group: "Shop" }),
      mockProfile("p10", 10, "Beta", { group: "Shop" }),
      mockProfile("p11", 11, "Gamma", { group: "Ads" }),
      mockProfile("p12", 12, "Delta", { group: "Ads", tags: ["vip"] }),
      mockProfile("p13", 13, "Epsilon", { group: "Ops" }),
      mockProfile("p112", 112, "Zeta", { group: "Ops" }),
    ];

    const rangeRes = filterProfilesWithRange(list, "11-13");
    expect(rangeRes.isRangeQuery).toBe(true);
    expect(rangeRes.matched.map((p) => p.id)).toEqual(["p11", "p12", "p13"]);

    const multiRes = filterProfilesWithRange(list, "1, 12-13");
    expect(multiRes.isRangeQuery).toBe(true);
    expect(multiRes.matched.map((p) => p.id)).toEqual(["p1", "p12", "p13"]);

    const textRes = filterProfilesWithRange(list, "vip");
    expect(textRes.isRangeQuery).toBe(false);
    expect(textRes.matched.map((p) => p.id)).toEqual(["p12"]);
  });
});
