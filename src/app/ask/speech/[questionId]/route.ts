// The sound of one answer. Under /ask, not /api: the proxy keeps the officer's
// sign-in fresh here. POST, so nothing (a preview, a prefetch) can start it by
// loading a link: only the Listen button does.
import { z } from "zod";
import { sayAnswer } from "@/lib/ai/ask-voice";
import { getStaff } from "@/lib/auth/staff";

export const maxDuration = 60;

export async function POST(_request: Request, { params }: RouteContext<"/ask/speech/[questionId]">) {
  const staff = await getStaff();
  if (staff?.role !== "compliance_officer") return new Response(null, { status: 403 });
  const id = z.uuid().safeParse((await params).questionId);
  if (!id.success) return new Response(null, { status: 404 });
  try {
    const sound = await sayAnswer(staff, id.data);
    if (sound === "NO_ANSWER") return new Response(null, { status: 404 });
    if (sound === "DAILY_LIMIT") return new Response(null, { status: 429 });
    return new Response(sound, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("Reading an answer out failed:", err);
    return new Response(null, { status: 502 });
  }
}
