$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$bridge = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '../server/windowsMediaBridge.ps1'))
$match = [regex]::Match($bridge, "(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@")
if (-not $match.Success) { throw 'Production C# block not found' }
$fixtures = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'dispatchReadFixtures.cs'))
# Only declarations and fake managed dispatch objects are executed. The bridge
# request loop, active COM applications, players and audio devices stay unused.
Add-Type -TypeDefinition ($match.Groups[1].Value + [Environment]::NewLine + $fixtures)
$results = [EvoDispatchProperty]::RunDispatchReadFixtures()

$tokens = $null; $parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseInput($bridge, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$fn = $ast.Find({ param($node)
  $node -is [Management.Automation.Language.FunctionDefinitionAst] -and
  $node.Name -eq 'Get-JRiverAutomationStatus'
}, $true)
if (-not $fn) { throw 'Production JRiver read function not found' }
. ([scriptblock]::Create($fn.Extent.Text))
$script:released = [Collections.Generic.List[object]]::new()
$script:resets = 0
function Release-ComReference($Value) { if ($null -ne $Value) { $script:released.Add($Value) } }
function Reset-JRiverAutomation { $script:resets++; $script:jriverAutomation = $null }
$fixture = [EvoDispatchProperty+JRiverReadFixture]::new()
$script:jriverAutomation = $fixture.Application
$first = Get-JRiverAutomationStatus
if (-not $first -or $first.Title -ne 'First' -or $first.Artist -ne 'Album Artist' -or
    $first.PositionMs -ne 5250 -or $first.DurationMs -ne 180000 -or $first.IsPlaying -or
    $first.ActiveZone -ne 2 -or $first.FileId -ne 314) { throw 'JRiver initial read/fallback changed' }
if ($script:released.Count -ne 4 -or
    -not [object]::ReferenceEquals($script:released[0], $fixture.Playback) -or
    -not [object]::ReferenceEquals($script:released[1], $fixture.File) -or
    -not [object]::ReferenceEquals($script:released[2], $fixture.Zone) -or
    -not [object]::ReferenceEquals($script:released[3], $fixture.Zones)) { throw 'JRiver objects not released in original order' }
$results['jriver_snapshot_and_release_order'] = 'pass'

$fixture.ActiveZone = 8; $fixture.State = 2; $fixture.Position = 91.625
$fixture.Duration = 350; $fixture.Title = 'Changed'; $fixture.Artist = 'New Artist'
$script:released.Clear()
$second = Get-JRiverAutomationStatus
if (-not $second -or $second.Title -ne 'Changed' -or $second.Artist -ne 'New Artist' -or
    $second.PositionMs -ne 91625 -or $second.DurationMs -ne 350000 -or -not $second.IsPlaying -or
    $second.ActiveZone -ne 8 -or $script:released.Count -ne 4) { throw 'JRiver state/zone/metadata must stay fresh' }
$results['jriver_state_seek_metadata_and_zone_are_fresh'] = 'pass'

$fixture.FailTitle = $true; $script:released.Clear()
$failed = Get-JRiverAutomationStatus
if ($null -ne $failed -or $script:resets -ne 1 -or $script:released.Count -ne 4 -or
    $null -ne $script:jriverAutomation) { throw 'JRiver error must invalidate automation and release all children' }
$results['jriver_error_invalidates_and_releases'] = 'pass'
$fixture.FailTitle = $false; $script:jriverAutomation = $fixture.Application
if ($null -eq (Get-JRiverAutomationStatus)) { throw 'JRiver later valid application must recover' }
$results['jriver_recovers_with_valid_application'] = 'pass'
$results | ConvertTo-Json -Compress
