/**
 * Synchronizes docs/public/llms.txt, docs/public/API-INDEX.md, and docs/public/manifest.json
 * from docs/public/local-api.openapi.json and docs/public/mcp-tools/current-source.json.
 *
 * Usage:
 *   node scripts/sync-public-docs.mjs          # regenerate & update manifest.json
 *   node scripts/sync-public-docs.mjs --check  # verify hashes & files are in sync
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUB = join(ROOT, "docs", "public");
const OPENAPI_PATH = join(PUB, "local-api.openapi.json");
const MCP_PATH = join(PUB, "mcp-tools", "current-source.json");
const MANIFEST_PATH = join(PUB, "manifest.json");
const LLMS_PATH = join(PUB, "llms.txt");
const INDEX_PATH = join(PUB, "API-INDEX.md");

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function buildDocs() {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  const openapiRaw = readFileSync(OPENAPI_PATH, "utf8");
  const openapi = JSON.parse(openapiRaw);
  const mcpRaw = readFileSync(MCP_PATH, "utf8");
  const mcp = JSON.parse(mcpRaw);

  const version = manifest.productVersion || "0.1.0";
  const pathEntries = Object.entries(openapi.paths || {});
  const mcpTools = [
    ...(Array.isArray(mcp.tools) ? mcp.tools : []),
    ...(Array.isArray(mcp.mlioNixTools) ? mcp.mlioNixTools : []),
    ...(Array.isArray(mcp.playwrightTools) ? mcp.playwrightTools : []),
    ...(Array.isArray(mcp) ? mcp : []),
  ];

  const llmsLines = [
    `# MlioNix Local API & MCP Index (v${version})`,
    "",
    `> Auto-generated index. OpenAPI paths: ${pathEntries.length} | MCP tools: ${mcpTools.length}`,
    "",
    "## Local API Endpoints",
    ...pathEntries.map(([p, spec]) => {
      const methods = Object.keys(spec || {}).map((m) => m.toUpperCase()).join(", ");
      return `- [${methods}] ${p}`;
    }),
    "",
    "## MCP Tools",
    ...mcpTools.map((t) => `- ${t.name}${t.description ? `: ${String(t.description).replace(/\s+/g, " ").slice(0, 120)}` : ""}`),
    "",
  ];
  const llmsTxt = llmsLines.join("\n");

  const indexLines = [
    `# MlioNix API & MCP Keyword Index (v${version})`,
    "",
    `- **OpenAPI Paths**: ${pathEntries.length}`,
    `- **MCP Tools**: ${mcpTools.length}`,
    "",
    "## Local API Paths",
    "",
    "| Methods | Path |",
    "| --- | --- |",
    ...pathEntries.map(([p, spec]) => {
      const methods = Object.keys(spec || {}).map((m) => m.toUpperCase()).join(", ");
      return `| \`${methods}\` | \`${p}\` |`;
    }),
    "",
    "## MCP Tools",
    "",
    "| Tool | Summary |",
    "| --- | --- |",
    ...mcpTools.map((t) => `| \`${t.name}\` | ${String(t.description || "").replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 120)} |`),
    "",
  ];
  const apiIndexMd = indexLines.join("\n");

  const nextManifest = {
    ...manifest,
    openapi: {
      ...(manifest.openapi || { path: "local-api.openapi.json" }),
      sha256: sha256(openapiRaw),
    },
    docsSync: {
      openapiPathCount: pathEntries.length,
      mcpToolCount: mcpTools.length,
      llmsTxt: { path: "llms.txt", sha256: sha256(llmsTxt) },
      apiIndex: { path: "API-INDEX.md", sha256: sha256(apiIndexMd) },
    },
  };

  return {
    llmsTxt,
    apiIndexMd,
    manifestJson: JSON.stringify(nextManifest, null, 2) + "\n",
    stats: { openapiPathCount: pathEntries.length, mcpToolCount: mcpTools.length },
  };
}

const isCheck = process.argv.includes("--check");
const { llmsTxt, apiIndexMd, manifestJson, stats } = buildDocs();

if (isCheck) {
  const ok =
    existsSync(LLMS_PATH) &&
    existsSync(INDEX_PATH) &&
    readFileSync(LLMS_PATH, "utf8") === llmsTxt &&
    readFileSync(INDEX_PATH, "utf8") === apiIndexMd &&
    readFileSync(MANIFEST_PATH, "utf8") === manifestJson;
  if (!ok) {
    console.error("docs/public/* is out of sync. Run `node scripts/sync-public-docs.mjs`.");
    process.exit(1);
  }
  console.log(`docs/public is in sync (OpenAPI paths: ${stats.openapiPathCount}, MCP tools: ${stats.mcpToolCount}).`);
} else {
  writeFileSync(LLMS_PATH, llmsTxt, "utf8");
  writeFileSync(INDEX_PATH, apiIndexMd, "utf8");
  writeFileSync(MANIFEST_PATH, manifestJson, "utf8");
  console.log(`Updated docs/public/llms.txt, API-INDEX.md, manifest.json (OpenAPI: ${stats.openapiPathCount}, MCP: ${stats.mcpToolCount}).`);
}
