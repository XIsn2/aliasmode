import { describe, expect, test } from "bun:test";
import {
  exitTransitionReducer,
  type ExitTransitionState,
} from "./use-exit-transition.ts";

const closed: ExitTransitionState = { render: false, exiting: false };
const open: ExitTransitionState = { render: true, exiting: false };
const exiting: ExitTransitionState = { render: true, exiting: true };

describe("exitTransitionReducer", () => {
  test("open mounts the overlay", () => {
    expect(exitTransitionReducer(closed, { type: "open" })).toEqual({
      render: true,
      exiting: false,
    });
  });

  test("close starts the exit, finish unmounts", () => {
    expect(exitTransitionReducer(open, { type: "close" })).toEqual(exiting);
    expect(exitTransitionReducer(exiting, { type: "finish" })).toEqual(closed);
  });

  test("reopen during exit cancels the exit immediately", () => {
    expect(exitTransitionReducer(exiting, { type: "open" })).toEqual(open);
  });

  test("close while already closed is a no-op", () => {
    expect(exitTransitionReducer(closed, { type: "close" })).toEqual(closed);
  });

  test("finish while open does not unmount", () => {
    // The exit timer is the only thing that may dispatch finish, and it is
    // cleared on reopen — but the reducer must not unmount an open overlay
    // even if a stale finish somehow arrives.
    expect(exitTransitionReducer(open, { type: "finish" })).toEqual(open);
    expect(exitTransitionReducer(closed, { type: "finish" })).toEqual(closed);
  });
});
