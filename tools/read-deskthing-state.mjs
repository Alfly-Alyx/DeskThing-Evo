import { writeFile } from "node:fs/promises";

const endpoint = process.env.DESKTHING_CDP_URL || "http://127.0.0.1:9223/json";
const outputPath = process.argv[2];
const targets = await (await fetch(endpoint)).json();
const target = targets.find((candidate) => candidate.type === "page");
if (!target?.webSocketDebuggerUrl) throw new Error("DeskThing page target not found");

const socket = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
const contexts = new Map();
let nextId = 1;

socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.method === "Runtime.executionContextCreated") {
    const context = message.params.context;
    contexts.set(context.id, {
      id: context.id,
      frameId: context.auxData?.frameId || "",
      origin: context.origin || "",
      name: context.name || "",
    });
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

await send("Runtime.enable");
await send("Page.enable");
await new Promise((resolve) => setTimeout(resolve, 400));

const rendered = [];
for (const context of contexts.values()) {
  try {
    const result = await send("Runtime.evaluate", {
      contextId: context.id,
      expression: "document.body ? document.body.innerText : ''",
      returnByValue: true,
    });
    const text = result.result?.value?.trim();
    if (text) rendered.push({ ...context, text });
  } catch {}
}

if (outputPath) {
  const screenshot = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(outputPath, Buffer.from(screenshot.data, "base64"));
}

console.log(JSON.stringify({ url: target.url, rendered }, null, 2));
socket.close();
