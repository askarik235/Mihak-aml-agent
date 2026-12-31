"use server";

import { requireStaff } from "@/lib/auth/staff";
import { findCustomers, type CustomerHit } from "@/lib/customers/customers";

export type SearchState = { typed: string; hits: CustomerHit[]; error?: string };

/** A form action, not a link: names and passport numbers stay out of URLs and logs. */
export async function searchCustomers(prev: SearchState, formData: FormData): Promise<SearchState> {
  const staff = await requireStaff();
  if (staff.role !== "compliance_officer") return { typed: "", hits: [], error: "Only a compliance officer can see customers." };
  const typed = String(formData.get("q") ?? "").slice(0, 100);
  try {
    return { typed, hits: await findCustomers(staff.shopId, typed) };
  } catch (err) {
    console.error("searchCustomers failed:", err instanceof Error ? err.message : "unknown");
    return { ...prev, error: "The search didn't work. Please try again." };
  }
}
