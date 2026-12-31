// "Is this the same person?": two passports side by side, for the officer.
// Code found the look-alike; only the officer's Yes counts the cash together.
import Link from "next/link";
import { showDate, showDateTime, showFils } from "@/app/case/format";
import { countryName } from "@/app/country";
import { SamePersonForm } from "@/app/review/same-person-form";
import { Highlight } from "@/app/ui/facts";
import { lone, sheet } from "@/app/ui/style";
import type { PersonMatch } from "@/lib/customers/links";
import { RULES } from "@/lib/rules/config";

type Passport = { fullName: string; dateOfBirth: string; nationality: string; documentNumber: string; expiryDate: string };

export function SamePerson({
  caseId,
  own,
  match,
  countedFils,
  windowDays,
  canAnswer,
}: {
  caseId: string;
  own: Passport;
  match: PersonMatch;
  countedFils: number; // what the code counts for this sale now
  windowDays: number;
  canAnswer: boolean; // open sale, not decided yet, AI finished
}) {
  const { answer } = match;
  const together = countedFils + match.cashFils;
  const rows: [string, string, string][] = [
    ["Name", own.fullName, match.fullName],
    ["Born", showDate(own.dateOfBirth), showDate(match.dateOfBirth)],
    ["Nationality", countryName(own.nationality), countryName(match.nationality)],
    ["Passport", own.documentNumber, match.documentNumber],
    ["Valid until", showDate(own.expiryDate), showDate(match.expiryDate)],
  ];
  return (
    <section
      className={`${sheet} flex flex-col gap-6 p-5 text-sm leading-relaxed sm:p-9 ${answer ? "" : "border-gold"}`}
    >
      <h2 className="text-2xl font-light">
        {!answer ? "Is this the same person?" : answer.same ? "Same person, two passports" : "Different people"}
      </h2>
      {/* On a phone each detail gets its own line above the two passports. The roles
          keep it a table for screen readers, whatever its display is. */}
      <table role="table" className="w-full text-left max-sm:block">
        <thead role="rowgroup" className="text-soft max-sm:block">
          <tr role="row" className={pair}>
            <th role="columnheader" className="w-28 py-2 font-light max-sm:hidden"><span className="sr-only">Detail</span></th>
            <th role="columnheader" className="py-2 font-light max-sm:self-center">This sale</th>
            <th role="columnheader" className="font-light sm:py-2">
              <Link href={`/customers/${match.customerId}`} className={lone}>Other passport</Link>
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="max-sm:block">
          {/* What the two passports share is what the officer has to see. */}
          {rows.map(([label, a, b]) => (
            <tr role="row" key={label} className={`${pair} border-t border-line align-top`}>
              <th role="rowheader" className="py-2.5 pr-2 font-light text-soft max-sm:col-span-2 max-sm:pb-0">{label}</th>
              <td role="cell" className={`${cell} ${a === b ? "font-normal text-gold-light" : ""}`}>{a}</td>
              <td role="cell" className={`${cell} ${a === b ? "font-normal text-gold-light" : ""}`}>{b}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-soft">
        <Highlight>
          {answer
            ? `${answer.same ? "Confirmed" : "Answered"} by ${answer.by}, ${showDateTime(answer.at)}. ${answer.same ? "Their cash is counted together." : "Their cash is counted separately."}`
            : match.cashFils > 0
              ? `If yes, Mihak counts both passports together from now on: AED ${showFils(together)}, ${together >= LIMIT_FILS ? "over" : "under"} the limit.`
              : `If yes, Mihak counts both passports together from now on. No cash on the other one in ${windowDays} days.`}
        </Highlight>
      </p>
      {canAnswer && <SamePersonForm caseId={caseId} otherCustomerId={match.customerId} answered={answer?.same ?? null} />}
    </section>
  );
}

const pair = "max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-4";
const cell = "min-w-0 py-2.5 pr-2 break-words max-sm:pt-0.5 max-sm:pr-0";
const LIMIT_FILS = RULES.cashThresholdAed * 100;
