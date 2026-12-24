import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import path from 'node:path'

// Reuse PowerShell, never its answer: every request reads the current Windows
// listener and process. This removes repeated shell/CIM startup from USB polling.
export const OWNER_INSPECTION_SCRIPT = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
# Native TCP listener rows include both IPv4 and IPv6 for ambiguity checks.
# https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-getextendedtcptable
# https://learn.microsoft.com/en-us/windows/win32/api/tcpmib/ns-tcpmib-mib_tcp6row_owner_pid
# https://learn.microsoft.com/en-us/windows/win32/api/tcpmib/ns-tcpmib-mib_tcptable_owner_pid
# Process path and creation time come from the same read-only handle.
# https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-queryfullprocessimagenamew
# https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getprocesstimes
try {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;

public static class EvoPrivateAdbOwner
{
    private const uint AF_INET = 2;
    private const uint AF_INET6 = 23;
    private const uint TCP_TABLE_OWNER_PID_LISTENER = 3;
    private const uint MIB_TCP_STATE_LISTEN = 2;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint ERROR_INSUFFICIENT_BUFFER = 122;
    private const uint STILL_ACTIVE = 259;
    private const int PRIVATE_PORT = 5038;

    [StructLayout(LayoutKind.Sequential)]
    private struct Tcp4Row {
        public uint State, LocalAddress, LocalPort, RemoteAddress, RemotePort, Pid;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Tcp6Row {
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 16)] public byte[] LocalAddress;
        public uint LocalScopeId, LocalPort;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 16)] public byte[] RemoteAddress;
        public uint RemoteScopeId, RemotePort, State, Pid;
    }
    // Marshal the first-row offset rather than assuming no header padding.
    [StructLayout(LayoutKind.Sequential)]
    private struct Tcp4Table { public uint Count; public Tcp4Row First; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Tcp6Table { public uint Count; public Tcp6Row First; }
    [StructLayout(LayoutKind.Sequential)]
    private struct FileTime { public uint Low, High; }

    [DllImport("iphlpapi.dll", SetLastError = false)]
    private static extern uint GetExtendedTcpTable(IntPtr table, ref uint size,
        [MarshalAs(UnmanagedType.Bool)] bool order, uint family, uint tableClass, uint reserved);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access,
        [MarshalAs(UnmanagedType.Bool)] bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags,
        StringBuilder name, ref uint length);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetProcessTimes(IntPtr process, out FileTime created,
        out FileTime exited, out FileTime kernel, out FileTime user);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr handle);

    public sealed class Owner {
        public uint pid;
        public string executablePath;
        public string creationDate;
        public string localAddress;
    }
    public sealed class Result {
        public int code;
        public Owner owner;
        public string reason;
        public int nativeError;
    }
    private sealed class ProbeFailure : Exception {
        public readonly int Code, NativeError;
        public ProbeFailure(int code, string reason, int nativeError = 0) : base(reason) {
            Code = code; NativeError = nativeError;
        }
    }
    private sealed class Listener {
        public uint Pid;
        public string Address;
    }

    private static int NetworkPort(uint raw) {
        // Ports occupy only the low 16 bits; their bytes are in network order.
        return (int)(((raw & 0xff) << 8) | ((raw >> 8) & 0xff));
    }

    private static void AppendListeners(List<Listener> result, uint family)
    {
        uint needed = 0;
        uint status = GetExtendedTcpTable(IntPtr.Zero, ref needed, false, family,
            TCP_TABLE_OWNER_PID_LISTENER, 0);
        if (status != 0 && status != ERROR_INSUFFICIENT_BUFFER)
            throw new ProbeFailure(41, "tcp-table-query-unavailable", (int)status);
        for (int attempt = 0; attempt < 3; attempt++) {
            if (needed < 4 || needed > 32 * 1024 * 1024)
                throw new ProbeFailure(41, "invalid-tcp-table-size");
            uint allocated = needed;
            IntPtr buffer = Marshal.AllocHGlobal((int)allocated);
            try {
                status = GetExtendedTcpTable(buffer, ref needed, false, family,
                    TCP_TABLE_OWNER_PID_LISTENER, 0);
                if (status == ERROR_INSUFFICIENT_BUFFER) continue;
                if (status != 0) throw new ProbeFailure(41, "tcp-table-query-unavailable", (int)status);
                if (needed > allocated) throw new ProbeFailure(41, "invalid-tcp-table-size");
                ParseListeners(buffer, needed, family, result);
                return;
            } finally { Marshal.FreeHGlobal(buffer); }
        }
        throw new ProbeFailure(41, "tcp-table-changed-during-query", (int)status);
    }

    // Pure bounded parser: it reads a supplied immutable buffer and performs
    // no OS query. The same function handles native snapshots and fixtures.
    private static void ParseListeners(IntPtr buffer, uint bytes, uint family, List<Listener> result)
    {
        if (buffer == IntPtr.Zero || bytes < 4 || (family != AF_INET && family != AF_INET6))
            throw new ProbeFailure(41, "invalid-tcp-table-size");
        int header = family == AF_INET
            ? Marshal.OffsetOf(typeof(Tcp4Table), "First").ToInt32()
            : Marshal.OffsetOf(typeof(Tcp6Table), "First").ToInt32();
        int stride = family == AF_INET ? Marshal.SizeOf(typeof(Tcp4Row)) : Marshal.SizeOf(typeof(Tcp6Row));
        uint count = unchecked((uint)Marshal.ReadInt32(buffer));
        if (header + (long)count * stride > bytes)
            throw new ProbeFailure(41, "invalid-tcp-table-row-count");
        for (uint index = 0; index < count; index++) {
            IntPtr rowPointer = IntPtr.Add(buffer, checked(header + (int)index * stride));
            if (family == AF_INET) {
                Tcp4Row row = (Tcp4Row)Marshal.PtrToStructure(rowPointer, typeof(Tcp4Row));
                if (row.State == MIB_TCP_STATE_LISTEN && NetworkPort(row.LocalPort) == PRIVATE_PORT)
                    result.Add(new Listener { Pid = row.Pid,
                        Address = new IPAddress(BitConverter.GetBytes(row.LocalAddress)).ToString() });
            } else {
                Tcp6Row row = (Tcp6Row)Marshal.PtrToStructure(rowPointer, typeof(Tcp6Row));
                if (row.State == MIB_TCP_STATE_LISTEN && NetworkPort(row.LocalPort) == PRIVATE_PORT)
                    result.Add(new Listener { Pid = row.Pid,
                        Address = new IPAddress(row.LocalAddress).ToString() });
            }
        }
    }

    private static Listener SelectListener(List<Listener> rows)
    {
        if (rows.Count == 0) return null;
        if (rows.Count != 1) throw new ProbeFailure(42, "ambiguous-listener");
        Listener row = rows[0];
        if (row.Address != "127.0.0.1") throw new ProbeFailure(43, "non-private-address");
        if (row.Pid == 0) throw new ProbeFailure(45, "unidentified-process");
        return row;
    }

    private static Listener ReadListener()
    {
        List<Listener> rows = new List<Listener>();
        AppendListeners(rows, AF_INET);
        AppendListeners(rows, AF_INET6);
        return SelectListener(rows);
    }

    private static void AssertAlive(IntPtr process)
    {
        uint exitCode;
        if (!GetExitCodeProcess(process, out exitCode))
            throw new ProbeFailure(45, "unidentified-process-state", Marshal.GetLastWin32Error());
        if (exitCode != STILL_ACTIVE) throw new ProbeFailure(44, "process-disappeared");
    }

    public static Result Read()
    {
        try {
            DateTime snapshotStarted = DateTime.UtcNow;
            Listener listener = ReadListener();
            if (listener == null) return new Result { code = 0 };
            IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, listener.Pid);
            if (process == IntPtr.Zero) {
                int error = Marshal.GetLastWin32Error();
                // PID zero was rejected above; invalid parameter now indicates
                // that the sampled process has disappeared before OpenProcess.
                throw new ProbeFailure(error == 87 ? 44 : 45, "process-open-failed", error);
            }
            try {
                AssertAlive(process);
                FileTime created, exited, kernel, user;
                if (!GetProcessTimes(process, out created, out exited, out kernel, out user))
                    throw new ProbeFailure(45, "process-time-unavailable", Marshal.GetLastWin32Error());
                long creationTicks = checked((long)(((ulong)created.High << 32) | created.Low));
                if (creationTicks <= 0) throw new ProbeFailure(45, "invalid-process-creation-time");
                DateTime creationDate = DateTime.FromFileTimeUtc(creationTicks);
                // Do not attach a newly reused PID to the preceding TCP snapshot.
                if (creationDate > snapshotStarted) throw new ProbeFailure(44, "process-generation-changed");
                uint capacity = 32768;
                StringBuilder imageName = new StringBuilder((int)capacity);
                if (!QueryFullProcessImageNameW(process, 0, imageName, ref capacity)) {
                    int error = Marshal.GetLastWin32Error();
                    AssertAlive(process);
                    throw new ProbeFailure(45, "process-image-unavailable", error);
                }
                string path = imageName.ToString();
                if (String.IsNullOrWhiteSpace(path) || path.IndexOfAny(new char[] {'\r', '\n', '\0'}) >= 0)
                    throw new ProbeFailure(45, "invalid-process-image");
                // The same handle supplies both identity fields. Re-read the
                // listener while the handle remains open, then check liveness.
                Listener confirmed = ReadListener();
                if (confirmed == null || confirmed.Pid != listener.Pid)
                    throw new ProbeFailure(44, "listener-owner-changed");
                AssertAlive(process);
                return new Result { code = 0, owner = new Owner {
                    pid = listener.Pid, executablePath = path,
                    creationDate = creationDate.ToString("o", CultureInfo.InvariantCulture),
                    localAddress = listener.Address
                } };
            } finally { CloseHandle(process); }
        } catch (ProbeFailure error) {
            return new Result { code = error.Code, reason = error.Message, nativeError = error.NativeError };
        } catch {
            return new Result { code = 41, reason = "native-owner-query-unavailable" };
        }
    }

}
'@
} catch {exit 41}
function Read-PrivateAdbOwner {
  try {
    $result=[EvoPrivateAdbOwner]::Read()
    if($result.code -ne 0){exit ([int]$result.code)}
    if($null -eq $result.owner){return 'null'}
    return ($result.owner | ConvertTo-Json -Compress)
  } catch {
    # PowerShell wraps managed method failures; preserve a native refusal code
    # if one escapes the C# result boundary, otherwise fail the query closed.
    $cause=$_.Exception
    while($cause.InnerException){$cause=$cause.InnerException}
    $field=$cause.GetType().GetField('Code')
    if($null -ne $field){
      $code=[int]$field.GetValue($cause)
      if($code -ge 41 -and $code -le 45){exit $code}
    }
    exit 41
  }
}
while($null -ne ($request=[Console]::ReadLine())) {
  if($request -cne 'owner'){exit 46}
  [Console]::Out.WriteLine((Read-PrivateAdbOwner))
  [Console]::Out.Flush()
}
`

type InspectionError = Error & { code: string | number; killed?: boolean; signal?: string }
const failure = (code: string | number): InspectionError =>
  Object.assign(new Error('Private ADB owner inspection failed'), { code })

type PendingInspection = {
  resolve: (value: { stdout: string }) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export class AdbOwnerInspector {
  private child: ChildProcessWithoutNullStreams | undefined
  private pending: PendingInspection | undefined
  private queue: Promise<void> = Promise.resolve()
  private closed: Promise<void> = Promise.resolve()
  private retiring = false
  private stopped = false

  public inspect(): Promise<{ stdout: string }> {
    // Serial requests keep each result tied to the fresh query which asked for
    // it, including callers outside the ordinary readiness single-flight.
    const request = this.queue.then(() => this.query())
    this.queue = request.then(() => undefined, () => undefined)
    return request
  }

  private async query(): Promise<{ stdout: string }> {
    if (this.stopped) throw failure('INSPECTOR_STOPPED')
    if (this.retiring) {
      let timer: NodeJS.Timeout | undefined
      try {
        await Promise.race([
          this.closed,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(failure('INSPECTOR_STILL_RUNNING')), 2_000)
          })
        ])
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
    if (this.stopped) throw failure('INSPECTOR_STOPPED')
    const child = this.child || this.start()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.rejectPending(Object.assign(failure('ETIMEDOUT'), { killed: true, signal: 'SIGTERM' }))
        this.retire(child)
      }, 30_000)
      this.pending = { resolve, reject, timer }
      try {
        if (!child.stdin.writable) throw failure('EPIPE')
        child.stdin.write('owner\n', (error) => {
          if (error && this.child === child) {
            this.rejectPending(error)
            this.retire(child)
          }
        })
      } catch (error) {
        this.rejectPending(error instanceof Error ? error : failure('EPIPE'))
        this.retire(child)
      }
    })
  }

  private start(): ChildProcessWithoutNullStreams {
    const child = spawn(
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', OWNER_INSPECTION_SCRIPT],
      { windowsHide: true, stdio: 'pipe' }
    )
    this.child = child
    this.retiring = false
    let buffer = ''
    let finishClose!: () => void
    this.closed = new Promise((resolve) => { finishClose = resolve })
    child.stdout.setEncoding('utf8')
    child.stderr.resume()
    child.stdout.on('data', (chunk: string) => {
      if (this.child !== child || this.retiring) return
      buffer += chunk
      if (Buffer.byteLength(buffer, 'utf8') > 256 * 1024) {
        this.rejectPending(failure('ERR_CHILD_PROCESS_STDIO_MAXBUFFER'))
        this.retire(child)
        return
      }
      const end = buffer.indexOf('\n')
      if (end < 0) return
      // Exactly one response per request. Unexpected output cannot become the
      // next request's result and thereby validate an obsolete owner.
      const stdout = buffer.slice(0, end)
      const trailing = buffer.slice(end + 1)
      buffer = ''
      const pending = this.pending
      if (!pending || trailing.trim()) {
        this.rejectPending(failure('INVALID_INSPECTION_OUTPUT'))
        this.retire(child)
        return
      }
      this.pending = undefined
      clearTimeout(pending.timer)
      pending.resolve({ stdout })
    })
    const finished = (code: number | null, signal: NodeJS.Signals | null): void => {
      finishClose()
      if (this.child !== child) return
      this.child = undefined
      this.retiring = false
      this.rejectPending(Object.assign(failure(code ?? 'INSPECTOR_EXITED'), { signal: signal || undefined }))
    }
    child.once('close', finished)
    child.once('error', (error) => {
      if (this.child !== child) return
      this.rejectPending(error)
      this.retire(child)
    })
    child.stdin.on('error', (error) => {
      if (this.child !== child) return
      this.rejectPending(error)
      this.retire(child)
    })
    return child
  }

  private rejectPending(error: Error): void {
    const pending = this.pending
    this.pending = undefined
    if (!pending) return
    clearTimeout(pending.timer)
    pending.reject(error)
  }

  private retire(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child || this.retiring) return
    this.retiring = true
    child.stdin.end()
    child.kill()
  }

  public stop(): void {
    this.stopped = true
    this.rejectPending(failure('INSPECTOR_STOPPED'))
    if (this.child) this.retire(this.child)
  }
}

const inspector = new AdbOwnerInspector()
export const inspectPrivateAdbOwner = (): Promise<{ stdout: string }> => inspector.inspect()
export const stopPrivateAdbOwnerInspector = (): void => inspector.stop()
