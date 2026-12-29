import { describe, expect, test } from "bun:test";
import net from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProfileStore } from "./store.ts";
import {
  decodeMimeWord,
  decodeQuotedPrintable,
  extractVerificationArtifacts,
  fetchImapInbox,
  normalizeSiteTag,
  stripHtmlToText,
  TempEnvMailboxManager,
} from "./temp-env-mailbox.ts";

function withTempStore<T>(fn: (store: ProfileStore) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "mlionix-mb-test-"));
  const dbPath = join(dir, "profiles.sqlite");
  const store = new ProfileStore(dbPath);
  return Promise.resolve(fn(store)).finally(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

describe("temp-env-mailbox pure helpers", () => {
  test("normalizeSiteTag strips protocol, www, path, and query", () => {
    expect(normalizeSiteTag("https://www.GitHub.com/login?next=/home")).toBe("github.com");
    expect(normalizeSiteTag("app.example.org/auth#tab")).toBe("app.example.org");
  });

  test("decodeMimeWord decodes RFC 2047 B and Q encoded words", () => {
    const b64 = Buffer.from("您的验证码", "utf8").toString("base64");
    expect(decodeMimeWord(`=?UTF-8?B?${b64}?= 123456`)).toBe("您的验证码 123456");
    expect(decodeMimeWord("=?UTF-8?Q?Hello_World_=E2=9C=93?=")).toBe("Hello World ✓");
  });

  test("decodeQuotedPrintable decodes soft breaks and UTF-8 bytes", () => {
    expect(decodeQuotedPrintable("code=\r\n is =E9=AA=8C=E8=AF=81=E7=A0=81 482910")).toBe("code is 验证码 482910");
  });

  test("stripHtmlToText preserves anchor links while dropping scripts and styles", () => {
    const html = `<html><style>body{color:#123456;width:1200px}</style><script>const x=999999;</script><body><p>点击 <a href="https://auth.example.com/verify?token=abc">这里验证</a></p></body></html>`;
    const txt = stripHtmlToText(html);
    expect(txt).toContain("https://auth.example.com/verify?token=abc");
    expect(txt).not.toContain("999999");
    expect(txt).not.toContain("#123456");
  });

  test("extractVerificationArtifacts extracts EN/ZH OTPs & links and ignores noise", () => {
    const zh = extractVerificationArtifacts(
      "登录安全提醒",
      "您好，您的验证码是 739104，5分钟内有效。版权所有 © 2025 Example，金额 $1999。",
      `<div style="color:#123456;font-size:1400px"><img src="https://cdn.example.com/logo.png"/><a href="https://example.com/unsubscribe?id=1">退订</a><a href="https://auth.example.com/verify?t=xyz&amp;u=1">验证邮箱</a></div>`,
    );
    expect(zh.codes).toEqual(["739104"]);
    expect(zh.links).toEqual(["https://auth.example.com/verify?t=xyz&u=1"]);

    const en = extractVerificationArtifacts(
      "Sign in to Demo",
      "482910 is your login code. Expires in 10 minutes. Copyright 2026.",
    );
    expect(en.codes).toEqual(["482910"]);
  });
});

describe("TempEnvMailboxManager", () => {
  test("omits secrets in views, enforces alias & site dedupe, and fetches CF Worker messages", async () => {
    await withTempStore(async (store) => {
      const mockFetch = (async (url: RequestInfo | URL) => {
        const u = String(url);
        expect(u).toContain("/api/mails");
        return new Response(JSON.stringify({
          results: [
            {
              id: "m1",
              source: "noreply@github.com",
              address: "gh.abcdef@mail.test",
              subject: "Your verification code is 654321",
              text: "Please enter 654321 to verify your email https://github.com/verify?code=654321",
              created_at: "2026-12-29T00:00:00Z",
            },
          ],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }) as typeof fetch;

      const mgr = new TempEnvMailboxManager(store, () => {}, { fetchFn: mockFetch });
      const acc = mgr.addAccount({
        label: "CF Main",
        engine: "cloudflare",
        domain: "mail.test",
        apiBaseUrl: "https://worker.mail.test",
        apiToken: "cf-super-secret-token",
      });
      expect(acc.hasSecret).toBe(true);
      expect(JSON.stringify(acc)).not.toContain("cf-super-secret-token");
      expect(JSON.stringify(mgr.listAccounts())).not.toContain("cf-super-secret-token");

      const alias1 = mgr.generateAlias({ accountId: acc.id, prefix: "gh", site: "https://www.github.com/signup" });
      expect(alias1.address.endsWith("@mail.test")).toBe(true);
      expect(alias1.usedSites).toEqual(["github.com"]);
      expect(() => mgr.generateAlias({ accountId: acc.id, customAddress: alias1.address })).toThrow(/已存在/);

      const check = mgr.checkSiteUsage("github.com");
      expect(check.used).toBe(true);
      expect(check.aliases.length).toBe(1);

      const msgs = await mgr.fetchMessages({ accountId: acc.id, aliasAddress: "gh.abcdef@mail.test" });
      expect(msgs.length).toBe(1);
      expect(msgs[0]!.verificationCodes).toContain("654321");
      expect(msgs[0]!.verificationLinks[0]).toBe("https://github.com/verify?code=654321");
    });
  });

  test("MS Graph engine refreshes OAuth2 token and parses HTML verification link", async () => {
    await withTempStore(async (store) => {
      const seenUrls: string[] = [];
      const mockFetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        seenUrls.push(u);
        if (u.includes("login.microsoftonline.com")) {
          return new Response(JSON.stringify({ access_token: "fresh-graph-token" }), { status: 200 });
        }
        expect((init?.headers as Record<string, string>)?.Authorization).toBe("Bearer fresh-graph-token");
        return new Response(JSON.stringify({
          value: [
            {
              id: "g1",
              subject: "Verify your account",
              from: { emailAddress: { address: "no-reply@service.io" } },
              toRecipients: [{ emailAddress: { address: "me+svc@outlook.com" } }],
              receivedDateTime: "2026-12-29T01:00:00Z",
              body: {
                contentType: "html",
                content: `<p>Your OTP is <strong>918273</strong>. <a href="https://service.io/activate?token=t1">Activate</a></p>`,
              },
            },
          ],
        }), { status: 200 });
      }) as typeof fetch;

      const mgr = new TempEnvMailboxManager(store, () => {}, { fetchFn: mockFetch });
      const acc = mgr.addAccount({
        label: "Outlook Graph",
        engine: "ms_graph",
        address: "me@outlook.com",
        clientId: "cid-123",
        refreshToken: "rt-secret-xyz",
      });
      expect(JSON.stringify(acc)).not.toContain("rt-secret-xyz");

      const msgs = await mgr.fetchMessages({ accountId: acc.id });
      expect(seenUrls.some((u) => u.includes("oauth2/v2.0/token"))).toBe(true);
      expect(msgs.length).toBe(1);
      expect(msgs[0]!.verificationCodes).toEqual(["918273"]);
      expect(msgs[0]!.verificationLinks[0]).toBe("https://service.io/activate?token=t1");
    });
  });

  test("fetchImapInbox communicates with loopback mock IMAP4rev1 server", async () => {
    const mimeRaw = [
      "From: verify@example.com",
      "To: hidden@icloud.com",
      "Subject: =?UTF-8?B?6aqM6K+B56CB?=",
      "Date: Tue, 29 Dec 2026 00:00:00 +0000",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "您的验证码是 314159，请尽快填写。",
    ].join("\r\n");
    const mimeBytes = Buffer.byteLength(mimeRaw, "utf8");

    const server = net.createServer((sock) => {
      sock.write("* OK mock IMAP4rev1 ready\r\n");
      let buf = "";
      sock.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, "");
          buf = buf.slice(nl + 1);
          const space = line.indexOf(" ");
          const tag = line.slice(0, space);
          const cmd = line.slice(space + 1);
          if (cmd.startsWith("LOGIN ")) {
            sock.write(`${tag} OK LOGIN completed\r\n`);
          } else if (cmd === "SELECT INBOX") {
            sock.write("* 1 EXISTS\r\n");
            sock.write(`${tag} OK [READ-WRITE] SELECT completed\r\n`);
          } else if (cmd === "SEARCH ALL") {
            sock.write("* SEARCH 1\r\n");
            sock.write(`${tag} OK SEARCH completed\r\n`);
          } else if (cmd.startsWith("FETCH 1 ")) {
            sock.write(`* 1 FETCH (BODY[] {${mimeBytes}}\r\n${mimeRaw})\r\n`);
            sock.write(`${tag} OK FETCH completed\r\n`);
          } else if (cmd === "LOGOUT") {
            sock.write("* BYE logging out\r\n");
            sock.write(`${tag} OK LOGOUT completed\r\n`);
            sock.end();
          } else {
            sock.write(`${tag} BAD unknown\r\n`);
          }
        }
      });
    });

    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as net.AddressInfo).port;

    try {
      const raws = await fetchImapInbox({
        host: "127.0.0.1",
        port,
        tls: false,
        user: "hidden@icloud.com",
        password: "app-specific-password",
      });
      expect(raws.length).toBe(1);

      await withTempStore(async (store) => {
        const mgr = new TempEnvMailboxManager(store, () => {}, {
          imapFetchFn: async () => raws,
        });
        const acc = mgr.addAccount({
          label: "iCloud Mock",
          engine: "imap",
          imapHost: "127.0.0.1",
          imapPort: port,
          imapTls: false,
          address: "hidden@icloud.com",
          password: "app-specific-password",
        });
        expect(JSON.stringify(acc)).not.toContain("app-specific-password");
        const msgs = await mgr.fetchMessages({ accountId: acc.id });
        expect(msgs.length).toBe(1);
        expect(msgs[0]!.subject).toBe("验证码");
        expect(msgs[0]!.verificationCodes).toContain("314159");
      });
    } finally {
      server.close();
    }
  });
});
