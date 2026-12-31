// The frame of every page except the counter: top bar, title, content.
import { Suspense } from "react";
import { TopBar } from "@/app/ui/top-bar";

export function Page({ title, above, children }: { title?: string; above?: React.ReactNode; children: React.ReactNode }) {
  return (
    <>
      <TopBar />
      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-5 sm:gap-8 sm:px-8 md:py-10 short:gap-5 short:py-3 print:max-w-none print:gap-4 print:p-0">
        {above}
        {title && <h1 className={pageTitle}>{title}</h1>}
        <Suspense fallback={null}>{children}</Suspense>
      </main>
    </>
  );
}

export const pageTitle = "text-4xl font-extralight tracking-tight md:text-5xl short:text-3xl";
