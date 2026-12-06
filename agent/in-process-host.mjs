import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMlioNixMcp } from "./mcp-host.mjs";

/**
 * The MlioNix MCP host inside the dashboard server, for a source checkout that has no packaged
 * `mlionix-mcp` helper. `session` is an agent control session of this server.
 */
export async function connectInProcess(session) {
  let id = 0;
  const runtime = {
    async call(method, params = {}) {
      const response = await session.enqueue(JSON.stringify({ protocol: "mlionix-agent-v1", id: ++id, method, params }));
      if (response.ok) return response.result;
      const error = new Error(response.error?.message || "MlioNix operation failed");
      error.code = response.error?.code || "operation_failed";
      throw error;
    },
    close() {
      void session.disconnect();
    },
  };
  const host = await createMlioNixMcp({ discovered: { client: runtime }, internalAgent: true });
  const client = new Client({ name: "mlionix-agent", version: "1" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([host.server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    async close() {
      await client.close().catch(() => {});
      await host.close();
    },
  };
}
