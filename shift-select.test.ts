import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyExcelSelection,
  createShiftSelectState,
  type ShiftSelectState,
} from "./web/shift-select.ts";

const IDS = Array.from({ length: 15 }, (_, i) => String(i + 1));

function sortedIds(set: ReadonlySet<string>): string[] {
  return [...set].sort((a, b) => Number(a) - Number(b));
}

function step(
  selected: ReadonlySet<string>,
  state: ShiftSelectState,
  clickedId: string,
  shiftKey: boolean,
  visibleIds: readonly string[] = IDS,
) {
  return applyExcelSelection(selected, state, visibleIds, clickedId, shiftKey);
}

describe("Excel fixed-anchor Shift+Click selection", () => {
  test("holding Shift from the first click expands 1->10 then shrinks 10->5 and expands 5->8", () => {
    let selected = new Set<string>();
    let state = createShiftSelectState();

    // User holds Shift and clicks row 1 (no prior anchor -> establishes row 1 as fixed anchor)
    ({ selected, state } = step(selected, state, "1", true));
    expect(sortedIds(selected)).toEqual(["1"]);
    expect(state.anchorId).toBe("1");

    // Shift+Click row 10 -> selects 1..10, anchor stays pinned on row 1
    ({ selected, state } = step(selected, state, "10", true));
    expect(sortedIds(selected)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    expect(state.anchorId).toBe("1");

    // Shift+Click row 5 -> shrinks back to 1..5 (deselects 6..10), anchor stays pinned on row 1
    ({ selected, state } = step(selected, state, "5", true));
    expect(sortedIds(selected)).toEqual(["1", "2", "3", "4", "5"]);
    expect(state.anchorId).toBe("1");

    // Shift+Click row 8 -> expands from fixed anchor 1 to 1..8
    ({ selected, state } = step(selected, state, "8", true));
    expect(sortedIds(selected)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(state.anchorId).toBe("1");

    // Shift+Click back onto anchor row 1 -> collapses to just row 1
    ({ selected, state } = step(selected, state, "1", true));
    expect(sortedIds(selected)).toEqual(["1"]);
    expect(state.anchorId).toBe("1");
  });

  test("plain click sets anchor, then Shift+10 and Shift+5 behave identically to Excel", () => {
    let selected = new Set<string>();
    let state = createShiftSelectState();

    ({ selected, state } = step(selected, state, "1", false));
    expect(sortedIds(selected)).toEqual(["1"]);

    ({ selected, state } = step(selected, state, "10", true));
    expect(sortedIds(selected)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);

    ({ selected, state } = step(selected, state, "5", true));
    expect(sortedIds(selected)).toEqual(["1", "2", "3", "4", "5"]);
  });

  test("preserves unrelated pre-selected items when expanding and shrinking Shift range", () => {
    let selected = new Set<string>(["15"]);
    let state = createShiftSelectState();

    ({ selected, state } = step(selected, state, "1", false));
    expect(sortedIds(selected)).toEqual(["1", "15"]);

    ({ selected, state } = step(selected, state, "10", true));
    expect(sortedIds(selected)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "15"]);

    ({ selected, state } = step(selected, state, "5", true));
    expect(sortedIds(selected)).toEqual(["1", "2", "3", "4", "5", "15"]);
  });

  test("uncheck anchor unchecks across range and restores items when range shrinks", () => {
    let selected = new Set<string>(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "15"]);
    let state = createShiftSelectState();

    // Uncheck row 1 -> anchor=1, targetSelected=false
    ({ selected, state } = step(selected, state, "1", false));
    expect(sortedIds(selected)).toEqual(["2", "3", "4", "5", "6", "7", "8", "9", "10", "15"]);
    expect(state.targetSelected).toBe(false);

    // Shift+Click row 6 -> unchecks 1..6
    ({ selected, state } = step(selected, state, "6", true));
    expect(sortedIds(selected)).toEqual(["7", "8", "9", "10", "15"]);

    // Shift+Click row 3 -> shrinks uncheck range to 1..3, restoring 4..6
    ({ selected, state } = step(selected, state, "3", true));
    expect(sortedIds(selected)).toEqual(["4", "5", "6", "7", "8", "9", "10", "15"]);
  });

  test("crossing over fixed anchor flips direction cleanly", () => {
    let selected = new Set<string>();
    let state = createShiftSelectState();

    ({ selected, state } = step(selected, state, "5", false));
    ({ selected, state } = step(selected, state, "10", true));
    expect(sortedIds(selected)).toEqual(["5", "6", "7", "8", "9", "10"]);

    // Shift+Click row 2 crosses over anchor 5 -> 6..10 deselected, 2..5 selected
    ({ selected, state } = step(selected, state, "2", true));
    expect(sortedIds(selected)).toEqual(["2", "3", "4", "5"]);
    expect(state.anchorId).toBe("5");
  });

  test("falls back cleanly when previous anchor is no longer in visibleIds", () => {
    let selected = new Set<string>(["1"]);
    let state: ShiftSelectState = {
      anchorId: "1",
      targetSelected: true,
      baseSelected: new Set(["1"]),
    };
    const filteredVisible = ["3", "4", "5", "6"];

    ({ selected, state } = step(selected, state, "4", true, filteredVisible));
    expect(sortedIds(selected)).toEqual(["1", "4"]);
    expect(state.anchorId).toBe("4");

    ({ selected, state } = step(selected, state, "6", true, filteredVisible));
    expect(sortedIds(selected)).toEqual(["1", "4", "5", "6"]);
  });
});

describe("Source wiring for Shift+Click across web UI and WPF synchronizer", () => {
  test("web/app.tsx delegates toggle to applyExcelSelection", () => {
    const src = readFileSync(join(import.meta.dir, "web", "app.tsx"), "utf8");
    expect(src).toContain('from "./shift-select.ts"');
    expect(src).toContain("applyExcelSelection(");
    expect(src).not.toContain("lastClickedIndexRef");
  });

  test("sync-engine/MainWindow.xaml.cs keeps fixed anchor ID and restores _shiftBaseSelected", () => {
    const cs = readFileSync(join(import.meta.dir, "sync-engine", "MainWindow.xaml.cs"), "utf8");
    expect(cs).toContain("_lastShiftAnchorId");
    expect(cs).toContain("_shiftTargetSelected");
    expect(cs).toContain("_shiftBaseSelected");
    expect(cs).toContain("ClearShiftAnchor()");
    expect(cs).not.toContain("_lastShiftAnchor = clicked;\r\n                UpdateCountsAndEmptyState");
    expect(cs).not.toContain("_lastShiftAnchor = clicked;\n                UpdateCountsAndEmptyState");
  });
});
