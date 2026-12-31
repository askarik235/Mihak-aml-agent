// The voice of Ask Mihak, for the officer only. Two Napster helpers without any
// tools: one reads a text out word for word (no AI writes anything), one turns
// speech into text. Works on anything shaped like a WebSocket, as session.ts.
import { hideNumbers } from "@/lib/ai/ask-tools";
import type { SocketLike } from "@/lib/ai/session";
import { BYTES_PER_SECOND, MAX_RECORDING_S } from "@/lib/ai/voice-format";

const MIN_RECORDING_S = 0.4;
const PIECE = BYTES_PER_SECOND / 10;
const SILENCE_AFTER_S = 2; // so the listener notices that the sentence ended

// Passport names are in capitals, which a voice may spell letter by letter.
const CAPITAL_NAME = /\b\p{Lu}[\p{Lu}'-]+(?: \p{Lu}[\p{Lu}'-]+)+(?![\p{L}])/gu;
const asName = (words: string) => words.toLowerCase().replace(/(^|[ '-])\p{L}/gu, (first) => first.toUpperCase());

/** The saved answer as it is spoken: the same words, without passport numbers. */
export const spokenText = (answer: string) =>
  hideNumbers(answer)
    .replace(CAPITAL_NAME, asName)
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\(ID number hidden\)/g, "(number on screen)")
    .replace(/\bAED\s?(\d[\d,.]*\d|\d)/g, "$1 dirhams");

type Message = { event?: string; data?: Record<string, unknown> | null };
const FATAL = ["no_credits_left", "provider_connection_aborted", "session_expired"];

function onMessages(socket: SocketLike, handle: { ready: () => void; message: (m: Message) => void; broken: (why: string) => void }) {
  let ready = false;
  socket.addEventListener("close", () => handle.broken("session_closed"));
  socket.addEventListener("error", () => handle.broken("session_error"));
  socket.addEventListener("message", (event) => {
    let msg: Message;
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (FATAL.includes(msg.event ?? "")) return handle.broken(msg.event!);
    if (msg.event === "avatar_state_changed") {
      if (msg.data?.state === "failed") return handle.broken("session_error");
      if (msg.data?.state !== "ready" || ready) return; // "ready" can come twice
      ready = true;
      return handle.ready();
    }
    handle.message(msg);
  });
}
const send = (socket: SocketLike, type: string, data: object) => socket.send(JSON.stringify({ type, data }));

/** Reads the text out. The sound streams in faster than it plays. */
export function speak(socket: SocketLike, text: string, timeoutMs = 45_000): ReadableStream<Uint8Array> {
  let over = () => {};
  return new ReadableStream({
    start(controller) {
      let done = false;
      const hangUp = () => {
        done = true;
        clearTimeout(timer);
        socket.close();
      };
      const end = (error?: string) => {
        if (done) return;
        hangUp();
        if (error) controller.error(new Error(`Reading out failed: ${error}`));
        else controller.close();
      };
      const timer = setTimeout(() => end("timeout"), timeoutMs);
      over = hangUp;
      onMessages(socket, {
        ready: () => send(socket, "talk", { talkId: "answer", text }),
        broken: end,
        message: ({ event, data }) => {
          if (done) return;
          if (event === "audio_received") controller.enqueue(Buffer.from(String(data?.data ?? ""), "base64"));
          if (event === "talk_state_changed" && data?.state === "ended") end();
          if (event === "talk_state_changed" && data?.state === "canceled") end("canceled");
        },
      });
    },
    cancel: () => over(), // the officer pressed Stop
  });
}

export const isRecording = (sound: Uint8Array) =>
  sound.length % 2 === 0 && sound.length >= MIN_RECORDING_S * BYTES_PER_SECOND && sound.length <= (MAX_RECORDING_S + 1) * BYTES_PER_SECOND;

/**
 * Turns a recording into text; "" if nobody said anything. A pause splits
 * speech into parts that arrive one by one, so wait until no more come.
 */
export function hear(socket: SocketLike, sound: Uint8Array, { firstMs = 12_000, moreMs = 2_000 } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const parts: string[] = [];
    let done = false;
    let timer = setTimeout(() => end("timeout"), 20_000); // opening the session
    const end = (error?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.close();
      if (error && parts.length === 0) reject(new Error(`Listening failed: ${error}`));
      else resolve(parts.join(" "));
    };
    const finishIn = (ms: number) => {
      clearTimeout(timer);
      if (!done) timer = setTimeout(() => end(), ms);
    };
    onMessages(socket, {
      ready: () => {
        const all = Buffer.concat([sound, Buffer.alloc(SILENCE_AFTER_S * BYTES_PER_SECOND)]);
        for (let i = 0; i < all.length; i += PIECE) send(socket, "send_audio", { data: all.subarray(i, i + PIECE).toString("base64") });
        finishIn(firstMs);
      },
      broken: end,
      message: ({ event, data }) => {
        const m = (data?.message ?? {}) as { role?: string; action?: string; content?: unknown };
        if (event !== "message_received" || m.role !== "user" || m.action !== "completed") return;
        const text = String(m.content ?? "").trim();
        if (text) parts.push(text);
        finishIn(moreMs);
      },
    });
  });
}
