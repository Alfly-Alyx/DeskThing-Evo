param([switch]$Protocol)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$bridge = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '../server/windowsVolumeBridge.ps1'))
$match = [regex]::Match($bridge, "(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@")
if (-not $match.Success) { throw 'Production volume C# block not found' }
if ($Protocol) {
  # Exercise the real JSON command dispatch with the native layer replaced.
  # No EvoWindowsVolume type exists: an accidental endpoint call would fail.
  Add-Type -TypeDefinition @'
public static class EvoNativeVolumeFlyout
{
    public static bool SetCompactMode(bool compact)
    {
        System.Console.Error.WriteLine(compact ? "display:compact" : "display:full");
        return true;
    }
    public static bool Compact() { throw new System.Exception("Unexpected volume path"); }
}
'@
  $dispatch = $bridge.Substring($match.Index + $match.Length)
  & ([scriptblock]::Create($dispatch))
  exit
}
$fixtures = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'nativeVolumeFlyoutFixtures.cs'))
# Compile production declarations only. Policy/transaction cases use managed
# windows; one invisible test-owned window verifies DPI behavior. No system
# flyout, audio endpoint, player, input or bridge command is used.
Add-Type -TypeDefinition ($match.Groups[1].Value + [Environment]::NewLine + $fixtures)
[NativeVolumeFlyoutTests]::RunAll() | ConvertTo-Json -Compress
