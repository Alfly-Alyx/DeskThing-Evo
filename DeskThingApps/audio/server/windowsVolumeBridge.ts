import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

type VolumeBridgeResponse = {
  requestId?: number;
  ok: boolean;
  volume?: number | null;
  error?: string;
};

type PendingRequest = {
  resolve: (response: VolumeBridgeResponse) => void;
  timeout: NodeJS.Timeout;
};

export type WindowsVolumeResult = {
  ok: boolean;
  volume?: number;
};

/**
 * Small, dedicated bridge for native Windows volume commands.
 *
 * The full media bridge loads JRiver, WMP, MediaMonkey and WinRT helpers. A
 * separate copy just for the knob used hundreds of megabytes. This bridge
 * contains only WM_APPCOMMAND and Core Audio volume reading, so it remains
 * responsive without duplicating the heavy media runtime.
 */
export class WindowsVolumeBridge {
  private child: ChildProcessWithoutNullStreams | undefined;
  private pending = new Map<number, PendingRequest>();
  private requestId = 0;

  public initialize(): void {
    if (process.platform !== "win32" || this.child) return;

    const scriptPath = fileURLToPath(
      new URL("./windowsVolumeBridge.ps1", import.meta.url),
    );
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "RemoteSigned",
        "-File",
        scriptPath,
      ],
      { windowsHide: true },
    );

    this.child = child;
    child.stderr.on("data", () => undefined);
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      try {
        const response = JSON.parse(line) as VolumeBridgeResponse;
        if (response.requestId == null) return;
        const request = this.pending.get(response.requestId);
        if (!request) return;
        clearTimeout(request.timeout);
        this.pending.delete(response.requestId);
        request.resolve(response);
      } catch {
        // Ignore PowerShell diagnostics that are not bridge responses.
      }
    });

    child.once("exit", () => this.handleStopped(child));
    child.once("error", () => this.handleStopped(child));
  }

  public async volume(
    command: "up" | "down" | "mute",
    repetitions = 1,
  ): Promise<WindowsVolumeResult> {
    const response = await this.request({
      command: `volume_${command}`,
      repetitions: Math.min(20, Math.max(1, Math.trunc(repetitions))),
    });
    const volume = response.volume == null ? Number.NaN : Number(response.volume);
    return {
      ok: response.ok,
      volume: Number.isFinite(volume)
        ? Math.min(100, Math.max(0, Math.round(volume)))
        : undefined,
    };
  }

  public stop(): void {
    const child = this.child;
    this.child = undefined;
    if (child && !child.killed) child.kill();
    this.resolvePendingAsStopped();
  }

  private handleStopped(child: ChildProcessWithoutNullStreams): void {
    if (this.child === child) this.child = undefined;
    this.resolvePendingAsStopped();
  }

  private resolvePendingAsStopped(): void {
    for (const request of this.pending.values()) {
      clearTimeout(request.timeout);
      request.resolve({ ok: false, error: "bridge_stopped" });
    }
    this.pending.clear();
  }

  private request(
    payload: Record<string, unknown>,
    timeoutMs = 1500,
  ): Promise<VolumeBridgeResponse> {
    this.initialize();
    const child = this.child;
    if (!child?.stdin.writable) return Promise.resolve({ ok: false });

    const requestId = ++this.requestId;
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        resolve({ ok: false, error: "bridge_timeout" });
      }, timeoutMs);
      this.pending.set(requestId, { resolve, timeout });
      child.stdin.write(`${JSON.stringify({ ...payload, requestId })}\n`);
    });
  }
}
