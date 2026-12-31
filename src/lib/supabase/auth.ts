import "server-only";

import { createServerClient } from "@supabase/ssr";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { serverEnv } from "@/lib/env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/auth-cookies";

/**
 * Supabase client acting as the logged-in staff member, for login, logout
 * and reading the session. A new one per request (never shared), as
 * @supabase/ssr requires. Data access uses supabaseAdmin(), always filtered
 * by the shop from requireStaff().
 */
export async function supabaseAuth() {
  // Nothing below may run ahead of a real request (build or prefetch):
  // sessions are per-visitor, checking expiry reads the clock, and the build
  // must not need real keys. cookies() alone isn't enough, because with
  // partialPrefetching it can also resolve while prefetching.
  await io();
  const store = await cookies();
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = serverEnv();
  return createServerClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => store.getAll(),
      setAll(toSet) {
        try {
          for (const { name, value, options } of toSet) store.set(name, value, options);
        } catch {
          // Server Components may not set cookies. That's fine: the proxy
          // refreshes the session on every request.
        }
      },
    },
  });
}
