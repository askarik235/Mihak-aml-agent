"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const isHere = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`));

/**
 * One place in the menu. On a computer a word in the top bar; on phones and
 * tablets a tab with an icon at the bottom, where a thumb reaches it.
 */
export function NavLink({
  href,
  icon,
  short,
  holds,
  count = 0,
  countLabel,
  children,
}: {
  href: string;
  icon: keyof typeof ICON;
  short?: string; // the word on the tab, if the full one is too long
  holds?: string; // a second page this tab leads to on phones and tablets
  count?: number;
  countLabel?: string;
  children: string;
}) {
  const path = usePathname();
  const here = isHere(path, href);
  const inside = holds !== undefined && isHere(path, holds);
  return (
    <Link
      href={href}
      aria-current={here ? "page" : undefined}
      className={`relative flex items-center transition-colors max-lg:min-w-0 max-lg:flex-1 max-lg:flex-col max-lg:justify-center max-lg:gap-1 max-lg:text-[clamp(0.625rem,3.2vw,0.75rem)] max-lg:leading-4 sm:max-lg:flex-row sm:max-lg:gap-2.5 sm:max-lg:text-sm lg:min-h-11 lg:gap-2 lg:text-sm ${here ? "text-gold" : `text-soft hover:text-ink ${inside ? "max-lg:text-gold" : ""}`}`}
    >
      <svg viewBox="0 0 24 24" width={22} height={22} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className="shrink-0 lg:hidden">
        <path d={ICON[icon]} />
      </svg>
      <span className={here ? "lg:underline lg:decoration-1 lg:underline-offset-8" : ""}>
        {short ? (
          <>
            <span className="lg:hidden">{short}</span>
            <span className="hidden lg:inline">{children}</span>
          </>
        ) : (
          children
        )}
      </span>
      {count > 0 && (
        <span className="min-w-5 rounded-full bg-gold px-1.5 text-center text-xs font-normal leading-5 text-on-gold max-sm:absolute max-sm:top-1 max-sm:left-1/2 max-sm:ml-1">
          {count}
          <span className="sr-only"> {countLabel}</span>
        </span>
      )}
    </Link>
  );
}

const ICON = {
  counter: "M4 10V20H20V10M2.500 10L5 4H19L21.500 10ZM9.500 20V14.500H14.500V20",
  reviews: "M12 3L19.500 5.500V11.500C19.500 16 16.500 19.500 12 21C7.500 19.500 4.500 16 4.500 11.500V5.500ZM12 8.500V12.500M12 16V16.100",
  reports: "M6 3H14.500L19 7.500V21H6ZM14 3V8H19M9.500 12.500H15.500M9.500 16.500H15.500",
  customers: "M12 11.500A4 4 0 1 0 12 3.500A4 4 0 1 0 12 11.500M4 20.500C4.500 16.500 7.500 14.500 12 14.500S19.500 16.500 20 20.500",
  ask: "M4 5H20V16.500H12L7.500 20.500V16.500H4ZM8.500 9.500H15.500M8.500 12.500H13",
  memory: "M7 3.500H17V20.500L12 16.500L7 20.500Z",
};

/** Ask Mihak and its memory share one tab, so on phones and tablets they switch here. */
export function AskSwitch() {
  const path = usePathname();
  return (
    <nav aria-label="Ask Mihak" className="flex w-fit rounded-full border border-line bg-sheet p-1 text-sm lg:hidden print:hidden">
      {[
        ["/ask", "Ask"],
        ["/memory", "Memory"],
      ].map(([href, label]) => (
        <Link
          key={href}
          href={href}
          aria-current={isHere(path, href) ? "page" : undefined}
          className={`flex min-h-11 items-center rounded-full px-6 transition-colors ${isHere(path, href) ? "bg-gold/15 font-normal text-gold-light" : "text-soft"}`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
