// The counter: the current customer's case.
import { Suspense } from "react";
import { CasePanel } from "@/app/case/case-panel";
import { TopBar } from "@/app/ui/top-bar";

// Server actions on this page run the AI watcher after their response
// (after()): about a minute of its own, plus waiting for the cashier's answers.
export const maxDuration = 180;

export default function Home() {
  return (
    <>
      <TopBar />
      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col px-4 py-5 sm:px-8 md:py-10 short:py-3">
        {/* The session is read per request, so it streams in behind Suspense. */}
        <Suspense fallback={null}>
          <CasePanel />
        </Suspense>
      </main>
      <footer className="mx-auto w-full max-w-7xl px-4 pb-6 text-xs text-soft sm:px-8 short:pb-3">
        {/* Which build this is: old Vercel addresses keep serving old code. */}
        Prototype with invented customers only. Version {process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local"}
      </footer>
    </>
  );
}
