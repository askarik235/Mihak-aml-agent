// The frame of both sign-in pages.
import { OpenView } from "@/app/ui/backdrop";
import { Mark } from "@/app/ui/logo";
import { pageTitle } from "@/app/ui/page-frame";

export function Welcome({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col justify-center px-4 py-10 sm:px-8 sm:py-16 short:py-4">
      <OpenView />
      <div className="flex w-full max-w-sm flex-col gap-9 short:grid short:max-w-2xl short:grid-cols-2 short:items-center short:gap-x-12">
        <div className="flex flex-col gap-9 short:gap-5">
          <Mark size={128} className="self-start max-sm:h-24 max-sm:w-auto short:h-20 short:w-auto" />
          <div className="flex flex-col gap-3">
            <h1 className={`${pageTitle} flex items-baseline gap-5`}>
              Mihak
              {/* The Arabic word for a touchstone: the stone gold is tested on. */}
              <span lang="ar" dir="rtl" className="text-gold">محك</span>
            </h1>
            <p className="text-sm leading-relaxed text-soft">{text}</p>
          </div>
        </div>
        {children}
      </div>
    </main>
  );
}
