import { NextResponse, type NextRequest } from "next/server";
import { authIsConfigured, SESSION_COOKIE, verifySessionToken } from "./auth";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function parseCookieValue(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      const raw = pair.slice(idx + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return undefined;
}

/**
 * Enforce Clipper access control and same-origin CSRF rules for API routes that bypass Next.js proxy
 * body buffering (such as multi-GB streaming uploads) as well as inside `proxy.ts`.
 */
export function authorizeApiRequest(request: Request | NextRequest): NextResponse | null {
  if (!authIsConfigured()) {
    return NextResponse.json(
      { error: "Clipper access control is not configured. Set CLIPPER_ACCESS_PASSWORD and CLIPPER_AUTH_SECRET." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const requestUrl = "nextUrl" in request ? request.nextUrl : new URL(request.url);

  if (MUTATING_METHODS.has(request.method.toUpperCase())) {
    const origin = request.headers.get("origin");
    const fetchSite = request.headers.get("sec-fetch-site");
    if ((origin && origin !== requestUrl.origin) || fetchSite === "cross-site") {
      return NextResponse.json(
        { error: "Cross-origin requests are not allowed." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  const token =
    "cookies" in request && typeof request.cookies?.get === "function"
      ? request.cookies.get(SESSION_COOKIE)?.value
      : parseCookieValue(request.headers.get("cookie"), SESSION_COOKIE);

  if (!verifySessionToken(token)) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  return null;
}
