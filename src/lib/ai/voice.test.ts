import { describe, expect, it } from "vitest";

import type { SocketLike } from "@/lib/ai/session";
import { hear, isRecording, speak, spokenText } from "@/lib/ai/voice";

class FakeSocket implements SocketLike {
  sent: { type: string; data: Record<string, string> }[] = [];
  closed = 0;
  private listeners: Record<string, ((e: { data?: unknown }) => void)[]> = {};
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed += 1;
  }
  addEventListener(type: string, fn: (e: { data?: unknown }) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  emit(type: string, data?: unknown) {
    for (const fn of this.listeners[type] ?? []) fn({ data: JSON.stringify(data) });
  }
  event(event: string, data: unknown = {}) {
    this.emit("message", { event, data });
  }
  ready() {
    this.event("avatar_state_changed", { state: "ready" });
  }
  heard(content: string, role = "user") {
    this.event("message_received", { message: { role, action: "completed", content } });
  }
}
const sound = new Uint8Array(32_000).fill(7);
const quick = { firstMs: 40, moreMs: 20 };

describe("spokenText", () => {
  it("never says a passport or ID number", () => {
    const text = spokenText("K70925513 and 784-1990-1234567-1 paid AED 59,000.");
    expect(text).toBe("(number on screen) and (number on screen) paid 59,000 dirhams.");
  });
  it("says names as names, not letter by letter, and skips list dashes", () => {
    expect(spokenText("- NADIAH FALCONER's sale\n- Ask AL-SAYED O'NEIL\nThe UN list")).toBe("Nadiah Falconer's sale\nAsk Al-Sayed O'Neil\nThe UN list");
  });
  it("keeps the rest word for word", () => {
    const text = "Nadia is on hold.\nTwo payments, AED 29,000 and AED 30,000.50.";
    expect(spokenText(text)).toBe("Nadia is on hold.\nTwo payments, 29,000 dirhams and 30,000.50 dirhams.");
  });
});

describe("speak", () => {
  it("sends the text once, passes the sound on and hangs up", async () => {
    const socket = new FakeSocket();
    const all = new Response(speak(socket, "Two reports to file.")).arrayBuffer();
    socket.ready();
    socket.ready();
    socket.event("audio_received", { data: Buffer.from([1, 2]).toString("base64") });
    socket.event("audio_received", { data: Buffer.from([3, 4]).toString("base64") });
    socket.event("talk_state_changed", { state: "ended" });
    expect([...new Uint8Array(await all)]).toEqual([1, 2, 3, 4]);
    expect(socket.sent).toEqual([{ type: "talk", data: { talkId: "answer", text: "Two reports to file." } }]);
    expect(socket.closed).toBe(1);
  });
  it("fails instead of ending quietly when the connection breaks or hangs", async () => {
    const broken = new FakeSocket();
    const all = new Response(speak(broken, "Hi")).arrayBuffer();
    broken.event("no_credits_left");
    await expect(all).rejects.toThrow("no_credits_left");
    await expect(new Response(speak(new FakeSocket(), "Hi", 10)).arrayBuffer()).rejects.toThrow("timeout");
  });
  it("hangs up when the officer presses Stop", async () => {
    const socket = new FakeSocket();
    await speak(socket, "Hi").cancel();
    expect(socket.closed).toBe(1);
  });
});

describe("hear", () => {
  it("sends the whole recording and joins the parts around a pause", async () => {
    const socket = new FakeSocket();
    const text = hear(socket, sound, quick);
    socket.ready();
    socket.heard("Did Nadia pay today?");
    socket.heard("Noted", "assistant");
    socket.heard(" And yesterday? ");
    expect(await text).toBe("Did Nadia pay today? And yesterday?");
    const bytes = Buffer.concat(socket.sent.map((m) => Buffer.from(m.data.data, "base64")));
    expect(bytes.subarray(0, sound.length).equals(sound)).toBe(true);
    expect(socket.closed).toBe(1);
  });
  it("gives nothing for silence, and keeps what it heard if the connection breaks late", async () => {
    const silent = new FakeSocket();
    const nothing = hear(silent, sound, quick);
    silent.ready();
    expect(await nothing).toBe("");

    const late = new FakeSocket();
    const some = hear(late, sound, quick);
    late.ready();
    late.heard("What needs me today?");
    late.emit("close");
    expect(await some).toBe("What needs me today?");
  });
  it("fails if the connection breaks before anything was heard", async () => {
    const socket = new FakeSocket();
    const text = hear(socket, sound, quick);
    socket.emit("close");
    await expect(text).rejects.toThrow("session_closed");
  });
});

it("accepts only recordings of a sensible length", () => {
  expect(isRecording(sound)).toBe(true);
  expect(isRecording(new Uint8Array(31_999))).toBe(false);
  expect(isRecording(new Uint8Array(1_000))).toBe(false);
  expect(isRecording(new Uint8Array(32_000 * 32))).toBe(false);
});
