export const THEME_KEY = "aliasmode.shell.theme";

export type ThemeChoice =
  | "system"
  | "light"
  | "linear-dark"
  | "linear-light"
  | "soft-dark"
  | "midnight"
  | "pure-snow"
  | "nordic-mist"
  | "sage-zen"
  | "warm-paper"
  | "graphite-mono"
  | "dark"
  | "midnight-slate"
  | "nord-night"
  | "forest-night"
  | "oled-black";

const VALID_THEMES: ReadonlySet<string> = new Set<ThemeChoice>([
  "system",
  "light",
  "linear-dark",
  "linear-light",
  "soft-dark",
  "midnight",
  "pure-snow",
  "nordic-mist",
  "sage-zen",
  "warm-paper",
  "graphite-mono",
  "dark",
  "midnight-slate",
  "nord-night",
  "forest-night",
  "oled-black",
]);

function validTheme(value: string | null | undefined): value is ThemeChoice {
  return typeof value === "string" && VALID_THEMES.has(value);
}

export function readThemeChoice(cookieHeader: string, stored: string | null): ThemeChoice {
  const prefix = `${THEME_KEY}=`;
  for (const part of cookieHeader.split(";")) {
    const cookie = part.trim();
    if (!cookie.startsWith(prefix)) continue;
    const value = cookie.slice(prefix.length);
    if (validTheme(value)) return value;
  }
  // No stored choice (fresh install / invalid value): the design-token doc
  // names Linear Dark the recommended default. A stored choice always wins,
  // so existing users keep the theme they already picked.
  return validTheme(stored) ? stored : "linear-dark";
}

export function themeCookie(choice: ThemeChoice): string {
  return `${THEME_KEY}=${choice}; Path=/; Max-Age=31536000; SameSite=Strict`;
}
