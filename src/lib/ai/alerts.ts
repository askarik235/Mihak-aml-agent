import "server-only";

import { officerLink } from "@/lib/auth/email-link";
import { alertEnv } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/server";

/**
 * Emails the compliance officer that a sale waits for them. The email holds a
 * link only: no name, amount or result, because email leaves our systems.
 * The link signs the officer in, so ALERT_EMAIL must be their own inbox.
 * Claimed in the database first, so one check never sends two emails. If the
 * send then fails, the Reviews badge on the dashboard still shows the case.
 */
export async function alertOfficer(aiReviewId: string, caseId: string): Promise<void> {
  const env = alertEnv();
  if (!env) return;
  const { data: claimed, error } = await supabaseAdmin().rpc("claim_alert", {
    p_ai_review_id: aiReviewId,
    p_channel: "email",
  });
  if (error) return console.error(`Claiming the alert failed: ${error.code}`);
  if (!claimed) return;

  const link = await officerLink(caseId, env.APP_URL);
  const linkNote = link.signsIn ? "This link signs you in, works once and expires soon. Please don't forward it.\n\n" : "";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "Mihak <onboarding@resend.dev>",
      to: [env.ALERT_EMAIL],
      subject: "Mihak: a sale is waiting for your review",
      text: `A sale at your shop is paused until you review it.\n\nOpen it in Mihak: ${link.url}\n\n${linkNote}For privacy, this email contains no customer details.`,
    }),
  });
  if (!res.ok) console.error(`Sending the alert email failed: ${res.status}`);
}
