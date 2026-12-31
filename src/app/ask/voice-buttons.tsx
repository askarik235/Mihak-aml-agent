"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { hearQuestion } from "@/app/ask/actions";
import { playAnswer, record, silence, VoiceLimit, type Recording } from "@/app/ask/sound";
import { problem, secondary } from "@/app/ui/style";
import { MAX_RECORDING_S } from "@/lib/ai/voice-format";

const ICON = {
  microphone: "M12 3.500a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0v-5a3 3 0 0 1 3-3zM5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v2.500",
  sound: "M4 9.500v5h3.500L12 18.500v-13L7.500 9.500zM15.500 9a4 4 0 0 1 0 6M18 6.500a7.500 7.500 0 0 1 0 11",
  stop: "M7 7h10v10H7z",
};
function Icon({ name }: { name: keyof typeof ICON }) {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className="mr-2 shrink-0">
      <path d={ICON[name]} />
    </svg>
  );
}

/** Reads one answer out. Never by itself: an answer can hold a screening result. */
export function ListenButton({ questionId }: { questionId: string }) {
  const [state, setState] = useState<"idle" | "waiting" | "playing" | "failed" | "limit">("idle");
  useEffect(() => silence, []); // leaving the page stops the voice
  const on = state === "waiting" || state === "playing";
  const press = async () => {
    if (on) return silence();
    setState("waiting");
    try {
      await playAnswer(questionId, () => setState("playing"));
      setState("idle");
    } catch (err) {
      console.error(err);
      setState(err instanceof VoiceLimit ? "limit" : "failed");
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <button type="button" onClick={press} className={`${secondary} ${state === "playing" ? "border-gold text-gold-light" : ""}`}>
        <Icon name={on ? "stop" : "sound"} />
        {on ? "Stop" : "Listen"}
      </button>
      <span aria-live="polite" className={state === "failed" || state === "limit" ? problem : "text-sm text-soft"}>
        {state === "failed" ? "No voice just now. Try again in a moment."
          : state === "limit" ? "The voice was used a lot today. Read the answer instead."
          : state === "waiting" ? "Getting the voice…"
          : "Only when no customer can hear."}
      </span>
    </div>
  );
}

const why = (err: unknown) => {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError") return "The microphone is blocked. Allow it for this site in your browser, or type your question.";
  if (name === "NotFoundError") return "No microphone found. Type your question instead.";
  return "The microphone didn't work. Try again, or type your question.";
};

/** Records a question and hands the words to the question box. */
export function SpeakButton({ disabled, onText }: { disabled: boolean; onText: (text: string) => void }) {
  const [state, setState] = useState<"idle" | "starting" | "recording" | "writing">("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const recording = useRef<Recording | null>(null);
  const bar = useRef<HTMLSpanElement>(null);

  const start = async () => {
    setError("");
    setSeconds(0);
    setState("starting");
    try {
      recording.current = await record();
      setState("recording");
    } catch (err) {
      setError(why(err));
      setState("idle");
    }
  };
  const finish = async () => {
    const current = recording.current;
    recording.current = null;
    if (!current) return;
    setState("writing");
    try {
      const form = new FormData();
      form.set("sound", await current.finish());
      const heard = await hearQuestion(form);
      if ("error" in heard) setError(heard.error);
      else onText(heard.text);
    } catch (err) {
      setError(why(err));
    }
    setState("idle");
  };

  const timeIsUp = useEffectEvent(() => void finish());

  // Leaving the page turns the microphone off.
  useEffect(() => () => recording.current?.cancel(), []);
  // The clock, and the line that moves with the voice, so the officer sees they are heard.
  useEffect(() => {
    if (state !== "recording") return;
    const began = Date.now();
    const clock = setInterval(() => {
      const passed = Math.floor((Date.now() - began) / 1000);
      setSeconds(passed);
      if (passed >= MAX_RECORDING_S) timeIsUp();
    }, 250);
    let frame = 0;
    const draw = () => {
      if (bar.current && recording.current) bar.current.style.transform = `scaleX(${Math.max(0.03, recording.current.level())})`;
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      clearInterval(clock);
      cancelAnimationFrame(frame);
    };
  }, [state]);

  const on = state === "recording";
  return (
    <>
      <button
        type="button"
        onClick={on ? finish : start}
        disabled={(disabled && !on) || state === "starting" || state === "writing"}
        className={`${secondary} grow sm:grow-0 ${on ? "border-gold text-gold-light" : ""}`}
      >
        <Icon name={on ? "stop" : "microphone"} />
        {on ? "Stop" : state === "writing" ? "Writing it down…" : "Speak"}
      </button>
      {on && (
        <span className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 text-sm text-soft">
          <span aria-hidden="true" className="h-px w-24 shrink-0 bg-line sm:w-40">
            <span ref={bar} className="block h-px origin-left bg-gold" />
          </span>
          <span className="whitespace-nowrap tabular-nums">{MAX_RECORDING_S - seconds} s left</span>
          <span>Type passport numbers, don&apos;t say them.</span>
        </span>
      )}
      <span aria-live="polite" className={`${problem} w-full`}>{error}</span>
    </>
  );
}
