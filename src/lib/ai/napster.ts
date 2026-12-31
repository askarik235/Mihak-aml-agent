import "server-only";

import type { SocketLike } from "@/lib/ai/session";

const NAPSTER_API = "https://napster-api.napster.com/public";
const MAX_RETRY_WAIT_S = 8;

// Opens a session with one of our agents: text, or sound for the voice helpers. No externalClientId: nothing is
// remembered from one session to the next.
export async function openNapsterSocket(
  env: { NAPSTER_API_KEY: string; NAPSTER_AGENT_ID: string },
  modality: "text" | "audio" = "text",
): Promise<SocketLike> {
  const open = () =>
    fetch(`${NAPSTER_API}/agents/${encodeURIComponent(env.NAPSTER_AGENT_ID)}/connections`, {
      method: "POST",
      headers: { "X-Api-Key": env.NAPSTER_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ channelType: "websocket", modality }),
    });
  let res = await open();
  // Napster limits how fast sessions may open (two checks at once is enough).
  // Wait as long as it asks, once, but stay inside the page's time limit.
  if (res.status === 429) {
    const seconds = Number(res.headers.get("retry-after")) || MAX_RETRY_WAIT_S;
    await new Promise((r) => setTimeout(r, Math.min(seconds, MAX_RETRY_WAIT_S) * 1000));
    res = await open();
  }
  if (!res.ok) throw new Error(`Napster connection failed: ${res.status}`);
  const { token } = (await res.json()) as { token: string };
  // The token is base64 JSON; its url already carries the session token.
  const { url } = JSON.parse(Buffer.from(token, "base64").toString("utf8")) as { url: string };
  return new WebSocket(url.replace(/^http/, "ws"));
}
