$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class JRiverDispatchProperty
{
    [ComImport]
    [Guid("00020400-0000-0000-C000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDispatch
    {
        [PreserveSig] int GetTypeInfoCount(out uint count);
        [PreserveSig] int GetTypeInfo(uint index, int localeId, out ITypeInfo typeInfo);
        [PreserveSig] int GetIDsOfNames(
            ref Guid interfaceId,
            [MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr)] string[] names,
            uint nameCount,
            int localeId,
            [Out] int[] dispatchIds);
        [PreserveSig] int Invoke(
            int dispatchId,
            ref Guid interfaceId,
            int localeId,
            short flags,
            ref System.Runtime.InteropServices.ComTypes.DISPPARAMS parameters,
            IntPtr result,
            IntPtr exceptionInfo,
            IntPtr argumentError);
    }

    [DllImport("oleaut32.dll")]
    private static extern int VariantClear(IntPtr variant);

    public static object Get(object target, int dispatchId)
    {
        var dispatch = (IDispatch)target;
        var parameters = new System.Runtime.InteropServices.ComTypes.DISPPARAMS();
        var interfaceId = Guid.Empty;
        var result = Marshal.AllocCoTaskMem(16);
        try
        {
            for (var index = 0; index < 16; index++) Marshal.WriteByte(result, index, 0);
            var status = dispatch.Invoke(
                dispatchId,
                ref interfaceId,
                0,
                2,
                ref parameters,
                result,
                IntPtr.Zero,
                IntPtr.Zero);
            if (status != 0) Marshal.ThrowExceptionForHR(status);
            return Marshal.GetObjectForNativeVariant(result);
        }
        finally
        {
            VariantClear(result);
            Marshal.FreeCoTaskMem(result);
        }
    }
}
'@

try {
  $application = [Runtime.InteropServices.Marshal]::GetActiveObject('MediaJukebox Application')
  $zones = $application.GetZones()
  $zone = $zones.GetZone($zones.GetActiveZone())
  $file = $zone.GetPlayingFile()
  $playback = $zone.GetPlayback()
  $playlist = $zone.GetCurPlaylist()
  [pscustomobject]@{
    Key = $file.GetKey()
    Name = $file.Get('Name', $false)
    Position = [JRiverDispatchProperty]::Get($playback, 3)
    Duration = [JRiverDispatchProperty]::Get($playback, 4)
    State = [JRiverDispatchProperty]::Get($playback, 1)
    PlaylistPosition = [JRiverDispatchProperty]::Get($playlist, 1)
  } | ConvertTo-Json -Compress
} catch {
  $_.Exception.ToString()
}
