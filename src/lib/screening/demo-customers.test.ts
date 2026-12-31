// The demo depends on these results with the REAL committed list snapshot.
// If a list refresh or a tuning change breaks one, the demo would break on
// stage: this test says so first. (Invented people, see data/demo/README.md.)
import { describe, expect, it } from "vitest";
import { findConnections } from "@/lib/ai/connected";
import { screenAgainstLists } from "@/lib/screening/lists";

describe("demo customers on the real list", () => {
  it("Bernard Biamungu: close to UN entry CDi.038, different birth date -> human review", () => {
    const r = screenAgainstLists({
      fullName: "BERNARD MAHESHE BIAMUNGU",
      mrzName: "BIAMUNGU<<BERNARD<MAHESHE",
      dateOfBirth: "1975-06-02",
      nationality: "UTO",
      documentNumber: "D52817364",
    });
    expect(r.outcome).toBe("POSSIBLE_MATCH");
    expect(r.candidates[0]).toMatchObject({ refId: "CDi.038", outcome: "POSSIBLE_MATCH", dobCheck: "close" });
  });

  it("Amina Specimen: no one close", () => {
    const r = screenAgainstLists({
      fullName: "AMINA ROSE SPECIMEN",
      mrzName: "SPECIMEN<<AMINA<ROSE",
      dateOfBirth: "1991-03-14",
      nationality: "UTO",
      documentNumber: "X12Z45678",
    });
    expect(r.outcome).toBe("CLEAR");
  });

  it("Nadia Falconer: two passports, each clean and under the limit, together over it", () => {
    const first = { full_name: "NADIA ROSE FALCONER", mrz_name: "FALCONER<<NADIA<ROSE", date_of_birth: "1988-09-17", nationality: "UTO" };
    const second = { full_name: "NADIAH FALCONER", mrz_name: "FALCONER<<NADIAH", date_of_birth: "1988-09-17", nationality: "UTO" };
    for (const p of [first, second]) {
      const r = screenAgainstLists({ fullName: p.full_name, mrzName: p.mrz_name, dateOfBirth: p.date_of_birth, nationality: "UTO" });
      expect(r.outcome).toBe("CLEAR");
    }
    const at = "2026-12-24T10:00:00Z";
    const c = findConnections(second, [{ amount_fils: 3_000_000, paid_at: at }], [
      { ...first, escalated: false, cash: [{ amount_fils: 2_900_000, paid_at: at }] },
    ]);
    expect(c).toMatchObject({ overLimitTogether: true, found: [{ samePersonLikely: true }] });
  });
});
