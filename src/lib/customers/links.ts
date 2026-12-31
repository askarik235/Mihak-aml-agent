import "server-only";

import { z } from "zod";
import { samePersonLikely } from "@/lib/ai/connected";
import { supabaseAdmin } from "@/lib/supabase/server";

// One person, two passports. Code finds the look-alikes, a compliance officer
// says whether it is one person (migration 0009), and the normal cash rule then
// counts both passports together. The AI has no part in this file on purpose.

export type PersonMatch = {
  customerId: string;
  fullName: string;
  dateOfBirth: string;
  nationality: string;
  documentNumber: string;
  expiryDate: string;
  cashFils: number; // cash on that passport inside this sale's counting window
  answer: { same: boolean; by: string; at: string } | null;
};

const docsSchema = z.array(
  z.object({
    customer_id: z.uuid(),
    full_name: z.string(),
    date_of_birth: z.string(),
    nationality: z.string(),
    document_number: z.string(),
    expiry_date: z.string(),
    customers: z.object({
      cases: z.array(
        z.object({
          payments: z.array(
            z.object({ amount_fils: z.number().int(), method: z.string(), paid_at: z.string(), voided_at: z.string().nullable() }),
          ),
        }),
      ),
    }),
  }),
);

const answersSchema = z.array(
  z.object({
    customer_a: z.uuid(),
    customer_b: z.uuid(),
    same_person: z.boolean(),
    answered_at: z.string(),
    staff: z.object({ display_name: z.string() }).nullable(),
  }),
);

/** Other customers of the shop who look like this one, with the officer's answer if there is one. */
export async function getPersonMatches(input: {
  shopId: string;
  customer: { id: string; fullName: string; dateOfBirth: string };
  countedUntil: string; // this sale's newest payment
  windowDays: number;
}): Promise<PersonMatch[]> {
  const { shopId, customer } = input;
  const id = z.uuid().parse(customer.id); // goes into a filter string below
  const db = supabaseAdmin();
  const [docs, answers] = await Promise.all([
    db
      .from("id_documents")
      .select(
        `customer_id, full_name, date_of_birth, nationality, document_number, expiry_date, created_at,
         customers!inner(shop_id, cases(payments(amount_fils, method, paid_at, voided_at)))`,
      )
      .eq("customers.shop_id", shopId)
      .eq("date_of_birth", customer.dateOfBirth)
      .neq("customer_id", id)
      .order("created_at", { ascending: false })
      .limit(200),
    db
      .from("customer_links")
      .select("customer_a, customer_b, same_person, answered_at, staff(display_name)")
      .eq("shop_id", shopId)
      .or(`customer_a.eq.${id},customer_b.eq.${id}`)
      .order("id", { ascending: false }),
  ]);
  if (docs.error) throw new Error(`Look-alike lookup failed: ${docs.error.code}`);
  if (answers.error) throw new Error(`Link lookup failed: ${answers.error.code}`);

  // Newest first, so the first answer about someone is the one that counts.
  const answered = new Map<string, PersonMatch["answer"]>();
  for (const a of answersSchema.parse(answers.data)) {
    const other = a.customer_a === id ? a.customer_b : a.customer_a;
    if (!answered.has(other)) {
      answered.set(other, { same: a.same_person, by: a.staff?.display_name ?? "an officer", at: a.answered_at });
    }
  }

  const until = Date.parse(input.countedUntil);
  const from = until - input.windowDays * 24 * 60 * 60 * 1000;
  const matches = new Map<string, PersonMatch>();
  for (const d of docsSchema.parse(docs.data)) {
    if (matches.has(d.customer_id)) continue; // their newest passport upload is enough
    const answer = answered.get(d.customer_id) ?? null;
    const alike = samePersonLikely(
      { full_name: customer.fullName, date_of_birth: customer.dateOfBirth },
      { full_name: d.full_name, date_of_birth: d.date_of_birth },
    );
    if (!answer && !alike) continue;
    matches.set(d.customer_id, {
      customerId: d.customer_id,
      fullName: d.full_name,
      dateOfBirth: d.date_of_birth,
      nationality: d.nationality,
      documentNumber: d.document_number,
      expiryDate: d.expiry_date,
      cashFils: d.customers.cases
        .flatMap((c) => c.payments)
        .filter((p) => p.method === "cash" && !p.voided_at && Date.parse(p.paid_at) >= from && Date.parse(p.paid_at) <= until)
        .reduce((sum, p) => sum + p.amount_fils, 0),
      answer,
    });
  }
  return [...matches.values()];
}

export type AnswerResult = "SAVED" | "NOT_AN_OFFICER" | "ALREADY_REVIEWED" | "NOT_OPEN" | "AI_STILL_REVIEWING";

/** Saves the officer's answer. The caller then runs the checks again: the count changed. */
export async function answerSamePerson(input: {
  officerId: string;
  caseId: string;
  otherCustomerId: string;
  same: boolean;
}): Promise<AnswerResult> {
  const { error } = await supabaseAdmin().rpc("answer_same_person", {
    p_officer_id: input.officerId,
    p_case_id: input.caseId,
    p_other_customer_id: input.otherCustomerId,
    p_same_person: input.same,
  });
  if (!error) return "SAVED";
  if (error.code === "MH005") return "ALREADY_REVIEWED";
  if (error.code === "MH008") return "NOT_OPEN";
  if (error.code === "MH009") return "NOT_AN_OFFICER";
  if (error.code === "MH012") return "AI_STILL_REVIEWING";
  throw new Error(`Saving the answer failed: ${error.code}`);
}
