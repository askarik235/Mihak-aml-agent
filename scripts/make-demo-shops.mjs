// Makes new, empty demo shops for rehearsing and recording. Mihak remembers
// every customer of a shop, and its records can't be deleted, so a clean take
// needs a new shop. Each gets its own Rashid (cashier) and Fatima (officer):
//   rashid1@mihak.test / fatima1@mihak.test, rashid2@..., and so on.
// Run it in your OWN terminal; the number is how many shops to add:
//   npm run demo:shops -- 5
// It only adds. Existing shops and logins are never changed.
import { createClient } from "@supabase/supabase-js";
import { askNewPassword } from "./ask-hidden.mjs";

// Printed on the cash report, so it must look the same in every take.
const SHOP_NAME = "Demo Gold Shop";
const PEOPLE = [
  { login: "rashid", display_name: "Rashid", role: "staff" },
  { login: "fatima", display_name: "Fatima", role: "compliance_officer" },
];

const count = Number(process.argv[2] ?? 1);
if (!Number.isInteger(count) || count < 1 || count > 10) {
  console.error("Usage: npm run demo:shops -- 5   (1 to 10 shops)");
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
const used = data.users.map((u) => Number(/^(?:rashid|fatima)(\d+)@mihak\.test$/i.exec(u.email ?? "")?.[1] ?? 0));
const first = Math.max(0, ...used) + 1;
const numbers = Array.from({ length: count }, (_, i) => first + i);
console.log(`New shops: ${numbers.join(", ")}. Each gets the logins rashidN@mihak.test and fatimaN@mihak.test.`);

if (!process.stdin.isTTY) {
  console.error("Run this in your own terminal to type the password. Nothing changed.");
  process.exit(1);
}
const password = await askNewPassword("One password for all the new logins (hidden, 12 characters or more): ");
if (password === null) process.exit(1);

for (const n of numbers) {
  const problem = await makeShop(n);
  if (problem) {
    console.error(`Shop ${n} was not made: ${problem}`);
    console.error(n > first ? "The shops listed as ready are fine. Run the command again for the rest." : "No shop was added.");
    process.exit(1);
  }
  console.log(`Shop ${n} is ready: rashid${n}@mihak.test and fatima${n}@mihak.test`);
}
console.log("Done.");
process.exit(0); // otherwise the waiting keyboard can keep the script open

/** Makes one whole shop, or takes back its own parts and returns what went wrong. */
async function makeShop(n) {
  const users = [];
  const { data: shop, error: shopError } = await db.from("shops").insert({ name: SHOP_NAME }).select("id").single();
  if (shopError) return shopError.message;

  const undo = async (why) => {
    const results = [];
    for (const id of users) results.push(await db.auth.admin.deleteUser(id));
    results.push(await db.from("shops").delete().eq("id", shop.id));
    return results.some((r) => r.error) ? `${why} (and some leftovers could not be removed)` : why;
  };

  for (const p of PEOPLE) {
    // .test addresses receive no email, so they are confirmed right away.
    const { data: made, error: userError } = await db.auth.admin.createUser({
      email: `${p.login}${n}@mihak.test`,
      password,
      email_confirm: true,
    });
    if (userError) return undo(userError.message);
    users.push(made.user.id);
  }

  // Last, and both in one go: a login only works once it has its staff row.
  const { error: staffError } = await db.from("staff").insert(
    PEOPLE.map((p, i) => ({ id: users[i], shop_id: shop.id, display_name: p.display_name, role: p.role })),
  );
  return staffError ? undo(staffError.message) : null;
}
