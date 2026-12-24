[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Validate', 'Isolate', 'Restore')]
    [string]$Mode,
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9._-]+$')]
    [string]$DeviceSerial,
    # Retained for compatibility with the prototype harness; never executed.
    [string]$AdbPath,
    [Parameter(Mandatory = $true)]
    [string]$BackupPath,
    [Parameter(Mandatory = $true)]
    [string]$ReportPath,
    [switch]$ReleaseTargetBeforeRestart,
    [switch]$AwaitPhysicalReconnect
)

# Prototype only: native Windows ADB discovers interfaces by this GUID.
# This does not exclude an ADB server using the libusb backend.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$evoGuid = '{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}'
$androidGuid = '{F72FE0D4-CBCB-407D-8814-9ED673D0DD6B}'
$report = [ordered]@{ mode = $Mode; serial = $DeviceSerial; success = $false; scope = 'Registry configuration only; active USB isolation requires a separate check'; started = (Get-Date).ToString('o') }
$reportWritable = $false

function Read-DeviceProperty([string]$InstanceId, [string]$KeyName) {
    return (Get-PnpDeviceProperty -InstanceId $InstanceId -KeyName $KeyName -ErrorAction Stop).Data
}

function Read-ExactBytes([System.IO.Stream]$Stream, [int]$Length) {
    $buffer = New-Object byte[] $Length
    $offset = 0
    while ($offset -lt $Length) {
        $received = $Stream.Read($buffer, $offset, $Length - $offset)
        if ($received -eq 0) { throw 'The existing ADB server closed its response early.' }
        $offset += $received
    }
    return ,$buffer
}

function Read-AdbPayload([System.IO.Stream]$Stream) {
    $lengthText = [Text.Encoding]::ASCII.GetString((Read-ExactBytes $Stream 4))
    if ($lengthText -cnotmatch '^[0-9A-Fa-f]{4}$') { throw 'Invalid ADB response length.' }
    $length = [Convert]::ToInt32($lengthText, 16)
    return [Text.Encoding]::UTF8.GetString((Read-ExactBytes $Stream $length))
}

function Invoke-ExistingAdbQuery([string]$Request, [int]$Port = 5037) {
    # Speak only the explicitly selected smart-socket service. A normal adb client can
    # kill a mismatched server or auto-start one after a race, even for devices.
    $client = New-Object Net.Sockets.TcpClient
    try {
        if ($Port -notin @(5037, 5038)) { throw 'Unexpected ADB port.' }
        $connection = $client.ConnectAsync('127.0.0.1', $Port)
        if (-not $connection.Wait(3000)) { throw 'The existing ADB server did not accept the connection.' }
        $stream = $client.GetStream()
        $stream.ReadTimeout = 3000
        $stream.WriteTimeout = 3000
        $bytes = [Text.Encoding]::ASCII.GetBytes(('{0:X4}' -f $Request.Length) + $Request)
        $stream.Write($bytes, 0, $bytes.Length)
        $status = [Text.Encoding]::ASCII.GetString((Read-ExactBytes $stream 4))
        if ($status -ceq 'FAIL') { throw ('ADB discovery refused: ' + (Read-AdbPayload $stream)) }
        if ($status -cne 'OKAY') { throw 'The existing listener did not return a valid ADB response.' }
        return Read-AdbPayload $stream
    } finally {
        $client.Dispose()
    }
}

function Read-ExistingAdbDevices {
    return (Invoke-ExistingAdbQuery 'host:devices-l') -split '\r?\n'
}

function Release-VerifiedTarget([int]$Port, [bool]$Required) {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop | Where-Object { $_.LocalAddress -eq '127.0.0.1' })
    if ($listeners.Count -ne 1) { throw 'No unique localhost ADB listener for targeted release.' }
    $serverPid = $listeners[0].OwningProcess
    $features = (Invoke-ExistingAdbQuery 'host:host-features' $Port) -split ','
    if ($features -contains 'libusb') { throw 'Targeted release is reviewed only for the native Windows backend.' }
    $entries = @((Invoke-ExistingAdbQuery 'host:devices-l' $Port) -split '\r?\n' | Where-Object { $_ -match ('^' + [regex]::Escape($DeviceSerial) + '\s+') })
    if ($entries.Count -eq 0 -and -not $Required) { return }
    if ($entries.Count -ne 1) { throw 'Target for ADB release is absent or ambiguous.' }
    $tokens = $entries[0].Trim() -split '\s+'
    if ($tokens[1] -cne 'device' -or $tokens -cnotcontains 'product:spotify-car-thing' -or $tokens -cnotcontains 'model:Car_Thing') {
        throw 'Target for ADB release is not positively identified as a DeskThing.'
    }
    $transportTokens = @($tokens | Where-Object { $_ -cmatch '^transport_id:[1-9][0-9]*$' })
    if ($transportTokens.Count -ne 1) { throw 'No unique transport ID for the selected DeskThing.' }
    $transportId = $transportTokens[0].Substring('transport_id:'.Length)
    # In the native backend reconnect closes only this transport's WinUSB handles.
    # No server kill, global reconnect, device reboot or hub operation is used.
    $currentListeners = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop | Where-Object { $_.LocalAddress -eq '127.0.0.1' })
    if ($currentListeners.Count -ne 1 -or $currentListeners[0].OwningProcess -ne $serverPid) { throw 'ADB server changed during target identification; refusing release.' }
    $response = Invoke-ExistingAdbQuery ('host-transport-id:' + $transportId + ':reconnect') $Port
    if ($response -notmatch ('^reconnecting ' + [regex]::Escape($DeviceSerial) + '\s')) { throw ('Targeted release failed: ' + $response) }
    return $response.Trim()
}

function Test-AdbLeaf([string]$InstanceId) {
    if ($InstanceId -notmatch '^USB\\VID_[0-9A-F]{4}&PID_[0-9A-F]{4}(?:&MI_[0-9A-F]{2})?\\[^\\]+$') { return $false }
    if ((Read-DeviceProperty $InstanceId 'DEVPKEY_Device_Service') -ine 'WinUSB') { return $false }
    $compatibleIds = @(Read-DeviceProperty $InstanceId 'DEVPKEY_Device_CompatibleIds')
    if ($compatibleIds -inotcontains 'USB\Class_FF&SubClass_42&Prot_01') { return $false }
    $childrenProperty = Get-PnpDeviceProperty -InstanceId $InstanceId -KeyName 'DEVPKEY_Device_Children' -ErrorAction Stop
    # A leaf has DEVPROP_TYPE_EMPTY with no Data member (StrictMode must not
    # treat this documented empty value as a failed property lookup).
    if ([int]$childrenProperty.Type -eq 0) { return $true }
    $children = @($childrenProperty.Data | Where-Object { $_ })
    return $children.Count -eq 0
}

function Get-PhysicalDeviceId([string]$InstanceId) {
    # ADB is either the physical single-function device or one direct child of
    # its composite device. Never search arbitrary ancestors (especially hubs).
    if ($InstanceId -match '^USB\\(VID_[0-9A-F]{4}&PID_[0-9A-F]{4})&MI_[0-9A-F]{2}\\[^\\]+$') {
        $identity = $Matches[1]
        $parent = [string](Read-DeviceProperty $InstanceId 'DEVPKEY_Device_Parent')
        if ($parent -notmatch ('^USB\\' + [regex]::Escape($identity) + '\\[^\\]+$')) {
            throw 'ADB child does not belong directly to the same physical USB device.'
        }
        if ((Read-DeviceProperty $parent 'DEVPKEY_Device_Service') -ine 'usbccgp') {
            throw 'ADB parent is not a standard composite USB device; refusing to traverse it.'
        }
        return $parent
    }
    if ($InstanceId -notmatch '^USB\\VID_[0-9A-F]{4}&PID_[0-9A-F]{4}\\[^\\]+$') {
        throw 'The target is not a physical USB device or its direct interface.'
    }
    return $InstanceId
}

function Assert-TargetIdentity([string]$InstanceId, [string]$Serial) {
    $present = @(Get-PnpDevice -PresentOnly -InstanceId $InstanceId -ErrorAction Stop)
    if ($present.Count -ne 1 -or -not (Test-AdbLeaf $InstanceId)) {
        throw 'The target is not exactly one present, childless WinUSB ADB interface.'
    }
    $physicalId = Get-PhysicalDeviceId $InstanceId
    if (($physicalId -split '\\')[-1] -cne $Serial) {
        throw 'The physical USB device serial does not match the selected DeskThing.'
    }
    return $physicalId
}

function Assert-Guids([string]$ParametersPath, [string]$ExpectedGuid) {
    $guids = @((Get-ItemProperty -LiteralPath $ParametersPath -Name DeviceInterfaceGUIDs).DeviceInterfaceGUIDs)
    if ($guids.Count -ne 1 -or $guids[0] -ine $ExpectedGuid) {
        throw "Unexpected interface configuration; expected only $ExpectedGuid."
    }
}

function Restart-Leaf([string]$InstanceId) {
    # Only the already validated WinUSB leaf. Never its composite parent or hub.
    $restartOutput = & "$env:SystemRoot\System32\pnputil.exe" /restart-device $InstanceId 2>&1
    if ($LASTEXITCODE -ne 0) { throw "Targeted device restart failed ($LASTEXITCODE): $restartOutput" }
    for ($attempt = 0; $attempt -lt 24; $attempt++) {
        Start-Sleep -Milliseconds 500
        $device = Get-PnpDevice -InstanceId $InstanceId -ErrorAction SilentlyContinue
        if ($device -and $device.Status -eq 'OK') { return }
    }
    throw 'The isolated WinUSB interface did not return to OK status.'
}

try {
    if ($AwaitPhysicalReconnect -and $ReleaseTargetBeforeRestart) { throw 'Physical reconnect mode must not also release or restart the device in software.' }
    if ($AwaitPhysicalReconnect -and $Mode -eq 'Validate') { throw 'Physical reconnect mode applies only to configuration changes.' }
    $report.activeIsolationVerified = $false
    $BackupPath = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BackupPath))
    $ReportPath = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ReportPath))
    if ([StringComparer]::OrdinalIgnoreCase.Equals($BackupPath, $ReportPath)) {
        throw 'Backup and report must use different paths; recovery data must not be overwritten.'
    }
    # Both artifacts must be regular files in existing, non-reparse directories.
    # This also prevents junction/symlink aliases from bypassing the path check.
    foreach ($artifactPath in @($BackupPath, $ReportPath)) {
        $artifactParent = Split-Path -Parent $artifactPath
        if (-not (Test-Path -LiteralPath $artifactParent -PathType Container)) {
            throw 'Artifact parent directories must already exist.'
        }
        $pathToCheck = $artifactPath
        while ($pathToCheck) {
            if (Test-Path -LiteralPath $pathToCheck) {
                $item = Get-Item -LiteralPath $pathToCheck -Force
                if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                    throw 'Backup/report paths must not contain reparse points.'
                }
                if ($pathToCheck -eq $artifactPath -and $item.PSIsContainer) { throw 'Artifact path is a directory.' }
            }
            $nextPath = Split-Path -Parent $pathToCheck
            if ($nextPath -eq $pathToCheck) { break }
            $pathToCheck = $nextPath
        }
    }
    $reportWritable = $true
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($Mode -ne 'Validate' -and -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Administrator elevation is required to change this device interface.'
    }

    if ($Mode -eq 'Restore') {
        $backup = Import-Clixml -LiteralPath $BackupPath
        if ($backup.serial -cne $DeviceSerial -or $backup.evoGuid -ine $evoGuid) {
            throw 'Backup identity does not match this prototype and device.'
        }
        $originalGuids = @($backup.originalGuids)
        if ($originalGuids.Count -ne 1 -or $originalGuids[0] -ine $androidGuid) {
            throw 'Backup does not contain the sole original Android interface GUID.'
        }
        $targetId = [string]$backup.instanceId
        $report.physicalInstanceId = Assert-TargetIdentity $targetId $DeviceSerial
        $parametersPath = "HKLM:\SYSTEM\CurrentControlSet\Enum\$targetId\Device Parameters"
        Assert-Guids $parametersPath $evoGuid
        New-ItemProperty -LiteralPath $parametersPath -Name DeviceInterfaceGUIDs -PropertyType MultiString -Value ([string[]]$originalGuids) -Force | Out-Null
        if ($ReleaseTargetBeforeRestart) { $report.targetRelease = Release-VerifiedTarget 5038 $false }
        if ($AwaitPhysicalReconnect) { $report.physicalReconnectRequired = $true } else { Restart-Leaf $targetId }
        Assert-Guids $parametersPath $androidGuid
        $report.instanceId = $targetId
        $report.guids = @((Get-ItemProperty -LiteralPath $parametersPath -Name DeviceInterfaceGUIDs).DeviceInterfaceGUIDs)
        $report.success = $true
    } else {
        # Do not auto-start or replace a shared server during discovery.
        $sharedListener = @(Get-NetTCPConnection -State Listen -LocalPort 5037 -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -eq '127.0.0.1' -or $_.LocalAddress -eq '0.0.0.0' })
        if ($sharedListener.Count -ne 1) { throw 'An existing IPv4 shared ADB server is required for this identification-only step.' }
        $listing = @(Read-ExistingAdbDevices)
        $serialEntries = @($listing | Where-Object { $_ -match ('^' + [regex]::Escape($DeviceSerial) + '\s+') })
        if ($serialEntries.Count -ne 1) { throw 'Device serial absent or duplicated: no unambiguous target.' }
        $tokens = $serialEntries[0].Trim() -split '\s+'
        if ($tokens[1] -cne 'device' -or $tokens -cnotcontains 'product:spotify-car-thing' -or $tokens -cnotcontains 'model:Car_Thing') {
            throw 'Device is not positively identified as an online Spotify Car Thing.'
        }

        $candidates = @()
        foreach ($device in @(Get-PnpDevice -PresentOnly)) {
            try {
                if (-not (Test-AdbLeaf $device.InstanceId)) { continue }
                $physicalId = Get-PhysicalDeviceId $device.InstanceId
                if (($physicalId -split '\\')[-1] -ceq $DeviceSerial) { $candidates += $device }
            } catch { continue }
        }
        if ($candidates.Count -ne 1) { throw "Expected exactly one WinUSB leaf for this device, found $($candidates.Count)." }
        $target = $candidates[0]
        $targetId = $target.InstanceId
        $physicalId = Assert-TargetIdentity $targetId $DeviceSerial
        $parametersPath = "HKLM:\SYSTEM\CurrentControlSet\Enum\$targetId\Device Parameters"
        Assert-Guids $parametersPath $androidGuid
        $originalGuids = @((Get-ItemProperty -LiteralPath $parametersPath -Name DeviceInterfaceGUIDs).DeviceInterfaceGUIDs)
        $report.instanceId = $targetId
        $report.physicalInstanceId = $physicalId
        $report.parent = Read-DeviceProperty $targetId 'DEVPKEY_Device_Parent'
        $report.originalGuids = $originalGuids
        $report.sharedServerPid = $sharedListener[0].OwningProcess
        if ($Mode -eq 'Isolate') {
            if (Test-Path -LiteralPath $BackupPath) { throw 'Backup already exists; refusing to overwrite recovery data.' }
            [pscustomobject]@{
                serial = $DeviceSerial
                instanceId = $targetId
                physicalInstanceId = $physicalId
                originalGuids = [string[]]$originalGuids
                evoGuid = $evoGuid
                created = (Get-Date).ToString('o')
            } | Export-Clixml -LiteralPath $BackupPath
            $mutationStarted = $false
            try {
                # Revalidate immediately before changing the already selected leaf.
                $null = Assert-TargetIdentity $targetId $DeviceSerial
                Assert-Guids $parametersPath $androidGuid
                $mutationStarted = $true
                New-ItemProperty -LiteralPath $parametersPath -Name DeviceInterfaceGUIDs -PropertyType MultiString -Value ([string[]]@($evoGuid)) -Force | Out-Null
                if ($ReleaseTargetBeforeRestart) { $report.targetRelease = Release-VerifiedTarget 5037 $true }
                if ($AwaitPhysicalReconnect) { $report.physicalReconnectRequired = $true } else { Restart-Leaf $targetId }
                Assert-Guids $parametersPath $evoGuid
                $report.guids = @((Get-ItemProperty -LiteralPath $parametersPath -Name DeviceInterfaceGUIDs).DeviceInterfaceGUIDs)
            } catch {
                $originalError = $_
                $report.originalError = $originalError.Exception.Message
                $report.rollbackAttempted = $mutationStarted
                $report.rollbackSucceeded = $false
                try {
                    if ($mutationStarted) {
                        $null = Assert-TargetIdentity $targetId $DeviceSerial
                        $rollbackGuids = @((Get-ItemProperty -LiteralPath $parametersPath -Name DeviceInterfaceGUIDs).DeviceInterfaceGUIDs)
                        if ($rollbackGuids.Count -ne 1 -or ($rollbackGuids[0] -ine $evoGuid -and $rollbackGuids[0] -ine $androidGuid)) {
                            throw 'Another interface configuration appeared; refusing to overwrite it during rollback.'
                        }
                        New-ItemProperty -LiteralPath $parametersPath -Name DeviceInterfaceGUIDs -PropertyType MultiString -Value ([string[]]$originalGuids) -Force | Out-Null
                        if ($ReleaseTargetBeforeRestart) {
                            try { $report.rollbackTargetRelease = Release-VerifiedTarget 5038 $false } catch { $report.rollbackReleaseError = $_.Exception.Message }
                        }
                        if (-not $AwaitPhysicalReconnect) { Restart-Leaf $targetId }
                        Assert-Guids $parametersPath $androidGuid
                        $report.rollbackSucceeded = $true
                    }
                } catch {
                    $report.rollbackError = $_.Exception.Message
                }
                try {
                    $report.guidsAfterRollback = @((Get-ItemProperty -LiteralPath $parametersPath -Name DeviceInterfaceGUIDs).DeviceInterfaceGUIDs)
                } catch {
                    $report.rollbackReadError = $_.Exception.Message
                }
                throw $originalError
            }
        }
        $report.success = $true
    }
} catch {
    $report.error = $_.Exception.Message
} finally {
    $report.finished = (Get-Date).ToString('o')
    if ($reportWritable) { $report | ConvertTo-Json -Depth 6 | Out-File -LiteralPath $ReportPath -Encoding utf8 }
    $report | ConvertTo-Json -Depth 6 | Write-Output
}
if (-not $report.success) { exit 1 }
