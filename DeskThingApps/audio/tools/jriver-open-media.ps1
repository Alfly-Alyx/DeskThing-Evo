$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class JRiverOpenMediaProbe
{
    private const int SystemExtendedHandleInformation = 64;
    private const uint ProcessDuplicateHandle = 0x0040;
    private const uint DuplicateSameAccess = 0x00000002;
    private const uint FileTypeDisk = 0x0001;

    [StructLayout(LayoutKind.Sequential)]
    private struct SystemHandleEntry
    {
        public IntPtr Object;
        public IntPtr UniqueProcessId;
        public IntPtr HandleValue;
        public uint GrantedAccess;
        public ushort CreatorBackTraceIndex;
        public ushort ObjectTypeIndex;
        public uint HandleAttributes;
        public uint Reserved;
    }

    [DllImport("ntdll.dll")]
    private static extern int NtQuerySystemInformation(
        int informationClass,
        IntPtr information,
        int informationLength,
        out int returnLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DuplicateHandle(
        IntPtr sourceProcess,
        IntPtr sourceHandle,
        IntPtr targetProcess,
        out IntPtr targetHandle,
        uint desiredAccess,
        bool inheritHandle,
        uint options);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll")]
    private static extern uint GetFileType(IntPtr handle);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(
        IntPtr handle,
        StringBuilder path,
        uint pathLength,
        uint flags);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    public static string[] GetFiles(uint processId)
    {
        var sourceProcess = OpenProcess(ProcessDuplicateHandle, false, processId);
        if (sourceProcess == IntPtr.Zero)
            throw new Win32Exception(Marshal.GetLastWin32Error());

        IntPtr buffer = IntPtr.Zero;
        try
        {
            var bufferSize = 1024 * 1024;
            int required;
            int status;
            while (true)
            {
                buffer = Marshal.AllocHGlobal(bufferSize);
                status = NtQuerySystemInformation(
                    SystemExtendedHandleInformation,
                    buffer,
                    bufferSize,
                    out required);
                if (status == 0) break;
                Marshal.FreeHGlobal(buffer);
                buffer = IntPtr.Zero;
                if (status != unchecked((int)0xC0000004))
                    throw new InvalidOperationException("NtQuerySystemInformation failed: 0x" + status.ToString("X8"));
                bufferSize = Math.Max(bufferSize * 2, required + 65536);
            }

            var count = Marshal.ReadIntPtr(buffer).ToInt64();
            var entrySize = Marshal.SizeOf(typeof(SystemHandleEntry));
            var position = IntPtr.Add(buffer, IntPtr.Size * 2);
            var result = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var currentProcess = GetCurrentProcess();

            for (long index = 0; index < count; index++)
            {
                var entry = (SystemHandleEntry)Marshal.PtrToStructure(position, typeof(SystemHandleEntry));
                position = IntPtr.Add(position, entrySize);
                if (entry.UniqueProcessId.ToInt64() != processId) continue;

                IntPtr duplicate;
                if (!DuplicateHandle(
                    sourceProcess,
                    entry.HandleValue,
                    currentProcess,
                    out duplicate,
                    0,
                    false,
                    DuplicateSameAccess)) continue;

                try
                {
                    if (GetFileType(duplicate) != FileTypeDisk) continue;
                    var path = new StringBuilder(32768);
                    var length = GetFinalPathNameByHandle(duplicate, path, (uint)path.Capacity, 0);
                    if (length == 0 || length >= path.Capacity) continue;
                    var value = path.ToString();
                    if (value.StartsWith(@"\\?\", StringComparison.Ordinal)) value = value.Substring(4);
                    result.Add(value);
                }
                finally
                {
                    CloseHandle(duplicate);
                }
            }

            var files = new string[result.Count];
            result.CopyTo(files);
            Array.Sort(files, StringComparer.OrdinalIgnoreCase);
            return files;
        }
        finally
        {
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
            CloseHandle(sourceProcess);
        }
    }
}

public static class JRiverRestartManagerProbe
{
    private const int MoreData = 234;

    [StructLayout(LayoutKind.Sequential)]
    private struct UniqueProcess
    {
        public int ProcessId;
        public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
    }

    private enum AppType
    {
        Unknown = 0,
        MainWindow = 1,
        OtherWindow = 2,
        Service = 3,
        Explorer = 4,
        Console = 5,
        Critical = 1000
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessInfo
    {
        public UniqueProcess Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
        public string ApplicationName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
        public string ServiceShortName;
        public AppType ApplicationType;
        public uint AppStatus;
        public uint TerminalSessionId;
        [MarshalAs(UnmanagedType.Bool)]
        public bool Restartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    private static extern int RmStartSession(out uint sessionHandle, int flags, StringBuilder sessionKey);

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    private static extern int RmRegisterResources(
        uint sessionHandle,
        uint fileCount,
        string[] fileNames,
        uint applicationCount,
        IntPtr applications,
        uint serviceCount,
        string[] serviceNames);

    [DllImport("rstrtmgr.dll")]
    private static extern int RmGetList(
        uint sessionHandle,
        out uint needed,
        ref uint count,
        [In, Out] ProcessInfo[] affectedApps,
        ref uint rebootReasons);

    [DllImport("rstrtmgr.dll")]
    private static extern int RmEndSession(uint sessionHandle);

    public static bool IsOpenBy(string path, int processId)
    {
        uint session;
        var key = new StringBuilder(Guid.NewGuid().ToString("N"), 33);
        if (RmStartSession(out session, 0, key) != 0) return false;
        try
        {
            if (RmRegisterResources(session, 1, new[] { path }, 0, IntPtr.Zero, 0, null) != 0)
                return false;

            uint needed;
            uint count = 0;
            uint reasons = 0;
            var status = RmGetList(session, out needed, ref count, null, ref reasons);
            if (status != MoreData || needed == 0) return false;
            var applications = new ProcessInfo[needed];
            count = needed;
            status = RmGetList(session, out needed, ref count, applications, ref reasons);
            if (status != 0) return false;
            for (var index = 0; index < count; index++)
                if (applications[index].Process.ProcessId == processId) return true;
            return false;
        }
        finally
        {
            RmEndSession(session);
        }
    }
}
'@

$mediaExtensions = @(
  '.aac', '.aif', '.aiff', '.ape', '.flac', '.m4a', '.m4b', '.mp3',
  '.mp4', '.mkv', '.mov', '.mpeg', '.mpg', '.ogg', '.opus', '.wav',
  '.webm', '.wma', '.wmv'
)

$process = Get-Process -ErrorAction Stop |
  Where-Object { $_.ProcessName -match '^Media (?:Center|Jukebox)(?:\s+\d+)?$' } |
  Select-Object -First 1

# Media files to test, given on the command line:
#   .\jriver-open-media.ps1 'D:\Music\a.mp3' 'D:\Music\b.flac'
$probePaths = @($args)
if ($probePaths.Count -eq 0) { throw 'Give one or more media file paths to test.' }

$probePaths | ForEach-Object {
  [pscustomobject]@{
    Path = $_
    IsOpenByJRiver = [JRiverRestartManagerProbe]::IsOpenBy($_, $process.Id)
  }
}
