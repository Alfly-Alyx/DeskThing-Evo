# Windows USB enrollment helper

`Enroll-DeskThingUsb.ps1` prepares only a positively identified DeskThing's
childless WinUSB ADB interface. It never launches an ADB client, starts or kills
an ADB server, reconnects a transport, changes a hub, installs a driver, resets a
USB device, reboots Windows, or changes firmware. The ADB wire protocol is
unchanged. Only the selected leaf's `DeviceInterfaceGUIDs` (REG_MULTI_SZ) and
`DeviceInterfaceGUID` (REG_SZ), when present, may be changed. No other registry
value is modified.

The shared interface class becomes the common EVO interface class
`{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}`. This is not tied to a particular serial,
computer, dock or port. PnP identities `1D6B:1014` and `18D1:4E40` are candidates,
not sufficient device identification. Composite devices must expose the ADB
WinUSB child directly below the same physical USB device; the parent and any
RNDIS sibling remain untouched. Unsupported/custom identities fail closed.

## Scope and limitations

This is **native Windows ADB isolation**, not libusb isolation. A stock ADB
server using libusb can recognize USB descriptors independently of this Windows
interface GUID. No successful report from this helper proves isolation from
libusb, that the private ADB server is running, or that the application's tunnel
has recovered. Those require separate transport checks.

For a new unit, identification reads `host:devices-l` directly from the existing
loopback server on port 5037 when available. There is no ADB CLI version
negotiation and no server auto-start. An online exact `product:spotify-car-thing`
and `model:Car_Thing` combination qualifies. For autonomous first setup with no
matching ADB entry, only `1D6B:1014` additionally qualifies when its Windows
`DEVPKEY_Device_BusReportedDeviceDesc` is exactly `Superbird`, its WinUSB interface
is a childless ADB `FF/42/01` leaf and its physical serial is unique. These exact
USB descriptors are declared by the bundled `S49usbgadget` firmware script. This
path is reported as `usb-superbird-exact`; explicit user confirmation and Windows
administrator permission still precede enrollment. It is a hardware-product
identification policy, not cryptographic authentication.

A same-serial offline, contradictory or duplicate ADB entry blocks this USB
fallback; existing ADB evidence is never silently bypassed. `18D1:4E40` does not
qualify through its USB product string and still requires exact ADB identity.
Ambiguous USB/ADB serials, malformed Windows location IDs, non-leaves, non-WinUSB
interfaces and unknown GUIDs are refused. Duplicate firmware serials must be
resolved before enrollment; an explicit instance argument does not bypass this
safeguard.

Already enrolled units are discovered from their active EVO interface without
saved application serials or an available shared server. The exact Superbird USB
profile also supports a fresh Windows/EVO setup with no old backup and no other
ADB application. Unsupported/custom USB profiles remain unverified until exact
ADB identification is available; no unknown unit is silently claimed.

Windows can populate the singular `DeviceInterfaceGUID` automatically from the
device's Microsoft OS descriptors. Discovery supports singular-only, plural-only
and matching singular/plural values. Valid GUIDs are normalized and deduplicated;
both names must agree when present. A private GUID plus an Android/unknown alias
is not accepted as exclusive isolation. A generic GUID alone never counts as
private. A firmware-provisioned private GUID needs no manual enrollment, backup
or old EVO user data. Firmware-provisioned public singular GUIDs are not overwritten
by this helper: their descriptor configuration must be updated first.

## API

The script emits one JSON object on stdout and exits 0 on success, 1 on failure.

| Mode | Required arguments | Authority | Effect |
| --- | --- | --- | --- |
| `Discover` | none | normal user | PnP, active SetupAPI GUIDs, read-only existing ADB listing |
| `Status` | none | normal user | same read-only snapshot, optional selected serial |
| `Enroll` | `DeviceSerial`, `BackupPath` | Windows administrator | save recovery data, set only selected leaf GUID |
| `Restore` | `DeviceSerial`, `BackupPath` | Windows administrator | validate recovery identity, restore that leaf's recorded GUID values; firmware-owned isolation must be removed in firmware first |

`InstanceId` optionally pins the selected PnP instance. `ReportPath` optionally
saves the returned JSON. Backup/report paths must be distinct local-drive regular
file paths with existing parent directories, no reparse points or alternate data
streams. Every new backup/report uses create-new semantics: existing files are
never overwritten. Use unique operation identifiers in the filenames.

New recovery files use backup schema version 2 and preserve the exact contents,
types and presence/absence of both GUID values, including case and plural-array
ordering. Report schema remains version 1. Version-1 backups remain supported
only for their original plural-only configuration; a newly appearing singular
value is never erased or overwritten using an incomplete legacy backup.

**Firmware restoration is separate.** If a currently present device exposes
`MS_COMP_WINUSB` and a private singular GUID, Restore refuses before writing.
The firmware will announce that GUID again on reconnect, so changing the registry
alone cannot honestly report de-isolation. Restore the previous firmware USB
descriptor configuration first, reconnect, then reassess the Windows state.
This helper never performs that firmware change itself.

The principal JSON fields are `schemaVersion: 1`, `mode`, `success`,
`nativeBackendOnly: true`, `changed`, `physicalReconnectRequired`, `sharedServer`,
`devices`, and `rejectedCandidates`. A device includes its dynamic `serial`,
`instanceId`, `physicalInstanceId`, `usbIdentity`, `registryGuids`,
`androidInterfaceActive`, `evoInterfaceActive`, `activeIsolationVerified`,
`identification`, `canEnroll`, and `rejectionReason`.

`activeIsolationVerified` means SetupAPI currently exposes the EVO GUID and no
Android GUID for this exact leaf, with the expected registry configuration. It
does not follow from a registry write alone. Both Enroll and Restore return
`physicalReconnectRequired: true` after a change: physically reconnect only the
DeskThing, initially on the same USB socket, then query Status. No software USB
reset or transport release is used. App monitoring detects the post-reconnect
state automatically; automatic ADB/tunnel recovery is the transport service's
responsibility.

On a failed registry verification, rollback checks the same live physical leaf
and restores the exact prior values only if each current value is exactly an old
or attempted-new value. This also handles failure between the plural and singular
writes without accepting a third-party change. `configurationChangeAttempted`, `rollbackSucceeded`,
`configurationStateUnknown` and `manualRecoveryRequired` distinguish outcomes.
Retain the backup/report when recovery needs attention; do not infer “unchanged”
from a generic failure.

## Application integration and tests

`services/usbEnrollment.ts` runs non-blocking, single-flight discovery every 30
seconds. It asks once per candidate/session before requesting Windows UAC,
executes the helper in a hidden elevated PowerShell process and records uniquely
named backups/reports under the application's `userData/usb-isolation` directory.
It never modifies AndroLink or starts its shared ADB server. First enrollment
includes a physical-reconnect instruction; already enrolled units do not require
another UAC dialog simply because EVO has been reinstalled.

The parent startup code should call `startUsbEnrollmentMonitor()` after Electron
is ready, and `stopUsbEnrollmentMonitor()` during shutdown. Stopping the monitor
does not interrupt an already authorized registry operation in its middle.
The helper is loaded from packaged `resources/usb-isolation` or
`app.asar.unpacked/resources/usb-isolation`.

Run `tools/usb-isolation/test-enrollment-helper.ps1` from the repository for
PowerShell logic tests. It extracts functions into an isolated process and mocks
all device, registry, socket and elevation operations. The service tests are
`test/main/services/usbEnrollment.test.ts`; they likewise never invoke real USB
configuration. Passing mocks cannot establish all hardware variants, fresh
Windows deployment or libusb compatibility.
