// Creates (or updates) Mihak's agents on Napster, with their tools and model
// config, from src/lib/ai/<role>-agent.json: the watcher, the officer's
// assistant, and two helpers without tools for Ask Mihak's voice (the speaker
// reads a text out, the listener turns speech into text). Safe to run again
// after changing those files. Run in your own terminal:
//   npm run napster:setup                 all
//   npm run napster:setup -- assistant    only one (or: watcher, speaker, listener)
// The watcher's id is printed the first time: put it in .env.local and Vercel as
// NAPSTER_AGENT_ID. The others' ids are written into their own files: an id is no
// secret (it does nothing without the key), so nothing has to be set in Vercel.
// The API key is read from .env.local and never printed.
import { readFileSync, writeFileSync } from "node:fs";

const API = "https://napster-api.napster.com/public";
const { NAPSTER_API_KEY, NAPSTER_AGENT_ID, NAPSTER_COMPANION_ID } = process.env;
if (!NAPSTER_API_KEY) {
  console.error("Missing NAPSTER_API_KEY in .env.local");
  process.exit(1);
}

async function call(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { "X-Api-Key": NAPSTER_API_KEY, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
// List endpoints wrap their rows; accept the usual shapes.
const rows = (r) => (Array.isArray(r) ? r : (r?.items ?? r?.data ?? r?.results ?? []));

async function setUp(role) {
  const file = new URL(`../src/lib/ai/${role}-agent.json`, import.meta.url);
  const agent = JSON.parse(readFileSync(file, "utf8"));
  // 1. Tools: implicit, so calls come back on OUR session socket, not a URL.
  const existing = rows(await call("GET", "/functions?pageSize=100"));
  const ids = [];
  for (const tool of agent.tools) {
    const body = {
      data: { name: tool.name, description: tool.description, parameters: tool.parameters },
      flow: "implicit",
      prompt: tool.prompt,
    };
    const found = existing.find((f) => (f.data?.name ?? f.name) === tool.name);
    const saved = found ? await call("PUT", `/functions/${found.id}`, body) : await call("POST", "/functions", body);
    const id = saved?.id ?? found?.id;
    ids.push(id);
    console.log(`${found ? "updated" : "created"} tool ${tool.name} (${id})`);
  }

  // 2. A companion (persona) is required; text sessions never show it.
  let companionId = NAPSTER_COMPANION_ID;
  if (!companionId) {
    const stock = rows(await call("GET", "/companions/napster-stock?pageSize=10"));
    companionId = stock[0]?.id;
    if (!companionId) throw new Error("No stock companion found; set NAPSTER_COMPANION_ID");
    console.log(`using stock companion ${companionId}`);
  }

  // 3. The model it thinks with. "Cascade" lets us pick a text-reasoning model;
  // its speech stages are required by Napster but unused in text sessions.
  const wanted = agent.modelConfig;
  const foundModel = rows(await call("GET", "/model-configs?pageSize=100")).find((m) => m.name === wanted.name);
  const savedModel = foundModel
    ? await call("PATCH", `/model-configs/${foundModel.id}`, { cascadeSettings: wanted.cascadeSettings })
    : await call("POST", "/model-configs", wanted);
  const modelConfigId = savedModel?.id ?? foundModel?.id;
  console.log(`${foundModel ? "updated" : "created"} model config ${agent.model} (${modelConfigId})`);

  // 4. The agent. Without an id in .env.local, reuse one with our name, so a
  // second run never leaves a duplicate behind.
  const config = {
    name: agent.name,
    companionId,
    voiceId: agent.voiceId,
    modelConfigId,
    language: "en",
    functions: ids,
    mode: agent.mode ?? "conversation",
    providerSettings: { instructions: agent.instructions },
    tags: { app: "mihak", role, prompt: agent.promptVersion },
  };
  let agentId =
    (role === "watcher" ? NAPSTER_AGENT_ID : agent.agentId) || rows(await call("GET", "/agents?pageSize=100")).find((a) => a.name === agent.name)?.id;
  if (agentId) {
    await call("PATCH", `/agents/${agentId}`, config);
    console.log(`updated agent ${agentId} (${agent.promptVersion})`);
  } else {
    agentId = (await call("POST", "/agents", config)).id;
    console.log(`created agent ${agentId} (${agent.promptVersion})`);
  }
  if (role !== "watcher") {
    if (agent.agentId !== agentId) {
      writeFileSync(file, JSON.stringify({ ...agent, agentId }, null, 2) + "\n");
      console.log(`saved its id in ${role}-agent.json: commit that file`);
    }
  } else if (!NAPSTER_AGENT_ID) {
    console.log(`\nAdd this line to .env.local AND to Vercel's environment variables:\nNAPSTER_AGENT_ID=${agentId}`);
  }
}

const only = process.argv[2];
const ROLES = ["watcher", "assistant", "speaker", "listener"];
if (only && !ROLES.includes(only)) throw new Error(`Use one of: ${ROLES.join(", ")}`);
for (const role of only ? [only] : ROLES) await setUp(role);
