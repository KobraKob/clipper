import { NextRequest, NextResponse } from "next/server";
import { authIsConfigured, SESSION_COOKIE, verifySessionToken } from "./lib/auth";
import { authorizeApiRequest } from "./lib/requestAuth";

const PUBLIC_PATHS = new Set(["/login", "/api/auth/login"]);

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (
    PUBLIC_PATHS.has(pathname) ||
    pathname.startsWith("/_next/") ||
    pathname === "/favicon.ico" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml"
  ) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return authorizeApiRequest(request) ?? NextResponse.next();
  }

  if (!authIsConfigured()) {
    return NextResponse.redirect(new URL("/login?setup=required", request.url));
  }

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!verifySessionToken(token)) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  // Exclude streaming upload routes from proxy body cloning (10MB default truncation / RAM buffer);
  // `/api/upload` and `/api/upload/soundtrack` enforce `authorizeApiRequest` directly in their handlers.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/upload).*)"],
};
