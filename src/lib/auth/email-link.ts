import "server-only";

import { emailLinkHash } from "@/lib/auth/login";
import { supabaseAdmin } from "@/lib/supabase/server";

/**
 * Where the alert email sends the officer. Normally a page that signs them in
 * with a one-time code from Supabase (works once, expires, and a newer one
 * replaces it). If a code can't be made, the plain case page, which asks for
 * the password: the alert itself must always go out.
 */
export async function officerLink(caseId: string, appUrl: string): Promise<{ url: string; signsIn: boolean }> {
  try {
    const code = await oneTimeCode(caseId);
    // After the "#", so browsers never send the code to a server just by
    // opening the link: it can't end up in request logs.
    if (code) {
      return { url: new URL(`/login/email#${emailLinkHash(caseId, code)}`, appUrl).toString(), signsIn: true };
    }
  } catch (err) {
    console.error("Making the sign-in link failed:", err instanceof Error ? err.message : "unknown");
  }
  return { url: new URL(`/review/${caseId}`, appUrl).toString(), signsIn: false };
}

async function oneTimeCode(caseId: string): Promise<string | null> {
  const db = supabaseAdmin();
  const { data: row, error } = await db.from("cases").select("shop_id").eq("id", caseId).single();
  if (error) throw new Error(`case lookup ${error.code}`);
  const { data: officers, error: staffError } = await db
    .from("staff")
    .select("id")
    .eq("shop_id", row.shop_id)
    .eq("role", "compliance_officer")
    .limit(2);
  if (staffError) throw new Error(`officer lookup ${staffError.code}`);
  // There is one alert address, so with several officers we can't know whose
  // inbox it is. Never guess who to sign in as.
  if (officers.length !== 1) return null;

  const { data: account, error: userError } = await db.auth.admin.getUserById(officers[0].id);
  if (userError || !account.user.email) throw new Error(`account lookup ${userError?.code ?? "no email"}`);
  const { data: link, error: linkError } = await db.auth.admin.generateLink({
    type: "magiclink",
    email: account.user.email,
  });
  if (linkError) throw new Error(`generate ${linkError.code}`);
  return link.properties.hashed_token;
}
