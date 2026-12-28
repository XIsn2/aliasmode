import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  AGENT_MAX_CONVERSATIONS,
  AgentRunner,
  McpHelperSession,
  TOOL_RESULT_MAX_CHARS,
  cloudChat,
  compact,
  ownModelChat,
  pruneFiles,
  type AgentChat,
  type AgentConversation,
  type AgentMessage,
  type AgentRunnerOptions,
  type AgentToolSession,
} from "./agent-runner.ts";
import { CloudApiError } from "./cloud-client.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fakeTools(calls: { name: string; args: Record<string, unknown> }[] = []) {
  let closed = 0;
  const session: AgentToolSession = {
    listTools: async () => [
      { name: "mlionix_profiles_list", description: "List", inputSchema: { type: "object" } },
      { name: "browser_take_screenshot", description: "Screenshot" },
    ],
    callTool: async (name, args) => {
      calls.push({ name, args });
      return name === "big" ? "x".repeat(TOOL_RESULT_MAX_CHARS + 10) : `result of ${name}`;
    },
    close: () => { closed++; },
  };
  return { session, calls, closed: () => closed };
}

function toolCall(id: string, name: string, args: unknown = {}): AgentMessage {
  return { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}

function runner(chat: AgentChat, overrides: Partial<AgentRunnerOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), "mlionix-agent-"));
  roots.push(root);
  const tools = fakeTools();
  const agent = new AgentRunner({
    root,
    scope: () => "local",
    openTools: () => tools.session,
    cloudChat: () => chat,
    trash: async (operation, ids) => ({ operation, ids }),
    ...overrides,
  });
  return { agent, tools, root };
}

async function settled(agent: AgentRunner, id: string): Promise<AgentConversation> {
  for (let i = 0; i < 200; i++) {
    const conversation = agent.get(id);
    if (conversation.status !== "running") return conversation;
    await Bun.sleep(5);
  }
  throw new Error("run did not settle");
}

describe("AgentRunner", () => {
  test("runs tool steps until the model answers, and saves the transcript", async () => {
    const requests: Parameters<AgentChat>[0][] = [];
    const answers: AgentMessage[] = [
      toolCall("c1", "mlionix_profiles_list"),
      toolCall("c2", "big"),
      toolCall("c3", "mlionix_trash_restore", { profileIds: ["p1"] }),
      { role: "assistant", content: "Done: 2 profiles found." },
    ];
    const { agent, tools } = runner(async (request) => {
      requests.push(structuredClone(request));
      return { message: answers.shift()!, billedMicro: 1_000 };
    });
    const started = agent.start("  List my profiles  ");
    expect(started.status).toBe("running");
    expect(started.title).toBe("List my profiles");
    const done = await settled(agent, started.id);
    expect(done.status).toBe("idle");
    expect(done.billedMicro).toBe(4_000);
    expect(done.messages.at(-1)).toEqual({ role: "assistant", content: "Done: 2 profiles found." });
    expect(tools.calls.map((call) => call.name)).toEqual(["mlionix_profiles_list", "big"]);
    const results = done.messages.filter((message) => message.role === "tool");
    expect(results[0]).toEqual({ role: "tool", tool_call_id: "c1", content: "result of mlionix_profiles_list" });
    expect(results[1]!.content!.length).toBeLessThan(TOOL_RESULT_MAX_CHARS + 100);
    expect(results[1]!.content).toContain("Output cut");
    expect(results[2]!.content).toBe(JSON.stringify({ operation: "restore", ids: ["p1"] }));
    // System prompt first; screenshots hidden; Trash tools added.
    expect(requests[0]!.messages[0]!.role).toBe("system");
    const names = requests[0]!.tools.map((tool) => tool.function.name);
    expect(names).toContain("mlionix_trash_restore");
    expect(names).not.toContain("browser_take_screenshot");
    expect(agent.list().map((item) => item.id)).toEqual([started.id]);
  });

  test("pauses when credits run out and continues the same transcript", async () => {
    let fail = true;
    const { agent } = runner(async () => ({ message: { role: "assistant", content: "" } }), {
      cloudChat: () => cloudChat(async () => {
        if (fail) throw new CloudApiError("Not enough credits", "insufficient_credits", 402);
        return { choices: [{ message: { role: "assistant", content: "Finished." } }], mlionix: { billedMicro: 250 } };
      }),
    });
    const started = agent.start("Do it");
    const paused = await settled(agent, started.id);
    expect(paused.status).toBe("paused");
    expect(paused.pauseReason).toBe("credits");
    fail = false;
    agent.resume(started.id);
    const done = await settled(agent, started.id);
    expect(done.status).toBe("idle");
    expect(done.pauseReason).toBeUndefined();
    expect(done.billedMicro).toBe(250);
    expect(done.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  test("stop answers pending tool calls so the transcript stays valid", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { agent } = runner(async (_request, signal) => {
      await gate;
      if (signal.aborted) throw new Error("aborted");
      return { message: { role: "assistant", content: null, tool_calls: [
        { id: "a", type: "function", function: { name: "mlionix_profiles_list", arguments: "{}" } },
      ] } };
    });
    const started = agent.start("Loop");
    const stopping = agent.stop(started.id);
    release();
    const stopped = await stopping;
    expect(stopped.status).toBe("idle");
    expect(() => agent.send(started.id, "next")).not.toThrow();
    await agent.stop(started.id);
  });

  test("a crashed tool host is replaced, and a cut transcript is repaired on load", async () => {
    let opened = 0;
    const dead = { exited: true, listTools: async () => { throw new Error("The MlioNix tool host stopped"); }, callTool: async () => "", close: () => {} };
    const { agent, root } = runner(async () => ({ message: { role: "assistant", content: "ok" } }), {
      openTools: () => (opened++ === 0 ? dead : fakeTools().session),
    });
    const first = agent.start("one");
    expect((await settled(agent, first.id)).status).toBe("error");
    agent.resume(first.id);
    expect((await settled(agent, first.id)).status).toBe("idle");
    expect(opened).toBe(2);

    // An app exit after the model asked for tools but before their results.
    const path = join(root, "agent", "local", "conversations", `${first.id}.json`);
    const saved = JSON.parse(await Bun.file(path).text());
    saved.status = "running";
    saved.messages.push(toolCall("x1", "mlionix_profiles_list"));
    await Bun.write(path, JSON.stringify(saved));
    const loaded = agent.get(first.id);
    expect(loaded.status).toBe("idle");
    expect(loaded.messages.at(-1)).toEqual({ role: "tool", tool_call_id: "x1", content: "Stopped before this tool finished." });
  });

  test("hides code execution and only uploads files from the agent folder", async () => {
    const requests: Parameters<AgentChat>[0][] = [];
    let step = 0;
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const userDir = mkdtempSync(join(tmpdir(), "mlionix-upload-"));
    roots.push(userDir);
    const userFile = join(userDir, "photo.jpg");
    writeFileSync(userFile, "jpg");
    const { agent } = runner(async (request) => {
      requests.push(request);
      const folder = agent.filesDir();
      const answers: AgentMessage[] = [
        toolCall("u1", "browser_file_upload", { paths: ["/etc/passwd"] }),
        toolCall("u2", "browser_file_upload", { paths: [join(folder, "..", "settings.json")] }),
        toolCall("u3", "browser_file_upload", { paths: [join(folder, "photo.png")] }),
        toolCall("u4", "browser_file_upload", { paths: [userFile] }),
        { role: "assistant", content: "done" },
      ];
      return { message: answers[step++]! };
    }, {
      openTools: () => ({
        listTools: async () => [{ name: "browser_run_code" }, { name: "browser_file_upload" }],
        callTool: async (name, args) => { calls.push({ name, args }); return "uploaded"; },
        close: () => {},
      }),
    });
    const done = await settled(agent, agent.start(`upload ${userFile}`).id);
    expect(requests[0]!.tools.map((tool) => tool.function.name)).not.toContain("browser_run_code");
    const results = done.messages.filter((message) => message.role === "tool").map((message) => message.content);
    expect(results[0]).toContain("upload only files");
    expect(results[1]).toContain("upload only files");
    expect(results[2]).toBe("uploaded");
    expect(results[3]).toBe("uploaded");
    expect(calls).toHaveLength(2);
    // The user's own file is uploaded from a copy inside the agent folder.
    const copied = (calls[1]!.args.paths as string[])[0]!;
    expect(copied.startsWith(join(agent.filesDir(), "uploads"))).toBe(true);
    expect(basename(copied)).toBe("photo.jpg");
    expect(readFileSync(copied, "utf8")).toBe("jpg");
  });

  test("keeps the newest chats and prunes the files folder to its size cap", async () => {
    const { agent, root } = runner(async () => ({ message: { role: "assistant", content: "ok" } }));
    const dir = join(root, "agent", "local", "conversations");
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < AGENT_MAX_CONVERSATIONS + 5; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, title: "old", createdAt: "", updatedAt: new Date(2020, 0, 1, 0, i).toISOString(), status: "idle", billedMicro: 0, messages: [] }));
    }
    const fresh = agent.start("new");
    await settled(agent, fresh.id);
    const kept = agent.list();
    expect(kept).toHaveLength(AGENT_MAX_CONVERSATIONS);
    expect(kept[0]!.id).toBe(fresh.id);

    const files = join(root, "files");
    mkdirSync(join(files, "sub"), { recursive: true });
    writeFileSync(join(files, "old.bin"), "a".repeat(600));
    utimesSync(join(files, "old.bin"), new Date(2020, 0, 1), new Date(2020, 0, 1));
    writeFileSync(join(files, "sub", "new.bin"), "b".repeat(600));
    pruneFiles(files, 1000);
    expect(existsSync(join(files, "old.bin"))).toBe(false);
    expect(existsSync(join(files, "sub", "new.bin"))).toBe(true);
  });

  test("own model settings are validated and the key is kept private", async () => {
    const { agent, root } = runner(async () => ({ message: { role: "assistant", content: "ok" } }));
    expect(() => agent.saveSettings({ source: "own", baseUrl: "localhost:11434", model: "qwen" })).toThrow("model server URL");
    const view = agent.saveSettings({ source: "own", baseUrl: "http://localhost:11434/v1/", model: "qwen3", apiKey: "secret" });
    expect(view).toEqual({
      source: "own",
      baseUrl: "http://localhost:11434/v1",
      model: "qwen3",
      reasoningFormat: "auto",
      hasKey: true,
      backgroundSession: true,
      maxConcurrency: 1,
      keepBrowserOpenAfterBatch: false,
    });
    expect(JSON.stringify(view)).not.toContain("secret");
    if (process.platform !== "win32") expect(statSync(join(root, "agent", "settings.json")).mode & 0o777).toBe(0o600);
    expect(agent.saveSettings({ source: "mlionix" }).hasKey).toBe(true);
    expect(agent.saveSettings({ source: "mlionix", apiKey: "" }).hasKey).toBe(false);

    // Persists, echoes, clears, validates reasoningEffort, and preserves legacy compatibility
    const withEffort = agent.saveSettings({ source: "own", baseUrl: "http://127.0.0.1:8788/v1", model: "deepseek-v4.1-flash", reasoningEffort: "high" });
    expect(withEffort.reasoningEffort).toBe("high");
    expect(agent.settingsView().reasoningEffort).toBe("high");
    expect(() => agent.saveSettings({ source: "own", baseUrl: "http://127.0.0.1:8788/v1", model: "deepseek-v4.1-flash", reasoningEffort: "extreme" })).toThrow("Invalid reasoning effort");
    const cleared = agent.saveSettings({ source: "own", baseUrl: "http://127.0.0.1:8788/v1", model: "deepseek-v4.1-flash", reasoningEffort: "" });
    expect(cleared.reasoningEffort).toBeUndefined();
    expect(agent.settingsView().reasoningEffort).toBeUndefined();
    expect(agent.settingsView().reasoningFormat).toBe("auto");
    const withFormat = agent.saveSettings({ source: "own", baseUrl: "http://127.0.0.1:8788/v1", model: "claude-sonnet", reasoningEffort: "high", reasoningFormat: "anthropic" });
    expect(withFormat.reasoningFormat).toBe("anthropic");
    expect(agent.settingsView().reasoningFormat).toBe("anthropic");
    expect(() => agent.saveSettings({ source: "own", baseUrl: "http://127.0.0.1:8788/v1", model: "claude-sonnet", reasoningFormat: "bogus" })).toThrow("Invalid reasoning format");
  });

  test("MlioNix credits need a Cloud account", () => {
    const { agent } = runner(async () => ({ message: { role: "assistant", content: "" } }), { cloudChat: () => undefined });
    expect(() => agent.start("hi")).toThrow("Sign in to MlioNix Cloud");
  });

  test("a signed-out Cloud scope refuses access", () => {
    const { agent } = runner(async () => ({ message: { role: "assistant", content: "" } }), { scope: () => undefined });
    expect(() => agent.list()).toThrow("Sign in");
  });

  test("account changes pause new runs", () => {
    const { agent } = runner(async () => ({ message: { role: "assistant", content: "" } }));
    const resume = agent.pause();
    expect(() => agent.start("hi")).toThrow("paused");
    resume();
    expect(() => agent.start("hi")).not.toThrow();
  });
});

describe("compact", () => {
  test("drops old tool output once the transcript is large and keeps the latest results", () => {
    const messages: AgentMessage[] = [{ role: "user", content: "go" }];
    for (let i = 0; i < 10; i++) messages.push({ role: "tool", tool_call_id: String(i), content: "y".repeat(40_000) });
    compact(messages);
    const tools = messages.filter((message) => message.role === "tool");
    expect(tools.slice(0, -2).every((message) => message.content!.startsWith("[Older tool output"))).toBe(true);
    expect(tools.slice(-2).every((message) => message.content!.length === 40_000)).toBe(true);
    const small: AgentMessage[] = [{ role: "tool", tool_call_id: "1", content: "z".repeat(1000) }, { role: "tool", tool_call_id: "2", content: "z" }, { role: "tool", tool_call_id: "3", content: "z" }];
    compact(small);
    expect(small[0]!.content!.length).toBe(1000);
  });
});

describe("model providers", () => {
  test("own model posts OpenAI chat completions with the key", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const chat = ownModelChat({ baseUrl: "http://localhost:11434/v1", model: "qwen3", apiKey: "k" }, (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return Response.json({ choices: [{ message: { role: "assistant", content: "hello" } }] });
    }) as typeof fetch);
    const result = await chat({ messages: [{ role: "user", content: "hi" }], tools: [] }, new AbortController().signal);
    expect(result.message.content).toBe("hello");
    expect(seen!.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(new Headers(seen!.init.headers).get("authorization")).toBe("Bearer k");
    expect(JSON.parse(String(seen!.init.body)).model).toBe("qwen3");
    expect("reasoning_effort" in JSON.parse(String(seen!.init.body))).toBe(false);
    expect("reasoning" in JSON.parse(String(seen!.init.body))).toBe(false);
  });

  test("own model sends reasoning_effort for OpenAI-compatible servers and reasoning.effort for openrouter.ai", async () => {
    let openaiBody: Record<string, unknown> | undefined;
    const openaiChat = ownModelChat({ baseUrl: "http://127.0.0.1:8788/v1", model: "deepseek-v4.1-flash", reasoningEffort: "high" }, (async (_url: string, init: RequestInit) => {
      openaiBody = JSON.parse(String(init.body));
      return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
    }) as typeof fetch);
    await openaiChat({ messages: [{ role: "user", content: "hi" }], tools: [] }, new AbortController().signal);
    expect(openaiBody?.reasoning_effort).toBe("high");
    expect("reasoning" in (openaiBody ?? {})).toBe(false);

    let orBody: Record<string, unknown> | undefined;
    const orChat = ownModelChat({ baseUrl: "https://openrouter.ai/api/v1", model: "openai/o3", reasoningEffort: "max" }, (async (_url: string, init: RequestInit) => {
      orBody = JSON.parse(String(init.body));
      return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
    }) as typeof fetch);
    await orChat({ messages: [{ role: "user", content: "hi" }], tools: [] }, new AbortController().signal);
    expect(orBody?.reasoning).toEqual({ effort: "max" });
    expect("reasoning_effort" in (orBody ?? {})).toBe(false);

    // auto -> siliconflow
    let sfBody: Record<string, unknown> | undefined;
    const sfChat = ownModelChat({ baseUrl: "https://api.siliconflow.cn/v1", model: "deepseek-r1", reasoningEffort: "medium", reasoningFormat: "auto" }, (async (_url: string, init: RequestInit) => {
      sfBody = JSON.parse(String(init.body));
      return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
    }) as typeof fetch);
    await sfChat({ messages: [{ role: "user", content: "hi" }], tools: [] }, new AbortController().signal);
    expect(sfBody?.enable_thinking).toBe(true);
    expect(sfBody?.thinking_budget).toBe(8192);
    expect("reasoning_effort" in (sfBody ?? {})).toBe(false);

    // auto -> api.deepseek.com omits reasoning params
    let dsBody: Record<string, unknown> | undefined;
    const dsChat = ownModelChat({ baseUrl: "https://api.deepseek.com/v1", model: "deepseek-reasoner", reasoningEffort: "high", reasoningFormat: "auto" }, (async (_url: string, init: RequestInit) => {
      dsBody = JSON.parse(String(init.body));
      return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
    }) as typeof fetch);
    await dsChat({ messages: [{ role: "user", content: "hi" }], tools: [] }, new AbortController().signal);
    expect("reasoning_effort" in (dsBody ?? {})).toBe(false);
    expect("reasoning" in (dsBody ?? {})).toBe(false);
    expect("enable_thinking" in (dsBody ?? {})).toBe(false);
    expect("thinking" in (dsBody ?? {})).toBe(false);

    // explicit anthropic format
    let anthBody: Record<string, unknown> | undefined;
    const anthChat = ownModelChat({ baseUrl: "https://proxy.example.com/v1", model: "claude-3-7-sonnet", reasoningEffort: "low", reasoningFormat: "anthropic" }, (async (_url: string, init: RequestInit) => {
      anthBody = JSON.parse(String(init.body));
      return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
    }) as typeof fetch);
    await anthChat({ messages: [{ role: "user", content: "hi" }], tools: [] }, new AbortController().signal);
    expect(anthBody?.thinking).toEqual({ type: "enabled", budget_tokens: 2048 });
    expect("reasoning_effort" in (anthBody ?? {})).toBe(false);

    // omitting reasoningEffort omits all reasoning params even when format is explicit
    let noEffortBody: Record<string, unknown> | undefined;
    const noEffortChat = ownModelChat({ baseUrl: "https://proxy.example.com/v1", model: "claude-3-7-sonnet", reasoningFormat: "anthropic" }, (async (_url: string, init: RequestInit) => {
      noEffortBody = JSON.parse(String(init.body));
      return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
    }) as typeof fetch);
    await noEffortChat({ messages: [{ role: "user", content: "hi" }], tools: [] }, new AbortController().signal);
    expect("thinking" in (noEffortBody ?? {})).toBe(false);
    expect("reasoning_effort" in (noEffortBody ?? {})).toBe(false);
  });

  test("own model automatically strips reasoning fields and retries once on HTTP 400 unsupported-field errors", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const fallbackChat = ownModelChat({ baseUrl: "https://relay.example.com/v1", model: "custom-model", reasoningEffort: "high", reasoningFormat: "openai" }, (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sentBodies.push(body);
      if (sentBodies.length === 1) {
        return Response.json({ error: { message: "extra_forbidden: reasoning_effort is not supported" } }, { status: 400 });
      }
      return Response.json({ choices: [{ message: { role: "assistant", content: "recovered" } }] });
    }) as typeof fetch);
    const res = await fallbackChat({ messages: [{ role: "user", content: "hi" }], tools: [] }, new AbortController().signal);
    expect(res.message.content).toBe("recovered");
    expect(sentBodies.length).toBe(2);
    expect(sentBodies[0]?.reasoning_effort).toBe("high");
    expect("reasoning_effort" in (sentBodies[1] ?? {})).toBe(false);
  });

  test("own model errors name the server", async () => {
    const chat = ownModelChat({ baseUrl: "http://localhost:1/v1", model: "m" }, (async () => Response.json({ error: { message: "model not found" } }, { status: 404 })) as unknown as typeof fetch);
    await expect(chat({ messages: [], tools: [] }, new AbortController().signal)).rejects.toThrow("404: model not found");
  });
});

describe("McpHelperSession", () => {
  test("initializes, lists tools and returns text results", async () => {
    const script = `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "t", version: "1" } }
          : m.method === "tools/list" ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] }
          : { content: [{ type: "text", text: "hi " + m.params.arguments.who }, { type: "image", data: "" }] };
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });`;
    const session = new McpHelperSession(() => spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "ignore"] }));
    expect((await session.listTools()).map((tool) => tool.name)).toEqual(["echo"]);
    expect(await session.callTool("echo", { who: "you" })).toBe("hi you\n[image omitted]");
    session.close();
  });
});

describe("agent UI routes", () => {
  test("require the desktop nonce and trusted origin", async () => {
    const { handleUiRequest } = await import("./ui.ts");
    const { agent } = runner(async () => ({ message: { role: "assistant", content: "Hello." } }));
    const nonce = "b".repeat(64);
    const options = { scripts: { nonce } as any, agent };
    for (const [method, path] of [["GET", ""], ["GET", "/usage"], ["POST", "/settings"], ["POST", "/conversations"], ["GET", "/conversations/x"], ["POST", "/conversations/x/stop"], ["DELETE", "/conversations/x"]]) {
      const response = await handleUiRequest(new Request(`http://127.0.0.1/ui/api/agent${path}`, { method }), {} as any, {} as any, null, options);
      expect(response?.status).toBe(401);
    }
    const foreign = await handleUiRequest(new Request("http://127.0.0.1/ui/api/agent", {
      headers: { authorization: `Bearer ${nonce}`, origin: "https://foreign.test" },
    }), {} as any, {} as any, null, options);
    expect(foreign?.status).toBe(403);
    const started = await handleUiRequest(new Request("http://127.0.0.1/ui/api/agent/conversations", {
      method: "POST", headers: { authorization: `Bearer ${nonce}`, "content-type": "application/json" }, body: JSON.stringify({ prompt: "Say hello" }),
    }), {} as any, {} as any, null, options);
    expect(started?.status).toBe(200);
    const { conversation } = await started!.json() as any;
    expect((await settled(agent, conversation.id)).messages.at(-1)?.content).toBe("Hello.");
    const listed = await handleUiRequest(new Request("http://127.0.0.1/ui/api/agent", { headers: { authorization: `Bearer ${nonce}` } }), {} as any, {} as any, null, options);
    expect(((await listed!.json()) as any).conversations).toHaveLength(1);
    const missing = await handleUiRequest(new Request("http://127.0.0.1/ui/api/agent/conversations/not-a-uuid", { headers: { authorization: `Bearer ${nonce}` } }), {} as any, {} as any, null, options);
    expect(missing?.status).toBe(404);
  });

  test("a source checkout (no desktop capability) needs no nonce but still refuses other origins", async () => {
    const { handleUiRequest } = await import("./ui.ts");
    const { agent } = runner(async () => ({ message: { role: "assistant", content: "Hi." } }));
    const listed = await handleUiRequest(new Request("http://127.0.0.1/ui/api/agent"), {} as any, {} as any, null, { agent });
    expect(listed?.status).toBe(200);
    const foreign = await handleUiRequest(new Request("http://127.0.0.1/ui/api/agent/conversations", {
      method: "POST", headers: { origin: "https://foreign.test", "content-type": "application/json" }, body: JSON.stringify({ prompt: "x" }),
    }), {} as any, {} as any, null, { agent });
    expect(foreign?.status).toBe(403);
  });
});
