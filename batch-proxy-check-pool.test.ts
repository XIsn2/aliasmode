import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BATCH_PROXY_CHECK_CONCURRENCY,
  BATCH_PROXY_MODAL_CHECK_CONCURRENCY,
  runConcurrencyPool,
} from "./web/concurrency.ts";

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test("BATCH_PROXY_CHECK_CONCURRENCY is 5", () => {
  expect(BATCH_PROXY_CHECK_CONCURRENCY).toBe(5);
});

test("runConcurrencyPool keeps 5 active checks and immediately refills on any completion", async () => {
  const items = [0, 1, 2, 3, 4, 5, 6, 7];
  const gates = items.map(() => deferred());
  const started: number[] = [];
  const finished: number[] = [];
  let active = 0;
  let peak = 0;

  const poolDone = runConcurrencyPool(items, BATCH_PROXY_CHECK_CONCURRENCY, async (item) => {
    started.push(item);
    active++;
    peak = Math.max(peak, active);
    await gates[item]!.promise;
    active--;
    finished.push(item);
  });

  // First 5 start immediately; 6th waits for a slot.
  await Promise.resolve();
  expect(active).toBe(5);
  expect(started).toEqual([0, 1, 2, 3, 4]);

  // Complete item 2 out of order -> item 5 immediately takes its slot while 0,1,3,4 keep running.
  gates[2]!.resolve();
  await new Promise((r) => setTimeout(r, 0));
  expect(finished).toEqual([2]);
  expect(active).toBe(5);
  expect(started).toEqual([0, 1, 2, 3, 4, 5]);

  // Complete item 0 -> item 6 starts immediately.
  gates[0]!.resolve();
  await new Promise((r) => setTimeout(r, 0));
  expect(active).toBe(5);
  expect(started).toEqual([0, 1, 2, 3, 4, 5, 6]);

  // Complete item 5 -> item 7 starts immediately.
  gates[5]!.resolve();
  await new Promise((r) => setTimeout(r, 0));
  expect(active).toBe(5);
  expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);

  // Finish remaining active items.
  gates[1]!.resolve();
  gates[3]!.resolve();
  gates[4]!.resolve();
  gates[6]!.resolve();
  gates[7]!.resolve();
  await poolDone;

  expect(active).toBe(0);
  expect(peak).toBe(5);
  expect(finished.length).toBe(8);
});

test("runConcurrencyPool stops scheduling remaining items once aborted", async () => {
  const controller = new AbortController();
  const gates = [0, 1, 2, 3, 4, 5, 6].map(() => deferred());
  const started: number[] = [];

  const poolDone = runConcurrencyPool(
    [0, 1, 2, 3, 4, 5, 6],
    BATCH_PROXY_CHECK_CONCURRENCY,
    async (item) => {
      started.push(item);
      await gates[item]!.promise;
    },
    controller.signal,
  );

  await Promise.resolve();
  expect(started).toEqual([0, 1, 2, 3, 4]);

  controller.abort();
  for (let i = 0; i < 5; i++) gates[i]!.resolve();
  await poolDone;

  expect(started).toEqual([0, 1, 2, 3, 4]);
});

test("batchCheckProxies in web/app.tsx uses runConcurrencyPool with BATCH_PROXY_CHECK_CONCURRENCY", () => {
  const app = readFileSync(join(import.meta.dir, "web", "app.tsx"), "utf8");
  expect(app).toContain("runConcurrencyPool(\n        orderedTargets,\n        BATCH_PROXY_CHECK_CONCURRENCY,");
});

test("BATCH_PROXY_MODAL_CHECK_CONCURRENCY is 6 and caps >6 modal proxy checks at 6 concurrent", async () => {
  expect(BATCH_PROXY_MODAL_CHECK_CONCURRENCY).toBe(6);

  const items = Array.from({ length: 10 }, (_, i) => i);
  const gates = items.map(() => deferred());
  let active = 0;
  let peak = 0;
  const started: number[] = [];

  const done = runConcurrencyPool(items, BATCH_PROXY_MODAL_CHECK_CONCURRENCY, async (item) => {
    started.push(item);
    active++;
    peak = Math.max(peak, active);
    await gates[item]!.promise;
    active--;
  });

  await Promise.resolve();
  expect(active).toBe(6);
  expect(started).toEqual([0, 1, 2, 3, 4, 5]);

  for (const g of gates) g.resolve();
  await done;
  expect(peak).toBe(6);
  expect(started.length).toBe(10);

  const app = readFileSync(join(import.meta.dir, "web", "app.tsx"), "utf8");
  expect(app).toContain("BATCH_PROXY_MODAL_CHECK_CONCURRENCY");
});
