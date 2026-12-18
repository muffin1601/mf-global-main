/**
 * Only same-site, path-only redirect targets are allowed. A prefix check such as
 * `startsWith("/") && !startsWith("//")` is NOT enough: `/\evil.com` and
 * `/<TAB>/evil.com` are normalised by URL parsers into off-site URLs.
 */
export function safeNextPath(next: string | null | undefined, fallback: string): string {
  if (!next) return fallback;
  let decoded = next;
  try { decoded = decodeURIComponent(next); } catch { return fallback; }
  for (const candidate of [next, decoded]) {
    if (!candidate.startsWith("/") || candidate.startsWith("//")) return fallback;
    if (/[\\\u0000-\u001f\u007f]/.test(candidate)) return fallback; // backslash, tab, CR/LF, control chars
  }
  try {
    const base = "http://internal.invalid";
    const url = new URL(next, base);
    if (url.origin !== base || !url.pathname.startsWith("/") || url.pathname.startsWith("//")) return fallback;
    return `${url.pathname}${url.search}`;
  } catch {
    return fallback;
  }
}

export const RECOVERY_COOKIE = "pw_recovery";

/**
 * The origin users actually reach the app on. Behind a reverse proxy (Hostinger/nginx -> next start on
 * :3200) `request.url` is the internal address, so redirects built from it send browsers to localhost.
 * Prefers NEXT_PUBLIC_APP_URL, then the proxy's forwarded host, then the request itself.
 */
export function publicOrigin(request: Request): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL;
  if (configured) {
    try {
      const origin = new URL(configured).origin;
      if (process.env.NODE_ENV !== "production" || !/\/\/(localhost|127\.0\.0\.1)(:|$)/.test(origin)) return origin;
    } catch { /* fall through */ }
  }
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (host && !/^(localhost|127\.0\.0\.1)(:|$)/.test(host)) {
    const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? "https";
    return `${proto}://${host}`;
  }
  return new URL(request.url).origin;
}
