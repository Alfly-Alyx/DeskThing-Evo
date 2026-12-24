[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+$')][string]$Label,
    [ValidateRange(20,300)][int]$DurationSeconds = 120,
    [ValidateNotNullOrEmpty()][string]$OutputDirectory = (Join-Path $PSScriptRoot 'output')
)
# Read-only diagnostics: never starts an app, changes playback, volume, USB or drivers.
# Keep the sampling and CPU calculation identical to the 0.13.54 baseline sampler.
$ErrorActionPreference = 'Stop'
$OutputDirectory = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
[void][IO.Directory]::CreateDirectory($OutputDirectory)
$installedExe = Join-Path $env:LOCALAPPDATA 'Programs\deskthing-evo\DeskThing Evo.exe'
$privateAdbDirectory = Join-Path $env:APPDATA 'deskthing-evo\adb-isolation\'
$bridgeScriptPattern = [regex]::Escape((Join-Path $env:APPDATA 'deskthing-evo\apps\audio\server\')) + 'windows(?:Media|Volume)Bridge\.ps1'
$cpuCount = [Environment]::ProcessorCount
$os = Get-CimInstance Win32_OperatingSystem
$report = [ordered]@{
    label=$Label; startedAt=[DateTimeOffset]::Now.ToString('o'); logicalProcessors=$cpuCount
    physicalMemoryMiB=[math]::Round($os.TotalVisibleMemorySize/1024,1)
    method='CPU: delta of cumulative process CPU time, divided by elapsed time and logical processor count. RAM: private resident working set from Windows process performance counters. Brief processes that end between samples may be missed.'
    samples=[System.Collections.Generic.List[object]]::new()
}
$outputPath = Join-Path $OutputDirectory ("deskthing-resources-$Label.json")
$previous = @{}
$previousTime = $null
$verifiedRoots = @{}
$verifiedRoles = @{}
$clock = [Diagnostics.Stopwatch]::StartNew()
$index = 0
do {
    $sampleClock = [Diagnostics.Stopwatch]::StartNew()
    $snapshotTime = [DateTimeOffset]::Now
    $processes = @(Get-CimInstance Win32_Process)
    $selected = [System.Collections.Generic.HashSet[int]]::new()
    foreach ($process in $processes) {
        $rootIdentity = "$($process.ProcessId)/$($process.CreationDate.Ticks)"
        if ($verifiedRoots.ContainsKey($rootIdentity) -or $process.ExecutablePath -eq $installedExe -or ($process.CommandLine -match $bridgeScriptPattern) -or ($process.Name -eq 'evo-adb.exe' -and $process.ExecutablePath -and $process.ExecutablePath.StartsWith($privateAdbDirectory, [StringComparison]::OrdinalIgnoreCase))) {
            $verifiedRoots[$rootIdentity] = $true
            [void]$selected.Add([int]$process.ProcessId)
        }
    }
    do {
        $added = $false
        foreach ($process in $processes) {
            if ($selected.Contains([int]$process.ParentProcessId) -and $selected.Add([int]$process.ProcessId)) { $added = $true }
        }
    } while ($added)
    $counters = @{}
    foreach ($counter in Get-CimInstance Win32_PerfRawData_PerfProc_Process) { $counters[[int]$counter.IDProcess] = $counter }
    $rows = [System.Collections.Generic.List[object]]::new()
    $next = @{}
    foreach ($process in $processes) {
        $processId = [int]$process.ProcessId
        if (-not $selected.Contains($processId)) { continue }
        $group = 'Application'
        $role = $process.Name
        if ($process.Name -eq 'evo-adb.exe') { $group='USB'; $role='ADB prive' }
        elseif ($process.CommandLine -match 'windowsMediaBridge\.ps1') { $group='Pont media'; $role='Windows Media Bridge' }
        elseif ($process.CommandLine -match 'windowsVolumeBridge\.ps1') { $group='Pont volume'; $role='Windows Volume Bridge' }
        elseif ($process.Name -match 'powershell|pwsh|conhost') { $group='Autres controles Windows'; $role=$process.Name }
        elseif ($process.CommandLine -match '--type=([^ ]+)') { $role=$matches[1] }
        elseif ($process.ExecutablePath -eq $installedExe) { $role='Processus principal' }
        try { $runtimeProcess = Get-Process -Id $processId -ErrorAction Stop; $cpu = $runtimeProcess.TotalProcessorTime.TotalSeconds } catch { continue }
        $identity = "$processId/$($process.CreationDate.Ticks)"
        if (-not $process.CommandLine -and $verifiedRoles.ContainsKey($identity)) { $group=$verifiedRoles[$identity].group; $role=$verifiedRoles[$identity].role }
        else { $verifiedRoles[$identity]=@{group=$group;role=$role} }
        $deltaCpu = 0.0
        if ($previous.ContainsKey($identity)) { $deltaCpu = [math]::Max([double]0, [double]($cpu-$previous[$identity])) }
        elseif ($previousTime -and $process.CreationDate -and $process.CreationDate.ToUniversalTime() -ge $previousTime.UtcDateTime) { $deltaCpu = $cpu }
        $next[$identity] = $cpu
        $elapsed = if ($previousTime) { ($snapshotTime-$previousTime).TotalSeconds } else { 0 }
        $counter = $counters[$processId]
        $rows.Add([pscustomobject]@{
            id=$processId; parent=[int]$process.ParentProcessId; createdAt=$process.CreationDate; group=$group; role=$role
            detachedBridge=[bool](($process.CommandLine -match $bridgeScriptPattern) -and -not $selected.Contains([int]$process.ParentProcessId))
            cpuSeconds=$cpu; intervalCpuSeconds=$deltaCpu
            cpuPercent=if ($elapsed -gt 0) { 100*$deltaCpu/$elapsed/$cpuCount } else { $null }
            privateResidentMiB=if ($counter) { [double]$counter.WorkingSetPrivate/1MB } else { $null }
            privateCommitMiB=$runtimeProcess.PrivateMemorySize64/1MB
            workingSetMiB=$runtimeProcess.WorkingSet64/1MB
        })
    }
    $groups = @($rows | Group-Object group | ForEach-Object {
        [pscustomobject]@{
            name=$_.Name; processes=$_.Count
            cpuPercent=if ($previousTime) { ($_.Group | Measure-Object cpuPercent -Sum).Sum } else { $null }
            privateResidentMiB=($_.Group | Measure-Object privateResidentMiB -Sum).Sum
            privateCommitMiB=($_.Group | Measure-Object privateCommitMiB -Sum).Sum
            workingSetMiB=($_.Group | Measure-Object workingSetMiB -Sum).Sum
        }
    })
    $sample = [pscustomobject]@{
        at=$snapshotTime.ToString('o'); elapsedSeconds=$clock.Elapsed.TotalSeconds
        intervalSeconds=if ($previousTime) { ($snapshotTime-$previousTime).TotalSeconds } else { 0 }
        cpuPercent=if ($previousTime) { ($rows | Measure-Object cpuPercent -Sum).Sum } else { $null }
        privateResidentMiB=($rows | Measure-Object privateResidentMiB -Sum).Sum
        privateCommitMiB=($rows | Measure-Object privateCommitMiB -Sum).Sum
        workingSetMiB=($rows | Measure-Object workingSetMiB -Sum).Sum
        groups=$groups; processes=@($rows)
    }
    $report.samples.Add($sample)
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $outputPath -Encoding utf8
    if ($index % 6 -eq 0) { [pscustomobject]@{ label=$Label; sample=$index; elapsed=[math]::Round($sample.elapsedSeconds,1); cpuPercent=$sample.cpuPercent; privateResidentMiB=[math]::Round($sample.privateResidentMiB,1); processes=$rows.Count } | ConvertTo-Json -Compress }
    $previous = $next
    $previousTime = $snapshotTime
    $index++
    if ($clock.Elapsed.TotalSeconds -ge $DurationSeconds) { break }
    $delay = [math]::Min([math]::Max(50,5000-$sampleClock.ElapsedMilliseconds),1000*($DurationSeconds-$clock.Elapsed.TotalSeconds))
    Start-Sleep -Milliseconds ([int]$delay)
} while ($true)
[pscustomobject]@{ completed=$true; label=$Label; samples=$report.samples.Count; output=$outputPath } | ConvertTo-Json -Compress
