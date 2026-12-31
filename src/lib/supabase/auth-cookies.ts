import type { CookieOptionsWithName } from "@supabase/ssr";

// Supabase's default leaves the session cookie readable by JavaScript, so a
// browser-side Supabase client can use it. Mihak has no browser client: all
// auth runs on the server. So the cookie is httpOnly, and a script injected
// into the page cannot read or steal the session.
// Shared by the proxy and the server client, which must agree exactly.
export const AUTH_COOKIE_OPTIONS: CookieOptionsWithName = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
};
