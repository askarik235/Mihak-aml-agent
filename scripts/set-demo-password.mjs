// Sets a new password for one of the demo logins (…@mihak.test), for when
// it's forgotten. Those addresses receive no email, so Supabase's "reset
// password" mail can't help. Run it in your OWN terminal:
//   npm run demo:password -- cashier@mihak.test
// The password is typed hidden: it never appears on screen, in a file or in
// the shell history.
import { createClient } from "@supabase/supabase-js";
import { askNewPassword } from "./ask-hidden.mjs";

const email = (process.argv[2] ?? "").trim().toLowerCase();
// Only the made-up demo accounts: this script must never be a way to take
// over a real person's login.
if (!/^[a-z0-9._-]+@mihak\.test$/.test(email)) {
  console.error("Usage: npm run demo:password -- cashier@mihak.test   (demo accounts only)");
  process.exit(1);
}

const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
  console.error("Missing SUPABASE_URL or SUPABASE_SECRET_KEY in .env.local");
  process.exit(1);
}
const db = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { data, error } = await db.auth.admin.listUsers({ perPage: 1000 });
if (error) {
  console.error("Could not list users:", error.message);
  process.exit(1);
}
const user = data.users.find((u) => u.email?.toLowerCase() === email);
if (!user) {
  console.error(`No login ${email} in Supabase (Authentication > Users).`);
  process.exit(1);
}

if (!process.stdin.isTTY) {
  console.error("Found the account. Run this in your own terminal to type the new password.");
  process.exit(1);
}

const password = await askNewPassword(`New password for ${email} (hidden): `);
if (password === null) process.exit(1);

const { error: updateError } = await db.auth.admin.updateUserById(user.id, { password });
if (updateError) {
  console.error("Supabase refused:", updateError.message);
  process.exit(1);
}
console.log(`Done. Log in as ${email} with the new password.`);
