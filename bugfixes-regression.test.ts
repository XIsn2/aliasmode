import { describe, expect, test } from "bun:test";
import { ownModelChat, parseSseChatCompletion, resolveOpenAiChatUrls } from "./agent-runner.ts";
import { watchWindowFit } from "./window-fit.ts";

describe("Bugfix regressions (crash guard, window resize, local AI gateway)", () => {
  test("Bug 2: watchWindowFit with allowUserResize=true never snaps back a manually dragged normal window", async () => {
    const sets: any[] = [];
    class FakeSocket {
      readyState = 1;
      onopen?: () => void;
      onmessage?: (ev: { data: string }) => void;
      onclose?: () => void;
      onerror?: () => void;
      constructor(_url: string) {
        queueMicrotask(() => this.onopen?.());
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        let result: any = {};
        if (msg.method === "Target.getTargets") {
          result = { targetInfos: [{ targetId: "t1", type: "page" }] };
        } else if (msg.method === "Browser.getWindowForTarget") {
          result = { windowId: 1 };
        } else if (msg.method === "Browser.getWindowBounds") {
          result = { bounds: { left: 100, top: 80, width: 1800, height: 1050, windowState: "normal" } };
        } else if (msg.method === "Browser.setWindowBounds") {
          sets.push(msg.params);
          result = {};
        }
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: msg.id, result }) }));
      }
      close() {
        this.readyState = 3;
        this.onclose?.();
      }
    }

    const fit = watchWindowFit(
      "ws://fake",
      { left: 0, top: 0, width: 1280, height: 800 },
      { intervalMs: 5, allowUserResize: true, WebSocket: FakeSocket as any },
    );
    await new Promise((r) => setTimeout(r, 80));
    fit.stop();
    expect(sets.length).toBe(0);
  });

  test("Bug 3a: resolveOpenAiChatUrls handles root URL, /v1 URL, and full /chat/completions URL", () => {
    expect(resolveOpenAiChatUrls("http://192.168.1.50:8789")).toEqual([
      "http://192.168.1.50:8789/v1/chat/completions",
      "http://192.168.1.50:8789/chat/completions",
    ]);
    expect(resolveOpenAiChatUrls("http://192.168.1.50:8789/v1/")).toEqual([
      "http://192.168.1.50:8789/v1/chat/completions",
    ]);
    expect(resolveOpenAiChatUrls("http://192.168.1.50:8789/v1/chat/completions")).toEqual([
      "http://192.168.1.50:8789/v1/chat/completions",
    ]);
  });

  test("Bug 3b: parseSseChatCompletion reconstructs streamed gateway response & ownModelChat falls back when tools are unsupported", async () => {
    const sse = [
      "data: " + JSON.stringify({ choices: [{ delta: { role: "assistant", content: "Hello " } }] }),
      "data: " + JSON.stringify({ choices: [{ delta: { content: "gateway!" } }], usage: { prompt_tokens: 12, completion_tokens: 5 } }),
      "data: [DONE]",
    ].join("\n");
    const parsed = parseSseChatCompletion(sse);
    expect(parsed?.choices?.[0]?.message?.content).toBe("Hello gateway!");
    expect(parsed?.usage?.prompt_tokens).toBe(12);

    const calls: Array<{ url: string; body: any }> = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.push({ url: String(url), body });
      if (body.tools) {
        return new Response(JSON.stringify({ error: { message: "tools not supported by this gateway" } }), { status: 400 });
      }
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;

    const chat = ownModelChat(
      { baseUrl: "http://192.168.1.50:8789", model: "local-gw", apiKey: "sk-local" },
      fakeFetch,
    );
    const res = await chat(
      {
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "function", function: { name: "demo", description: "d", parameters: { type: "object", properties: {} } } }],
      },
      new AbortController().signal,
    );
    expect(calls.length).toBe(2);
    expect(calls[0]!.url).toBe("http://192.168.1.50:8789/v1/chat/completions");
    expect(calls[0]!.body.stream).toBe(false);
    expect(calls[1]!.body.tools).toBeUndefined();
    expect(res.message.content).toBe("Hello gateway!");
    expect(res.promptTokens).toBe(12);
    expect(res.completionTokens).toBe(5);
  });
});
