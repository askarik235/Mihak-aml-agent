// One AI watcher conversation over a Napster text session: send one message,
// answer the agent's tool calls, stop when it has submitted its opinion.
// Works on anything shaped like a WebSocket, so tests can use a fake one.

export type SocketLike = {
  send(data: string): void;
  close(): void;
  addEventListener(type: "open" | "message" | "close" | "error", listener: (event: { data?: unknown }) => void): void;
};

// A tool's answer to the agent. `finished: true` ends the conversation.
// `later`: news that takes longer than the 10 seconds Napster gives a tool
// (a person has to answer). The tool replies "waiting" right away; the news
// follows as a message. The AI's own time stands still until then.
export type ToolResult = { output: unknown; finished?: boolean; later?: Promise<string> };
export type ToolHandler = (args: unknown) => Promise<ToolResult>;

// Failure codes are saved in ai_reviews.failure: short, lowercase, no free text.
export type Failure =
  | "timeout"
  | "session_closed"
  | "no_credits"
  | "provider_aborted"
  | "session_error"
  | "agent_failed";
export type ConversationResult = { status: "done" } | { status: "failed"; failure: Failure };

const START_MESSAGE =
  "A cashier just ran the checks on a cash sale. Investigate it: start with get_case, then decide " +
  "yourself what to look into. Finish with submit_opinion.";

// Sometimes the model ends its turn with a sentence and no tool call, and then
// waits for us. Twice at most: after that the time limit decides.
const NUDGE = "Continue now: use your next tool, or finish with your submit tool.";
const MAX_NUDGES = 2;

export function converse(
  socket: SocketLike,
  handlers: Record<string, ToolHandler>,
  options: { timeoutMs: number; startMessage?: string; readyFallbackMs?: number; quietMs?: number },
): Promise<ConversationResult> {
  return new Promise((resolve) => {
    let settled = false;
    let started = false;
    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let quietTimer: ReturnType<typeof setTimeout> | undefined;
    let nudges = 0;
    let working = 0; // tools of ours still running, or news still to come
    let left = options.timeoutMs;
    let since = 0;
    let paused = 1; // resumed right below
    const clock = {
      pause: () => {
        if (paused++ > 0) return;
        clearTimeout(deadline);
        left -= Date.now() - since;
      },
      resume: () => {
        if (--paused > 0 || settled) return;
        since = Date.now();
        deadline = setTimeout(() => end({ status: "failed", failure: "timeout" }), left);
      },
    };

    const end = (result: ConversationResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(readyTimer);
      clearTimeout(deadline);
      clearTimeout(quietTimer);
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve(result);
    };
    const say = (text: string) =>
      send({ type: "send_message", data: { role: "user", text, trigger_response: true, delay: false } });
    // Called on everything that happens; fires only after real silence.
    const watchForQuiet = () => {
      clearTimeout(quietTimer);
      if (settled || !started || working > 0 || nudges >= MAX_NUDGES) return;
      quietTimer = setTimeout(() => {
        nudges += 1;
        say(NUDGE);
      }, options.quietMs ?? 10_000);
    };
    const send = (message: object) => {
      if (settled) return;
      socket.send(JSON.stringify(message));
      watchForQuiet();
    };
    // Send the one message, once: on "ready", or after a short wait if a text
    // session never says ready.
    const start = () => {
      if (started) return;
      started = true;
      say(options.startMessage ?? START_MESSAGE);
    };

    clock.resume();

    socket.addEventListener("open", () => {
      readyTimer = setTimeout(start, options.readyFallbackMs ?? 4000);
    });
    socket.addEventListener("close", () => end({ status: "failed", failure: "session_closed" }));
    socket.addEventListener("error", () => end({ status: "failed", failure: "session_error" }));

    socket.addEventListener("message", (event) => {
      let msg: { event?: string; data?: Record<string, unknown> | null };
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      watchForQuiet();
      const data = msg.data ?? {};
      switch (msg.event) {
        case "avatar_state_changed":
          if (data.state === "ready") start();
          if (data.state === "failed") end({ status: "failed", failure: "session_error" });
          return;
        case "no_credits_left":
          return end({ status: "failed", failure: "no_credits" });
        case "provider_connection_aborted":
          return end({ status: "failed", failure: "provider_aborted" });
        case "session_expired":
          return end({ status: "failed", failure: "session_closed" });
        case "function_implicitly_called":
          void answer(String(data.call_id ?? ""), String(data.name ?? ""), data.arguments);
          return;
        case "message_received": {
          const m = (data.message ?? {}) as { role?: string; action?: string };
          if (m.role === "assistant" && m.action === "failed") end({ status: "failed", failure: "agent_failed" });
          return;
        }
      }
    });

    async function answer(callId: string, name: string, args: unknown) {
      working += 1;
      const handler = handlers[name];
      let result: ToolResult;
      try {
        result = handler ? await handler(args) : { output: { error: `Unknown tool: ${name}` } };
      } catch (err) {
        console.error(`AI tool ${name} failed:`, err);
        result = { output: { error: "This tool failed. Continue without it." } };
      }
      send({ type: "send_function_output", data: { call_id: callId, output: result.output, delay: false } });
      if (result.finished) return end({ status: "done" });
      if (!result.later) {
        working -= 1;
        return watchForQuiet();
      }
      clock.pause();
      const news = await result.later.catch((err) => {
        console.error(`AI tool ${name} failed later:`, err);
        return "No answer came. Continue without it.";
      });
      clock.resume();
      working -= 1;
      say(news);
    }
  });
}
