// Shared domain types (contracts in docs/TOOLS.md section 2.1).

export type PaymentMethod = "cash" | "card" | "transfer" | "other";

export type Payment = {
  amountAed: number;
  method: PaymentMethod;
  paidAt: string; // ISO timestamp
};

export type Person = {
  fullName: string; // as printed (visual zone)
  mrzName?: string; // from the MRZ: may be truncated, '<' separators
  nationality: string; // ISO 3166-1 alpha-3, e.g. "ARE"
  dateOfBirth: string; // YYYY-MM-DD
};

export type IdDocument = Person & {
  documentType: "passport" | "emirates_id";
  documentNumber: string;
  expiryDate: string; // YYYY-MM-DD
  mrzValid: boolean | null; // null = this document has no MRZ
};
