[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Discover', 'Status', 'Enroll', 'Restore')]
    [string]$Mode,
    [ValidatePattern('^[A-Za-z0-9._-]+$')]
    [string]$DeviceSerial,
    [string]$InstanceId,
    [string]$BackupPath,
    [string]$ReportPath
)

# Windows native-ADB enrollment only. This GUID is common to all EVO devices,
# not a serial/port filter. Stock libusb ADB can inspect descriptors independently;
# the caller must not describe this mechanism as libusb isolation.
# No adb executable, USB restart, transport reconnect, reboot or hub operation is
# permitted in this helper. Configuration changes need a physical reconnect.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Get-EvoInterfaceGuid { return '{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}' }
function Get-AndroidInterfaceGuid { return '{F72FE0D4-CBCB-407D-8814-9ED673D0DD6B}' }

function Read-UsbProperty([string]$Id, [string]$Name) {
    $property = Get-PnpDeviceProperty -InstanceId $Id -KeyName $Name -ErrorAction Stop
    if ([int]$property.Type -eq 0) { return $null }
    return $property.Data
}

function Get-SupportedUsbIdentity([string]$Id) {
    if ($Id -imatch '^USB\\(VID_1D6B&PID_1014|VID_18D1&PID_4E40)(?:&MI_[0-9A-F]{2})?\\[^\\]+$') {
        return $Matches[1].ToUpperInvariant()
    }
    return $null
}

function Get-VerifiedUsbLeaf([string]$Id) {
    $identity = Get-SupportedUsbIdentity $Id
    if (-not $identity) { throw 'Unsupported USB identity.' }
    $present = @(Get-PnpDevice -PresentOnly -InstanceId $Id -ErrorAction Stop)
    if ($present.Count -ne 1 -or $present[0].Status -ne 'OK') { throw 'USB interface is not uniquely present and healthy.' }
    if ((Read-UsbProperty $Id 'DEVPKEY_Device_Service') -ine 'WinUSB') { throw 'The target is not a WinUSB interface.' }
    $compatibleIds = @(Read-UsbProperty $Id 'DEVPKEY_Device_CompatibleIds')
    if ($compatibleIds -inotcontains 'USB\Class_FF&SubClass_42&Prot_01') { throw 'The target is not an ADB interface.' }
    $children = @(Read-UsbProperty $Id 'DEVPKEY_Device_Children' | Where-Object { $_ })
    if ($children.Count -ne 0) { throw 'The target has children; refusing a parent/hub operation.' }
    $physicalId = $Id
    if ($Id -imatch '^USB\\[^\\]+&MI_[0-9A-F]{2}\\') {
        $physicalId = [string](Read-UsbProperty $Id 'DEVPKEY_Device_Parent')
        if ($physicalId -inotmatch ('^USB\\' + [regex]::Escape($identity) + '\\[^\\]+$')) {
            throw 'ADB interface has an unexpected physical parent.'
        }
        if ((Read-UsbProperty $physicalId 'DEVPKEY_Device_Service') -ine 'usbccgp') {
            throw 'ADB interface parent is not a standard USB composite device.'
        }
    }
    $serial = ($physicalId -split '\\')[-1]
    # Windows-generated location IDs cannot be correlated safely with ADB serials.
    if ($serial -cnotmatch '^[A-Za-z0-9._-]+$') { throw 'The physical USB serial cannot be identified safely.' }
    $busDescription = $null
    try { $busDescription = [string](Read-UsbProperty $Id 'DEVPKEY_Device_BusReportedDeviceDesc') } catch { }
    return [pscustomobject]@{
        instanceId = $Id
        physicalInstanceId = $physicalId
        serial = $serial
        usbIdentity = $identity
        status = [string]$present[0].Status
        busReportedDeviceDescription = $busDescription
        msOsWinUsb = $compatibleIds -icontains 'USB\MS_COMP_WINUSB' -or $compatibleIds -icontains 'MS_COMP_WINUSB'
    }
}

function Read-InterfaceGuidValues([string]$Id) {
    $path = "HKLM:\SYSTEM\CurrentControlSet\Enum\$Id\Device Parameters"
    $key = Get-Item -LiteralPath $path -ErrorAction Stop
    $names = @($key.GetValueNames())
    $values = [ordered]@{}
    foreach ($name in @('DeviceInterfaceGUIDs', 'DeviceInterfaceGUID')) {
        $present = $names -icontains $name
        $kind = $null
        $value = $null
        if ($present) {
            $kind = $key.GetValueKind($name).ToString()
            $value = $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        }
        $values[$name] = [pscustomobject]@{ present = $present; kind = $kind; value = $value }
    }
    return [pscustomobject]$values
}

function ConvertTo-InterfaceGuidUnion([object]$Values) {
    $all = @()
    $perValue = @{}
    foreach ($name in @('DeviceInterfaceGUIDs', 'DeviceInterfaceGUID')) {
        $entry = $Values.$name
        if ($entry.present -isnot [bool]) { throw 'Invalid registry GUID presence flag.' }
        if (-not $entry.present) {
            if ($null -ne $entry.kind -or $null -ne $entry.value) { throw 'Absent GUID value contains data.' }
            continue
        }
        $expectedKind = if ($name -ceq 'DeviceInterfaceGUIDs') { 'MultiString' } else { 'String' }
        if ($entry.kind -cne $expectedKind -or
            ($expectedKind -ceq 'MultiString' -and $entry.value -isnot [array]) -or
            ($expectedKind -ceq 'String' -and $entry.value -isnot [string])) {
            throw "$name has an unexpected registry value type."
        }
        $normalized = @()
        foreach ($value in @($entry.value)) {
            $parsed = [guid]::Empty
            if ($value -isnot [string] -or -not [guid]::TryParse($value, [ref]$parsed)) { throw 'Invalid interface GUID.' }
            $canonical = $parsed.ToString('B').ToUpperInvariant()
            if ($normalized -cnotcontains $canonical) { $normalized += $canonical }
            if ($all -cnotcontains $canonical) { $all += $canonical }
        }
        if (-not $normalized.Count) { throw 'Empty interface GUID value.' }
        $perValue[$name] = $normalized
    }
    if (-not $all.Count) { throw 'No supported interface GUID registry value is present.' }
    if ($perValue.ContainsKey('DeviceInterfaceGUIDs') -and $perValue.ContainsKey('DeviceInterfaceGUID') -and
        ($perValue.DeviceInterfaceGUIDs.Count -ne 1 -or $perValue.DeviceInterfaceGUIDs[0] -cne $perValue.DeviceInterfaceGUID[0])) {
        throw 'Contradictory DeviceInterfaceGUIDs and DeviceInterfaceGUID values; refusing to choose one.'
    }
    return $all
}

function Read-InterfaceGuids([string]$Id) {
    return @(ConvertTo-InterfaceGuidUnion (Read-InterfaceGuidValues $Id))
}

function New-InterfaceGuidValues([object]$Shape, [string]$Guid) {
    $result = [ordered]@{}
    foreach ($name in @('DeviceInterfaceGUIDs', 'DeviceInterfaceGUID')) {
        $entry = $Shape.$name
        $value = $null
        if ($entry.present) { $value = if ($name -ceq 'DeviceInterfaceGUIDs') { ,([string[]]@($Guid)) } else { $Guid } }
        $result[$name] = [pscustomobject]@{ present = $entry.present; kind = $entry.kind; value = $value }
    }
    return [pscustomobject]$result
}

function Test-InterfaceGuidValueEqual([object]$First, [object]$Second) {
    if ($First.present -cne $Second.present -or $First.kind -cne $Second.kind) { return $false }
    if (-not $First.present) { return $null -eq $First.value -and $null -eq $Second.value }
    $left = @($First.value)
    $right = @($Second.value)
    if ($left.Count -ne $right.Count) { return $false }
    for ($i = 0; $i -lt $left.Count; $i++) { if ($left[$i] -cne $right[$i]) { return $false } }
    return $true
}

function Test-InterfaceGuidValuesEqual([object]$First, [object]$Second) {
    foreach ($name in @('DeviceInterfaceGUIDs', 'DeviceInterfaceGUID')) {
        if (-not (Test-InterfaceGuidValueEqual $First.$name $Second.$name)) { return $false }
    }
    return $true
}

function Set-InterfaceGuidValues([string]$Id, [object]$Values, [object]$Expected) {
    $null = @(ConvertTo-InterfaceGuidUnion $Values)
    $path = "HKLM:\SYSTEM\CurrentControlSet\Enum\$Id\Device Parameters"
    $current = Read-InterfaceGuidValues $Id
    if ($null -eq $Expected -or -not (Test-InterfaceGuidValuesEqual $current $Expected)) {
        throw 'GUID registry values changed before writing; refusing to overwrite them.'
    }
    foreach ($name in @('DeviceInterfaceGUIDs', 'DeviceInterfaceGUID')) {
        $entry = $Values.$name
        if (Test-InterfaceGuidValueEqual $current.$name $entry) { continue }
        if ($entry.present) {
            New-ItemProperty -LiteralPath $path -Name $name -PropertyType $entry.kind -Value $entry.value -Force -ErrorAction Stop | Out-Null
        } elseif ($current.$name.present) {
            Remove-ItemProperty -LiteralPath $path -Name $name -ErrorAction Stop
        }
    }
}

function Test-FirmwarePrivateGuid([string]$Id, [object]$Values) {
    $compatible = @(Read-UsbProperty $Id 'DEVPKEY_Device_CompatibleIds')
    return ($compatible -icontains 'USB\MS_COMP_WINUSB' -or $compatible -icontains 'MS_COMP_WINUSB') -and
        $Values.DeviceInterfaceGUID.present -and
        (Test-SoleGuid @(ConvertTo-InterfaceGuidUnion $Values) (Get-EvoInterfaceGuid))
}

function Assert-RegistryRestoreSupported([string]$Id, [object]$Values) {
    if (Test-FirmwarePrivateGuid $Id $Values) {
        throw 'This DeskThing firmware advertises the private EVO GUID through Microsoft OS descriptors. Restore the previous firmware descriptor configuration first; a registry-only restore would be reapplied at reconnect.'
    }
}

function Test-SoleGuid([object[]]$Guids, [string]$Expected) {
    return $Guids.Count -eq 1 -and $Guids[0] -ieq $Expected
}

function Initialize-InterfaceEnumeration {
    if ('DeskThingEvo.UsbInterfaces' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
namespace DeskThingEvo {
    public static class UsbInterfaces {
        [StructLayout(LayoutKind.Sequential)] private struct InterfaceData {
            public int Size; public Guid ClassGuid; public int Flags; public IntPtr Reserved;
        }
        [StructLayout(LayoutKind.Sequential)] private struct DeviceData {
            public int Size; public Guid ClassGuid; public int DevInst; public IntPtr Reserved;
        }
        [DllImport("setupapi.dll", CharSet=CharSet.Unicode, SetLastError=true)]
        private static extern IntPtr SetupDiGetClassDevs(ref Guid guid, string enumerator, IntPtr parent, uint flags);
        [DllImport("setupapi.dll", SetLastError=true)]
        private static extern bool SetupDiEnumDeviceInterfaces(IntPtr set, IntPtr device, ref Guid guid, uint index, ref InterfaceData data);
        [DllImport("setupapi.dll", CharSet=CharSet.Unicode, SetLastError=true)]
        private static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr set, ref InterfaceData data, IntPtr detail, uint size, out uint required, ref DeviceData device);
        [DllImport("setupapi.dll", CharSet=CharSet.Unicode, SetLastError=true)]
        private static extern bool SetupDiGetDeviceInstanceId(IntPtr set, ref DeviceData device, StringBuilder id, int size, out int required);
        [DllImport("setupapi.dll", SetLastError=true)]
        private static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
        public static string[] ActiveInstanceIds(string value) {
            Guid guid = new Guid(value);
            IntPtr set = SetupDiGetClassDevs(ref guid, null, IntPtr.Zero, 0x12); // PRESENT | DEVICEINTERFACE
            if (set == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error());
            var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try {
                for (uint i = 0; ; i++) {
                    var data = new InterfaceData(); data.Size = Marshal.SizeOf(typeof(InterfaceData));
                    if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref guid, i, ref data)) {
                        int error = Marshal.GetLastWin32Error();
                        if (error == 259) break; // NO_MORE_ITEMS
                        throw new Win32Exception(error);
                    }
                    if ((data.Flags & 1) == 0 || (data.Flags & 4) != 0) continue; // ACTIVE, not REMOVED
                    var device = new DeviceData(); device.Size = Marshal.SizeOf(typeof(DeviceData));
                    uint required;
                    bool sized = SetupDiGetDeviceInterfaceDetail(set, ref data, IntPtr.Zero, 0, out required, ref device);
                    if (!sized && Marshal.GetLastWin32Error() != 122) throw new Win32Exception(Marshal.GetLastWin32Error());
                    if (required < 6 || required > 65536) throw new InvalidOperationException("Invalid USB interface detail length.");
                    IntPtr detail = Marshal.AllocHGlobal((int)required);
                    try {
                        Marshal.WriteInt32(detail, IntPtr.Size == 8 ? 8 : 6);
                        if (!SetupDiGetDeviceInterfaceDetail(set, ref data, detail, required, out required, ref device)) throw new Win32Exception(Marshal.GetLastWin32Error());
                        var id = new StringBuilder(4096); int idSize;
                        if (!SetupDiGetDeviceInstanceId(set, ref device, id, id.Capacity, out idSize)) throw new Win32Exception(Marshal.GetLastWin32Error());
                        ids.Add(id.ToString());
                    } finally { Marshal.FreeHGlobal(detail); }
                }
            } finally { SetupDiDestroyDeviceInfoList(set); }
            var result = new string[ids.Count]; ids.CopyTo(result); return result;
        }
    }
}
'@ | Out-Null
}

function Get-ActiveInterfaceIds([string]$Guid) {
    Initialize-InterfaceEnumeration
    return @([DeskThingEvo.UsbInterfaces]::ActiveInstanceIds($Guid))
}

function Read-ExactSocketBytes([IO.Stream]$Stream, [int]$Length) {
    $bytes = New-Object byte[] $Length
    $offset = 0
    while ($offset -lt $Length) {
        $count = $Stream.Read($bytes, $offset, $Length - $offset)
        if ($count -eq 0) { throw 'ADB socket closed before completing its response.' }
        $offset += $count
    }
    return ,$bytes
}

function Read-AdbSocketPayload([IO.Stream]$Stream) {
    $lengthText = [Text.Encoding]::ASCII.GetString((Read-ExactSocketBytes $Stream 4))
    if ($lengthText -cnotmatch '^[0-9A-Fa-f]{4}$') { throw 'Invalid ADB response length.' }
    return [Text.Encoding]::UTF8.GetString((Read-ExactSocketBytes $Stream ([Convert]::ToInt32($lengthText, 16))))
}

function Read-ExistingAdbListing([int]$Port) {
    if ($Port -notin @(5037, 5038)) { throw 'Unexpected ADB port.' }
    $client = New-Object Net.Sockets.TcpClient
    try {
        $pending = $client.ConnectAsync('127.0.0.1', $Port)
        if (-not $pending.Wait(2000)) { throw 'Existing ADB listener unavailable.' }
        $stream = $client.GetStream()
        $stream.ReadTimeout = 2000
        $stream.WriteTimeout = 2000
        # Only this literal read-only service is exposed. No version negotiation,
        # auto-start, kill-server or target-changing request is ever transmitted.
        $request = 'host:devices-l'
        $bytes = [Text.Encoding]::ASCII.GetBytes(('{0:X4}' -f $request.Length) + $request)
        $stream.Write($bytes, 0, $bytes.Length)
        $status = [Text.Encoding]::ASCII.GetString((Read-ExactSocketBytes $stream 4))
        if ($status -ceq 'FAIL') { throw ('ADB listing refused: ' + (Read-AdbSocketPayload $stream)) }
        if ($status -cne 'OKAY') { throw 'Invalid ADB response status.' }
        return Read-AdbSocketPayload $stream
    } finally { $client.Dispose() }
}

function Convert-AdbListing([string]$Listing) {
    $entries = @()
    foreach ($line in ($Listing -split '\r?\n')) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $tokens = $line.Trim() -split '\s+'
        if ($tokens.Count -lt 2) { continue }
        $products = @($tokens | Where-Object { $_ -cmatch '^product:' })
        $models = @($tokens | Where-Object { $_ -cmatch '^model:' })
        $entries += [pscustomobject]@{
            serial = $tokens[0]
            online = $tokens[1] -ceq 'device'
            exactDeskThing = $tokens[1] -ceq 'device' -and $products.Count -eq 1 -and $models.Count -eq 1 -and $products[0] -ceq 'product:spotify-car-thing' -and $models[0] -ceq 'model:Car_Thing'
        }
    }
    return $entries
}

function Get-EnrollmentDiscovery {
    # SetupAPI errors are fatal: registry state alone is never evidence that the
    # old Android interface disappeared or the private interface became active.
    $androidActive = @(Get-ActiveInterfaceIds (Get-AndroidInterfaceGuid))
    $evoActive = @(Get-ActiveInterfaceIds (Get-EvoInterfaceGuid))
    $shared = [ordered]@{ available = $false; error = $null }
    $sharedEntries = @()
    $present = @(Get-PnpDevice -PresentOnly -ErrorAction Stop)
    # The shared server (port 5037, used by other applications) is only read
    # when a candidate needs it: VID_18D1&PID_4E40 has no USB product string
    # proving a DeskThing, only the product/model tokens that adbd reports.
    $needsShared = @($present | Where-Object { (Get-SupportedUsbIdentity $_.InstanceId) -ceq 'VID_18D1&PID_4E40' }).Count -gt 0
    if ($needsShared) {
        try {
            $sharedEntries = @(Convert-AdbListing (Read-ExistingAdbListing 5037))
            $shared.available = $true
        } catch { $shared.error = $_.Exception.Message }
    }
    $devices = @()
    $rejected = @()
    foreach ($pnp in $present) {
        if (-not (Get-SupportedUsbIdentity $pnp.InstanceId)) { continue }
        try {
            $leaf = Get-VerifiedUsbLeaf $pnp.InstanceId
            $guidValues = Read-InterfaceGuidValues $leaf.instanceId
            $guids = @(ConvertTo-InterfaceGuidUnion $guidValues)
            $matches = @($sharedEntries | Where-Object { $_.serial -ceq $leaf.serial })
            $androidIsActive = $androidActive -icontains $leaf.instanceId
            $evoIsActive = $evoActive -icontains $leaf.instanceId
            $standard = Test-SoleGuid $guids (Get-AndroidInterfaceGuid)
            $isolated = Test-SoleGuid $guids (Get-EvoInterfaceGuid)
            $exact = $matches.Count -eq 1 -and $matches[0].exactDeskThing
            # S49usbgadget declares this exact USB product string and VID/PID.
            # This bootstrap is available on a fresh PC without any ADB server.
            # An existing matching ADB entry always takes precedence: an offline,
            # contradictory or duplicate entry must never be bypassed here.
            $exactUsbProduct = $leaf.usbIdentity -ceq 'VID_1D6B&PID_1014' -and
                $leaf.busReportedDeviceDescription -ceq 'Superbird' -and $matches.Count -eq 0
            $reason = $null
            if ($matches.Count -gt 1) { $reason = 'duplicate-adb-serial' }
            elseif (-not $standard -and -not $isolated) { $reason = 'unexpected-interface-guids' }
            elseif ($standard -and $guidValues.DeviceInterfaceGUID.present -and $leaf.msOsWinUsb) { $reason = 'firmware-interface-guid-update-required' }
            elseif (-not $isolated -and $matches.Count -eq 1 -and -not $exact) { $reason = 'conflicting-or-unready-adb-identity' }
            elseif (-not $isolated -and -not $exact -and -not $exactUsbProduct) { $reason = 'exact-identification-required' }
            $identification = 'unverified'
            if ($exact) { $identification = 'shared-adb-exact' }
            elseif ($isolated -and $evoIsActive -and -not $androidIsActive) { $identification = 'existing-evo-interface' }
            elseif ($exactUsbProduct) { $identification = 'usb-superbird-exact' }
            $devices += [pscustomobject]@{
                serial = $leaf.serial
                instanceId = $leaf.instanceId
                physicalInstanceId = $leaf.physicalInstanceId
                usbIdentity = $leaf.usbIdentity
                status = $leaf.status
                busReportedDeviceDescription = $leaf.busReportedDeviceDescription
                registryGuids = [string[]]$guids
                androidInterfaceActive = $androidIsActive
                evoInterfaceActive = $evoIsActive
                activeIsolationVerified = $isolated -and $evoIsActive -and -not $androidIsActive
                physicalReconnectRequired = $isolated -and (-not $evoIsActive -or $androidIsActive)
                identification = $identification
                canEnroll = $standard -and ($exact -or $exactUsbProduct) -and -not $reason
                rejectionReason = $reason
            }
        } catch {
            $rejected += [pscustomobject]@{ instanceId = [string]$pnp.InstanceId; reason = $_.Exception.Message }
        }
    }
    foreach ($device in $devices) {
        $sameSerial = @($devices | Where-Object { $_.serial -ceq $device.serial })
        if ($sameSerial.Count -gt 1) {
            $device.canEnroll = $false
            $device.rejectionReason = 'ambiguous-usb-serial'
            $device.activeIsolationVerified = $false
        }
    }
    return [pscustomobject]@{ sharedServer = [pscustomobject]$shared; devices = @($devices); rejectedCandidates = @($rejected) }
}

function Assert-RegularArtifactPath([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path)) { throw 'Artifact path is required.' }
    $resolved = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path))
    if ($resolved -notmatch '^[A-Za-z]:\\' -or $resolved.Substring(2).Contains(':')) {
        throw 'Artifact paths must be local drive paths without alternate data streams.'
    }
    $parent = Split-Path -Parent $resolved
    if (-not (Test-Path -LiteralPath $parent -PathType Container)) { throw 'Artifact parent must already exist.' }
    $check = $resolved
    while ($check) {
        if (Test-Path -LiteralPath $check) {
            $item = Get-Item -LiteralPath $check -Force -ErrorAction Stop
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Artifact paths cannot traverse reparse points.' }
            if ($check -eq $resolved -and $item.PSIsContainer) { throw 'Artifact path cannot be a directory.' }
        }
        $next = Split-Path -Parent $check
        if ($next -eq $check) { break }
        $check = $next
    }
    return $resolved
}

function Write-NewJsonArtifact([string]$Path, [object]$Value) {
    $validated = Assert-RegularArtifactPath $Path
    # CreateNew also refuses hard-link aliases and preserves all existing reports
    # and recovery files. The caller should use unique per-operation filenames.
    $stream = New-Object IO.FileStream($validated, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Depth 10))
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
}

function Assert-EnrollmentAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Administrator permission is required for this USB configuration change.' }
}

function Select-EnrollmentTarget([object]$Discovery, [string]$Serial, [string]$SelectedId) {
    if ([string]::IsNullOrWhiteSpace($Serial)) { throw 'A dynamic device serial must be selected for this operation.' }
    $matches = @($Discovery.devices | Where-Object { $_.serial -ceq $Serial })
    # Even an explicit InstanceId must not bypass duplicate-serial rejection.
    if ($matches.Count -ne 1) { throw 'The selected serial is absent or ambiguous.' }
    if ($SelectedId -and $matches[0].instanceId -ine $SelectedId) { throw 'The selected USB instance has changed.' }
    if ($matches[0].rejectionReason -in @('ambiguous-usb-serial', 'duplicate-adb-serial')) { throw 'The selected device serial is ambiguous.' }
    return $matches[0]
}

function Invoke-UsbEnrollment([string]$Operation, [string]$Serial, [string]$SelectedId, [string]$RecoveryPath) {
    $discovery = Get-EnrollmentDiscovery
    $result = [ordered]@{
        schemaVersion = 1
        mode = $Operation
        success = $true
        changed = $false
        configurationChangeAttempted = $false
        physicalReconnectRequired = $false
        nativeBackendOnly = $true
        sharedServer = $discovery.sharedServer
        devices = @($discovery.devices)
        rejectedCandidates = @($discovery.rejectedCandidates)
    }
    if ($Operation -in @('Discover', 'Status')) {
        if ($Serial) { $result.devices = @(Select-EnrollmentTarget $discovery $Serial $SelectedId) }
        elseif ($SelectedId) { throw 'InstanceId selection requires DeviceSerial.' }
        $result.physicalReconnectRequired = @($result.devices | Where-Object { $_.physicalReconnectRequired }).Count -gt 0
        return [pscustomobject]$result
    }
    Assert-EnrollmentAdministrator
    $recoveryFile = Assert-RegularArtifactPath $RecoveryPath
    $target = Select-EnrollmentTarget $discovery $Serial $SelectedId
    $result.devices = @($target)
    $result.backupPath = $recoveryFile
    $expected = Get-AndroidInterfaceGuid
    $desired = Get-EvoInterfaceGuid
    $beforeValues = Read-InterfaceGuidValues $target.instanceId
    $null = @(ConvertTo-InterfaceGuidUnion $beforeValues)
    $afterValues = $null
    if ($Operation -eq 'Enroll') {
        if (Test-SoleGuid @($target.registryGuids) $desired) {
            # Previously enrolled units work after an EVO reinstall without an
            # old app serial database. Do not manufacture a new recovery backup.
            $result.physicalReconnectRequired = $target.physicalReconnectRequired
            return [pscustomobject]$result
        }
        if (-not $target.canEnroll) { throw ('Enrollment refused: ' + $target.rejectionReason) }
        $compatible = @(Read-UsbProperty $target.instanceId 'DEVPKEY_Device_CompatibleIds')
        if ($beforeValues.DeviceInterfaceGUID.present -and
            ($compatible -icontains 'USB\MS_COMP_WINUSB' -or $compatible -icontains 'MS_COMP_WINUSB')) {
            throw 'The firmware provisions a different singular interface GUID. Update its descriptor configuration first; this helper will not overwrite a firmware-provisioned public GUID.'
        }
        $afterValues = New-InterfaceGuidValues $beforeValues $desired
        if (Test-Path -LiteralPath $recoveryFile) { throw 'Recovery file already exists; refusing to overwrite it.' }
        $backup = [ordered]@{
            schemaVersion = 2
            serial = $target.serial
            instanceId = $target.instanceId
            physicalInstanceId = $target.physicalInstanceId
            usbIdentity = $target.usbIdentity
            originalGuids = @(ConvertTo-InterfaceGuidUnion $beforeValues)
            originalInterfaceGuidValues = $beforeValues
            evoGuid = $desired
            created = (Get-Date).ToUniversalTime().ToString('o')
        }
        Write-NewJsonArtifact $recoveryFile $backup
    } elseif ($Operation -eq 'Restore') {
        Assert-RegistryRestoreSupported $target.instanceId $beforeValues
        $backup = Get-Content -LiteralPath $recoveryFile -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if ($backup.schemaVersion -notin @(1, 2) -or $backup.serial -cne $Serial -or
            $backup.instanceId -ine $target.instanceId -or $backup.physicalInstanceId -ine $target.physicalInstanceId -or
            $backup.usbIdentity -ine $target.usbIdentity -or $backup.evoGuid -ine (Get-EvoInterfaceGuid) -or
            -not (Test-SoleGuid @($backup.originalGuids) (Get-AndroidInterfaceGuid))) {
            throw 'Recovery file does not match this exact DeskThing and supported original interface.'
        }
        $expected = Get-EvoInterfaceGuid
        $desired = Get-AndroidInterfaceGuid
        if (-not (Test-SoleGuid @($target.registryGuids) $expected)) { throw 'Current GUID configuration is not the enrolled EVO configuration.' }
        if ($backup.schemaVersion -eq 2) {
            $afterValues = $backup.originalInterfaceGuidValues
            if (-not (Test-SoleGuid @(ConvertTo-InterfaceGuidUnion $afterValues) $desired)) {
                throw 'Recovery contains an unsupported original GUID registry state.'
            }
            if (-not (Test-InterfaceGuidValuesEqual $beforeValues (New-InterfaceGuidValues $afterValues $expected))) {
                throw 'Current GUID value names, kinds or contents differ from this enrollment backup.'
            }
        } else {
            if ($beforeValues.DeviceInterfaceGUID.present -or -not $beforeValues.DeviceInterfaceGUIDs.present) {
                throw 'Legacy backup does not record a singular GUID value; refusing to overwrite it.'
            }
            $afterValues = New-InterfaceGuidValues $beforeValues $desired
            $afterValues.DeviceInterfaceGUIDs.value = [string[]]@($backup.originalGuids)
        }
    } else { throw 'Unsupported operation.' }
    # Re-discover immediately before the only mutation. This verifies both the
    # physical leaf identity and fresh exact ADB/USB product identification.
    $fresh = Select-EnrollmentTarget (Get-EnrollmentDiscovery) $Serial $target.instanceId
    if ($fresh.physicalInstanceId -ine $target.physicalInstanceId -or
        -not (Test-SoleGuid @($fresh.registryGuids) $expected) -or
        ($Operation -eq 'Enroll' -and -not $fresh.canEnroll)) { throw 'Device identity or interface configuration changed before enrollment.' }
    $freshValues = Read-InterfaceGuidValues $target.instanceId
    if (-not (Test-InterfaceGuidValuesEqual $freshValues $beforeValues)) { throw 'GUID registry value details changed before enrollment.' }
    if ($Operation -eq 'Restore') { Assert-RegistryRestoreSupported $target.instanceId $freshValues }
    $result.configurationChangeAttempted = $true
    try {
        Set-InterfaceGuidValues $target.instanceId $afterValues $beforeValues
        if (-not (Test-InterfaceGuidValuesEqual (Read-InterfaceGuidValues $target.instanceId) $afterValues)) {
            throw 'USB configuration could not be verified after writing it.'
        }
    } catch {
        $result.success = $false
        $result.error = $_.Exception.Message
        $result.rollbackAttempted = $true
        $result.rollbackSucceeded = $false
        try {
            $rollbackTarget = Get-VerifiedUsbLeaf $target.instanceId
            if ($rollbackTarget.serial -cne $Serial -or $rollbackTarget.physicalInstanceId -ine $target.physicalInstanceId) {
                throw 'USB device changed identity; refusing automatic rollback.'
            }
            $currentValues = Read-InterfaceGuidValues $target.instanceId
            # A failure between the two writes can temporarily leave conflicting
            # values. Only exact old/new states of each value are ours to undo.
            foreach ($name in @('DeviceInterfaceGUIDs', 'DeviceInterfaceGUID')) {
                if (-not (Test-InterfaceGuidValueEqual $currentValues.$name $beforeValues.$name) -and
                    -not (Test-InterfaceGuidValueEqual $currentValues.$name $afterValues.$name)) {
                    throw 'Unrelated GUID configuration appeared; refusing to overwrite it.'
                }
            }
            if (-not (Test-InterfaceGuidValuesEqual $currentValues $beforeValues)) {
                Set-InterfaceGuidValues $target.instanceId $beforeValues $currentValues
            }
            if (-not (Test-InterfaceGuidValuesEqual (Read-InterfaceGuidValues $target.instanceId) $beforeValues)) { throw 'Rollback could not be verified.' }
            $result.rollbackSucceeded = $true
            $result.physicalReconnectRequired = $target.physicalReconnectRequired
        } catch {
            $result.rollbackError = $_.Exception.Message
            $result.configurationStateUnknown = $true
            $result.manualRecoveryRequired = $true
        }
        return [pscustomobject]$result
    }
    $result.changed = $true
    $result.physicalReconnectRequired = $true
    # Do not claim the pre-write active-interface snapshot is a post-replug test.
    $target.registryGuids = @($desired)
    $target.physicalReconnectRequired = $true
    $target.activeIsolationVerified = $false
    $target.canEnroll = $false
    return [pscustomobject]$result
}

$result = $null
$validatedReport = $null
$reportAllowed = $false
try {
    if ($ReportPath) {
        $validatedReport = Assert-RegularArtifactPath $ReportPath
        if (Test-Path -LiteralPath $validatedReport) { throw 'Report already exists; use a unique output filename.' }
    }
    if ($BackupPath) {
        $validatedBackup = Assert-RegularArtifactPath $BackupPath
        if ($validatedReport -and [StringComparer]::OrdinalIgnoreCase.Equals($validatedBackup, $validatedReport)) {
            throw 'Backup and report paths must be different.'
        }
    }
    $reportAllowed = $true
    $result = Invoke-UsbEnrollment $Mode $DeviceSerial $InstanceId $BackupPath
} catch {
    $result = [pscustomobject]@{ schemaVersion = 1; mode = $Mode; success = $false; nativeBackendOnly = $true; error = $_.Exception.Message }
}
if ($validatedReport -and $reportAllowed) {
    try { Write-NewJsonArtifact $validatedReport $result }
    catch {
        $result | Add-Member -NotePropertyName reportError -NotePropertyValue $_.Exception.Message -Force
        $result.success = $false
    }
}
$result | ConvertTo-Json -Depth 10 | Write-Output
if (-not $result.success) { exit 1 }
