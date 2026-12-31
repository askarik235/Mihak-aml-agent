// Checks from your laptop that the server key can reach every Mihak table
// and the private ID bucket. Prints table names and row counts only, never
// data or keys.  Run:  npm run db:check
import { createClient } from "@supabase/supabase-js";

const TABLES = ["shops", "staff", "customers", "cases", "payments", "id_documents",
  "screenings", "decisions", "reviews", "reports", "audit_log",
  "ai_reviews", "holds", "ai_steps", "ai_questions", "customer_links",
  "officer_questions", "officer_question_steps", "memories", "memory_uses"];
const DEMO_SHOP = "00000000-0000-4000-8000-000000000001";

const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
  console.error("Missing SUPABASE_URL or SUPABASE_SECRET_KEY (see .env.example)");
  process.exit(1);
}
const db = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

let failed = false;
for (const t of TABLES) {
  // Not a "head" request: for a missing table that returns no error at all,
  // which would make this check pass for tables that don't exist.
  const { data, count, error } = await db.from(t).select("*", { count: "exact" }).limit(1);
  const ok = !error && Array.isArray(data) && typeof count === "number";
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${t.padEnd(13)} ${ok ? `${count} rows` : (error?.message ?? "no answer")}`);
}

const { data: bucket, error } = await db.storage.getBucket("id-images");
const bucketOk = !error && bucket.public === false
  && JSON.stringify(bucket.allowed_mime_types) === '["application/octet-stream"]';
if (!bucketOk) failed = true;
console.log(`${bucketOk ? "ok  " : "FAIL"} bucket id-images ${error ? error.message : `public=${bucket.public}, types=${bucket.allowed_mime_types}`}`);

// The demo shop's audit chain must verify (read-only check).
const { data: chain, error: chainError } = await db.rpc("verify_audit_chain", { p_shop_id: DEMO_SHOP });
const chainOk = !chainError && Array.isArray(chain) && chain[0]?.ok === true;
if (!chainOk) failed = true;
console.log(`${chainOk ? "ok  " : "FAIL"} audit chain (demo shop) ${chainError ? chainError.message : `${chain?.[0]?.events} events`}`);

// A direct write must be refused: only append_audit() may write. The row is
// also invalid on purpose, so even a permission mistake would store nothing.
const { error: insertError } = await db.from("audit_log").insert({
  shop_id: DEMO_SHOP, seq: 999999999, actor: "system", event: "case_closed",
  created_at: new Date().toISOString(), prev_hash: "x", hash: "x",
});
const refused = insertError?.code === "42501"; // permission denied
if (!refused) failed = true;
console.log(`${refused ? "ok  " : "FAIL"} direct audit_log write refused ${refused ? "" : `(got: ${insertError?.message ?? "no error!"})`}`);

process.exit(failed ? 1 : 0);
