[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$helper = Join-Path $PSScriptRoot '..\..\DeskThingServer\resources\usb-isolation\Enroll-DeskThingUsb.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($helper, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
# Load function definitions only. Never execute the production entry point and
# never contact a real ADB socket, registry, PnP interface or elevation prompt.
foreach ($definition in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $false)) {
    Invoke-Expression $definition.Extent.Text
}
$realRegistryReader = (Get-Command Read-InterfaceGuidValues).ScriptBlock
$realRegistryWriter = (Get-Command Set-InterfaceGuidValues).ScriptBlock
$script:passed = 0
function Assert-True([bool]$Condition, [string]$Description) {
    if (-not $Condition) { throw "FAIL: $Description" }
    $script:passed++
}
function Assert-Throws([scriptblock]$Action, [string]$Description) {
    $thrown = $false
    try { & $Action | Out-Null } catch { $thrown = $true }
    Assert-True $thrown $Description
}

# Real pure parsing/path rules, before any dependency overrides.
Assert-True (-not (Get-SupportedUsbIdentity 'USB\VID_18D1&PID_4EE7\PHONE')) 'Unrelated Google phone identity is excluded'
Assert-True (-not (Get-SupportedUsbIdentity 'USB\ROOT_HUB30\4&XYZ&0&0')) 'Root hub is excluded'
Assert-True ((Get-SupportedUsbIdentity 'USB\VID_1D6B&PID_1014\ANYNEW123') -eq 'VID_1D6B&PID_1014') 'New device serial is dynamic'
Assert-True ((Get-SupportedUsbIdentity 'USB\VID_18D1&PID_4E40&MI_01\ABC') -eq 'VID_18D1&PID_4E40') 'Original composite ADB variant is supported'
Assert-Throws { Assert-RegularArtifactPath '\\server\share\backup.json' } 'Network recovery path is rejected'
Assert-Throws { Assert-RegularArtifactPath 'C:\Windows\test.json:stream' } 'Alternate data stream is rejected'
Assert-Throws { Assert-RegularArtifactPath $PSScriptRoot } 'Directory cannot be an artifact'
$parsed = @(Convert-AdbListing "NEWUNIT device product:spotify-car-thing model:Car_Thing device:evt`nPHONE device product:not-spotify-car-thing model:Car_Thing_Clone device:evt`nOFF offline product:spotify-car-thing model:Car_Thing")
Assert-True ($parsed.Count -eq 3 -and $parsed[0].exactDeskThing -and -not $parsed[1].exactDeskThing -and -not $parsed[2].exactDeskThing) 'Only exact online product and model qualify'

$script:android = Get-AndroidInterfaceGuid
$script:evo = Get-EvoInterfaceGuid
$script:singleId = 'USB\VID_1D6B&PID_1014\NEWUNIT987'
$script:compositeId = 'USB\VID_18D1&PID_4E40&MI_01\7&GENERATED&0&0001'
$script:compositeParent = 'USB\VID_18D1&PID_4E40\OTHERUNIT456'
$script:pnp = @()
$script:properties = @{}
$script:guids = @{}
$script:singularGuids = @{}
$script:activeAndroid = @()
$script:activeEvo = @()
$script:listing = ''
$script:sharedAbsent = $false
$script:admin = $true
$script:writes = @()
$script:backup = $null
$script:failWriteOnce = $false
$script:replaceGuidDuringWrite = $false
$script:listingReadCount = 0
$script:changeListingAfterFirst = $false
$script:failPartialWriteOnce = $false

function Reset-Fixture {
    $script:pnp = @([pscustomobject]@{ InstanceId = $script:singleId; Status = 'OK' })
    $script:properties = @{}
    $script:properties[$script:singleId] = @{
        DEVPKEY_Device_Service = 'WinUSB'
        DEVPKEY_Device_CompatibleIds = @('USB\Class_FF&SubClass_42&Prot_01')
        DEVPKEY_Device_Children = @()
        DEVPKEY_Device_Parent = 'USB\VID_05E3&PID_0610\DOCK'
        DEVPKEY_Device_BusReportedDeviceDesc = 'Superbird'
    }
    $script:guids = @{}
    $script:singularGuids = @{}
    $script:guids[$script:singleId] = @($script:android)
    $script:activeAndroid = @($script:singleId)
    $script:activeEvo = @()
    $script:listing = "NEWUNIT987 device product:spotify-car-thing model:Car_Thing transport_id:1`nPHONE device product:phone model:Phone transport_id:2"
    $script:sharedAbsent = $false
    $script:admin = $true
    $script:writes = @()
    $script:backup = $null
    $script:failWriteOnce = $false
    $script:replaceGuidDuringWrite = $false
    $script:listingReadCount = 0
    $script:changeListingAfterFirst = $false
    $script:failPartialWriteOnce = $false
}
function Get-PnpDevice {
    param([switch]$PresentOnly, [string]$InstanceId, [string]$ErrorAction)
    if ($InstanceId) { return @($script:pnp | Where-Object { $_.InstanceId -ieq $InstanceId }) }
    return $script:pnp
}
function Read-UsbProperty([string]$Id, [string]$Name) {
    if (-not $script:properties.ContainsKey($Id) -or -not $script:properties[$Id].ContainsKey($Name)) { throw 'Mock property is absent' }
    return $script:properties[$Id][$Name]
}
function Read-InterfaceGuidValues([string]$Id) {
    $plural = $script:guids.ContainsKey($Id)
    $singular = $script:singularGuids.ContainsKey($Id)
    return [pscustomobject]@{
        DeviceInterfaceGUIDs = [pscustomobject]@{
            present = $plural
            kind = $(if ($plural) { 'MultiString' } else { $null })
            value = $(if ($plural) { ,([string[]]$script:guids[$Id]) } else { $null })
        }
        DeviceInterfaceGUID = [pscustomobject]@{
            present = $singular
            kind = $(if ($singular) { 'String' } else { $null })
            value = $(if ($singular) { $script:singularGuids[$Id] } else { $null })
        }
    }
}
function Set-InterfaceGuidValues([string]$Id, [object]$Values, [object]$Expected) {
    if (-not (Test-InterfaceGuidValuesEqual (Read-InterfaceGuidValues $Id) $Expected)) { throw 'Mock concurrent registry change' }
    $script:writes += [pscustomobject]@{ id = $Id; guids = @(ConvertTo-InterfaceGuidUnion $Values); values = $Values }
    if ($Values.DeviceInterfaceGUIDs.present) { $script:guids[$Id] = [string[]]@($Values.DeviceInterfaceGUIDs.value) }
    else { $script:guids.Remove($Id) }
    if ($script:failPartialWriteOnce) { $script:failPartialWriteOnce = $false; throw 'Mock failure between plural and singular writes' }
    if ($Values.DeviceInterfaceGUID.present) { $script:singularGuids[$Id] = [string]$Values.DeviceInterfaceGUID.value }
    else { $script:singularGuids.Remove($Id) }
    if ($script:replaceGuidDuringWrite) { $script:guids[$Id] = @('{11111111-1111-1111-1111-111111111111}') }
    if ($script:failWriteOnce) { $script:failWriteOnce = $false; throw 'Mock verification failure after write' }
}
function Get-ActiveInterfaceIds([string]$Guid) {
    if ($Guid -ieq $script:evo) { return $script:activeEvo }
    if ($Guid -ieq $script:android) { return $script:activeAndroid }
    throw 'Unexpected mocked GUID'
}
function Read-ExistingAdbListing([int]$Port) {
    if ($Port -ne 5037) { throw 'Helper must identify new units using only shared socket5037' }
    if ($script:sharedAbsent) { throw 'Mock server absent' }
    $script:listingReadCount++
    if ($script:changeListingAfterFirst -and $script:listingReadCount -gt 1) { return 'NEWUNIT987 device product:unrelated model:Phone' }
    return $script:listing
}
function Assert-EnrollmentAdministrator { if (-not $script:admin) { throw 'Mock not administrator' } }
function Assert-RegularArtifactPath([string]$Path) { if (-not $Path) { throw 'Path required' }; return $Path }
function Write-NewJsonArtifact([string]$Path, [object]$Value) { $script:backup = $Value }
function Get-Content {
    param([string]$LiteralPath, [switch]$Raw, [string]$ErrorAction)
    return ($script:backup | ConvertTo-Json -Depth 10)
}
$recoveryPath = Join-Path $PSScriptRoot ('out\mock-unused-' + [guid]::NewGuid().ToString('N') + '.json')

Reset-Fixture
$found = Get-EnrollmentDiscovery
Assert-True ($found.devices.Count -eq 1 -and $found.devices[0].serial -ceq 'NEWUNIT987' -and $found.devices[0].canEnroll) 'Dynamic new serial is eligible after exact identification'
Assert-True ($script:writes.Count -eq 0) 'Discovery does not write configuration'

$script:pnp += [pscustomobject]@{ InstanceId = $script:compositeId; Status = 'OK' }
$script:properties[$script:compositeId] = @{
    DEVPKEY_Device_Service = 'WinUSB'
    DEVPKEY_Device_CompatibleIds = @('USB\Class_FF&SubClass_42&Prot_01')
    DEVPKEY_Device_Children = @()
    DEVPKEY_Device_Parent = $script:compositeParent
}
$script:properties[$script:compositeParent] = @{ DEVPKEY_Device_Service = 'usbccgp' }
$script:guids[$script:compositeId] = @($script:android)
$script:listing += "`nOTHERUNIT456 device product:spotify-car-thing model:Car_Thing transport_id:3"
$found = Get-EnrollmentDiscovery
Assert-True ($found.devices.Count -eq 2 -and $found.devices[1].physicalInstanceId -ceq $script:compositeParent -and $found.devices[1].serial -ceq 'OTHERUNIT456') 'Composite interface resolves only its same-identity direct parent'
$script:properties[$script:compositeParent].DEVPKEY_Device_Service = 'USBHUB3'
Assert-Throws { Get-VerifiedUsbLeaf $script:compositeId } 'Composite parent that is a hub is rejected'

Reset-Fixture
$script:properties[$script:singleId].DEVPKEY_Device_Children = @('USB\CHILD')
Assert-Throws { Get-VerifiedUsbLeaf $script:singleId } 'USB interface with children is rejected'
Reset-Fixture
$script:properties[$script:singleId].DEVPKEY_Device_Service = 'usbccgp'
Assert-Throws { Get-VerifiedUsbLeaf $script:singleId } 'Composite parent itself cannot be enrolled'
Reset-Fixture
$script:listing += "`nNEWUNIT987 device product:spotify-car-thing model:Car_Thing transport_id:4"
$found = Get-EnrollmentDiscovery
Assert-True (-not $found.devices[0].canEnroll -and $found.devices[0].rejectionReason -eq 'duplicate-adb-serial') 'Duplicate ADB serials fail closed'
Assert-Throws { Select-EnrollmentTarget $found 'NEWUNIT987' $script:singleId } 'Explicit instance cannot override ambiguous ADB serial'

Reset-Fixture
$script:listing = 'NEWUNIT987 device product:phone model:Car_Thing device:evt'
Assert-True (-not (Get-EnrollmentDiscovery).devices[0].canEnroll) 'Generic device:evt does not identify a DeskThing'
Assert-Throws { Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath } 'Unverified unit cannot be enrolled'
Assert-True ($script:writes.Count -eq 0) 'Rejected enrollment never mutates a device'

Reset-Fixture
$script:sharedAbsent = $true
$found = Get-EnrollmentDiscovery
Assert-True (-not $found.sharedServer.available -and $found.devices.Count -eq 1 -and $found.devices[0].canEnroll -and $found.devices[0].identification -eq 'usb-superbird-exact') 'Fresh PC can identify the exact supported USB product without starting shared ADB'
$script:properties[$script:singleId].DEVPKEY_Device_BusReportedDeviceDesc = 'Superbird clone'
Assert-True (-not (Get-EnrollmentDiscovery).devices[0].canEnroll) 'Inexact USB product cannot bootstrap enrollment'
$script:properties[$script:singleId].DEVPKEY_Device_BusReportedDeviceDesc = 'Superbird'
$script:guids[$script:singleId] = @($script:evo)
$script:activeAndroid = @()
$script:activeEvo = @($script:singleId)
$found = Get-EnrollmentDiscovery
Assert-True ($found.devices[0].activeIsolationVerified -and $found.devices[0].identification -eq 'existing-evo-interface') 'Already enrolled unit is discoverable without old app data or shared server'

$script:activeAndroid = @($script:singleId)
$script:activeEvo = @()
$status = Invoke-UsbEnrollment 'Status' '' '' ''
Assert-True (-not $status.devices[0].activeIsolationVerified -and $status.physicalReconnectRequired) 'Registry-only change is not reported as active isolation'

Reset-Fixture
$script:admin = $false
Assert-Throws { Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath } 'Enrollment requires administrator rights'
Assert-True ((Invoke-UsbEnrollment 'Status' '' '' '').success) 'Status never requires elevation'
Assert-True ($script:writes.Count -eq 0) 'No mutation on elevation failure'

Reset-Fixture
$enrolled = Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath
Assert-True ($enrolled.success -and $enrolled.changed -and $enrolled.physicalReconnectRequired -and -not $enrolled.devices[0].activeIsolationVerified) 'Enrollment explicitly requires physical reconnect'
Assert-True ($script:writes.Count -eq 1 -and $script:writes[0].id -ceq $script:singleId -and $script:writes[0].guids[0] -ceq $script:evo) 'Only verified ADB leaf GUID was modified'
Assert-True ($script:backup.serial -ceq 'NEWUNIT987' -and $script:backup.originalGuids[0] -ceq $script:android) 'Recovery backup records actual unit and original interface'
$restored = Invoke-UsbEnrollment 'Restore' 'NEWUNIT987' '' $recoveryPath
Assert-True ($restored.success -and $restored.changed -and $restored.physicalReconnectRequired -and $script:writes.Count -eq 2 -and $script:guids[$script:singleId][0] -ceq $script:android) 'Restore changes only the same leaf and requires physical reconnect'

Reset-Fixture
$null = Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath
$script:backup.serial = 'DIFFERENTUNIT'
Assert-Throws { Invoke-UsbEnrollment 'Restore' 'NEWUNIT987' '' $recoveryPath } 'Recovery for another unit is rejected'
Assert-True ($script:writes.Count -eq 1) 'Mismatched restore does not write'

Reset-Fixture
$script:failWriteOnce = $true
$failed = Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath
Assert-True (-not $failed.success -and $failed.configurationChangeAttempted -and $failed.rollbackSucceeded -and -not $failed.changed) 'Partial write failure reports successful scoped rollback'
Assert-True ($script:writes.Count -eq 2 -and $script:guids[$script:singleId][0] -ceq $script:android) 'Rollback restores only original target GUID'

Reset-Fixture
$script:replaceGuidDuringWrite = $true
$failed = Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath
Assert-True (-not $failed.success -and -not $failed.rollbackSucceeded -and $failed.manualRecoveryRequired) 'Concurrent unrelated GUID change needs manual recovery'
Assert-True ($script:writes.Count -eq 1) 'Rollback never overwrites an unexpected third-party configuration'

Reset-Fixture
$script:changeListingAfterFirst = $true
Assert-Throws { Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath } 'Exact ADB identity is rechecked immediately before mutation'
Assert-True ($script:writes.Count -eq 0) 'Changed ADB identity never mutates a device'

Reset-Fixture
$duplicateId = 'USB\VID_18D1&PID_4E40\NEWUNIT987'
$script:pnp += [pscustomobject]@{ InstanceId = $duplicateId; Status = 'OK' }
$script:properties[$duplicateId] = $script:properties[$script:singleId].Clone()
$script:guids[$duplicateId] = @($script:android)
$found = Get-EnrollmentDiscovery
Assert-True ($found.devices.Count -eq 2 -and -not $found.devices[0].canEnroll -and -not $found.devices[1].canEnroll) 'Two physical USB candidates with the same serial are rejected'
Assert-Throws { Select-EnrollmentTarget $found 'NEWUNIT987' $script:singleId } 'Instance selector cannot bypass duplicate USB serials'

Reset-Fixture
$script:sharedAbsent = $true
$enrolled = Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath
Assert-True ($enrolled.success -and $enrolled.changed -and $script:writes.Count -eq 1) 'Exact USB product bootstrap supports fresh installation with no shared server'

Reset-Fixture
$script:listing = 'NEWUNIT987 offline product:spotify-car-thing model:Car_Thing'
Assert-True (-not (Get-EnrollmentDiscovery).devices[0].canEnroll) 'USB product cannot bypass an offline ADB identity'
$script:listing = 'NEWUNIT987 device product:phone model:Phone'
Assert-True (-not (Get-EnrollmentDiscovery).devices[0].canEnroll) 'USB product cannot bypass a contradictory phone ADB identity'
$script:listing = 'NEWUNIT987 device product:spotify-car-thing product:phone model:Car_Thing'
Assert-True (-not (Get-EnrollmentDiscovery).devices[0].canEnroll) 'Duplicate conflicting ADB product fields are rejected'

Reset-Fixture
$script:sharedAbsent = $true
$script:pnp = @([pscustomobject]@{ InstanceId = $script:compositeId; Status = 'OK' })
$script:properties[$script:compositeId] = @{
    DEVPKEY_Device_Service = 'WinUSB'
    DEVPKEY_Device_CompatibleIds = @('USB\Class_FF&SubClass_42&Prot_01')
    DEVPKEY_Device_Children = @()
    DEVPKEY_Device_Parent = $script:compositeParent
    DEVPKEY_Device_BusReportedDeviceDesc = 'Superbird'
}
$script:properties[$script:compositeParent] = @{ DEVPKEY_Device_Service = 'usbccgp' }
$script:guids[$script:compositeId] = @($script:android)
Assert-True (-not (Get-EnrollmentDiscovery).devices[0].canEnroll) 'Original18D1 composite identity still requires positive ADB identification'

Reset-Fixture
$script:guids.Remove($script:singleId)
$script:singularGuids[$script:singleId] = $script:evo.ToLowerInvariant()
$script:properties[$script:singleId].DEVPKEY_Device_CompatibleIds += 'USB\MS_COMP_WINUSB'
$script:sharedAbsent = $true
$script:activeAndroid = @()
$script:activeEvo = @($script:singleId)
$found = Get-EnrollmentDiscovery
Assert-True ($found.devices.Count -eq 1 -and $found.devices[0].activeIsolationVerified -and $found.devices[0].registryGuids.Count -eq 1) 'Fresh Windows singular-only MS OS GUID is recognized as active private isolation'
$result = Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath
Assert-True ($result.success -and -not $result.changed -and $script:writes.Count -eq 0 -and $null -eq $script:backup) 'Firmware-provisioned private GUID requires no registry enrollment or invented backup'
Assert-Throws { Invoke-UsbEnrollment 'Restore' 'NEWUNIT987' '' $recoveryPath } 'Firmware-owned private GUID cannot be undone by a registry-only restore'
Assert-True ($script:writes.Count -eq 0) 'Firmware restore refusal performs no registry write'

$script:guids[$script:singleId] = @($script:evo, $script:evo.ToLowerInvariant())
Assert-True (@(Read-InterfaceGuids $script:singleId).Count -eq 1) 'Matching singular/plural values and duplicate formatting normalize to one GUID'
$script:guids[$script:singleId] = @($script:android)
Assert-Throws { Read-InterfaceGuids $script:singleId } 'Conflicting singular/plural GUIDs cannot be silently selected'
$found = Get-EnrollmentDiscovery
Assert-True ($found.devices.Count -eq 0 -and $found.rejectedCandidates.Count -eq 1) 'Contradictory GUID registry values reject the USB candidate'

Reset-Fixture
$script:guids.Remove($script:singleId)
$script:singularGuids[$script:singleId] = $script:android.ToLowerInvariant()
$original = Read-InterfaceGuidValues $script:singleId
$found = Get-EnrollmentDiscovery
Assert-True ($found.devices[0].canEnroll -and -not $found.devices[0].activeIsolationVerified) 'Generic singular-only GUID is not falsely treated as private'
$null = Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath
Assert-True ($script:backup.schemaVersion -eq 2 -and -not $script:backup.originalInterfaceGuidValues.DeviceInterfaceGUIDs.present -and $script:backup.originalInterfaceGuidValues.DeviceInterfaceGUID.value -ceq $script:android.ToLowerInvariant()) 'Backup preserves exact singular data and absent plural value'
$null = Invoke-UsbEnrollment 'Restore' 'NEWUNIT987' '' $recoveryPath
Assert-True ((Test-InterfaceGuidValuesEqual (Read-InterfaceGuidValues $script:singleId) $original) -and -not $script:guids.ContainsKey($script:singleId)) 'Singular-only restore preserves original value, type and absence of plural'

Reset-Fixture
$script:guids[$script:singleId] = @($script:android.ToLowerInvariant(), $script:android)
$script:singularGuids[$script:singleId] = $script:android.ToLowerInvariant()
$original = Read-InterfaceGuidValues $script:singleId
$null = Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath
Assert-True ($script:singularGuids[$script:singleId] -ceq $script:evo -and $script:guids[$script:singleId][0] -ceq $script:evo) 'Manual enrollment updates both matching values without leaving a public alias'
$null = Invoke-UsbEnrollment 'Restore' 'NEWUNIT987' '' $recoveryPath
Assert-True (Test-InterfaceGuidValuesEqual (Read-InterfaceGuidValues $script:singleId) $original) 'Both original values restore exactly, including case and duplicate plural entries'

Reset-Fixture
$null = Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath
$script:backup.schemaVersion = 1
$null = Invoke-UsbEnrollment 'Restore' 'NEWUNIT987' '' $recoveryPath
Assert-True ($script:guids[$script:singleId][0] -ceq $script:android) 'Legacy plural-only backup remains restorable when no singular value appeared'
Reset-Fixture
$null = Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath
$script:backup.schemaVersion = 1
$script:singularGuids[$script:singleId] = $script:evo
Assert-Throws { Invoke-UsbEnrollment 'Restore' 'NEWUNIT987' '' $recoveryPath } 'Legacy backup cannot erase a newly appearing singular value'
Assert-True ($script:writes.Count -eq 1) 'Legacy restore mismatch does not overwrite new registry state'

Reset-Fixture
$state = Read-InterfaceGuidValues $script:singleId
$state.DeviceInterfaceGUIDs.kind = 'String'
Assert-Throws { ConvertTo-InterfaceGuidUnion $state } 'Plural GUID requires REG_MULTI_SZ'
$state = Read-InterfaceGuidValues $script:singleId
$state.DeviceInterfaceGUIDs.value = @('not-a-guid')
Assert-Throws { ConvertTo-InterfaceGuidUnion $state } 'Malformed GUID is rejected rather than ignored'

Reset-Fixture
$script:singularGuids[$script:singleId] = $script:android.ToLowerInvariant()
$original = Read-InterfaceGuidValues $script:singleId
$script:failPartialWriteOnce = $true
$failed = Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath
Assert-True (-not $failed.success -and $failed.rollbackSucceeded -and $script:writes.Count -eq 2) 'Failure between plural and singular writes can be rolled back safely'
Assert-True (Test-InterfaceGuidValuesEqual (Read-InterfaceGuidValues $script:singleId) $original) 'Partial rollback restores exact previous values despite temporary cross-value contradiction'

Reset-Fixture
$script:singularGuids[$script:singleId] = $script:android
$script:properties[$script:singleId].DEVPKEY_Device_CompatibleIds += 'USB\MS_COMP_WINUSB'
$found = Get-EnrollmentDiscovery
Assert-True (-not $found.devices[0].canEnroll -and $found.devices[0].rejectionReason -eq 'firmware-interface-guid-update-required') 'Firmware-owned generic GUID requires firmware update instead of a transient registry overwrite'
Assert-Throws { Invoke-UsbEnrollment 'Enroll' 'NEWUNIT987' '' $recoveryPath } 'Manual enrollment refuses a different firmware-provisioned singular GUID'
Assert-True ($script:writes.Count -eq 0) 'Generic firmware GUID refusal does not change registry values'

# Exercise the real registry adapter with registry primitives mocked locally.
& {
    $fakeKey = [pscustomobject]@{
        names = @('DeviceInterfaceGUID')
        kinds = @{ DeviceInterfaceGUID = 'String' }
        values = @{ DeviceInterfaceGUID = $script:evo.ToLowerInvariant() }
    }
    $fakeKey | Add-Member ScriptMethod GetValueNames { return ,([string[]]$this.names) }
    $fakeKey | Add-Member ScriptMethod GetValueKind { param($Name); return [Microsoft.Win32.RegistryValueKind]$this.kinds[$Name] }
    $fakeKey | Add-Member ScriptMethod GetValue { param($Name, $DefaultValue, $Options); return ,$this.values[$Name] }
    function Get-Item { param([string]$LiteralPath, [string]$ErrorAction); return $fakeKey }
    $actual = & $realRegistryReader $script:singleId
    Assert-True ($actual.DeviceInterfaceGUID.present -and -not $actual.DeviceInterfaceGUIDs.present -and $actual.DeviceInterfaceGUID.kind -ceq 'String') 'Registry adapter reads singular presence/type without requiring the plural value'
    Assert-True ((ConvertTo-InterfaceGuidUnion $actual) -ceq $script:evo) 'Registry adapter preserves then normalizes singular GUID data'
    $fakeKey.names += 'DeviceInterfaceGUIDs'
    $fakeKey.kinds.DeviceInterfaceGUIDs = 'MultiString'
    $fakeKey.values.DeviceInterfaceGUIDs = [string[]]@($script:evo)
    $actual = & $realRegistryReader $script:singleId
    Assert-True (@(ConvertTo-InterfaceGuidUnion $actual).Count -eq 1) 'Registry adapter combines both actual registry value names'
}
& {
    Reset-Fixture
    $script:singularGuids[$script:singleId] = $script:android
    $before = Read-InterfaceGuidValues $script:singleId
    $after = New-InterfaceGuidValues $before $script:evo
    $primitiveWrites = @()
    function New-ItemProperty {
        param([string]$LiteralPath, [string]$Name, [string]$PropertyType, [object]$Value, [switch]$Force, [string]$ErrorAction)
        $script:writes += [pscustomobject]@{ name = $Name; kind = $PropertyType }
        if ($Name -ceq 'DeviceInterfaceGUIDs') { $script:guids[$script:singleId] = [string[]]@($Value) }
        elseif ($Name -ceq 'DeviceInterfaceGUID') { $script:singularGuids[$script:singleId] = [string]$Value }
        else { throw 'Unexpected registry name' }
    }
    function Remove-ItemProperty { throw 'No registry value should be removed in this transition' }
    & $realRegistryWriter $script:singleId $after $before
    Assert-True ($script:writes.Count -eq 2 -and $script:writes[0].kind -ceq 'MultiString' -and $script:writes[1].kind -ceq 'String') 'Real writer preserves REG_MULTI_SZ / REG_SZ types and touches only both named GUID values'
    Assert-True (Test-InterfaceGuidValuesEqual (Read-InterfaceGuidValues $script:singleId) $after) 'Real writer output matches the intended exact registry state'
    Assert-Throws { & $realRegistryWriter $script:singleId $before $before } 'Real writer refuses state changed since the pre-write snapshot'
    Assert-True ($script:writes.Count -eq 2) 'Snapshot mismatch prevents any additional registry primitive call'
}

$sourceText = $ast.Extent.Text
Assert-True ($sourceText -notmatch '(?im)^\s*[^#\r\n]*(?:pnputil|Restart-PnpDevice|Disable-PnpDevice|Enable-PnpDevice|Start-Process|Invoke-Expression)\b') 'Production helper has no device restart, process launch or executable evaluation path'
Write-Output "Enrollment helper: $script:passed mock assertions passed; no device, registry or server was changed."
