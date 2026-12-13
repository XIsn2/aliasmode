import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runPlaywrightWorker } from "./playwright-runtime.ts";

export type SearchProviderSetupResult = {
  status: "already-default" | "configured";
  engine: string;
};

export type SearchProviderBootstrapOptions = {
  executablePath: string;
  executableSha256: string;
  userDataDir: string;
  endpoint: string;
};

type SearchEngineSummary = {
  default?: boolean;
  displayName?: string;
  keyword?: string;
  name?: string;
  url?: string;
};

const CONFIGURE_TIMEOUT_MS = 20_000;

/** Return the no-op result only when Baidu (www.baidu.com) is already the default. */
export function existingSearchProvider(
  engines: SearchEngineSummary[],
): SearchProviderSetupResult | null {
  const current = engines.find((engine) => engine.default);
  if (!current || !isBaidu(current)) return null;

  return {
    status: "already-default",
    engine: current.displayName || current.name || current.keyword || "百度",
  };
}

/** Configure Baidu (www.baidu.com) through a temporary page in the running managed browser. */
export async function ensureBaiduDefault(
  options: SearchProviderBootstrapOptions,
): Promise<SearchProviderSetupResult> {
  return runPlaywrightWorker<SearchProviderSetupResult>("search-provider", {
    executablePath: options.executablePath,
    executableSha256: options.executableSha256,
    userDataDir: options.userDataDir,
    endpoint: options.endpoint,
    connectTimeoutMs: CONFIGURE_TIMEOUT_MS,
  }, { timeoutMs: CONFIGURE_TIMEOUT_MS + 15_000 });
}

function isBaidu(engine: SearchEngineSummary): boolean {
  if (typeof engine.url !== "string") return false;
  try {
    const url = new URL(engine.url);
    return url.protocol === "https:"
      && (url.hostname === "www.baidu.com" || url.hostname === "baidu.com" || url.hostname.endsWith(".baidu.com"));
  } catch {
    return false;
  }
}

/** Return true when Chromium's persisted profile preferences already default to official HTTPS Baidu. */
export function isBaiduDefaultOnDisk(userDataDir: string): boolean {
  for (const rel of [join("Default", "Secure Preferences"), join("Default", "Preferences")]) {
    const file = join(userDataDir, rel);
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as any;
      const url =
        parsed?.default_search_provider_data?.template_url_data?.url
        ?? parsed?.default_search_provider_data?.mirrored_template_url_data?.url;
      if (isBaidu({ url })) return true;
    } catch {}
  }
  return false;
}
