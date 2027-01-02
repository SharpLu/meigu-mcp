// Per-user key extraction + resolution for MCP requests. Kept separate from
// index.ts so it can be unit-tested without importing the Worker/MCP runtime.

/**
 * The key in an Authorization header. People also paste it without "Bearer", or type "Bearer" into a field that adds
 * it again ("Bearer Bearer ko_..."): both are read, because nothing else could have been meant.
 */
const bearerKey = (req: Request): string | undefined =>
  /^(?:Bearer\s+)*((?:mg|ko)_\S+)$/i.exec(req.headers.get("Authorization")?.trim() ?? "")?.[1];

const isKey = (v: string | null | undefined): boolean => /^(?:mg|ko)_/.test(v ?? "");

/** The first key header that carries a meigu.io key (ko_live_... today; mg_ is read too, for when the API issues it). */
function headerKey(req: Request): string | undefined {
  for (const name of ["x-meigu-api-key", "x-ko-api-key", "x-api-key"]) {
    const value = req.headers.get(name);
    if (isKey(value)) return value!.trim();
  }
  return undefined;
}

/**
 * Pull a caller-supplied meigu.io API key from the request, in priority order:
 *   1. Authorization: Bearer ko_...
 *   2. x-meigu-api-key: ko_... (formerly x-ko-api-key, still accepted), or x-api-key
 *   3. ?api_key= / ?key= query param (DISCOURAGED -- see keyTransport(); still
 *      read for whoever has it there; no page or guide of ours suggests it)
 * Returns undefined when none is present.
 */
export function extractUserKey(req: Request): string | undefined {
  const auth = bearerKey(req);
  if (auth) return auth;
  const xkey = headerKey(req);
  if (xkey) return xkey;
  const sp = new URL(req.url).searchParams;
  const qp = sp.get("api_key") || sp.get("key");
  if (isKey(qp)) return qp!.trim();
  return undefined;
}

/**
 * Which transport carried the API key. A key in a URL query param leaks into
 * browser history, Referer headers, and proxy/CDN access logs, so we keep
 * supporting it (some MCP clients can't set headers) but surface a warning
 * header instead of silently accepting it. Header transports are preferred.
 */
export function keyTransport(req: Request): "header" | "query" | "none" {
  if (bearerKey(req) || headerKey(req)) return "header";
  const sp = new URL(req.url).searchParams;
  const qp = sp.get("api_key") || sp.get("key");
  if (isKey(qp)) return "query";
  return "none";
}

/** Something was put where a key goes (a header or the address), whatever it is. */
export function sentSomething(req: Request): boolean {
  const sp = new URL(req.url).searchParams;
  return ["Authorization", "x-meigu-api-key", "x-ko-api-key", "x-api-key"].some((n) => req.headers.get(n)?.trim()) || Boolean(sp.get("api_key") || sp.get("key"));
}
