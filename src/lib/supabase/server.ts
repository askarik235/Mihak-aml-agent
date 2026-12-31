// Makes `next build` fail if any browser component imports this file, so the
// secret key (which bypasses RLS) can never be bundled into client code.
import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";

let client: SupabaseClient | undefined;

// One shared admin client per server instance. It acts as the backend, not as
// a logged-in user, so there is no session to store or refresh.
export function supabaseAdmin(): SupabaseClient {
  if (!client) {
    const { SUPABASE_URL, SUPABASE_SECRET_KEY } = serverEnv();
    client = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}
