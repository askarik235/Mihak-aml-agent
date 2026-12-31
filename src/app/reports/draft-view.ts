// How a report reads, on the page and as copied text: one source for both, so
// what the officer copies is what they saw.
import { showDate, showDateTime } from "@/app/case/format";
import { countryName } from "@/app/country";
import { formatFils } from "@/lib/cases/money";
import { NOT_COLLECTED, type DpmsrDraft } from "@/lib/reports/dpmsr";

export type Section = { title: string; rows: { label: string; value: string }[] };

const personRows = (p: DpmsrDraft["customer"]) => [
  { label: "Full name", value: p.fullName },
  { label: "Date of birth", value: showDate(p.dateOfBirth) },
  { label: "Nationality", value: countryName(p.nationality) },
  { label: p.documentType === "passport" ? "Passport number" : "Emirates ID number", value: p.documentNumber },
  { label: "Document valid until", value: showDate(p.documentExpiry) },
];

export function draftSections(d: DpmsrDraft): Section[] {
  return [
    { title: "Shop", rows: [{ label: "Name", value: d.shopName }] },
    { title: "Customer", rows: personRows(d.customer) },
    ...d.otherPassports.map((p) => ({
      title: "Same customer, other passport",
      rows: [...personRows(p), { label: "How we know", value: "The compliance officer confirmed that both passports belong to one person." }],
    })),
    {
      title: "Cash received",
      rows: [
        ...d.payments.map((p, i) => ({
          label: `Payment ${i + 1}`,
          value: [
            `AED ${formatFils(p.amountFils)} on ${showDateTime(p.paidAt)}`,
            p.otherVisit && (p.reportedAs ? `earlier visit, already reported as ${p.reportedAs}` : "earlier visit"),
            p.otherPassport && `paid on passport ${p.otherPassport}`,
            p.cancelled && "cancelled after the check",
          ]
            .filter(Boolean)
            .join(", "),
        })),
        { label: "Total", value: `AED ${formatFils(d.totalFils)}` },
        {
          label: "Why it's reported",
          value: `Cash of AED ${d.thresholdAed.toLocaleString("en-US")} or more from one customer${d.payments.length > 1 ? `, counting payments within ${d.windowDays} days together` : ""}.`,
        },
      ],
    },
  ];
}

export function draftText(d: DpmsrDraft): string {
  return [
    "CASH REPORT (DPMSR) - DRAFT, check against the goAML form",
    `File by: ${showDate(d.dueDate)}${d.dueDateConfirmed ? "" : " (deadline not yet confirmed)"}`,
    ...draftSections(d).map((s) => [s.title.toUpperCase(), ...s.rows.map((r) => `${r.label}: ${r.value}`)].join("\n")),
    ["FILL IN ON GOAML", ...NOT_COLLECTED.map((f) => `- ${f}`)].join("\n"),
  ].join("\n\n");
}
