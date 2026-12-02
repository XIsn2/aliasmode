/**
 * Local auth-injecting proxy relay.
 *
 * aliasmode launches the CloakBrowser binary as a raw process with `--proxy-server`, but Chromium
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

export interface RelayOptions {
  /** Bind to this exact loopback port (omitted/0 = ephemeral). Used to re-bind a survivor after a
   *  manager restart, since the running browser's `--proxy-server` still points at the old port. */
  port?: number;
  log?: (msg: string) => void;
  /** Optional dynamic bypass predicate: returns true to connect directly via OS/TUN routing instead of upstream proxy. */
  shouldBypass?: (host: string) => boolean;
  /** Handshake/connect timeout before tunnel or HTTP upstream is established (default 15s). */
  handshakeTimeoutMs?: number;
  /** Idle timeout for established CONNECT tunnels, paired with TCP keepalive (default 300s). */
  tunnelIdleTimeoutMs?: number;
  /** Idle timeout for plain HTTP requests once connected (default 60s). */
  plainHttpIdleTimeoutMs?: number;
}

const MAX_HEAD = 64 * 1024; // cap a request/response head so a never-terminating head can't grow unbounded
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const DEFAULT_TUNNEL_IDLE_TIMEOUT_MS = 300_000;
const DEFAULT_PLAIN_HTTP_IDLE_TIMEOUT_MS = 60_000;
const TUNNEL_KEEPALIVE_MS = 30_000;

interface RelayTimeouts {
  handshakeTimeoutMs: number;
  tunnelIdleTimeoutMs: number;
  plainHttpIdleTimeoutMs: number;
}

function resolveRelayTimeouts(opts: RelayOptions): RelayTimeouts {
  const pos = (v: number | undefined, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
  return {
    handshakeTimeoutMs: pos(opts.handshakeTimeoutMs, DEFAULT_HANDSHAKE_TIMEOUT_MS),
    tunnelIdleTimeoutMs: pos(opts.tunnelIdleTimeoutMs, DEFAULT_TUNNEL_IDLE_TIMEOUT_MS),
    plainHttpIdleTimeoutMs: pos(opts.plainHttpIdleTimeoutMs, DEFAULT_PLAIN_HTTP_IDLE_TIMEOUT_MS),
  };
}

function destroyPair(client: net.Socket, peer?: net.Socket): void {
  if (!client.destroyed) client.destroy();
  if (peer && !peer.destroyed) peer.destroy();
}

function armHandshakeTimeout(
  client: net.Socket,
  peer: net.Socket,
  timeoutMs: number,
  label: string,
  log: (m: string) => void,
): () => void {
  let active = true;
  const onTimeout = () => {
    if (!active) return;
    active = false;
    log(`${label} handshake timed out after ${timeoutMs}ms`);
    destroyPair(client, peer);
  };
  peer.setTimeout(timeoutMs);
  peer.once("timeout", onTimeout);
  return () => {
    if (!active) return;
    active = false;
    peer.removeListener("timeout", onTimeout);
    if (!peer.destroyed) peer.setTimeout(0);
  };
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
  const shouldBypass = opts.shouldBypass;
  const server = net.createServer((client) => handleClient(track(client), up, auth, log, track, timeouts, shouldBypass));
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
  shouldBypass?: (host: string) => boolean,
): void {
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
    if (/^CONNECT\s/i.test(firstLine)) connectTunnel(client, up, auth, firstLine, rest, log, track, timeouts, shouldBypass);
    else plainHttp(client, up, auth, head, rest, log, track, timeouts, shouldBypass);
  };
  client.on("data", onData);
}

/** HTTPS: open direct connection when bypassed, or upstream tunnel with auth, then pipe raw bytes (TLS is opaque). */
function connectTunnel(
  client: net.Socket,
  up: UpstreamProxy,
  auth: string | null,
  firstLine: string,
  rest: Buffer,
  log: (m: string) => void,
  track: TrackSocket,
  timeouts: RelayTimeouts,
  shouldBypass?: (host: string) => boolean,
): void {
  const target = firstLine.split(/\s+/)[1] ?? ""; // "host:port"
  if (shouldBypass) {
    let destination: { host: string; port: number } | null = null;
    try {
      destination = parseAuthority(target, 443);
    } catch {}
    if (destination && shouldBypass(destination.host)) {
      const directSock = track(net.connect({ host: destination.host, port: destination.port }));
      const disarmHandshake = armHandshakeTimeout(client, directSock, timeouts.handshakeTimeoutMs, `direct CONNECT ${target}`, log);
      directSock.on("error", (e) => { disarmHandshake(); log(`direct CONNECT error for ${target}: ${e.message}`); client.destroy(); });
      client.on("error", () => { disarmHandshake(); directSock.destroy(); });
      client.once("close", () => { disarmHandshake(); directSock.destroy(); });
      directSock.on("connect", () => {
        disarmHandshake();
        if (client.destroyed) { directSock.destroy(); return; }
        client.write("HTTP/1.1 200 Connection established\r\n\r\n");
        if (rest.length) directSock.write(rest);
        armIdleTimeout(client, directSock, timeouts.tunnelIdleTimeoutMs, true);
        directSock.pipe(client);
        client.pipe(directSock);
      });
      directSock.on("close", () => { disarmHandshake(); client.destroy(); });
      return;
    }
  }
  if (up.type === "socks5") {
    void connectSocksTunnel(client, up, target, rest, log, track, timeouts);
    return;
  }
  const upSock = track(net.connect({ host: up.host, port: up.port }));
  const disarmHandshake = armHandshakeTimeout(client, upSock, timeouts.handshakeTimeoutMs, `upstream CONNECT ${target}`, log);
  upSock.on("error", (e) => { disarmHandshake(); log(`upstream CONNECT error for ${target}: ${e.message}`); client.destroy(); });
  client.on("error", () => { disarmHandshake(); upSock.destroy(); });
  // In particular, cover a browser abandoning CONNECT before the upstream has
  // replied: the streams are not piped yet, so normal pipe end-propagation does
  // not exist and the upstream socket otherwise survives the client.
  client.once("close", () => { disarmHandshake(); upSock.destroy(); });
  upSock.on("connect", () => {
    const headers = [
      `CONNECT ${target} HTTP/1.1`,
      `Host: ${target}`,
      ...(auth ? [`Proxy-Authorization: ${auth}`] : []),
      "",
      "",
    ];
    upSock.write(headers.join("\r\n"));
  });
  let rbuf = Buffer.alloc(0);
  const onUpData = (chunk: Buffer) => {
    rbuf = Buffer.concat([rbuf, chunk]);
    const end = rbuf.indexOf("\r\n\r\n");
    if (end === -1) {
      if (rbuf.length > MAX_HEAD) { disarmHandshake(); client.destroy(); upSock.destroy(); }
      return;
    }
    disarmHandshake();
    upSock.removeListener("data", onUpData);
    const status = (rbuf.subarray(0, end).toString("latin1").split("\r\n")[0] ?? "");
    if (!/\s2\d\d\s/.test(status)) { // not 2xx (e.g. 407) → auth/connect failed
      log(`upstream refused CONNECT ${target}: ${status}`);
      client.destroy();
      upSock.destroy();
      return;
    }
    client.write("HTTP/1.1 200 Connection established\r\n\r\n");
    const extra = rbuf.subarray(end + 4); // any tunnel bytes that arrived with the response
    if (extra.length) client.write(extra);
    if (rest.length) upSock.write(rest);
    armIdleTimeout(client, upSock, timeouts.tunnelIdleTimeoutMs, true);
    upSock.pipe(client);
    client.pipe(upSock);
  };
  upSock.on("data", onUpData);
  upSock.on("close", () => { disarmHandshake(); client.destroy(); });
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
): Promise<void> {
  let upSock: net.Socket | undefined;
  try {
    const destination = parseAuthority(target, 443);
    client.once("close", () => upSock?.destroy());
    client.on("error", () => upSock?.destroy());
    upSock = await openSocks5Tunnel(
      socksSpec(up),
      destination.host,
      destination.port,
      timeouts.handshakeTimeoutMs,
      (socket) => { upSock = track(socket); },
    );
    if (client.destroyed) {
      upSock.destroy();
      return;
    }
    upSock.on("error", (error) => {
      log(`SOCKS5 tunnel error for ${target}: ${error.message}`);
      client.destroy();
    });
    upSock.on("close", () => client.destroy());
    client.write("HTTP/1.1 200 Connection established\r\n\r\n");
    if (rest.length) upSock.write(rest);
    armIdleTimeout(client, upSock, timeouts.tunnelIdleTimeoutMs, true);
    upSock.pipe(client);
    client.pipe(upSock);
  } catch (error) {
    log(`SOCKS5 CONNECT failed for ${target}: ${error instanceof Error ? error.message : error}`);
    upSock?.destroy();
    client.destroy();
  }
}

/** Plain HTTP: route direct when bypassed, or inject auth into the request head via upstream proxy. */
function plainHttp(
  client: net.Socket,
  up: UpstreamProxy,
  auth: string | null,
  head: string,
  rest: Buffer,
  log: (m: string) => void,
  track: TrackSocket,
  timeouts: RelayTimeouts,
  shouldBypass?: (host: string) => boolean,
): void {
  if (shouldBypass) {
    try {
      const lines = head.split("\r\n");
      const match = (lines[0] ?? "").match(/^(\S+)\s+(\S+)\s+(HTTP\/\d(?:\.\d)?)$/i);
      if (match) {
        const [, method, requestTarget, version] = match;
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
        if (shouldBypass(destination.host)) {
          const headers = lines
            .slice(1)
            .filter((line) => line !== "" && !/^(proxy-authorization|connection|proxy-connection)\s*:/i.test(line));
          const rebuiltDirect = [
            `${method} ${originTarget} ${version}`,
            ...headers,
            "Connection: close",
            "",
            "",
          ].join("\r\n");
          const directSock = track(net.connect({ host: destination.host, port: destination.port }));
          const disarmHandshake = armHandshakeTimeout(client, directSock, timeouts.handshakeTimeoutMs, `direct HTTP ${destination.host}`, log);
          directSock.on("error", (e) => { disarmHandshake(); log(`direct HTTP error for ${destination.host}: ${e.message}`); client.destroy(); });
          client.on("error", () => { disarmHandshake(); directSock.destroy(); });
          client.once("close", () => { disarmHandshake(); directSock.destroy(); });
          directSock.on("connect", () => {
            disarmHandshake();
            if (client.destroyed) { directSock.destroy(); return; }
            directSock.write(rebuiltDirect);
            if (rest.length) directSock.write(rest);
            armIdleTimeout(client, directSock, timeouts.plainHttpIdleTimeoutMs, false);
            directSock.pipe(client);
            client.pipe(directSock);
          });
          directSock.on("close", () => { disarmHandshake(); client.destroy(); });
          return;
        }
      }
    } catch {}
  }
  if (up.type === "socks5") {
    void plainHttpViaSocks(client, up, head, rest, log, track, timeouts);
    return;
  }
  const lines = head.split("\r\n");
  const reqLine = lines[0] ?? "";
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

  const upSock = track(net.connect({ host: up.host, port: up.port }));
  const disarmHandshake = armHandshakeTimeout(client, upSock, timeouts.handshakeTimeoutMs, "upstream HTTP", log);
  upSock.on("error", (e) => { disarmHandshake(); log(`upstream HTTP error: ${e.message}`); client.destroy(); });
  client.on("error", () => { disarmHandshake(); upSock.destroy(); });
  client.once("close", () => { disarmHandshake(); upSock.destroy(); });
  upSock.on("connect", () => {
    disarmHandshake();
    upSock.write(rebuilt);
    if (rest.length) upSock.write(rest);
    armIdleTimeout(client, upSock, timeouts.plainHttpIdleTimeoutMs, false);
    upSock.pipe(client);
    client.pipe(upSock);
  });
  upSock.on("close", () => { disarmHandshake(); client.destroy(); });
}

async function plainHttpViaSocks(
  client: net.Socket,
  up: UpstreamProxy,
  head: string,
  rest: Buffer,
  log: (m: string) => void,
  track: TrackSocket,
  timeouts: RelayTimeouts,
): Promise<void> {
  let upSock: net.Socket | undefined;
  try {
    const lines = head.split("\r\n");
    const match = (lines[0] ?? "").match(/^(\S+)\s+(\S+)\s+(HTTP\/\d(?:\.\d)?)$/i);
    if (!match) throw new Error("invalid HTTP proxy request line");
    const [, method, requestTarget, version] = match;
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
    const headers = lines
      .slice(1)
      .filter((line) => line !== "" && !/^(proxy-authorization|connection|proxy-connection)\s*:/i.test(line));
    const rebuilt = [
      `${method} ${originTarget} ${version}`,
      ...headers,
      "Connection: close",
      "",
      "",
    ].join("\r\n");
    client.once("close", () => upSock?.destroy());
    client.on("error", () => upSock?.destroy());
    upSock = await openSocks5Tunnel(
      socksSpec(up),
      destination.host,
      destination.port,
      timeouts.handshakeTimeoutMs,
      (socket) => { upSock = track(socket); },
    );
    if (client.destroyed) {
      upSock.destroy();
      return;
    }
    upSock.on("error", (error) => {
      log(`SOCKS5 HTTP tunnel error: ${error.message}`);
      client.destroy();
    });
    upSock.on("close", () => client.destroy());
    upSock.write(rebuilt);
    if (rest.length) upSock.write(rest);
    armIdleTimeout(client, upSock, timeouts.plainHttpIdleTimeoutMs, false);
    upSock.pipe(client);
    client.pipe(upSock);
  } catch (error) {
    log(`SOCKS5 HTTP request failed: ${error instanceof Error ? error.message : error}`);
    upSock?.destroy();
    client.destroy();
  }
}
