// How a memory is written. Pure, shared by the AI tools and the pages.
//
// The AI only ever supplies the end of "Hold the sale if ...". The start is
// fixed here, so an order that would let a sale through can't be written down.

export type MemoryKind = "ORDER" | "NOTE";

/** "When Nadia comes back." -> "Nadia comes back" */
export function cleanMemory(kind: MemoryKind, text: string): string {
  const t = text.replace(/\s+/g, " ").trim().replace(/[.;,\s]+$/, "");
  if (kind === "NOTE") return t;
  return t
    .replace(/^(?:please )?(?:always )?(?:hold|pause|stop) (?:the|this|a|any) sale\b[ ,:]*/i, "")
    .replace(/^(?:if|when|whenever)\b[ ,:]*/i, "")
    .trim();
}

export const memoryText = (m: { kind: MemoryKind; text: string }) =>
  m.kind === "ORDER" ? `Hold the sale if ${m.text}.` : `${m.text}.`;
