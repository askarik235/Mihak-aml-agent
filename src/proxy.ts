// Runs before every page request (Next.js 16 "proxy", formerly middleware).
// Two cheap jobs only:
//   1. Refresh the Supabase session cookie (@supabase/ssr needs this).
//   2. Send visitors without a session to /login.
// It is a first filter, not the security check: every page and server action
// still calls requireStaff(), which also requires a staff row.
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { serverEnv } from "@/lib/env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/auth-cookies";

const PUBLIC_PATHS = ["/login"];

export async function proxy(request: NextRequest) {
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = serverEnv();
  let response = NextResponse.next({ request });

  const supabase = createServerClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(toSet, headers) {
        // Refreshed tokens go to both the page being rendered (request) and
        // the browser (response). Headers stop CDNs caching a session.
        for (const { name, value } of toSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      },
    },
  });

  // A forged token (e.g. one without a signature) makes this throw: not signed in.
  const data = await supabase.auth.getClaims().then((r) => r.data, () => null);
  const loggedIn = Boolean(data?.claims?.sub);
  const path = request.nextUrl.pathname;
  const isPublic = PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

  if (!loggedIn && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = path === "/" ? "" : `?next=${encodeURIComponent(path + request.nextUrl.search)}`;
    return withCookies(NextResponse.redirect(url), response);
  }
  if (loggedIn && path === "/login") {
    return withCookies(NextResponse.redirect(new URL("/", request.url)), response);
  }
  // Customer details stay out of the browser's own storage: shop computers are
  // shared, and "Back" after logging out must not bring a page up again.
  if (!isPublic) response.headers.set("Cache-Control", "private, no-store");
  return response;
}

// A redirect is a new response: carry over any refreshed session cookies.
function withCookies(target: NextResponse, source: NextResponse) {
  for (const cookie of source.cookies.getAll()) target.cookies.set(cookie);
  return target;
}

export const config = {
  // Not for API routes (tools authenticate with their own secret header,
  // /api/health is public) or static files (ocr/ = the scanner's model files).
  matcher: ["/((?!api/|_next/static|_next/image|ocr/|favicon.ico|icon.svg).*)"],
};
