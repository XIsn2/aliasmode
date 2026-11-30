/**
 * Browser-level CDP Fetch response interceptor for enforcing "Block images larger than N KB".
 *
 * Works across cross-origin CDNs (where PerformanceResourceTiming hides transferSize = 0
 * due to missing Timing-Allow-Origin headers) AND aborts oversized images as soon as HTTP
 * response headers arrive before downloading the body.
 */

export interface CdpHeaderEntry {
  name?: string;
  value?: string;
}

export interface ImageFetchMonitor {
  setMaxBytes(bytes: number): Promise<void>;
  stop(): void;
}

export function parseContentLengthHeader(headers?: readonly CdpHeaderEntry[]): number | null {
  if (!headers?.length) return null;
  for (const h of headers) {
    if (typeof h?.name === "string" && h.name.toLowerCase() === "content-length" && typeof h.value === "string") {
      const n = Number(h.value.trim());
      if (Number.isFinite(n) && n >= 0) return Math.trunc(n);
    }
  }
  return null;
}

export function shouldBlockImageResponse(
  maxBytes: number,
  statusCode: number | undefined,
  headers: readonly CdpHeaderEntry[] | undefined,
  resourceType?: string,
): "allow" | "block" | "inspect_body" {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return "allow";
  if (resourceType && resourceType !== "Image") return "allow";
  if (statusCode !== undefined && ((statusCode >= 300 && statusCode < 400) || statusCode === 204 || statusCode === 304)) {
    return "allow";
  }
  const cl = parseContentLengthHeader(headers);
  if (cl !== null) {
    return cl > maxBytes ? "block" : "allow";
  }
  return "inspect_body";
}

export function measureResponseBodyBytes(body: string, base64Encoded?: boolean): number {
  if (!body) return 0;
  return base64Encoded ? Buffer.from(body, "base64").length : Buffer.byteLength(body, "utf8");
}

function isInspectableTarget(target: { type?: string; url?: string }): boolean {
  if (target.type !== "page" && target.type !== "iframe") return false;
  const u = target.url ?? "";
  if (u.startsWith("devtools://") || u.startsWith("chrome-extension://")) return false;
  return true;
}

export async function connectImageFetchMonitor(
  ws: string,
  initialMaxBytes: number,
  onStop?: () => void,
): Promise<ImageFetchMonitor> {
  let maxBytes = initialMaxBytes > 0 ? Math.round(initialMaxBytes) : 0;
  let stopped = false;
  let nextId = 1;
  const sessions = new Set<string>();
  const targetSessions = new Map<string, string>();
  const pending = new Map<number, (msg: { result?: any; error?: any }) => void>();

  const sock = new WebSocket(ws);
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("CDP Fetch monitor connect timeout")), 2500);
    sock.addEventListener("open", () => { clearTimeout(t); resolve(); }, { once: true });
    sock.addEventListener("error", () => { clearTimeout(t); reject(new Error("CDP Fetch monitor WebSocket error")); }, { once: true });
  });

  const send = (method: string, params?: Record<string, unknown>, sessionId?: string): Promise<{ ok: boolean; result?: any }> =>
    new Promise((resolve) => {
      if (stopped || sock.readyState !== WebSocket.OPEN) {
        resolve({ ok: false });
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false });
      }, 3000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve({ ok: !msg.error, result: msg.result });
      });
      try {
        sock.send(JSON.stringify({ id, method, ...(params ? { params } : {}), ...(sessionId ? { sessionId } : {}) }));
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        resolve({ ok: false });
      }
    });

  const enableFetch = (sessionId: string) =>
    send(
      "Fetch.enable",
      { patterns: [{ resourceType: "Image", requestStage: "Response" }] },
      sessionId,
    );

  const disableFetch = (sessionId: string) => send("Fetch.disable", {}, sessionId);

  const handleRequestPaused = async (params: any, sessionId?: string) => {
    const requestId = params?.requestId;
    if (typeof requestId !== "string") return;
    try {
      if (typeof params?.responseErrorReason === "string" && params.responseErrorReason) {
        await send("Fetch.failRequest", { requestId, errorReason: params.responseErrorReason }, sessionId);
        return;
      }
      const decision = shouldBlockImageResponse(
        maxBytes,
        params.responseStatusCode,
        params.responseHeaders,
        params.resourceType,
      );
      if (decision === "block") {
        await send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, sessionId);
        return;
      }
      if (decision === "allow") {
        await send("Fetch.continueResponse", { requestId }, sessionId);
        return;
      }
      // Chunked / compressed response without Content-Length header: measure actual body bytes.
      const bodyRes = await send("Fetch.getResponseBody", { requestId }, sessionId);
      if (!bodyRes.ok || typeof bodyRes.result?.body !== "string") {
        await send("Fetch.continueResponse", { requestId }, sessionId);
        return;
      }
      const bytes = measureResponseBodyBytes(bodyRes.result.body, !!bodyRes.result.base64Encoded);
      if (bytes > maxBytes) {
        await send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, sessionId);
        return;
      }
      const cont = await send("Fetch.continueResponse", { requestId }, sessionId);
      if (!cont.ok) {
        await send("Fetch.fulfillRequest", {
          requestId,
          responseCode: params.responseStatusCode ?? 200,
          ...(Array.isArray(params.responseHeaders) ? { responseHeaders: params.responseHeaders } : {}),
          body: bodyRes.result.base64Encoded
            ? bodyRes.result.body
            : Buffer.from(bodyRes.result.body, "utf8").toString("base64"),
        }, sessionId);
      }
    } catch {
      await send("Fetch.continueResponse", { requestId }, sessionId).catch(() => {});
    }
  };

  sock.addEventListener("message", (event) => {
    try {
      const msg = JSON.parse(String(event.data));
      if (typeof msg?.id === "number" && pending.has(msg.id)) {
        const cb = pending.get(msg.id)!;
        pending.delete(msg.id);
        cb(msg);
        return;
      }
      if (msg?.method === "Target.attachedToTarget" && typeof msg.params?.sessionId === "string") {
        const sid = msg.params.sessionId as string;
        const tid = typeof msg.params.targetInfo?.targetId === "string" ? msg.params.targetInfo.targetId : "";
        if (isInspectableTarget(msg.params.targetInfo ?? {})) {
          if (tid && targetSessions.has(tid)) {
            void send("Target.detachFromTarget", { sessionId: sid });
            return;
          }
          if (tid) targetSessions.set(tid, sid);
          sessions.add(sid);
          if (maxBytes > 0) void enableFetch(sid);
        }
        return;
      }
      if (msg?.method === "Target.detachedFromTarget" && typeof msg.params?.sessionId === "string") {
        const sid = msg.params.sessionId as string;
        sessions.delete(sid);
        for (const [tid, s] of targetSessions) {
          if (s === sid) { targetSessions.delete(tid); break; }
        }
        return;
      }
      if (msg?.method === "Fetch.requestPaused") {
        void handleRequestPaused(msg.params, msg.sessionId);
      }
    } catch {}
  });

  sock.addEventListener("close", () => {
    if (!stopped) {
      stopped = true;
      sessions.clear();
      for (const cb of pending.values()) cb({ error: "closed" });
      pending.clear();
      onStop?.();
    }
  });

  await send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
    filter: [
      { type: "page", exclude: false },
      { type: "iframe", exclude: false },
    ],
  });

  const targetsRes = await send("Target.getTargets");
  const targetInfos: Array<{ targetId?: string; type?: string; url?: string }> = targetsRes.result?.targetInfos ?? [];
  await Promise.all(
    targetInfos
      .filter((t) => typeof t.targetId === "string" && isInspectableTarget(t) && !targetSessions.has(t.targetId))
      .map(async (t) => {
        const att = await send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
        const sid = att.result?.sessionId;
        if (typeof sid === "string") {
          targetSessions.set(t.targetId!, sid);
          sessions.add(sid);
          if (maxBytes > 0) await enableFetch(sid);
        }
      }),
  );

  return {
    async setMaxBytes(nextBytes: number) {
      if (stopped) return;
      const prev = maxBytes;
      maxBytes = nextBytes > 0 ? Math.round(nextBytes) : 0;
      if (prev > 0 && maxBytes <= 0) {
        await Promise.all([...sessions].map((sid) => disableFetch(sid)));
      } else if (prev <= 0 && maxBytes > 0) {
        await Promise.all([...sessions].map((sid) => enableFetch(sid)));
      }
    },
    stop() {
      if (stopped) return;
      for (const sid of sessions) void disableFetch(sid);
      stopped = true;
      sessions.clear();
      for (const cb of pending.values()) cb({ error: "stopped" });
      pending.clear();
      try { sock.close(); } catch {}
      onStop?.();
    },
  };
}
