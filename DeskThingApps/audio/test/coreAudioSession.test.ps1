$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$bridge = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '../server/windowsMediaBridge.ps1'))
$match = [regex]::Match($bridge, "(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@")
if (-not $match.Success) { throw 'Production Core Audio C# block not found' }
$fixtures = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'coreAudioSessionFixtures.cs'))
# Compile only the production C# declarations and managed test interfaces.
# No PowerShell bridge loop, audio device, player or transport command is run.
Add-Type -TypeDefinition ($match.Groups[1].Value + [Environment]::NewLine + $fixtures)
[CoreAudioSessionTests]::RunAll() | ConvertTo-Json -Compress
