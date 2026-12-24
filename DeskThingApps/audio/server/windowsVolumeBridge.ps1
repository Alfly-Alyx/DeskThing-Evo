$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

// Windows has no supported setting for hiding only the media portion of this
// flyout. Limit this optional clipping to its verified Windows 10 layout. It
// never changes a media session, synthesizes an input or draws another OSD.
public static class EvoNativeVolumeFlyout
{
    private static readonly IWindowApi Native = new NativeWindowApi();
    private static bool compactEnabled = true;
    private const string OwnershipProperty = "DeskThingEvo.VolumeFlyout.Compact.v1";
    private const string PendingProperty = "DeskThingEvo.VolumeFlyout.Pending.v1";

    public sealed class Window
    {
        public IntPtr Handle;
        public uint ProcessId;
        public uint Dpi;
        public int Width;
        public int Height;
    }

    public sealed class Region
    {
        // -1: failed inspection, 0: no explicit region, 1: empty, 2: rectangle,
        // 3: complex. A foreign region, including an empty one, is preserved.
        public int Kind;
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    public interface IWindowApi
    {
        int WindowsBuild();
        Window[] FindVerifiedWindows();
        Region ReadRegion(Window window);
        long ReadMarker(Window window);
        bool ChangeRegion(Window window, Region previous, long marker, int width, int height);
    }

    public static bool Compact()
    {
        return compactEnabled && TrySet(Native, true);
    }

    public static bool SetCompactMode(bool compact)
    {
        compactEnabled = compact;
        return TrySet(Native, compact);
    }

    // The pure policy is also exercised with managed windows in the tests;
    // tests never need to show a flyout or send a volume/mute command.
    public static bool TrySet(IWindowApi api, bool compact)
    {
        try
        {
            int build = api.WindowsBuild();
            if (build < 19041 || build > 19045) return false;
            Window[] windows = api.FindVerifiedWindows();
            if (windows == null || windows.Length != 1) return false;
            Window window = windows[0];
            if (window.Handle == IntPtr.Zero || window.ProcessId == 0 ||
                window.Dpi < 96 || window.Dpi > 480) return false;
            int width = (int)Math.Round(65.0 * window.Dpi / 96.0);
            int height = (int)Math.Round(140.0 * window.Dpi / 96.0);
            if (Math.Abs(window.Height - height) > 1 || window.Width < width ||
                window.Width > (int)Math.Round(1000.0 * window.Dpi / 96.0)) return false;

            Region previous = api.ReadRegion(window);
            if (previous == null || previous.Kind < 0) return false;
            long marker = api.ReadMarker(window);
            int oldWidth = (int)((marker >> 16) & 65535);
            int oldHeight = (int)(marker & 65535);
            bool owned = marker > 0 && marker <= Int32.MaxValue &&
                oldWidth >= 65 && oldWidth <= 325 && oldHeight >= 140 && oldHeight <= 700 &&
                Math.Abs(oldWidth * 140 - oldHeight * 65) <= 140 &&
                previous.Kind == 2 && previous.Left == 0 && previous.Top == 0 &&
                previous.Right == oldWidth && previous.Bottom == oldHeight;
            if (previous.Kind != 0 && !owned) return false;
            // An unexplained marker/region combination is not ours to replace.
            if (previous.Kind == 0 && marker != 0) return false;
            if (!compact && !owned) return true;
            if (compact && owned && oldWidth == width && oldHeight == height) return true;
            return api.ChangeRegion(window, previous, marker,
                compact ? width : 0, compact ? height : 0);
        }
        catch
        {
            // Display customization must never prevent the existing volume path.
            return false;
        }
    }

    internal static bool MarkerMatches(Region region, long marker)
    {
        return marker > 0 && region.Kind == 2 && region.Left == 0 && region.Top == 0 &&
            region.Right == (int)((marker >> 16) & 65535) && region.Bottom == (int)(marker & 65535);
    }

    internal static bool ChangeMarkedRegion(long previousMarker, int width, int height,
        Func<int, int, bool> setRegion, Func<long, bool> setPrimary, Func<long, bool> setPending,
        Action clearPrimary, Action clearPending)
    {
        if (width == 0)
        {
            if (!setRegion(0, 0)) return false;
            clearPrimary();
            clearPending();
            return true;
        }
        // Keep the previous clip identifiable before replacing a pending marker
        // left by an earlier failed promotion (including across helper restarts).
        if (previousMarker != 0 && !setPrimary(previousMarker)) return false;
        long marker = width * 65536L + height;
        if (!setPending(marker)) return false;
        if (!setRegion(width, height))
        {
            clearPending();
            return false;
        }
        // A failed promotion leaves the matching pending marker in place. Undo
        // can therefore still identify the clip; no fallible visible rollback.
        if (setPrimary(marker)) clearPending();
        return true;
    }

    private sealed class NativeWindowApi : IWindowApi
    {
        public int WindowsBuild()
        {
            var version = new OsVersion();
            version.Size = Marshal.SizeOf(typeof(OsVersion));
            return RtlGetVersion(ref version) == 0 && version.Major == 10 && version.Minor == 0
                ? version.Build : 0;
        }

        public Window[] FindVerifiedWindows()
        {
            IntPtr context = SetThreadDpiAwarenessContext(new IntPtr(-4));
            if (context == IntPtr.Zero) return new Window[0];
            try
            {
                var result = new List<Window>();
                IntPtr cursor = IntPtr.Zero;
                for (int count = 0; count < 64; count++)
                {
                    cursor = FindWindowEx(IntPtr.Zero, cursor, "NativeHWNDHost", null);
                    if (cursor == IntPtr.Zero) return result.ToArray();
                    Window window;
                    if (TryInspect(cursor, out window)) result.Add(window);
                }
                // An unexpectedly large/unstable inventory cannot select a target.
                return new Window[0];
            }
            finally { SetThreadDpiAwarenessContext(context); }
        }

        private static bool TryInspect(IntPtr handle, out Window window)
        {
            window = null;
            var className = new StringBuilder(64);
            if (!IsWindow(handle) || GetClassName(handle, className, className.Capacity) == 0 ||
                className.ToString() != "NativeHWNDHost") return false;
            IntPtr child = FindWindowEx(handle, IntPtr.Zero, "DirectUIHWND", null);
            uint pid, childPid, shellPid;
            if (child == IntPtr.Zero || GetWindowThreadProcessId(handle, out pid) == 0 ||
                GetWindowThreadProcessId(child, out childPid) == 0 || pid != childPid) return false;
            GetWindowThreadProcessId(GetShellWindow(), out shellPid);
            if (pid == 0 || (pid != shellPid && !IsShellExperienceHost(pid))) return false;
            // The known flyout is top-level and left-to-right. Do not crop a
            // mirrored or unrelated NativeHWNDHost with a similar child.
            long style = WindowStyle(handle, -16);
            long extendedStyle = WindowStyle(handle, -20);
            if ((style & 0x40000000L) != 0 || (extendedStyle & 0x00400000L) != 0) return false;
            Rect bounds;
            if (!GetWindowRect(handle, out bounds)) return false;
            window = new Window { Handle = handle, ProcessId = pid, Dpi = GetDpiForWindow(handle),
                Width = bounds.Right - bounds.Left, Height = bounds.Bottom - bounds.Top };
            return true;
        }

        private static bool IsShellExperienceHost(uint pid)
        {
            IntPtr process = OpenProcess(0x1000, false, pid);
            if (process == IntPtr.Zero) return false;
            try
            {
                var path = new StringBuilder(1024);
                int size = path.Capacity;
                string expected = System.IO.Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.Windows),
                    @"SystemApps\ShellExperienceHost_cw5n1h2txyewy\ShellExperienceHost.exe");
                return QueryFullProcessImageName(process, 0, path, ref size) &&
                    String.Equals(path.ToString(), expected, StringComparison.OrdinalIgnoreCase);
            }
            finally { CloseHandle(process); }
        }

        public Region ReadRegion(Window window)
        {
            // Windows PowerShell is DPI-unaware: GetWindowRgn also virtualizes
            // its result. Read it in the same physical coordinates as the clip.
            IntPtr context = SetThreadDpiAwarenessContext(new IntPtr(-4));
            if (context == IntPtr.Zero) return new Region { Kind = -1 };
            IntPtr region = IntPtr.Zero;
            try
            {
                region = CreateRectRgn(0, 0, 0, 0);
                if (region == IntPtr.Zero) return new Region { Kind = -1 };
                SetLastError(0);
                int kind = GetWindowRgn(window.Handle, region);
                int error = Marshal.GetLastWin32Error();
                // GetWindowRgn also returns zero when there is no region. Reject
                // an explicit failure or a vanished HWND instead of clipping it.
                if (kind == 0) return new Region {
                    Kind = error == 0 && IsWindow(window.Handle) ? 0 : -1 };
                Rect bounds;
                if (GetRgnBox(region, out bounds) == 0) return new Region { Kind = -1 };
                return new Region { Kind = kind, Left = bounds.Left, Top = bounds.Top,
                    Right = bounds.Right, Bottom = bounds.Bottom };
            }
            finally
            {
                if (region != IntPtr.Zero) DeleteObject(region);
                SetThreadDpiAwarenessContext(context);
            }
        }

        public long ReadMarker(Window window)
        {
            Region region = ReadRegion(window);
            long pending = GetProp(window.Handle, PendingProperty).ToInt64();
            if (MarkerMatches(region, pending)) return pending;
            long primary = GetProp(window.Handle, OwnershipProperty).ToInt64();
            return MarkerMatches(region, primary) ? primary : 0;
        }

        public bool ChangeRegion(Window window, Region previous, long marker, int width, int height)
        {
            IntPtr context = SetThreadDpiAwarenessContext(new IntPtr(-4));
            if (context == IntPtr.Zero) return false;
            try
            {
                Window current;
                if (!TryInspect(window.Handle, out current) || current.ProcessId != window.ProcessId ||
                    current.Dpi != window.Dpi || current.Width != window.Width || current.Height != window.Height ||
                    ReadMarker(window) != marker) return false;
                Region fresh = ReadRegion(window);
                if (fresh.Kind != previous.Kind || fresh.Left != previous.Left || fresh.Top != previous.Top ||
                    fresh.Right != previous.Right || fresh.Bottom != previous.Bottom) return false;
                return ChangeMarkedRegion(marker, width, height,
                    (w, h) => SetRegion(window.Handle, w, h),
                    value => SetProp(window.Handle, OwnershipProperty, new IntPtr(value)),
                    value => SetProp(window.Handle, PendingProperty, new IntPtr(value)),
                    () => { RemoveProp(window.Handle, OwnershipProperty); },
                    () => { RemoveProp(window.Handle, PendingProperty); });
            }
            finally { SetThreadDpiAwarenessContext(context); }
        }

        private static bool SetRegion(IntPtr window, int width, int height)
        {
            IntPtr region = width == 0 ? IntPtr.Zero : CreateRectRgn(0, 0, width, height);
            if (width != 0 && region == IntPtr.Zero) return false;
            if (SetWindowRgn(window, region, true) != 0) return true;
            // Windows owns the handle only after a successful SetWindowRgn.
            if (region != IntPtr.Zero) DeleteObject(region);
            return false;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct OsVersion
    {
        public int Size, Major, Minor, Build, Platform;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string ServicePack;
    }
    private static long WindowStyle(IntPtr window, int index)
    {
        return IntPtr.Size == 8 ? GetWindowLongPtr(window, index).ToInt64() : GetWindowLong(window, index);
    }
    [DllImport("ntdll.dll", CharSet = CharSet.Unicode)] private static extern int RtlGetVersion(ref OsVersion version);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string name);
    [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder value, int capacity);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr(IntPtr window, int index);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll", SetLastError = true)] private static extern int GetWindowRgn(IntPtr window, IntPtr region);
    [DllImport("user32.dll")] private static extern int SetWindowRgn(IntPtr window, IntPtr region, bool redraw);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetProp(IntPtr window, string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool SetProp(IntPtr window, string name, IntPtr value);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr RemoveProp(IntPtr window, string name);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
    [DllImport("gdi32.dll")] private static extern int GetRgnBox(IntPtr region, out Rect bounds);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr value);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int size);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] private static extern void SetLastError(uint error);
}

public static class EvoWindowsVolume
{
    private const uint ClsctxAll = 23;

    private const uint WmAppCommand = 0x0319;

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindWindow(string className, string windowName);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    [ComImport]
    [Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumeratorComObject { }

    [ComImport]
    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, uint stateMask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
        [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
        [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
    }

    [ComImport]
    [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, uint clsctx, IntPtr activationParams,
            [MarshalAs(UnmanagedType.IUnknown)] out object instance);
        [PreserveSig] int OpenPropertyStore(uint access, out IntPtr properties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out uint state);
    }

    [ComImport]
    [Guid("5CDF2C82-841E-4546-9722-0CF74078229A")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioEndpointVolume
    {
        [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int GetChannelCount(out uint count);
        [PreserveSig] int SetMasterVolumeLevel(float level, Guid context);
        [PreserveSig] int SetMasterVolumeLevelScalar(float level, Guid context);
        [PreserveSig] int GetMasterVolumeLevel(out float level);
        [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
        [PreserveSig] int SetChannelVolumeLevel(uint channel, float level, Guid context);
        [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, Guid context);
        [PreserveSig] int GetChannelVolumeLevel(uint channel, out float level);
        [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
        [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool muted, Guid context);
        [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool muted);
        [PreserveSig] int GetVolumeStepInfo(out uint step, out uint stepCount);
        [PreserveSig] int VolumeStepUp(Guid context);
        [PreserveSig] int VolumeStepDown(Guid context);
        [PreserveSig] int QueryHardwareSupport(out uint mask);
        [PreserveSig] int GetVolumeRange(out float minimum, out float maximum, out float increment);
    }

    public static bool Send(int appCommand)
    {
        // Send WM_APPCOMMAND to the Windows taskbar itself. The foreground
        // application never receives it, so Windows changes the master volume
        // and opens its genuine volume flyout without an Evo imitation.
        int shellCommand;
        switch (appCommand)
        {
            case 8: shellCommand = 8; break;
            case 9: shellCommand = 10; break;
            case 10: shellCommand = 9; break;
            default: return false;
        }
        var taskbar = FindWindow("Shell_TrayWnd", null);
        if (taskbar == IntPtr.Zero) return false;
        SendMessage(taskbar, WmAppCommand, taskbar, new IntPtr(shellCommand << 16));
        return true;
    }

    public static int GetVolumePercent()
    {
        IMMDeviceEnumerator enumerator = null;
        IMMDevice device = null;
        object endpointObject = null;
        try
        {
            enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
            if (enumerator.GetDefaultAudioEndpoint(0, 1, out device) != 0 || device == null)
                return -1;

            var endpointId = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
            if (device.Activate(ref endpointId, ClsctxAll, IntPtr.Zero, out endpointObject) != 0 || endpointObject == null)
                return -1;

            var endpoint = (IAudioEndpointVolume)endpointObject;
            float scalar;
            if (endpoint.GetMasterVolumeLevelScalar(out scalar) != 0) return -1;
            return Math.Max(0, Math.Min(100, (int)Math.Round(scalar * 100.0f, MidpointRounding.AwayFromZero)));
        }
        finally
        {
            if (endpointObject != null && Marshal.IsComObject(endpointObject)) Marshal.ReleaseComObject(endpointObject);
            if (device != null && Marshal.IsComObject(device)) Marshal.ReleaseComObject(device);
            if (enumerator != null && Marshal.IsComObject(enumerator)) Marshal.ReleaseComObject(enumerator);
        }
    }

    public static int GetMuteState()
    {
        IMMDeviceEnumerator enumerator = null;
        IMMDevice device = null;
        object endpointObject = null;
        try
        {
            enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
            if (enumerator.GetDefaultAudioEndpoint(0, 1, out device) != 0 || device == null)
                return -1;

            var endpointId = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
            if (device.Activate(ref endpointId, ClsctxAll, IntPtr.Zero, out endpointObject) != 0 || endpointObject == null)
                return -1;

            var endpoint = (IAudioEndpointVolume)endpointObject;
            bool muted;
            if (endpoint.GetMute(out muted) != 0) return -1;
            return muted ? 1 : 0;
        }
        finally
        {
            if (endpointObject != null && Marshal.IsComObject(endpointObject)) Marshal.ReleaseComObject(endpointObject);
            if (device != null && Marshal.IsComObject(device)) Marshal.ReleaseComObject(device);
            if (enumerator != null && Marshal.IsComObject(enumerator)) Marshal.ReleaseComObject(enumerator);
        }
    }

    public static int ApplyDirect(int appCommand)
    {
        IMMDeviceEnumerator enumerator = null;
        IMMDevice device = null;
        object endpointObject = null;
        try
        {
            enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
            if (enumerator.GetDefaultAudioEndpoint(0, 1, out device) != 0 || device == null)
                return -1;

            var endpointId = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
            if (device.Activate(ref endpointId, ClsctxAll, IntPtr.Zero, out endpointObject) != 0 || endpointObject == null)
                return -1;

            var endpoint = (IAudioEndpointVolume)endpointObject;
            var context = Guid.Empty;
            int result;
            if (appCommand == 9 || appCommand == 10)
            {
                float currentScalar;
                result = endpoint.GetMasterVolumeLevelScalar(out currentScalar);
                if (result == 0)
                {
                    var direction = appCommand == 9 ? 0.02f : -0.02f;
                    var targetScalar = Math.Max(0.0f, Math.Min(1.0f, currentScalar + direction));
                    result = endpoint.SetMasterVolumeLevelScalar(targetScalar, context);
                }
            }
            else if (appCommand == 8)
            {
                bool muted;
                result = endpoint.GetMute(out muted);
                if (result == 0) result = endpoint.SetMute(!muted, context);
            }
            else
                return -1;

            if (result != 0) return -1;
            float scalar;
            if (endpoint.GetMasterVolumeLevelScalar(out scalar) != 0) return -1;
            return Math.Max(0, Math.Min(100, (int)Math.Round(scalar * 100.0f, MidpointRounding.AwayFromZero)));
        }
        finally
        {
            if (endpointObject != null && Marshal.IsComObject(endpointObject)) Marshal.ReleaseComObject(endpointObject);
            if (device != null && Marshal.IsComObject(device)) Marshal.ReleaseComObject(device);
            if (enumerator != null && Marshal.IsComObject(enumerator)) Marshal.ReleaseComObject(enumerator);
        }
    }
}
'@

function Write-VolumeResponse {
  param([Parameter(Mandatory)] $Value)
  [Console]::Out.WriteLine(($Value | ConvertTo-Json -Compress -Depth 3))
  [Console]::Out.Flush()
}

while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }

  try {
    $request = $line | ConvertFrom-Json
    if ($request.command -eq 'flyout_full' -or $request.command -eq 'flyout_compact') {
      # Explicit display-only recovery; no endpoint or transport call is made.
      $changed = [EvoNativeVolumeFlyout]::SetCompactMode($request.command -eq 'flyout_compact')
      Write-VolumeResponse ([pscustomobject]@{
        requestId = $request.requestId
        ok = $changed
      })
      continue
    }
    $appCommand = switch ($request.command) {
      'volume_mute' { 8 }
      'volume_up' { 9 }
      'volume_down' { 10 }
      default { $null }
    }

    if ($null -eq $appCommand) { throw 'Unsupported volume command.' }
    [void][EvoNativeVolumeFlyout]::Compact()
    $repetitions = if ($request.repetitions) {
      [math]::Min(20, [math]::Max(1, [int]$request.repetitions))
    } else {
      1
    }

    $volume = -1
    if ($appCommand -eq 8) {
      $beforeMute = [EvoWindowsVolume]::GetMuteState()
      if (-not [EvoWindowsVolume]::Send([int]$appCommand)) {
        throw 'Windows rejected the native mute command.'
      }

      $deadline = [DateTime]::UtcNow.AddMilliseconds(32)
      do {
        Start-Sleep -Milliseconds 4
        $afterMute = [EvoWindowsVolume]::GetMuteState()
      } while ($afterMute -eq $beforeMute -and [DateTime]::UtcNow -lt $deadline)

      if ($afterMute -eq $beforeMute) {
        $volume = [EvoWindowsVolume]::ApplyDirect([int]$appCommand)
      } else {
        $volume = [EvoWindowsVolume]::GetVolumePercent()
      }
      if ($volume -lt 0) { throw 'Windows rejected the mute command.' }
    } else {
      $before = [EvoWindowsVolume]::GetVolumePercent()
      for ($index = 0; $index -lt $repetitions; $index++) {
        if (-not [EvoWindowsVolume]::Send([int]$appCommand)) {
          throw 'Windows rejected the native volume command.'
        }
        if ($index -lt ($repetitions - 1)) { Start-Sleep -Milliseconds 3 }
      }

      # The taskbar command opens Windows' genuine volume flyout. If Windows
      # nevertheless ignores the endpoint change, preserve that native display
      # and apply the requested steps directly without adding lag to each step.
      $deadline = [DateTime]::UtcNow.AddMilliseconds(32)
      do {
        Start-Sleep -Milliseconds 4
        $volume = [EvoWindowsVolume]::GetVolumePercent()
        $moved =
          ($appCommand -eq 9 -and $volume -gt $before) -or
          ($appCommand -eq 10 -and $volume -lt $before)
      } while (-not $moved -and [DateTime]::UtcNow -lt $deadline)

      if (-not $moved) {
        for ($index = 0; $index -lt $repetitions; $index++) {
          $volume = [EvoWindowsVolume]::ApplyDirect([int]$appCommand)
          if ($volume -lt 0) { throw 'Windows rejected the direct volume command.' }
        }
      }
    }

    [void][EvoNativeVolumeFlyout]::Compact()
    Write-VolumeResponse ([pscustomobject]@{
      requestId = $request.requestId
      ok = $true
      volume = if ($volume -ge 0) { $volume } else { $null }
    })
  } catch {
    Write-VolumeResponse ([pscustomobject]@{
      requestId = $request.requestId
      ok = $false
      error = $_.Exception.Message
    })
  }
}
