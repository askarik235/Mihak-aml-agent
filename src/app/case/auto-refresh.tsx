"use client";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";

// Re-reads the page from the server while something is pending (the AI is
// reviewing, or the officer hasn't decided yet). Stops when the server stops
// rendering it, i.e. when there is nothing left to wait for.
// Waits for each answer before asking again: a plain setInterval on a slow
// connection starts a new refresh before the last one is shown, which cancels
// it, and the page then never updates at all.
export function AutoRefresh({ everyMs }: { everyMs: number }) {
  const router = useRouter();
  const [loading, startTransition] = useTransition();
  useEffect(() => {
    if (loading) return;
    const timer = setTimeout(() => startTransition(() => router.refresh()), everyMs);
    return () => clearTimeout(timer);
  }, [router, everyMs, loading]);
  return null;
}
