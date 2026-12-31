"use server";

// Server actions run only on the server; Next.js also rejects requests from
// other sites (CSRF). Still, treat every input as hostile.
import { redirect } from "next/navigation";
import { LOGIN_ERROR, loginSchema, parseEmailLinkHash, safeNextPath, TOO_MANY_TRIES } from "@/lib/auth/login";
import { mayTryEmailLink, mayTryLogin } from "@/lib/auth/login-limit";
import { supabaseAuth } from "@/lib/supabase/auth";
import { supabaseAdmin } from "@/lib/supabase/server";

export type LoginState = { error?: string };

export async function signIn(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: LOGIN_ERROR };
  if (!(await mayTryLogin(parsed.data.email))) return { error: TOO_MANY_TRIES };

  const supabase = await supabaseAuth();
  const { data, error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error || !data.user) {
    // Error code only: never log emails or passwords.
    console.warn("login failed:", error?.code ?? "no user");
    return { error: error?.status === 429 ? TOO_MANY_TRIES : LOGIN_ERROR };
  }

  // A valid Auth account that isn't staff: log it straight out again, with
  // the same message, so the form doesn't reveal which accounts exist.
  const { data: staff } = await supabaseAdmin().from("staff").select("id").eq("id", data.user.id).maybeSingle();
  if (!staff) {
    await supabase.auth.signOut();
    console.warn("login refused: account has no staff row");
    return { error: LOGIN_ERROR };
  }

  redirect(safeNextPath(formData.get("next")));
}

/**
 * The button behind the link in the alert email. Swaps the one-time code for a
 * session, for compliance officers only. If the code is old or used, the case
 * page still opens, and asks anyone who isn't signed in for their password.
 */
export async function signInFromEmail(hash: string): Promise<void> {
  const link = parseEmailLinkHash(hash);
  if (!link) redirect("/login");
  // Too many: leave the code alone. The case page asks for the password instead.
  if (!(await mayTryEmailLink())) redirect(`/review/${link.caseId}`);

  const supabase = await supabaseAuth();
  const { data, error } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: link.code });
  if (error || !data.user) {
    console.warn("email sign-in failed:", error?.code ?? "no user");
  } else {
    const { data: staff } = await supabaseAdmin().from("staff").select("role").eq("id", data.user.id).maybeSingle();
    if (staff?.role !== "compliance_officer") {
      // "local": end only this new session, not the person's other devices.
      await supabase.auth.signOut({ scope: "local" });
      console.warn("email sign-in refused: not a compliance officer");
    }
  }
  redirect(`/review/${link.caseId}`);
}

export async function signOut() {
  const supabase = await supabaseAuth();
  await supabase.auth.signOut();
  redirect("/login");
}
