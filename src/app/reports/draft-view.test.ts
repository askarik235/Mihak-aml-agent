import { describe, expect, it } from "vitest";
import { draftSections, draftText } from "@/app/reports/draft-view";
import { NOT_COLLECTED, type DpmsrDraft } from "@/lib/reports/dpmsr";

const draft: DpmsrDraft = {
  template: "mihak-dpmsr-1", caseId: "c", decisionId: "d", shopName: "Demo Gold",
  customer: {
    fullName: "AMINA HASSAN KHALIFA", dateOfBirth: "1991-03-14", nationality: "ARE",
    documentType: "passport", documentNumber: "L898902C3", documentExpiry: "2031-03-13",
  },
  otherPassports: [{
    fullName: "AMINA KHALIFA", dateOfBirth: "1991-03-14", nationality: "ARE",
    documentType: "passport", documentNumber: "Z99", documentExpiry: "2030-01-01",
  }],
  payments: [
    { id: "1", paidAt: "2026-12-22T10:00:00Z", amountFils: 6_000_000, otherVisit: true, otherPassport: "Z99", reportedAs: "REF-1", cancelled: false },
    { id: "2", paidAt: "2026-12-23T18:00:00Z", amountFils: 6_000_050, otherVisit: false, otherPassport: null, reportedAs: null, cancelled: true },
  ],
  totalFils: 12_000_050, thresholdAed: 55_000, windowDays: 30, dueDate: "2027-01-06", dueDateConfirmed: false,
};

describe("the report as text", () => {
  const text = draftText(draft);
  it("has everything the page shows, and what is missing", () => {
    for (const s of draftSections(draft)) for (const r of s.rows) expect(text).toContain(`${r.label}: ${r.value}`);
    for (const f of NOT_COLLECTED) expect(text).toContain(f);
  });
  it("shows amounts, Dubai times and warnings exactly", () => {
    expect(text).toContain("Payment 1: AED 60,000.00 on 22 Dec 2026, 14:00, earlier visit, already reported as REF-1, paid on passport Z99");
    expect(text).toContain("Payment 2: AED 60,000.50 on 23 Dec 2026, 22:00, cancelled after the check");
    expect(text).toContain("Total: AED 120,000.50");
    expect(text).toContain("Nationality: United Arab Emirates");
    expect(text).toContain("SAME CUSTOMER, OTHER PASSPORT\nFull name: AMINA KHALIFA");
    expect(text).toContain("DRAFT");
    expect(text).toContain("File by: 6 January 2027 (deadline not yet confirmed)");
  });
});
