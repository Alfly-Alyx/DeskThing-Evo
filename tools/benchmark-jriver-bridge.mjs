import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";

const bridge = resolve(
  process.argv[2] || "DeskThingApps/audio/server/windowsMediaBridge.ps1",
);
const child = spawn(
  "powershell.exe",
  ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", bridge],
  { stdio: ["pipe", "pipe", "inherit"] },
);
const lines = createInterface({ input: child.stdout });
const started = new Map();
const results = [];

lines.on("line", (line) => {
  const response = JSON.parse(line);
  const requestStartedAt = started.get(response.requestId);
  results.push({
    request: response.requestId,
    latencyMs: Math.round(performance.now() - requestStartedAt),
    id: response.id,
    title: response.title,
    positionMs: response.positionMs,
  });
  if (results.length >= 8) {
    console.log(JSON.stringify(results, null, 2));
    child.stdin.end();
    return;
  }
  setTimeout(sendRequest, 100);
});

function sendRequest() {
  const requestId = String(started.size + 1);
  started.set(requestId, performance.now());
  child.stdin.write(`${JSON.stringify({ requestId, command: "jriver_status" })}\n`);
}

child.on("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});

sendRequest();
