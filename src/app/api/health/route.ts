import { connection } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";

// Anyone can call this, so many calls in a row share one database answer.
const REUSE_MS = 10_000;
let last: { at: number; db: "ok" | "error" } | undefined;

// Public liveness check. Reports which Vercel region served the request and
// whether the database is reachable. Deliberately returns no secrets,
// versions or error details: anyone can call it.
export async function GET() {
  // Without this, Next.js 16 (Cache Components) would prerender the response
  // at build time and report the build machine's region instead.
  await connection();

  return Response.json({
    status: "ok",
    region: process.env.VERCEL_REGION ?? "local",
    db: await checkDatabase(),
  });
}

// Listing storage buckets needs the secret key and touches no customer data,
// so it proves URL + key + network without reading anything sensitive.
async function checkDatabase(): Promise<"ok" | "error"> {
  if (last && Date.now() - last.at < REUSE_MS) return last.db;
  const db = await askDatabase();
  last = { at: Date.now(), db };
  return db;
}

async function askDatabase(): Promise<"ok" | "error"> {
  try {
    const { error } = await supabaseAdmin().storage.listBuckets();
    if (error) throw error;
    return "ok";
  } catch (err) {
    // Details go to the server log (Vercel > Logs), never to the response.
    console.error("health: database check failed:", err instanceof Error ? err.message : err);
    return "error";
  }
}
