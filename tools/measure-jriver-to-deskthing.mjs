import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";

const logPath = process.argv[2];
const timeoutMs = Number(process.argv[3] || 180000);
if (!logPath) throw new Error("DeskThing readable.log path is required");

const targets = await (await fetch("http://127.0.0.1:9223/json")).json();
const target = targets.find((candidate) => candidate.type === "page");
if (!target?.webSocketDebuggerUrl) throw new Error("DeskThing page target not found");

const socket = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
const contexts = new Set();
let nextId = 1;

socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.method === "Runtime.executionContextCreated") {
    contexts.add(message.params.context.id);
  }
  if (!message.id || !pending.has(message.id)) return;
  const { resolve, reject } = pending.get(message.id);
  pending.delete(message.id);
  if (message.error) reject(new Error(message.error.message));
  else resolve(message.result);
});

await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

function send(method, params = {}) {
  const id = nextId++;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function lastJRiverLine() {
  const log = await readFile(logPath, "utf8");
  const matches = [...log.matchAll(/^app (\d\d:\d\d:\d\d) audio: \[JRiver\] ([^|]+)\|([^|]+)\|/gm)];
  const match = matches.at(-1);
  return match ? { raw: match[0], time: match[1], id: match[2], title: match[3] } : null;
}

async function renderedText() {
  for (const contextId of contexts) {
    try {
      const result = await send("Runtime.evaluate", {
        contextId,
        expression: "document.body ? document.body.innerText : ''",
        returnByValue: true,
      });
      const value = result.result?.value?.trim();
      if (value) return value;
    } catch {}
  }
  return "";
}

await send("Runtime.enable");
await new Promise((resolve) => setTimeout(resolve, 300));
const baseline = await lastJRiverLine();
console.log(JSON.stringify({ event: "waiting", baseline }));

const deadline = performance.now() + timeoutMs;
let source = null;
let sourceObservedAt = 0;
while (performance.now() < deadline) {
  const current = await lastJRiverLine();
  if (!source && current && current.raw !== baseline?.raw) {
    source = current;
    sourceObservedAt = performance.now();
    console.log(JSON.stringify({ event: "source", source }));
  }
  if (source) {
    const text = await renderedText();
    if (text.toLocaleLowerCase().includes(source.title.toLocaleLowerCase())) {
      console.log(JSON.stringify({
        event: "matched",
        title: source.title,
        latencyMs: Math.round(performance.now() - sourceObservedAt),
        rendered: text,
      }));
      socket.close();
      process.exit(0);
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
}

console.log(JSON.stringify({ event: "timeout", baseline, source }));
socket.close();
process.exitCode = 2;
