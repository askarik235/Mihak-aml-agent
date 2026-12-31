// Name normalisation, applied IDENTICALLY to customer names and list names,
// so two spellings of one person end up as the same tokens.

// Parts of Arabic (and some other) names that carry little identity on their
// own. They are kept, just weighted low when scoring: deleting them would
// turn "ABU BAKR" into "BAKR" and make unrelated names collide.
export const PARTICLES = new Set([
  "AL", "EL", "BIN", "BEN", "IBN", "BINT", "ABU", "UMM", "UM", "UL", "BI", // UM = UMM after folding
]);

// Common transliteration variants -> one canonical spelling. Edit freely;
// every entry should have a test. Keys and values are upper case.
const VARIANTS: Record<string, string> = {};
function variant(canonical: string, ...others: string[]) {
  for (const o of others) VARIANTS[o] = canonical;
}
variant("MOHAMMED", "MOHAMED", "MOHAMMAD", "MUHAMMAD", "MUHAMMED", "MOHAMAD", "MOHAMMET", "MOHD", "MUHAMAD", "MOHAMMEED");
variant("AHMED", "AHMAD", "AHMET");
variant("ABDUL", "ABDEL", "ABDOUL", "ABDULL", "ABDOL");
variant("ABDULLAH", "ABDALLAH", "ABDULLA", "ABDALLA", "ABDELLAH");
variant("HUSSEIN", "HUSSAIN", "HUSAIN", "HOSSEIN", "HUSEIN", "HUSAYN", "HUSSAYN");
variant("HASSAN", "HASAN");
variant("YOUSEF", "YUSUF", "YOUSSEF", "YOUSIF", "YUSEF", "YOUSUF");
variant("OMAR", "UMAR");
variant("OSAMA", "USAMA", "OUSSAMA");
variant("MUSTAFA", "MOSTAFA", "MUSTAPHA");
variant("KHALID", "KHALED");
variant("SAEED", "SAID", "SAEID", "SAYEED");
variant("IBRAHIM", "EBRAHIM", "IBRAHEEM");
variant("ABDULRAHMAN", "ABDURRAHMAN", "ABDELRAHMAN", "ABDURAHMAN");

// Letters that Unicode does not split into "base letter + accent", so the
// accent-stripping below would otherwise drop them entirely.
const SPECIAL_LETTERS: Record<string, string> = {
  Ø: "O", ø: "o", Æ: "AE", æ: "ae", Œ: "OE", œ: "oe", ß: "ss",
  Ł: "L", ł: "l", Đ: "D", đ: "d", Þ: "TH", þ: "th", ı: "i",
};

/** Upper case, no accents, letters only, single spaces. */
export function cleanName(raw: string): string {
  return raw
    .replace(/[ØøÆæŒœßŁłĐđÞþı]/g, (c) => SPECIAL_LETTERS[c])
    .normalize("NFKD")
    .replace(/\p{M}/gu, "") // strip accents: "Müller" -> "Muller"
    .toUpperCase()
    .replace(/['`’ʻʼ]/g, "") // "QA'IDA" -> "QAIDA" (apostrophes join, not split)
    .replace(/[^A-Z]+/g, " ") // hyphens, '<' (MRZ), digits, punctuation -> space
    .trim();
}

/** Canonical tokens for matching, in original order. */
export function nameTokens(raw: string): string[] {
  const out: string[] = [];
  const words = cleanName(raw).split(" ").filter(Boolean);

  for (let i = 0; i < words.length; i++) {
    let w = words[i];

    // "ABD AL RAHMAN" / "ABD EL RAHMAN" -> "ABDUL RAHMAN"
    if (w === "ABD" && (words[i + 1] === "AL" || words[i + 1] === "EL")) {
      w = "ABDUL";
      i++;
    }

    // Glued article "ALHASNAWI" -> "AL" + "HASNAWI", so it matches
    // "AL-HASNAWI". Applied to both sides, so "ALEXANDER" splits the same way
    // on the list and on the ID and still matches itself.
    if (w.startsWith("AL") && w.length >= 6 && !VARIANTS[w]) {
      out.push("AL");
      w = w.slice(2);
    }

    out.push(VARIANTS[w] ?? w);
  }
  return out;
}

export const isParticle = (token: string) => PARTICLES.has(token);

/**
 * Spelling fold used only for comparing (never shown): the same Arabic
 * sound is written EE or I, OO or OU or U, with single or double letters.
 * Without this, KAREEM vs KARIM scores 0.876 and is missed, while different
 * names like SALEH vs SALEM score 0.92: no threshold can fix that, folding can.
 */
export function foldToken(token: string): string {
  return token
    .replace(/EE/g, "I")
    .replace(/Y$/, "I") // ZAKY -> ZAKI, ALY -> ALI
    .replace(/OO|OU/g, "U")
    .replace(/(.)\1+/g, "$1"); // NASSER -> NASER, HASSAN -> HASAN
}

/** Tokens ready for scoring: canonical spelling, then folded. */
export const matchTokens = (raw: string): string[] => nameTokens(raw).map(foldToken);
