# EVO USB isolation: experiments and integration

## Permanent integration in progress (2026-09-06)

The original prototype below is retained as a reproducible experiment, not as
the distributed executable. EVO now derives `evo-adb.exe` locally from the
unchanged, hash-pinned ADB 35.0.1 source. The production recipe removes the Google
certificate completely, validates the resulting SHA256 and writes a provenance
manifest. The official complete NOTICE accompanies the distributed originals.

Windows commands use only loopback 5038 and the locally derived executable.
Server ownership is checked by exact process path, PID and creation time.
USB enrollment uses only a verified ADB leaf; no hub/controller/phone operation
or shared-server lifecycle command is used. First-device discovery can use an
exact Superbird bus descriptor when no contradictory ADB entry exists. WinUSB
must already be available for this enrollment path. The later Microsoft OS
descriptor trial below demonstrated automatic private-GUID registration on the
test PC, but a completely fresh Windows installation remains unverified.

Additional hardware comparisons, with the DeskThing's private server stopped
and the test servers restricted to its single serial on port 5039:

| Stock ADB backend | DEVICE descriptor | Result with private Windows GUID |
| --- | --- | --- |
| 35.0.1 native | 00/00/00 | DeskThing isolated on private native EVO server |
| 36.0.0 libusb | 00/00/00 | DeskThing claimed: GUID alone is insufficient |
| 36.0.0 libusb | FF/42/01 | No device; private native EVO reacquires it |
| 37.0.1 LIBADBUSB | 00/00/00 | No device; private native EVO reacquires it |

Each test restored the private server and tunnel afterwards. DeskThing boot ID
was unchanged through the descriptor tests. Three pre-existing phone shell
streams on 5037 remained open with samples continuing, unchanged transport IDs,
and no error/closure during the comparisons. The test-server serial filter was
a safety constraint for those experiments, not part of EVO's device selection.
These results cover the tested stock backends, not arbitrary future/custom ADB.

The reviewed ADB-only S49 startup file sets DEVICE FF/42/01 while retaining the
same ADB interface/wire protocol. A targeted reboot preserved the installed file,
but a later power reconnect selected the other system slot and its older startup
file. A one-slot installation is therefore **not permanent**; see the two-slot
finding below. Final cold-boot, installed-application recovery, and clean-install
acceptance remain open.

### Microsoft OS descriptors and two-slot persistence

A temporary FunctionFS interposer supplied a 189-byte V2 descriptor block to the
existing, hash-pinned `adbd`. The kernel accepted it, retaining the ADB interface
and transport. With device revision `0101`, Windows exposed `MS_COMP_WINUSB` and
automatically created the singular `DeviceInterfaceGUID` with the private EVO
GUID. EVO reconnected and the DeskThing kept its boot ID. This was a successful
descriptor/registration test on the current PC, not proof of a fresh Windows
installation, every firmware version, or every DeskThing.

The trial's timed hot rollback subsequently lost USB enumeration. The shared
server and phone sessions were unaffected, but the DeskThing required physical
recovery. The exact rollback failure was not established; do not present the
trial's timer as a guaranteed recovery mechanism. Further activation should use
a reviewed startup profile and full device boot, with independent recovery
available, rather than hot replacement/downgrade of FunctionFS descriptors.

After the power reconnect, read-only inspection proved that the device had
switched from `system_b` to `system_a`. Slot B still held the reviewed 4140-byte
startup file (`561d0de6…`); the now-active slot A held the older 3839-byte file
(`23c1a7f3…`). The installed EVO resource also retained `561d0de6…`: this was a
slot change, not evidence of a host-side overwrite. Permanent installation and
rollback must cover and verify **both system slots**, preserve each slot's
original files, and restore read-only mounts. That work and its cold-boot
acceptance are not complete at this point in the experiment log.

The Windows helper accepts the normalized union of singular `DeviceInterfaceGUID`
and plural `DeviceInterfaceGUIDs`, rejecting contradictory values. For a device
that advertises its private GUID through Microsoft OS descriptors, restoring a
registry value alone cannot undo isolation: the firmware will advertise it again
on reconnect. Restore the device profile in both slots before claiming that the
Windows registration has been restored.

The two-slot coordinator now stages a separate, hash-pinned slot engine. It
requires the active root to resolve to `system_a` or `system_b`, and backups to
reside on the writable persistent settings partition at `/var/lib`. It probes
the other slot with a read-only, no-journal-replay mount and preflights both
slots before changing either. After writable remounting, it rechecks the original
startup and `adbd` hashes. It installs the inactive slot first, rolls changed
slots back if the transaction fails, and verifies both slots and read-only
mounts before publishing an attestation. Recovery failures are explicit; they
must not be treated as successful installation.

The attestation contains six lines: profile, the two startup hashes, manifest
hash, slot-engine hash, and coordinator hash. A partial or older attestation is
not proof of a complete installation. Local synthetic tests can be run with
`node tools/usb-isolation/test-dual-slot-installer.cjs`; all devices, mounts and
slot-engine effects in those tests are mocked. They are not hardware acceptance.

### Production-handler hardware acceptance

The locally generated, unsigned production ADB derivative was started through
the actual EVO handler/runtime, with only Electron UI/settings/progress replaced
by the explicit hardware harness. Google signature status is `NotSigned`, not
`HashMismatch`. Its executable SHA matches the pinned production recipe.

A serial-selected EVO `kill-server` then rebooted the identified online
DeskThing and stopped only its private server. After boot, the device retained
the FF/42/01 settings and reviewed startup-file hash; the root filesystem remained
read-only. The new private server reacquired it and its application WebSocket
connection returned after the tunnel was restored. This particular harness run
still restored the tunnel manually: fully automatic recovery is tested
separately with the installed application.

All three existing phone shell streams continued across that physical DeskThing
reboot, retaining their shared-server transport IDs without closure/error. The
shared server kept its PID. The full software suite passed 250 tests in 24 files,
plus both TypeScript checks. This does not substitute for clean-install testing.

## Original native-backend prototype

This test copy changes one 16-byte Windows interface GUID in the bundled ADB
35.0.1 executable. The ADB wire protocol, device firmware, DLLs, and all installed
software remain unchanged. No driver, registry, server, or device is changed by
the build script. The generated GUID represents every verified DeskThing assigned
to EVO, independently of serial number or physical USB port/dock.

From the repository root:

```powershell
node tools/usb-isolation/build-native-adb-prototype.cjs
& tools/usb-isolation/out/native-adb-35-prototype/adb.exe version
& tools/usb-isolation/out/native-adb-35-prototype/adb.exe help
```

These checks do not start an ADB server. The script requires exact SHA256 values
for the reviewed input executable and DLLs, checks the x86 PE32 layout, requires
exactly one original GUID at offset `0x447924` in read-only `.rdata`, and verifies
that every byte outside that GUID is preserved. Reruns refuse to overwrite any
output file with different contents. Original files remain untouched.

The output manifest records the hashes. The modified executable's original Google
Authenticode signature is invalid. This is a local prototype, not a distributable
release. A production version should be built from reviewed ADB sources and
signed as EVO software rather than presented as a Google-signed executable.

## Native-backend scope

The reviewed native Windows ADB backend passes `ANDROID_USB_CLASS_ID` to
`AdbEnumInterfaces`, which enumerates interfaces using the Windows SetupAPI.
This prototype changes that enumerated GUID to
`{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}`. It requires `ADB_LIBUSB=0` in the
environment of a separately launched server using port 5038. The calling client
must also explicitly use port 5038; this patch does not change ADB's default port.

Changing the binary alone does not claim any device. A separate, controlled test
must assign the EVO GUID only to a verified DeskThing leaf interface. USB hubs,
controllers, phones, and their driver/interface registrations must not be changed.
No serial filter is used in this prototype, so multiple verified DeskThings can
share the EVO interface class and server.

This experiment does **not** prove protection from a standard ADB server using
libusb. That backend can recognize USB descriptors independently of the Windows
interface GUID. Do not claim reliable isolation for all installations without
testing and resolving that path too. Fresh Windows installation and new-device
registration also require separate installer integration and tests.

## Controlled hardware test

`Set-DeskThingUsbIsolation.ps1` takes `Mode`, `DeviceSerial`,
`BackupPath`, and `ReportPath`. Its serial argument selects the concrete device
being tested; it is not a serial compiled into the prototype. Discovery speaks
the read-only `host:devices-l` smart-socket protocol directly on 5037. The optional
legacy `AdbPath` argument is never executed. No client may start or replace the
shared server as a side effect of discovery.

Optional `-ReleaseTargetBeforeRestart` first requests reconnection of only the
freshly verified DeskThing transport on the existing native server. It never
kills that server or invokes global reconnect. Do not interpret `success: true`
as proof of effective isolation: it covers only the registry/PnP operation.

For the successful physical-reconnect procedure, use `-AwaitPhysicalReconnect`
with `Isolate` or `Restore`. The script then changes the selected leaf's GUID and
sets `physicalReconnectRequired: true` without restarting or releasing any
transport in software. Disconnect and reconnect only the DeskThing, then verify
the active interface GUID and both servers separately. This switch cannot be
combined with `-ReleaseTargetBeforeRestart` and is invalid with `Validate`.
`activeIsolationVerified: false` remains intentional: the script does not perform
the post-reconnect acceptance check.

1. Run mode `Validate`. It queries the existing server and PnP, requires an online
   `product:spotify-car-thing model:Car_Thing`, and identifies exactly one matching
   WinUSB ADB leaf. It writes a report but does not change the USB configuration.
2. Review the selected leaf and use a new, recoverable backup path. Elevated mode
   `Isolate -AwaitPhysicalReconnect` saves the original GUID and assigns only the
   EVO GUID. Physically reconnect the DeskThing to the same port for this initial
   test; do not reconnect its dock. The default software-restart mode remains
   experimental and did not activate the EVO interface in the first two trials.
3. Launch the prototype server with `-P 5038 start-server`, `ADB_LIBUSB=0`, and
   mDNS auto-connect disabled in a clean child environment. Do not add `-H` when
   starting it: this ADB version treats an explicitly supplied host as remote and
   refuses to start its local server. Confirm the selected
   DeskThing appears on 5038 and disappears from 5037, while persistent phone ADB
   sessions remain connected. Check a DeskThing shell command and tunnel recovery.
4. Test stopping/restarting only server 5038, then moving the DeskThing between a
   direct port and a dock. Observe the other devices throughout. An unchanged
   server PID alone does not prove their individual connections stayed open.
5. For the original, non-MS-OS-descriptor profile only, elevated mode
   `Restore -AwaitPhysicalReconnect` uses the saved backup to
   restore that leaf's original GUID. It also requires a physical DeskThing
   reconnect to activate the restored interface. Confirm the Android GUID and
   expected server connection before declaring recovery complete. Retain backup
   and reports; the build script provides no automatic hardware restoration.
   This registry-only procedure does not undo a firmware-advertised private GUID.

Do not disable or restart a composite parent, hub, controller, or another device.
The scripts do not install a watcher, driver package, startup task, or application
integration. Isolation of one existing device instance is not proof that another
port, a different DeskThing, or a new Windows installation is already supported.

## Required before production

- Identify and enroll every supported DeskThing safely, including new serials and
  fresh PnP instances after reconnect, without claiming unrelated ADB devices.
- Package automatic setup and rollback for a fresh Windows/EVO installation;
  avoid dependence on a saved serial, prior registry edit, dock, or physical port.
- Retain the tested FF/42/01 exclusion for stock ADB 36 libusb; test EVO starting
  after the other ADB server, multiple DeskThings, cold boot, reconnect, and
  sleep/resume with the final two-slot device profile.
- Route every EVO operation explicitly to its dedicated server; disable unrelated
  network/emulator auto-connections and verify live phone sessions remain intact
  across EVO recovery. Reboot only positively identified DeskThings.
- Preserve the locally derived ADB component's pinned provenance, complete
  original NOTICE, and explicit unsigned status. Never redistribute the
  signature-invalid binary from the original prototype as a signed Google file.

## First hardware trial (2026-09-06)

On the connected WinUSB DeskThing behind a dock, the per-leaf Windows restart
returned exit code 3010 (system restart required). The script did not restart the
PC and automatically restored the original Android GUID. A subsequent live
validation confirmed restoration. This is a failed isolation trial, not proof of
successful separation between the two servers.

The DeskThing retained its boot ID and ADB transport ID. Three persistent phone
shell streams (one USB, two Wi-Fi) remained open throughout the five-minute
observation, with their transport IDs unchanged. Machine-specific reports and
recovery backup are kept locally under the ignored `out/` directory. This test
does not establish port changes, other hardware units, clean installation, or
libusb isolation.

In a second trial, releasing only the DeskThing's ADB transport allowed the
per-leaf restart to return success. However, actual interface enumeration still
showed the Android GUID enabled and no EVO interface; the shared server reclaimed
the DeskThing. Its boot ID stayed unchanged and the three phone streams remained
open for the four-minute observation. The original GUID was restored successfully
and the experimental 5038 server was stopped at the end of that second trial.

Microsoft's documented procedure after setting `DeviceInterfaceGUIDs` includes
disconnecting and reconnecting that device to the same physical port. This is the
procedure used for the third trial below. Changing ports, other units and clean
installation require separate acceptance tests; setup must be automatic in a
production solution, not manual registry instructions.
See [WinUSB installation](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/winusb-installation).

## Third hardware trial: native isolation confirmed (2026-09-06)

After `Isolate -AwaitPhysicalReconnect` and a real DeskThing disconnect/reconnect
to the same dock port, Windows exposed the EVO interface GUID and no active
Android interface GUID for this DeskThing. The private server on 5038 listed only
the DeskThing; the existing server on 5037 listed three phones.

A targeted `kill-server` on 5038 stopped the private server successfully. The
shared server retained its PID, and all three persistent phone shell streams
remained open. The initial private restart attempt with `-H 127.0.0.1` was refused
as a remote-server start. Retrying with `-P 5038 start-server` only, cleaned server
environment variables, `ADB_LIBUSB=0`, and `ADB_MDNS_AUTO_CONNECT=0` succeeded;
the private server acquired a new PID.

The DeskThing's boot ID stayed identical before and after this private-server
kill/restart. This proves no physical
DeskThing reboot for that operation; an intentional EVO `shell reboot` action
was not part of this test. The reverse mapping for port 8891 was then restored
manually, and the existing application logged the client's WebSocket connection.

The prototype interface and private server were left active to continue testing.
This is not integration into the production application's ADB command path, and
manual tunnel restoration does not establish automatic recovery. The result
covers this device, the same dock port, and the native Windows backend only.
At the end of that third trial, other USB ports, other DeskThings, fresh
installation, and standard libusb ADB isolation were still unverified.
Machine-specific reports and the recovery backup remain in the ignored `out/`
directory; recorded process IDs must not be reused for later commands.

## Fourth hardware trial: dock to direct PC port (2026-09-06)

Between 09:17 and 09:19 UTC, the same DeskThing was moved from the dock to a
direct PC USB port. No new GUID setting was applied. Windows retained the same
DeskThing device instance while its parent changed from the dock topology to the
PC's root hub. The EVO interface GUID remained active.

The existing private server rediscovered only the DeskThing with a new transport
ID. The shared server retained its PID and the same three phone transports. The running
`out/phones-port-change-trial.json` observation recorded samples from all three
phones without errors or unexpected stream closure through this test window.
This statement covers the observed window; the monitor had not yet finished.

The reverse tunnel on 8891 was restored manually at 09:18:46 UTC. The application
logged the DeskThing's WebSocket reconnection at 09:18:56 UTC. The local
`out/direct-usb-verification.json` report records the checks at 09:19:30 UTC.
This confirms
native USB isolation and rediscovery for the present DeskThing on two tested
ports/topologies, without changing its interface registration between them. It
does not prove all possible ports, other units, fresh Windows/EVO installations,
libusb isolation, or automatic application tunnel recovery.

## Permanent two-slot installation (2026-09-06)

The reviewed profile was installed on both system partitions. Direct read-only
verification confirmed the same S49 and four-file boot manifest on both, the
unchanged original adbd, persistent per-slot backups, and the six-line completion
record. Both system mounts were returned to read-only and the inactive one was
unmounted. No USB operation or reboot occurred during installation.

The production EVO handler then requested one targeted DeskThing reboot and
stopped only its private server. The device returned with revision 0101,
FF/42/01, Microsoft descriptors enabled, the exact library mapped into the
original adbd, and its kernel-acceptance marker. Windows exposed the private EVO
interface with no active generic Android interface. EVO restored its WebSocket
connection automatically.

The final Windows installer was built and installed locally. The subsequent
application launch recognized the existing two-slot profile without another
installation or reboot. Three continuous phone ADB streams stayed open across
the device installation, targeted reboot and desktop update; the shared server
PID and their transport IDs remained unchanged.

The final post-install cold-power/dock test also passed. After a physical power
disconnect and reconnection to the dock, the device booted system_a with the
same verified profile and original adbd; read-only inspection confirmed system_b
still matched. Windows again exposed only the private EVO interface, and EVO
logged the automatic WebSocket reconnection at 11:24:50 UTC. No manual tunnel
command, enrollment or profile installation was needed. Four persistent phone
shell streams remained open throughout the 11:14:14-11:24:14 UTC observation,
including the physical replug. Both ADB server PIDs stayed unchanged.

A genuinely fresh Windows installation and another physical DeskThing have not
been tested. The results cover the tested unit, direct PC port and dock; they do
not establish compatibility with every custom firmware or USB implementation.

## Source evidence

- [AOSP declaration of ANDROID_USB_CLASS_ID](https://android.googlesource.com/platform/development/+/refs/heads/main/host/windows/usb/api/adb_api.h)
- [AOSP native Windows ADB USB enumeration](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/client/usb_windows.cpp)
- [AOSP libusb USB descriptor recognition](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/client/usb_libusb_device.cpp)

The stock identifier is `{F72FE0D4-CBCB-407D-8814-9ED673D0DD6B}`. The bundled
ADB 35.0.1 contains its Windows binary representation exactly once in `adb.exe`
and zero times in the accompanying `AdbWinApi.dll` and `AdbWinUsbApi.dll`.
