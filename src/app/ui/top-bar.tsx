// The bar on top of every page: where you are, what waits for you, who you are.
import Link from "next/link";
import { Suspense } from "react";
import { signOut } from "@/app/login/actions";
import { Mark } from "@/app/ui/logo";
import { NavLink } from "@/app/ui/nav-link";
import { quiet } from "@/app/ui/style";
import { ROLE_LABEL } from "@/lib/auth/login";
import { requireStaff } from "@/lib/auth/staff";
import { getReviewQueue } from "@/lib/cases/review";
import { listReports } from "@/lib/reports/reports";

export function TopBar() {
  return (
    <header className="print:hidden">
      <div className="mx-auto flex min-h-16 max-w-7xl items-center gap-x-10 px-4 pt-2 sm:min-h-20 sm:px-8 short:min-h-12 short:pt-1">
        <Link href="/" className="flex items-center min-h-11 gap-3 text-lg">
          <Mark />
          Mihak
        </Link>
        {/* The session is read per request, so it streams in behind Suspense. */}
        <Suspense fallback={null}>
          <Menu />
        </Suspense>
      </div>
    </header>
  );
}

async function Menu() {
  const staff = await requireStaff();
  const officer = staff.role === "compliance_officer";
  return (
    <>
      {officer ? (
        // Below lg the same menu is pinned to the bottom of the screen.
        <nav
          aria-label="Main"
          data-tabs
          className="max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-20 max-lg:flex max-lg:h-(--tabs) max-lg:border-t max-lg:border-line max-lg:bg-paper max-lg:pr-[env(safe-area-inset-right)] max-lg:pb-[env(safe-area-inset-bottom)] max-lg:pl-[env(safe-area-inset-left)] lg:flex lg:flex-1 lg:gap-7"
        >
          <NavLink href="/" icon="counter">Counter</NavLink>
          <Suspense fallback={<OfficerLinks />}>
            <CountedLinks shopId={staff.shopId} />
          </Suspense>
        </nav>
      ) : null}
      <div className="ml-auto flex items-center gap-4 text-sm">
        <span className="text-right leading-tight">
          {staff.displayName}
          <span className="hidden text-xs text-soft sm:block">{ROLE_LABEL[staff.role]}</span>
        </span>
        <form action={signOut}>
          <button type="submit" className={quiet}>Log out</button>
        </form>
      </div>
    </>
  );
}

/** How many sales wait for the officer, and how many cash reports are still to file. */
async function CountedLinks({ shopId }: { shopId: string }) {
  const [queue, reports] = await Promise.all([getReviewQueue(shopId), listReports(shopId)]);
  return <OfficerLinks waiting={queue.length} toFile={reports.filter((r) => r.stage === "TO_SUBMIT").length} />;
}

function OfficerLinks({ waiting = 0, toFile = 0 }: { waiting?: number; toFile?: number }) {
  return (
    <>
      <NavLink href="/review" icon="reviews" count={waiting} countLabel="waiting">Reviews</NavLink>
      <NavLink href="/reports" icon="reports" short="Reports" count={toFile} countLabel="to file">Cash reports</NavLink>
      <NavLink href="/customers" icon="customers">Customers</NavLink>
      <NavLink href="/ask" icon="ask" short="Ask" holds="/memory">Ask Mihak</NavLink>
      {/* On phones and tablets: inside the Ask tab, see AskSwitch. Five tabs fit a thumb, six don't. */}
      <span className="hidden lg:contents">
        <NavLink href="/memory" icon="memory">Memory</NavLink>
      </span>
    </>
  );
}
