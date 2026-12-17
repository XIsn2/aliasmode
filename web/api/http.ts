/** Never leak an HTML fallback into a raw JSON.parse SyntaxError. A dashboard
 * bundle and its local server can briefly differ after an update/restart. */
export async function apiJson(response: Response, path: string): Promise<any> {
  const text = await response.text();
  try {
    return text.trim() ? JSON.parse(text) : {};
  } catch {
    const contentType = response.headers.get("content-type") || "unknown content type";
    const guidance = response.status >= 500
      ? "The local server failed before it could return JSON; check mlionix.log, restart MlioNix, then reload this page."
      : "The dashboard and local server may be on different versions; stop MlioNix, update it, restart it, then reload this page.";
    throw new Error(
      `MlioNix API ${path} returned non-JSON (${response.status}, ${contentType}). ` +
      guidance,
    );
  }
}

