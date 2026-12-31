import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";
import { toStaffSession, type StaffSession } from "@/lib/auth/login";
import { supabaseAuth } from "@/lib/supabase/auth";
import { supabaseAdmin } from "@/lib/supabase/server";

/**
 * Who is logged in, or null. The real check behind every page and server
 * action ("Data Access Layer"): verifies the session token on the server,
 * then requires a staff row. An Auth account without one gets nothing.
 * The shop always comes from here, never from the browser.
 */
export const getStaff = cache(async (): Promise<StaffSession | null> => {
  const supabase = await supabaseAuth();
  const { data, error } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (error || !userId) return null;

  const { data: row, error: dbError } = await supabaseAdmin()
    .from("staff")
    .select("id, shop_id, display_name, role, shops(name)")
    .eq("id", userId)
    .maybeSingle();
  if (dbError) throw new Error("Staff lookup failed");
  return row ? toStaffSession(row) : null;
});

/** Like getStaff(), but sends anyone who isn't logged-in staff to /login. */
export async function requireStaff(): Promise<StaffSession> {
  const staff = await getStaff();
  if (!staff) redirect("/login");
  return staff;
}
