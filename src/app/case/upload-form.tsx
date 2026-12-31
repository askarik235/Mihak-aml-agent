"use client";

import { useEffect, useRef, useState } from "react";
import { uploadId, type UploadResult } from "@/app/case/actions";
import type { UnreadableReason } from "@/lib/identity/read-passport";
import type { ScanMessage } from "@/lib/identity/scanner/worker";
import { primary, problem as problemStyle, secondary } from "@/app/ui/style";

const UNREADABLE: Record<UnreadableReason, string> = {
  NO_CODED_LINES:
    "The two lines of code at the bottom of the photo page weren't found. Take the photo straight from above, with the whole page in view.",
  CHECK_DIGITS: "Part of the passport couldn't be read clearly. Take a new photo with more light and no glare.",
  PRINTED_MISMATCH:
    "The printed details and the coded lines don't match. Take a new photo. If it happens again, check the passport by hand.",
  CONFLICT: "The photo could be read in two ways. Take a sharper photo.",
};

const MESSAGE: Record<Exclude<UploadResult["status"], "SAVED" | "UNREADABLE">, string> = {
  NO_OPEN_CASE: "This case is no longer open. Reload the page.",
  OTHER_CUSTOMER: "This passport belongs to a different customer than the one in this case. Start over for a new customer.",
  FAILED: "Something went wrong and nothing was saved. Please try again.",
};

type Scan = Extract<ScanMessage, { type: "done" }>;

export function UploadForm({ caseId, again }: { caseId: string; again: boolean }) {
  const worker = useRef<Worker | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Started with the page, so the scanner loads while staff pick up the ID.
  useEffect(() => {
    const w = new Worker(new URL("../../lib/identity/scanner/worker.ts", import.meta.url), { type: "module" });
    worker.current = w;
    return () => w.terminate();
  }, []);

  function scan(photo: File): Promise<Scan> {
    return new Promise((resolve, reject) => {
      const w = worker.current;
      if (!w) return reject(new Error("scanner not started"));
      w.onmessage = (e: MessageEvent<ScanMessage>) => {
        if (e.data.type === "progress") setBusy(`Reading the passport… (try ${e.data.attempt} of ${e.data.of})`);
        else if (e.data.type === "done") resolve(e.data);
        else reject(new Error("scan failed"));
      };
      w.onerror = () => reject(new Error("scanner crashed"));
      w.postMessage(photo);
    });
  }

  async function onPick(photo: File) {
    setProblem(null);
    setBusy("Opening the photo…");
    try {
      const result = await scan(photo);
      setBusy("Saving…");
      const form = new FormData();
      form.set("caseId", caseId);
      form.set("scans", JSON.stringify(result.scans));
      if (result.photo) form.set("photo", result.photo, "id.jpg");
      const answer = await uploadId(form);
      if (answer.status === "UNREADABLE") setProblem(UNREADABLE[answer.reason]);
      else if (answer.status !== "SAVED") setProblem(MESSAGE[answer.status]);
    } catch {
      setProblem("The photo couldn't be processed. Use a JPG or PNG photo and try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {busy && <ReadingPassport />}
      <label
        className={`${again ? secondary : primary} w-fit focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-gold-light ${busy ? "hidden" : ""}`}
      >
        {again ? "Upload another photo" : "Upload passport"}
        <input
          type="file"
          accept="image/*"
          disabled={busy !== null}
          className="sr-only"
          onChange={(e) => {
            const photo = e.target.files?.[0];
            e.target.value = ""; // so the same file can be picked again
            if (photo) void onPick(photo);
          }}
        />
      </label>
      <p role="status" className="text-sm text-soft empty:hidden">
        {busy ?? (problem || again ? "" : "The photo page, taken from above.")}
      </p>
      {problem && (
        <p role="alert" className={problemStyle}>
          {problem}
        </p>
      )}
    </div>
  );
}

/** A passport page with a line passing over it, while the scanner reads. */
function ReadingPassport() {
  return (
    <svg viewBox="0 0 88 62" width={132} aria-hidden="true" fill="none" stroke="var(--color-edge)" strokeWidth={1.5} strokeLinecap="round">
      <rect x="1" y="1" width="86" height="60" rx="3" fill="var(--color-sheet)" />
      <rect x="8" y="9" width="20" height="26" rx="1.5" />
      <path d="M36 12H64M36 20H78M36 28H58M8 45H80M8 52H80" />
      <path d="M5 9H83" stroke="var(--color-gold)" strokeWidth={2} className="reading" />
    </svg>
  );
}
