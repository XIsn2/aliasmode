/**
 * Local auth-injecting proxy relay.
 *
 * mlionix launches the CloakBrowser binary as a raw process with `--proxy-server`, but Chromium
 * ignores credentials on that flag. The previous fix — a generated MV3 extension answering
 * `chrome.webRequest.onAuthRequired` — is unreliable: the service worker can't answer the proxy
 * challenge fast enough during a page-load burst, so some requests fail proxy auth
 * (ERR_INVALID_AUTH_CREDENTIALS) and a SPA like LinkedIn drops the session a few seconds after it
 * loads.
 *
 * Instead the browser points at this loopback HTTP relay with NO auth. For an HTTP upstream, the
 * relay injects `Proxy-Authorization` when credentials are configured. For SOCKS5, it performs RFC 1928/1929 itself and carries the
 * browser's HTTP/CONNECT traffic through that tunnel. The latter is important for packaged kernels
 * older than CloakBrowser 0.3.24, where inline SOCKS credentials are ignored by Chromium.
 */

import net from "node:net";
import { openSocks5Tunnel } from "./geoip.ts";
import type { ProxySpec } from "./types.ts";

export interface UpstreamProxy {
  /** Omitted for backward-compatible HTTP relay callers. */
  type?: "http" | "socks5";
  host: string;
  port: number;
  user: string;
  pass: string;
}

export interface ProxyRelay {
  /** Loopback port the browser's `--proxy-server` points at. */
  port: number;
  close(): void;
}

export interface ProxyRelayTrafficEvent {
  kind: "blocked" | "direct" | "proxied" | "fallback";
  host: string;
  bytes?: number;
}

export interface RelayOptions {
  /** Bind to this exact loopback port (omitted/0 = ephemeral). Used to re-bind a survivor after a
   *  manager restart, since the running browser's `--proxy-server` still points at the old port. */
  port?: number;
  log?: (msg: string) => void;
  /** Optional dynamic bypass predicate: returns true to connect directly via OS/TUN routing instead of upstream proxy. */
  shouldBypass?: (host: string) => boolean;
  /** Optional split-tunneling predicate: returns true to block telemetry/tracker requests locally. */
  shouldBlock?: (host: string, path?: string) => boolean;
  /** Optional split-tunneling predicate: returns true to connect directly for safe static assets/CDNs. */
  shouldDirect?: (host: string, path?: string) => boolean;
  /** When true, a failed `shouldDirect` connection falls back to the upstream proxy instead of failing. */
  fallbackToUpstreamOnDirectFail?: boolean;
  /** Optional traffic/byte accounting callback for split-tunneling stats. */
  onTraffic?: (ev: ProxyRelayTrafficEvent) => void;
  /** Handshake/connect timeout before tunnel or HTTP upstream is established (default 20s). */
  handshakeTimeoutMs?: number;
  /** Idle timeout for established CONNECT tunnels, paired with TCP keepalive (default 300s). */
  tunnelIdleTimeoutMs?: number;
  /** Idle timeout for plain HTTP requests once connected (default 60s). */
  plainHttpIdleTimeoutMs?: number;
  /** Maximum transient retries during upstream connect/handshake before responding 502/504 (default 2, clamped 0..3). */
  maxRetries?: number;
}

const MAX_HEAD = 64 * 1024; // cap a request/response head so a never-terminating head can't grow unbounded
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 20_000;
const DEFAULT_TUNNEL_IDLE_TIMEOUT_MS = 300_000;
const DEFAULT_PLAIN_HTTP_IDLE_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 3;
const TUNNEL_KEEPALIVE_MS = 30_000;
const IDEMPOTENT_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

interface RelayTimeouts {
  handshakeTimeoutMs: number;
  tunnelIdleTimeoutMs: number;
  plainHttpIdleTimeoutMs: number;
  maxRetries: number;
}

function resolveRelayTimeouts(opts: RelayOptions): RelayTimeouts {
  const pos = (v: number | undefined, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
  const maxRetries = typeof opts.maxRetries === "number" && Number.isFinite(opts.maxRetries)
    ? Math.min(3, Math.max(0, Math.floor(opts.maxRetries)))
    : DEFAULT_MAX_RETRIES;
  return {
    handshakeTimeoutMs: pos(opts.handshakeTimeoutMs, DEFAULT_HANDSHAKE_TIMEOUT_MS),
    tunnelIdleTimeoutMs: pos(opts.tunnelIdleTimeoutMs, DEFAULT_TUNNEL_IDLE_TIMEOUT_MS),
    plainHttpIdleTimeoutMs: pos(opts.plainHttpIdleTimeoutMs, DEFAULT_PLAIN_HTTP_IDLE_TIMEOUT_MS),
    maxRetries,
  };
}

function destroyPair(client: net.Socket, peer?: net.Socket): void {
  if (!client.destroyed) client.destroy();
  if (peer && !peer.destroyed) peer.destroy();
}

function writeHttpErrorAndEnd(client: net.Socket, statusCode: 502 | 504, reason: string): void {
  if (client.destroyed || client.writableEnded || !client.writable) return;
  const body = `${statusCode} ${reason}\n`;
  const response =
    `HTTP/1.1 ${statusCode} ${reason}\r\n` +
    `Content-Type: text/plain; charset=utf-8\r\n` +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    `Connection: close\r\n` +
    `Proxy-Connection: close\r\n\r\n` +
    body;
  try {
    client.end(response, () => {
      // Ensure the 502/504 response is flushed, then close any half-open peer socket cleanly.
      const t = setTimeout(() => {
        if (!client.destroyed) client.destroy();
      }, 20);
      t.unref?.();
    });
  } catch {
    if (!client.destroyed) client.destroy();
  }
}

function isTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: unknown } | null)?.code;
  return code === "ETIMEDOUT" || /timed?\s*out/i.test(msg);
}

const RETRYABLE_HTTP_CONNECT_STATUS = new Set([408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
// RFC 1928 transient SOCKS5 reply codes: 1=general failure, 3=network unreachable,
// 4=host unreachable, 5=connection refused, 6=TTL expired. (Never retry 2=ruleset, 7=unsupported cmd, 8=bad atyp.)
const RETRYABLE_SOCKS5_STATUS = new Set([1, 3, 4, 5, 6]);

function isRetryableUpstreamError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  // Never retry authentication or invalid-input refusals.
  if (/authentication failed|rejected all authentication|refused required|invalid/i.test(msg)) {
    return false;
  }
  const httpRefusal = msg.match(/upstream refused CONNECT .+?:\s*HTTP\/\d(?:\.\d)?\s+(\d{3})\b/i);
  if (httpRefusal) {
    return RETRYABLE_HTTP_CONNECT_STATUS.has(Number(httpRefusal[1]));
  }
  if (/refused CONNECT/i.test(msg)) {
    return false;
  }
  const socksStatus = msg.match(/SOCKS5 CONNECT failed with status (\d+)/i);
  if (socksStatus) {
    return RETRYABLE_SOCKS5_STATUS.has(Number(socksStatus[1]));
  }
  const code = String((err as { code?: unknown } | null)?.code ?? "");
  if (["ECONNRESET", "ETIMEDOUT", "EPIPE", "ECONNREFUSED", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"].includes(code)) {
    return true;
  }
  return /timed?\s*out|closed before|premature|eof|reset|socket hang up/i.test(msg);
}

function retryDelayMs(attempt: number, handshakeTimeoutMs: number): number {
  // Exponential backoff with jitter so multi-profile bursts do not collide on retry.
  const ranges: ReadonlyArray<[number, number]> = [
    [200, 450],
    [500, 950],
    [1000, 1600],
  ];
  const [minMs, maxMs] = ranges[Math.min(Math.max(0, attempt - 1), ranges.length - 1)]!;
  const jittered = minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
  return Math.min(jittered, Math.max(20, Math.floor(handshakeTimeoutMs / 4)));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function armIdleTimeout(
  client: net.Socket,
  peer: net.Socket,
  timeoutMs: number,
  enableKeepAlive: boolean,
): void {
  if (enableKeepAlive) {
    if (!client.destroyed) client.setKeepAlive(true, TUNNEL_KEEPALIVE_MS);
    if (!peer.destroyed) peer.setKeepAlive(true, TUNNEL_KEEPALIVE_MS);
  }
  const attach = (sock: net.Socket) => {
    if (sock.destroyed) return;
    sock.setTimeout(timeoutMs);
    sock.once("timeout", () => destroyPair(client, peer));
  };
  attach(client);
  attach(peer);
}

/**
 * Pipe client <-> peer with TCP_NODELAY and graceful half-close so a fast small response
 * (such as an HTTP 301 redirect with Connection: close) is fully flushed to Chromium instead
 * of being truncated into ERR_EMPTY_RESPONSE by an eager client.destroy() on peer close.
 */
function bridgeSockets(
  client: net.Socket,
  peer: net.Socket,
  idleTimeoutMs: number,
  enableKeepAlive: boolean,
  onBytes?: (bytes: number) => void,
): void {
  if (!client.destroyed) client.setNoDelay(true);
  if (!peer.destroyed) peer.setNoDelay(true);
  armIdleTimeout(client, peer, idleTimeoutMs, enableKeepAlive);

  let reported = false;
  const reportBytes = () => {
    if (reported || !onBytes) return;
    reported = true;
    const total = (peer.bytesRead ?? 0) + (peer.bytesWritten ?? 0);
    if (total > 0) {
      try { onBytes(total); } catch {}
    }
  };

  peer.on("error", () => destroyPair(client, peer));
  client.on("error", () => destroyPair(client, peer));

  const closeAfterFlush = (sock: net.Socket) => {
    if (sock.destroyed) return;
    const scheduleDestroy = () => {
      const t = setTimeout(() => {
        if (!sock.destroyed) sock.destroy();
      }, 25);
      t.unref?.();
    };
    if (sock.writableFinished) {
      scheduleDestroy();
    } else {
      sock.once("finish", scheduleDestroy);
      if (!sock.writableEnded) sock.end();
    }
  };

  peer.once("close", (hadError) => {
    reportBytes();
    if (hadError) destroyPair(client, peer);
    else closeAfterFlush(client);
  });
  client.once("close", (hadError) => {
    if (hadError) destroyPair(client, peer);
    else closeAfterFlush(peer);
  });

  peer.pipe(client);
  client.pipe(peer);
}

function connectTcpWithTimeout(
  host: string,
  port: number,
  timeoutMs: number,
  track: TrackSocket,
  onClientClose?: { client: net.Socket },
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const sock = track(net.connect({ host, port }));
    sock.setNoDelay(true);
    let settled = false;
    const cleanup = () => {
      sock.removeListener("connect", onConnect);
      sock.removeListener("error", onError);
      sock.removeListener("timeout", onTimeout);
      sock.removeListener("close", onClose);
      if (onClientClose) onClientClose.client.removeListener("close", onClientClosed);
      if (!sock.destroyed) sock.setTimeout(0);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!sock.destroyed) sock.destroy();
      reject(err);
    };
    const onConnect = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(sock);
    };
    const onError = (err: Error) => fail(err);
    const onTimeout = () => fail(new Error(`TCP connect timed out after ${timeoutMs}ms`));
    const onClose = () => fail(new Error("upstream socket closed before connect"));
    const onClientClosed = () => fail(new Error("client closed before upstream connect"));

    sock.setTimeout(timeoutMs);
    sock.once("connect", onConnect);
    sock.once("error", onError);
    sock.once("timeout", onTimeout);
    sock.once("close", onClose);
    if (onClientClose) onClientClose.client.once("close", onClientClosed);
  });
}

type TrackSocket = (socket: net.Socket) => net.Socket;

/** Start a loopback relay that forwards to `up`, injecting its credentials. Resolves once listening. */
export function startProxyRelay(up: UpstreamProxy, opts: RelayOptions = {}): Promise<ProxyRelay> {
  const auth = up.user ? "Basic " + Buffer.from(`${up.user}:${up.pass}`).toString("base64") : null;
  const log = opts.log ?? (() => {});
  const timeouts = resolveRelayTimeouts(opts);
  // server.close() only stops accepting new clients; it deliberately waits for
  // existing sockets and does not destroy them. Track both sides of every relay
  // connection so closing a profile cannot leave a stalled CONNECT/upstream
  // socket keeping the Bun process and its buffers alive indefinitely.
  const sockets = new Set<net.Socket>();
  const track: TrackSocket = (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    return socket;
  };
  const server = net.createServer((client) => handleClient(track(client), up, auth, log, track, timeouts, opts));
  server.on("error", (e) => log(`proxy relay server error: ${e.message}`));
  return new Promise((resolve, reject) => {
    const onErr = (e: Error) => reject(e);
    server.once("error", onErr);
    server.listen(opts.port ?? 0, "127.0.0.1", () => {
      server.removeListener("error", onErr);
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      let closed = false;
      resolve({
        port,
        close: () => {
          if (closed) return;
          closed = true;
          for (const socket of sockets) socket.destroy();
          sockets.clear();
          server.close();
        },
      });
    });
  });
}

function handleClient(
  client: net.Socket,
  up: UpstreamProxy,
  auth: string | null,
  log: (m: string) => void,
  track: TrackSocket,
  timeouts: RelayTimeouts,
  opts: RelayOptions,
): void {
  client.setNoDelay(true);
  client.on("error", () => client.destroy());
  let headParsed = false;
  const onHeadTimeout = () => {
    if (headParsed) return;
    log(`client request head timed out after ${timeouts.handshakeTimeoutMs}ms`);
    client.destroy();
  };
  client.setTimeout(timeouts.handshakeTimeoutMs);
  client.once("timeout", onHeadTimeout);
  let buf = Buffer.alloc(0);
  const onData = (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    const headEnd = buf.indexOf("\r\n\r\n");
    if (headEnd === -1) {
      if (buf.length > MAX_HEAD) client.destroy();
      return;
    }
    headParsed = true;
    client.removeListener("timeout", onHeadTimeout);
    client.setTimeout(0);
    client.removeListener("data", onData);
    const head = buf.subarray(0, headEnd + 4).toString("latin1");
    const rest = buf.subarray(headEnd + 4); // bytes already past the head (a plain-HTTP body, usually empty)
    const firstLine = head.split("\r\n")[0] ?? "";
    if (/^CONNECT\s/i.test(firstLine)) void connectTunnel(client, up, auth, firstLine, rest, log, track, timeouts, opts);
    else void plainHttp(client, up, auth, head, rest, log, track, timeouts, opts);
  };
  client.on("data", onData);
}

/** Single attempt to open an upstream HTTP CONNECT tunnel and read its 2xx status head. */
async function attemptHttpConnect(
  client: net.Socket,
  up: UpstreamProxy,
  auth: string | null,
  target: string,
  track: TrackSocket,
  timeoutMs: number,
): Promise<{ upSock: net.Socket; extra: Buffer }> {
  const upSock = await connectTcpWithTimeout(up.host, up.port, timeoutMs, track, { client });
  return await new Promise<{ upSock: net.Socket; extra: Buffer }>((resolve, reject) => {
    let settled = false;
    let rbuf = Buffer.alloc(0);
    const cleanup = () => {
      upSock.removeListener("data", onUpData);
      upSock.removeListener("error", onError);
      upSock.removeListener("timeout", onTimeout);
      upSock.removeListener("close", onClose);
      client.removeListener("close", onClientClosed);
      if (!upSock.destroyed) upSock.setTimeout(0);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!upSock.destroyed) upSock.destroy();
      reject(err);
    };
    const onError = (err: Error) => fail(err);
    const onTimeout = () => fail(new Error(`upstream CONNECT ${target} handshake timed out after ${timeoutMs}ms`));
    const onClose = () => fail(new Error(`upstream CONNECT ${target} closed before response`));
    const onClientClosed = () => fail(new Error("client closed before upstream CONNECT completed"));
    const onUpData = (chunk: Buffer) => {
      rbuf = Buffer.concat([rbuf, chunk]);
      const end = rbuf.indexOf("\r\n\r\n");
      if (end === -1) {
        if (rbuf.length > MAX_HEAD) fail(new Error(`upstream CONNECT ${target} response header too large`));
        return;
      }
      const status = rbuf.subarray(0, end).toString("latin1").split("\r\n")[0] ?? "";
      if (!/\s2\d\d(?:\s|$)/.test(status)) {
        fail(new Error(`upstream refused CONNECT ${target}: ${status}`));
        return;
      }
      settled = true;
      cleanup();
      resolve({ upSock, extra: rbuf.subarray(end + 4) });
    };

    upSock.setTimeout(timeoutMs);
    upSock.on("data", onUpData);
    upSock.once("error", onError);
    upSock.once("timeout", onTimeout);
    upSock.once("close", onClose);
    client.once("close", onClientClosed);

    const headers = [
      `CONNECT ${target} HTTP/1.1`,
      `Host: ${target}`,
      ...(auth ? [`Proxy-Authorization: ${auth}`] : []),
      "",
      "",
    ];
    upSock.write(headers.join("\r\n"));
  });
}

/** HTTPS: open direct connection when bypassed, or upstream tunnel with auth, then pipe raw bytes (TLS is opaque). */
async function connectTunnel(
  client: net.Socket,
  up: UpstreamProxy,
  auth: string | null,
  firstLine: string,
  rest: Buffer,
  log: (m: string) => void,
  track: TrackSocket,
  timeouts: RelayTimeouts,
  opts: RelayOptions,
): Promise<void> {
  const target = firstLine.split(/\s+/)[1] ?? ""; // "host:port"
  let destination: { host: string; port: number } | null = null;
  try {
    destination = parseAuthority(target, 443);
  } catch {}
  const destHost = destination?.host ?? target;
  const onTraffic = opts.onTraffic;
  const emitTraffic = (ev: ProxyRelayTrafficEvent) => {
    if (!onTraffic) return;
    try { onTraffic(ev); } catch {}
  };

  if (destination && opts.shouldBlock?.(destination.host)) {
    emitTraffic({ kind: "blocked", host: destination.host });
    if (!client.destroyed && client.writable && !client.writableEnded) {
      try {
        client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      } catch {
        client.destroy();
      }
    }
    return;
  }

  if (destination && opts.shouldBypass?.(destination.host)) {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= timeouts.maxRetries; attempt++) {
      if (client.destroyed) return;
      try {
        const directSock = await connectTcpWithTimeout(
          destination.host,
          destination.port,
          timeouts.handshakeTimeoutMs,
          track,
          { client },
        );
        if (client.destroyed) { directSock.destroy(); return; }
        if (attempt > 0) log(`direct CONNECT ${target} succeeded on retry #${attempt}`);
        emitTraffic({ kind: "direct", host: destination.host });
        client.write("HTTP/1.1 200 Connection established\r\n\r\n");
        if (rest.length) directSock.write(rest);
        bridgeSockets(
          client,
          directSock,
          timeouts.tunnelIdleTimeoutMs,
          true,
          onTraffic ? (bytes) => emitTraffic({ kind: "direct", host: destination!.host, bytes }) : undefined,
        );
        return;
      } catch (err) {
        lastErr = err;
        if (client.destroyed) return;
        if (attempt < timeouts.maxRetries && isRetryableUpstreamError(err)) {
          await sleep(retryDelayMs(attempt + 1, timeouts.handshakeTimeoutMs));
          continue;
        }
        break;
      }
    }
    log(`direct CONNECT error for ${target}: ${lastErr instanceof Error ? lastErr.message : lastErr}`);
    writeHttpErrorAndEnd(client, isTimeoutError(lastErr) ? 504 : 502, isTimeoutError(lastErr) ? "Gateway Timeout" : "Bad Gateway");
    return;
  }

  if (destination && opts.shouldDirect?.(destination.host)) {
    let lastErr: unknown;
    const directTimeoutMs = Math.min(timeouts.handshakeTimeoutMs, 6000);
    for (let attempt = 0; attempt <= 1; attempt++) {
      if (client.destroyed) return;
      try {
        const directSock = await connectTcpWithTimeout(
          destination.host,
          destination.port,
          directTimeoutMs,
          track,
          { client },
        );
        if (client.destroyed) { directSock.destroy(); return; }
        emitTraffic({ kind: "direct", host: destination.host });
        client.write("HTTP/1.1 200 Connection established\r\n\r\n");
        if (rest.length) directSock.write(rest);
        bridgeSockets(
          client,
          directSock,
          timeouts.tunnelIdleTimeoutMs,
          true,
          onTraffic ? (bytes) => emitTraffic({ kind: "direct", host: destination!.host, bytes }) : undefined,
        );
        return;
      } catch (err) {
        lastErr = err;
        if (client.destroyed) return;
        if (attempt === 0 && isRetryableUpstreamError(err)) {
          await sleep(150);
          continue;
        }
        break;
      }
    }
    if (opts.fallbackToUpstreamOnDirectFail) {
      emitTraffic({ kind: "fallback", host: destination.host });
      log(`direct CONNECT failed for ${target}; falling back to upstream proxy`);
    } else {
      log(`direct CONNECT error for ${target}: ${lastErr instanceof Error ? lastErr.message : lastErr}`);
      writeHttpErrorAndEnd(client, isTimeoutError(lastErr) ? 504 : 502, isTimeoutError(lastErr) ? "Gateway Timeout" : "Bad Gateway");
      return;
    }
  }

  if (up.type === "socks5") {
    await connectSocksTunnel(client, up, target, rest, log, track, timeouts, onTraffic);
    return;
  }

  let lastErr: unknown;
  // Cap timeout retries to at most 1 so a completely dead proxy doesn't multiply full handshake waits.
  let timeoutRetriesUsed = 0;
  for (let attempt = 0; attempt <= timeouts.maxRetries; attempt++) {
    if (client.destroyed) return;
    try {
      const { upSock, extra } = await attemptHttpConnect(client, up, auth, target, track, timeouts.handshakeTimeoutMs);
      if (client.destroyed) { upSock.destroy(); return; }
      if (attempt > 0) log(`upstream CONNECT ${target} succeeded on retry #${attempt}`);
      emitTraffic({ kind: "proxied", host: destHost });
      client.write("HTTP/1.1 200 Connection established\r\n\r\n");
      if (extra.length) client.write(extra);
      if (rest.length) upSock.write(rest);
      bridgeSockets(
        client,
        upSock,
        timeouts.tunnelIdleTimeoutMs,
        true,
        onTraffic ? (bytes) => emitTraffic({ kind: "proxied", host: destHost, bytes }) : undefined,
      );
      return;
    } catch (err) {
      lastErr = err;
      if (client.destroyed) return;
      const timedOut = isTimeoutError(err);
      if (timedOut && timeoutRetriesUsed >= 1) break;
      if (attempt < timeouts.maxRetries && isRetryableUpstreamError(err)) {
        if (timedOut) timeoutRetriesUsed++;
        await sleep(retryDelayMs(attempt + 1, timeouts.handshakeTimeoutMs));
        continue;
      }
      break;
    }
  }
  log(`upstream CONNECT error for ${target}: ${lastErr instanceof Error ? lastErr.message : lastErr}`);
  if (isTimeoutError(lastErr)) {
    if (!client.destroyed) client.destroy();
  } else {
    writeHttpErrorAndEnd(client, 502, "Bad Gateway");
  }
}

function parseAuthority(raw: string, defaultPort: number): { host: string; port: number } {
  let url: URL;
  try {
    url = new URL(`http://${raw}`);
  } catch {
    throw new Error("invalid proxy target authority");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || defaultPort);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || url.username || url.password) {
    throw new Error("invalid proxy target authority");
  }
  return { host, port };
}

function socksSpec(up: UpstreamProxy): ProxySpec {
  return {
    type: "socks5",
    host: up.host,
    port: String(up.port),
    user: up.user,
    pass: up.pass,
  };
}

async function connectSocksTunnel(
  client: net.Socket,
  up: UpstreamProxy,
  target: string,
  rest: Buffer,
  log: (m: string) => void,
  track: TrackSocket,
  timeouts: RelayTimeouts,
  onTraffic?: (ev: ProxyRelayTrafficEvent) => void,
): Promise<void> {
  let destination: { host: string; port: number };
  try {
    destination = parseAuthority(target, 443);
  } catch (error) {
    log(`SOCKS5 CONNECT failed for ${target}: ${error instanceof Error ? error.message : error}`);
    writeHttpErrorAndEnd(client, 502, "Bad Gateway");
    return;
  }

  let lastErr: unknown;
  let timeoutRetriesUsed = 0;
  for (let attempt = 0; attempt <= timeouts.maxRetries; attempt++) {
    if (client.destroyed) return;
    let upSock: net.Socket | undefined;
    const onClientClosed = () => upSock?.destroy();
    client.once("close", onClientClosed);
    try {
      upSock = await openSocks5Tunnel(
        socksSpec(up),
        destination.host,
        destination.port,
        timeouts.handshakeTimeoutMs,
        (socket) => { upSock = track(socket); },
      );
      client.removeListener("close", onClientClosed);
      if (client.destroyed) {
        upSock.destroy();
        return;
      }
      if (attempt > 0) log(`SOCKS5 CONNECT ${target} succeeded on retry #${attempt}`);
      if (onTraffic) {
        try { onTraffic({ kind: "proxied", host: destination.host }); } catch {}
      }
      client.write("HTTP/1.1 200 Connection established\r\n\r\n");
      if (rest.length) upSock.write(rest);
      bridgeSockets(
        client,
        upSock,
        timeouts.tunnelIdleTimeoutMs,
        true,
        onTraffic ? (bytes) => { try { onTraffic({ kind: "proxied", host: destination.host, bytes }); } catch {} } : undefined,
      );
      return;
    } catch (error) {
      client.removeListener("close", onClientClosed);
      upSock?.destroy();
      lastErr = error;
      if (client.destroyed) return;
      const timedOut = isTimeoutError(error);
      if (timedOut && timeoutRetriesUsed >= 1) break;
      if (attempt < timeouts.maxRetries && isRetryableUpstreamError(error)) {
        if (timedOut) timeoutRetriesUsed++;
        await sleep(retryDelayMs(attempt + 1, timeouts.handshakeTimeoutMs));
        continue;
      }
      break;
    }
  }
  log(`SOCKS5 CONNECT failed for ${target}: ${lastErr instanceof Error ? lastErr.message : lastErr}`);
  writeHttpErrorAndEnd(client, isTimeoutError(lastErr) ? 504 : 502, isTimeoutError(lastErr) ? "Gateway Timeout" : "Bad Gateway");
}

/** Plain HTTP: route direct when bypassed, or inject auth into the request head via upstream proxy. */
async function plainHttp(
  client: net.Socket,
  up: UpstreamProxy,
  auth: string | null,
  head: string,
  rest: Buffer,
  log: (m: string) => void,
  track: TrackSocket,
  timeouts: RelayTimeouts,
  opts: RelayOptions,
): Promise<void> {
  const lines = head.split("\r\n");
  const reqLine = lines[0] ?? "";
  const method = (reqLine.split(/\s+/)[0] ?? "").toUpperCase();
  const canRetry = IDEMPOTENT_HTTP_METHODS.has(method);
  const maxAttempts = canRetry ? timeouts.maxRetries : 0;
  const onTraffic = opts.onTraffic;
  const emitTraffic = (ev: ProxyRelayTrafficEvent) => {
    if (!onTraffic) return;
    try { onTraffic(ev); } catch {}
  };

  let parsedReq: { parsedMethod: string; originTarget: string; version: string; destination: { host: string; port: number } } | null = null;
  try {
    const match = reqLine.match(/^(\S+)\s+(\S+)\s+(HTTP\/\d(?:\.\d)?)$/i);
    if (match) {
      const [, parsedMethod, requestTarget, version] = match;
      const hostHeader = lines.slice(1).find((line) => /^host\s*:/i.test(line))?.replace(/^host\s*:\s*/i, "") ?? "";
      let destination: { host: string; port: number };
      let originTarget = requestTarget!;
      if (/^http:\/\//i.test(requestTarget!)) {
        const url = new URL(requestTarget!);
        destination = { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 80) };
        originTarget = `${url.pathname || "/"}${url.search}`;
      } else {
        destination = parseAuthority(hostHeader, 80);
      }
      parsedReq = { parsedMethod: parsedMethod!, originTarget, version: version!, destination };
    }
  } catch {}
  const destHost = parsedReq?.destination.host ?? "";

  if (parsedReq && opts.shouldBlock?.(parsedReq.destination.host, parsedReq.originTarget)) {
    emitTraffic({ kind: "blocked", host: parsedReq.destination.host });
    if (!client.destroyed && client.writable && !client.writableEnded) {
      try {
        client.end("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
      } catch {
        client.destroy();
      }
    }
    return;
  }

  const sendPlainDirect = async (retries: number, timeoutMs: number): Promise<{ ok: boolean; err?: unknown }> => {
    const headers = lines
      .slice(1)
      .filter((line) => line !== "" && !/^(proxy-authorization|connection|proxy-connection)\s*:/i.test(line));
    const rebuiltDirect = [
      `${parsedReq!.parsedMethod} ${parsedReq!.originTarget} ${parsedReq!.version}`,
      ...headers,
      "Connection: close",
      "",
      "",
    ].join("\r\n");
    let lastErr: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (client.destroyed) return { ok: true };
      try {
        const directSock = await connectTcpWithTimeout(
          parsedReq!.destination.host,
          parsedReq!.destination.port,
          timeoutMs,
          track,
          { client },
        );
        if (client.destroyed) { directSock.destroy(); return { ok: true }; }
        if (attempt > 0) log(`direct HTTP ${parsedReq!.destination.host} succeeded on retry #${attempt}`);
        emitTraffic({ kind: "direct", host: parsedReq!.destination.host });
        directSock.write(rebuiltDirect);
        if (rest.length) directSock.write(rest);
        bridgeSockets(
          client,
          directSock,
          timeouts.plainHttpIdleTimeoutMs,
          false,
          onTraffic ? (bytes) => emitTraffic({ kind: "direct", host: parsedReq!.destination.host, bytes }) : undefined,
        );
        return { ok: true };
      } catch (err) {
        lastErr = err;
        if (client.destroyed) return { ok: true };
        if (attempt < retries && isRetryableUpstreamError(err)) {
          await sleep(retryDelayMs(attempt + 1, timeoutMs));
          continue;
        }
        break;
      }
    }
    return { ok: false, err: lastErr };
  };

  if (parsedReq && opts.shouldBypass?.(parsedReq.destination.host)) {
    const res = await sendPlainDirect(maxAttempts, timeouts.handshakeTimeoutMs);
    if (res.ok) return;
    log(`direct HTTP error for ${parsedReq.destination.host}: ${res.err instanceof Error ? res.err.message : res.err}`);
    writeHttpErrorAndEnd(client, isTimeoutError(res.err) ? 504 : 502, isTimeoutError(res.err) ? "Gateway Timeout" : "Bad Gateway");
    return;
  }

  if (parsedReq && opts.shouldDirect?.(parsedReq.destination.host, parsedReq.originTarget)) {
    const res = await sendPlainDirect(Math.min(maxAttempts, 1), Math.min(timeouts.handshakeTimeoutMs, 6000));
    if (res.ok) return;
    if (opts.fallbackToUpstreamOnDirectFail) {
      emitTraffic({ kind: "fallback", host: parsedReq.destination.host });
      log(`direct HTTP failed for ${parsedReq.destination.host}; falling back to upstream proxy`);
    } else {
      log(`direct HTTP error for ${parsedReq.destination.host}: ${res.err instanceof Error ? res.err.message : res.err}`);
      writeHttpErrorAndEnd(client, isTimeoutError(res.err) ? 504 : 502, isTimeoutError(res.err) ? "Gateway Timeout" : "Bad Gateway");
      return;
    }
  }

  if (up.type === "socks5") {
    await plainHttpViaSocks(client, up, head, rest, log, track, timeouts, maxAttempts, onTraffic);
    return;
  }

  const headers = lines
    .slice(1)
    .filter((l) => l !== "" && !/^(proxy-authorization|connection|proxy-connection)\s*:/i.test(l));
  const rebuilt = [
    reqLine,
    ...headers,
    ...(auth ? [`Proxy-Authorization: ${auth}`] : []),
    "Connection: close",
    "Proxy-Connection: close",
    "",
    "",
  ].join("\r\n");

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxAttempts; attempt++) {
    if (client.destroyed) return;
    try {
      const upSock = await connectTcpWithTimeout(up.host, up.port, timeouts.handshakeTimeoutMs, track, { client });
      if (client.destroyed) { upSock.destroy(); return; }
      if (attempt > 0) log(`upstream HTTP succeeded on retry #${attempt}`);
      emitTraffic({ kind: "proxied", host: destHost });
      upSock.write(rebuilt);
      if (rest.length) upSock.write(rest);
      bridgeSockets(
        client,
        upSock,
        timeouts.plainHttpIdleTimeoutMs,
        false,
        onTraffic ? (bytes) => emitTraffic({ kind: "proxied", host: destHost, bytes }) : undefined,
      );
      return;
    } catch (err) {
      lastErr = err;
      if (client.destroyed) return;
      if (attempt < maxAttempts && isRetryableUpstreamError(err)) {
        await sleep(retryDelayMs(attempt + 1, timeouts.handshakeTimeoutMs));
        continue;
      }
      break;
    }
  }
  log(`upstream HTTP error: ${lastErr instanceof Error ? lastErr.message : lastErr}`);
  writeHttpErrorAndEnd(client, isTimeoutError(lastErr) ? 504 : 502, isTimeoutError(lastErr) ? "Gateway Timeout" : "Bad Gateway");
}

async function plainHttpViaSocks(
  client: net.Socket,
  up: UpstreamProxy,
  head: string,
  rest: Buffer,
  log: (m: string) => void,
  track: TrackSocket,
  timeouts: RelayTimeouts,
  maxAttempts: number,
  onTraffic?: (ev: ProxyRelayTrafficEvent) => void,
): Promise<void> {
  let destination: { host: string; port: number };
  let rebuilt: string;
  try {
    const lines = head.split("\r\n");
    const match = (lines[0] ?? "").match(/^(\S+)\s+(\S+)\s+(HTTP\/\d(?:\.\d)?)$/i);
    if (!match) throw new Error("invalid HTTP proxy request line");
    const [, method, requestTarget, version] = match;
    const hostHeader = lines.slice(1).find((line) => /^host\s*:/i.test(line))?.replace(/^host\s*:\s*/i, "") ?? "";
    let originTarget = requestTarget!;
    if (/^http:\/\//i.test(requestTarget!)) {
      const url = new URL(requestTarget!);
      destination = { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 80) };
      originTarget = `${url.pathname || "/"}${url.search}`;
    } else {
      destination = parseAuthority(hostHeader, 80);
    }
    const headers = lines
      .slice(1)
      .filter((line) => line !== "" && !/^(proxy-authorization|connection|proxy-connection)\s*:/i.test(line));
    rebuilt = [
      `${method} ${originTarget} ${version}`,
      ...headers,
      "Connection: close",
      "",
      "",
    ].join("\r\n");
  } catch (error) {
    log(`SOCKS5 HTTP request failed: ${error instanceof Error ? error.message : error}`);
    writeHttpErrorAndEnd(client, 502, "Bad Gateway");
    return;
  }

  let lastErr: unknown;
  let timeoutRetriesUsed = 0;
  for (let attempt = 0; attempt <= maxAttempts; attempt++) {
    if (client.destroyed) return;
    let upSock: net.Socket | undefined;
    const onClientClosed = () => upSock?.destroy();
    client.once("close", onClientClosed);
    try {
      upSock = await openSocks5Tunnel(
        socksSpec(up),
        destination.host,
        destination.port,
        timeouts.handshakeTimeoutMs,
        (socket) => { upSock = track(socket); },
      );
      client.removeListener("close", onClientClosed);
      if (client.destroyed) {
        upSock.destroy();
        return;
      }
      if (attempt > 0) log(`SOCKS5 HTTP ${destination.host} succeeded on retry #${attempt}`);
      if (onTraffic) {
        try { onTraffic({ kind: "proxied", host: destination.host }); } catch {}
      }
      upSock.write(rebuilt);
      if (rest.length) upSock.write(rest);
      bridgeSockets(
        client,
        upSock,
        timeouts.plainHttpIdleTimeoutMs,
        false,
        onTraffic ? (bytes) => { try { onTraffic({ kind: "proxied", host: destination.host, bytes }); } catch {} } : undefined,
      );
      return;
    } catch (error) {
      client.removeListener("close", onClientClosed);
      upSock?.destroy();
      lastErr = error;
      if (client.destroyed) return;
      const timedOut = isTimeoutError(error);
      if (timedOut && timeoutRetriesUsed >= 1) break;
      if (attempt < maxAttempts && isRetryableUpstreamError(error)) {
        if (timedOut) timeoutRetriesUsed++;
        await sleep(retryDelayMs(attempt + 1, timeouts.handshakeTimeoutMs));
        continue;
      }
      break;
    }
  }
  log(`SOCKS5 HTTP request failed: ${lastErr instanceof Error ? lastErr.message : lastErr}`);
  writeHttpErrorAndEnd(client, isTimeoutError(lastErr) ? 504 : 502, isTimeoutError(lastErr) ? "Gateway Timeout" : "Bad Gateway");
}
