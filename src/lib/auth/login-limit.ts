import "server-only";

import { createHmac } from "node:crypto";
import { headers } from "next/headers";
import { serverEnv } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/server";

/**
 * May this visitor try another password? Counted in the database (migration
 * 0012), because our servers don't share memory. If the count itself breaks,
 * the answer is yes: Supabase still has its own limit, and a broken counter
 * must not lock a shop out of its own sales.
 */
export async function mayTryLogin(email: string): Promise<boolean> {
  // Vercel sets this header itself, so a visitor can't pretend to be another.
  const address = (await headers()).get("x-real-ip") ?? "unknown";
  const { error, data } = await supabaseAdmin().rpc("allow_login", {
    p_email_key: scramble(`email:${email.toLowerCase()}`),
    p_ip_key: scramble(`ip:${address}`),
  });
  if (error) console.error("login limit not working:", error.code);
  return error ? true : data === true;
}

/**
 * The same brake for the button in the alert email: 10 presses per address in
 * 15 minutes. Supabase counts wrong codes for our whole server, so without
 * this a stranger sending made-up codes could stop it working for every officer.
 */
export const mayTryEmailLink = () => mayTryLogin("email-link");

// With our key, so nobody who sees the table can work out the address again.
const scramble = (text: string) => createHmac("sha256", serverEnv().SUPABASE_SECRET_KEY).update(text).digest("hex");
