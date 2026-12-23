import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncSemaphore, LifecycleTimingRecorder } from "./lifecycle-timing.ts";

describe("AsyncSemaphore (P0-2 / P1-4)", () => {
  test("clamps concurrency to 1..8 and strictly caps in-flight tasks", async () => {
    expect(new AsyncSemaphore(0).maxConcurrent).toBe(1);
    expect(new AsyncSemaphore(99).maxConcurrent).toBe(8);
    const sem = new AsyncSemaphore(3);
    let inFlight = 0;
    let peak = 0;

    await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        sem.run(async () => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          await new Promise((r) => setTimeout(r, 15 + (idx % 3) * 5));
          inFlight--;
          return idx;
        }),
      ),
    );

    expect(peak).toBe(3);
    expect(sem.activeCount).toBe(0);
    expect(sem.pendingCount).toBe(0);
  });

  test("releases slot when a task throws so failure stays isolated", async () => {
    const sem = new AsyncSemaphore(2);
    const results = await Promise.allSettled([
      sem.run(async () => {
        throw new Error("boom");
      }),
      sem.run(async () => "ok-1"),
      sem.run(async () => "ok-2"),
    ]);
    expect(results[0]!.status).toBe("rejected");
    expect(results[1]).toEqual({ status: "fulfilled", value: "ok-1" });
    expect(results[2]).toEqual({ status: "fulfilled", value: "ok-2" });
    expect(sem.activeCount).toBe(0);
  });
});

describe("LifecycleTimingRecorder (P0-1)", () => {
  test("records sanitized JSONL events, computes P50/P90/Max, and rotates log file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mlionix-timing-"));
    try {
      const recorder = new LifecycleTimingRecorder({
        logDir: dir,
        enabled: true,
        maxBytes: 1024,
      });

      const samples = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
      for (let i = 0; i < samples.length; i++) {
        recorder.record({
          profileId: `p-${i}`,
          op: "start",
          phase: "cdp_ready",
          elapsedMs: samples[i]!,
          ok: true,
        });
      }
      recorder.record({
        profileId: "p-err",
        op: "start",
        phase: "start_total",
        elapsedMs: 1500,
        ok: false,
        errorCode: "Bearer secret_tok_123 https://user:pass@example.com/a",
      });

      await recorder.flush();

      const summary = recorder.summarize("start");
      const cdp = summary.find((s) => s.phase === "cdp_ready")!;
      expect(cdp.count).toBe(10);
      expect(cdp.okCount).toBe(10);
      expect(cdp.p50Ms).toBe(500);
      expect(cdp.p90Ms).toBe(900);
      expect(cdp.maxMs).toBe(1000);

      const recent = recorder.recentEvents("start");
      const errEv = recent.find((e) => e.profileId === "p-err")!;
      expect(errEv.errorCode).not.toContain("secret_tok_123");
      expect(errEv.errorCode).not.toContain("user:pass");

      // Trigger rotation with more entries
      for (let i = 0; i < 25; i++) {
        recorder.record({
          profileId: `p-rot-${i}`,
          op: "stop",
          phase: "stop_total",
          elapsedMs: 50 + i,
          ok: true,
        });
      }
      await recorder.flush();

      const primary = join(dir, "lifecycle-timing.jsonl");
      const backup = join(dir, "lifecycle-timing.1.jsonl");
      expect(existsSync(primary)).toBe(true);
      expect(existsSync(backup)).toBe(true);
      const lines = readFileSync(primary, "utf8").trim().split("\n");
      expect(lines.length).toBeGreaterThan(0);
      expect(() => JSON.parse(lines[0]!)).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
