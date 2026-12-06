import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import spawn from "cross-spawn";

export type SetupClient =
  | "claude"
  | "claude-desktop"
  | "codex"
  | "cursor"
  | "cline"
  | "openclaw"
  | "hermes";

export const DEFAULT_SETUP_CLIENTS: SetupClient[] = ["claude", "codex", "openclaw", "hermes"];
export const ALL_SETUP_CLIENTS: SetupClient[] = [
  "cursor",
  "claude-desktop",
  "claude",
  "codex",
  "cline",
  "openclaw",
  "hermes",
];

export interface CommandResult {
  found: boolean;
  code: number;
}

export type CommandRunner = (command: string, args: string[], input?: string) => Promise<CommandResult>;

const CLIENTS: Record<"claude" | "codex" | "openclaw" | "hermes", {
  command: string;
  remove: string[];
  add: (command: string, args: string[]) => string[];
  input?: string;
}> = {
  claude: {
    command: "claude",
    remove: ["mcp", "remove", "mlionix", "--scope", "user"],
    add: (command, args) => ["mcp", "add", "--scope", "user", "mlionix", "--", command, ...args],
  },
  codex: {
    command: "codex",
    remove: ["mcp", "remove", "mlionix"],
    add: (command, args) => ["mcp", "add", "mlionix", "--", command, ...args],
  },
  openclaw: {
    command: "openclaw",
    remove: ["mcp", "unset", "mlionix"],
    add: (command, args) => [
      "mcp", "add", "mlionix", "--command", command,
      ...args.flatMap((arg) => ["--arg", arg]),
    ],
  },
  hermes: {
    command: "hermes",
    remove: ["mcp", "remove", "mlionix"],
    add: (command, args) => ["mcp", "add", "mlionix", "--command", command, "--args", ...args],
    input: "y\n",
  },
};

export function fileClientConfigPath(client: "cursor" | "claude-desktop" | "cline"): string {
  const home = homedir();
  const appData = process.env.APPDATA || join(home, "AppData", "Roaming");
  if (client === "cursor") return join(home, ".cursor", "mcp.json");
  if (client === "claude-desktop") {
    return process.platform === "win32"
      ? join(appData, "Claude", "claude_desktop_config.json")
      : join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  }
  return join(appData, "Code", "User", "globalStorage", "saoudrizwan.claude-dev", "settings", "cline_mcp_settings.json");
}

function mergeMcpJsonConfig(raw: string, command: string, args: string[]): string {
  let root: Record<string, any> = {};
  if (raw.trim()) {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      root = parsed;
    }
  }
  const servers = root.mcpServers && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)
    ? { ...root.mcpServers }
    : {};
  servers.mlionix = { command, args };
  return `${JSON.stringify({ ...root, mcpServers: servers }, null, 2)}\n`;
}

export const defaultCommandRunner: CommandRunner = async (command, args, input) => {
  return await new Promise((resolve) => {
    const child = spawn(command, args, {
      windowsHide: true,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      shell: false,
    });
    if (input !== undefined) child.stdin?.end(input);
    child.stdout?.on("data", () => {});
    child.stderr?.on("data", () => {});
    child.once("error", (error: NodeJS.ErrnoException) => {
      resolve({ found: error.code !== "ENOENT", code: 1 });
    });
    child.once("exit", (code) => resolve({ found: true, code: code ?? 1 }));
  });
};

export async function configureClients(options: {
  helper: string;
  command?: string;
  args?: string[];
  clients?: SetupClient[];
  dryRun?: boolean;
  run?: CommandRunner;
}) {
  const run = options.run ?? defaultCommandRunner;
  const command = options.command ?? options.helper;
  const commandArgs = options.args ?? ["serve"];
  const clients = options.clients ?? DEFAULT_SETUP_CLIENTS;
  const dryRun = options.dryRun === true;
  const statuses: Array<{
    client: SetupClient;
    status: "configured" | "not_installed" | "failed" | "dry_run";
    restartRequired: boolean;
    reason?: "command_not_found" | "registration_failed" | "invalid_config_json";
    targetPath?: string;
    previewJson?: string;
  }> = [];

  for (const client of clients) {
    if (client === "cursor" || client === "claude-desktop" || client === "cline") {
      const targetPath = fileClientConfigPath(client);
      try {
        const existingRaw = existsSync(targetPath) ? readFileSync(targetPath, "utf8") : "";
        const merged = mergeMcpJsonConfig(existingRaw, command, commandArgs);
        if (dryRun) {
          statuses.push({
            client,
            status: "dry_run",
            restartRequired: false,
            targetPath,
            previewJson: merged,
          });
          continue;
        }
        mkdirSync(dirname(targetPath), { recursive: true });
        writeFileSync(targetPath, merged, "utf8");
        statuses.push({
          client,
          status: "configured",
          restartRequired: true,
          targetPath,
          previewJson: merged,
        });
      } catch {
        statuses.push({
          client,
          status: "failed",
          restartRequired: false,
          reason: "invalid_config_json",
          targetPath,
        });
      }
      continue;
    }

    const config = CLIENTS[client];
    const detected = await run(config.command, ["--version"]);
    if (!detected.found) {
      statuses.push({
        client,
        status: "not_installed",
        restartRequired: false,
        reason: "command_not_found",
      });
      continue;
    }
    if (dryRun) {
      statuses.push({
        client,
        status: "dry_run",
        restartRequired: false,
        previewJson: JSON.stringify({ command: config.command, args: config.add(command, commandArgs) }, null, 2),
      });
      continue;
    }
    await run(config.command, config.remove, config.input);
    const added = await run(config.command, config.add(command, commandArgs), config.input);
    statuses.push({
      client,
      status: added.code === 0 ? "configured" : "failed",
      restartRequired: added.code === 0,
      ...(added.code === 0 ? {} : { reason: "registration_failed" as const }),
    });
  }

  return {
    helper: options.helper,
    dryRun,
    mcp: { command, args: commandArgs },
    clients: statuses,
    generic: {
      mcpServers: {
        mlionix: {
          command,
          args: commandArgs,
        },
      },
    },
  };
}
