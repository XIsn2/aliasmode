import { describe, expect, test } from "bun:test";
import { positionSegmentedPill } from "./use-segmented-pill.ts";

function fakeContainer(active: { offsetLeft: number; offsetWidth: number } | null) {
  const props = new Map<string, string>();
  const classes = new Set<string>();
  const el = {
    querySelector: () => active,
    style: {
      setProperty: (key: string, value: string) => {
        props.set(key, value);
      },
    },
    classList: {
      add: (name: string) => {
        classes.add(name);
      },
      remove: (name: string) => {
        classes.delete(name);
      },
    },
  } as unknown as HTMLElement;
  return { el, props, classes };
}

describe("positionSegmentedPill", () => {
  test("measures the active button with offsetLeft/offsetWidth", () => {
    const { el, props, classes } = fakeContainer({ offsetLeft: 42, offsetWidth: 88 });
    expect(positionSegmentedPill(el)).toBe(true);
    expect(props.get("--seg-x")).toBe("42px");
    expect(props.get("--seg-scale")).toBe("0.88");
    expect(classes.has("has-pill")).toBe(true);
  });

  test("hides the pill when there is no active button", () => {
    const { el, props, classes } = fakeContainer(null);
    expect(positionSegmentedPill(el)).toBe(false);
    expect(props.get("--seg-x")).toBeUndefined();
    expect(classes.has("has-pill")).toBe(false);
  });

  test("hides the pill when the active button has zero width", () => {
    const { el, classes } = fakeContainer({ offsetLeft: 0, offsetWidth: 0 });
    expect(positionSegmentedPill(el)).toBe(false);
    expect(classes.has("has-pill")).toBe(false);
  });

  test("null container is a no-op", () => {
    expect(positionSegmentedPill(null)).toBe(false);
  });
});
