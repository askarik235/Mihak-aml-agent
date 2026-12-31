import { describe, expect, it } from "vitest";

import { converse, type SocketLike, type ToolHandler } from "@/lib/ai/session";

// A fake Napster socket: records what we send, lets the test play the agent.
class FakeSocket implements SocketLike {
  sent: { type: string; data: Record<string, unknown> }[] = [];
  closed = false;
  private listeners: Record<string, ((e: { data?: unknown }) => void)[]> = {};
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  addEventListener(type: string, fn: (e: { data?: unknown }) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  emit(type: string, data?: unknown) {
    for (const fn of this.listeners[type] ?? []) fn({ data: data === undefined ? undefined : JSON.stringify(data) });
  }
  agent(event: string, data: unknown) {
    this.emit("message", { event, data });
  }
  call(id: string, name: string, args: unknown = {}) {
    this.agent("function_implicitly_called", { call_id: id, name, arguments: args });
  }
  outputs() {
    return this.sent.filter((m) => m.type === "send_function_output").map((m) => m.data);
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const said = (s: FakeSocket) => s.sent.filter((m) => m.type === "send_message").map((m) => String(m.data.text));

describe("converse", () => {
  it("nudges an agent that goes quiet, twice at most", async () => {
    const socket = new FakeSocket();
    const done = converse(socket, {}, { timeoutMs: 200, quietMs: 15 });
    socket.agent("avatar_state_changed", { state: "ready" });
    expect(await done).toEqual({ status: "failed", failure: "timeout" });
    expect(said(socket).slice(1)).toEqual([expect.stringContaining("Continue now"), expect.stringContaining("Continue now")]);
  });

  it("answers a slow tool at once, and sends the news later without using up the AI's time", async () => {
    const socket = new FakeSocket();
    const done = converse(
      socket,
      {
        ask: async () => ({ output: { asked: true }, later: wait(600).then(() => "She said yes.") }),
        submit: async () => ({ output: {}, finished: true }),
      },
      { timeoutMs: 400, quietMs: 200 }, // both shorter than the wait
    );
    socket.agent("avatar_state_changed", { state: "ready" });
    socket.call("c1", "ask");
    await tick();
    expect(socket.outputs()).toEqual([{ call_id: "c1", output: { asked: true }, delay: false }]);
    while (said(socket).length < 2 && !socket.closed) await wait(5);
    // The news came first: no nudge and no time-out while waiting for a person.
    expect(said(socket)[1]).toBe("She said yes.");
    socket.call("c2", "submit");
    expect(await done).toEqual({ status: "done" });
  });

  it("starts on ready, answers tools and ends when the opinion is in", async () => {
    const socket = new FakeSocket();
    const handlers: Record<string, ToolHandler> = {
      get_case: async () => ({ output: { ok: 1 } }),
      submit_opinion: async () => ({ output: { saved: true }, finished: true }),
    };
    const done = converse(socket, handlers, { timeoutMs: 1000 });
    socket.emit("open");
    socket.agent("avatar_state_changed", { state: "ready" });
    socket.agent("avatar_state_changed", { state: "ready" }); // can fire twice
    expect(socket.sent.filter((m) => m.type === "send_message")).toHaveLength(1);

    socket.call("c1", "get_case");
    socket.call("c2", "made_up_tool");
    await tick();
    socket.call("c3", "submit_opinion", '{"risk":"low"}');
    expect(await done).toEqual({ status: "done" });
    // Replies are matched by call_id, so their order doesn't matter.
    const byId = socket.outputs().sort((x, y) => String(x.call_id).localeCompare(String(y.call_id)));
    expect(byId).toEqual([
      { call_id: "c1", output: { ok: 1 }, delay: false },
      { call_id: "c2", output: { error: "Unknown tool: made_up_tool" }, delay: false },
      { call_id: "c3", output: { saved: true }, delay: false },
    ]);
    expect(socket.closed).toBe(true);
  });

  it("still starts when a text session never says ready", async () => {
    const socket = new FakeSocket();
    void converse(socket, {}, { timeoutMs: 1000, readyFallbackMs: 5 });
    socket.emit("open");
    await new Promise((r) => setTimeout(r, 20));
    expect(socket.sent[0].type).toBe("send_message");
  });

  it("keeps going when a tool throws, and tells the agent", async () => {
    const socket = new FakeSocket();
    const done = converse(
      socket,
      {
        get_case: async () => {
          throw new Error("db down");
        },
      },
      { timeoutMs: 30 },
    );
    socket.call("c1", "get_case");
    await tick();
    expect(socket.outputs()[0].output).toEqual({ error: "This tool failed. Continue without it." });
    expect(await done).toEqual({ status: "failed", failure: "timeout" });
  });

  it("reports why a session ended without an opinion", async () => {
    for (const [event, failure] of [
      ["no_credits_left", "no_credits"],
      ["provider_connection_aborted", "provider_aborted"],
      ["session_expired", "session_closed"],
    ]) {
      const socket = new FakeSocket();
      const done = converse(socket, {}, { timeoutMs: 1000 });
      socket.agent(event, null);
      expect(await done).toEqual({ status: "failed", failure });
    }
    const socket = new FakeSocket();
    const done = converse(socket, {}, { timeoutMs: 1000 });
    socket.emit("close");
    expect(await done).toEqual({ status: "failed", failure: "session_closed" });
  });
});
