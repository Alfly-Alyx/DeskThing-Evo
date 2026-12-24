# Device-side private ADB USB identity

This payload preserves Riprod's existing `/usr/bin/adbd`, its ADB interface
FF/42/01, endpoint addresses, packet sizes, FunctionFS strings and ADB wire
protocol. It does not replace ADB with a network or application protocol.

The reviewed adbd SHA256 is
`e27bebab84cb387ff4ba9ae26f9d56bc6bc86e81907f6f79c648a308d9c266f1`.
The interposer adds FunctionFS V2 Microsoft OS descriptors around that
executable's exact legacy descriptor block. Windows receives `WINUSB` and only
the private interface GUID `{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}`.
The USB device revision becomes 0101, avoiding reuse of the old 0100 descriptor
probe cache. The device class marker FF/42/01 additionally excludes the tested
stock ADB 36 libusb scanner; a private Windows GUID alone does not do that.

## Startup and compatibility boundary

The packaged `S49usbgadget` remains under
`../restart_script/rootfs/etc/init.d/S49usbgadget`. The host stages that file
alongside this directory's payload; there is no second source copy to maintain.

- Without an installed isolation bundle, S49 keeps ordinary ADB-only startup,
  device class 00/00/00, revision 0100 and Microsoft OS descriptors disabled.
- With the bundle present, verification and private descriptors are mandatory.
  There is no implicit fallback after a corrupt/missing library or rejected
  descriptor write.
- The original adbd starts with a process-local LD_PRELOAD, never a global
  `/etc/ld.so.preload`. The library clears LD_PRELOAD before child commands run.
- Before binding USB, the launcher requires the unique expected adbd PID, exact
  library path in its maps, a fresh PID-specific acceptance log, and ep1/ep2
  after FunctionFS strings initialization. Readiness is checked again before
  each bounded bind retry. Failure leaves the device powered and USB unbound.
- The device's own efuse serial identifies it. No physical port, dock, serial
  number from the development unit, or phone identity is hardcoded.

This profile supports Car Things running the explicitly reviewed ARM hard-float
adbd and an ADB-only gadget. It intentionally refuses unknown firmware hashes,
composite functions, unexpected system layouts and executable S49 backup
scripts. It is not a claim that every modified firmware or every future USB
backend is compatible. Initial provisioning needs an existing authorized ADB
connection; an inaccessible stock device cannot be provisioned by wishful
discovery alone.

## Installation ownership

`install.sh` coordinates both `system_a` and `system_b`, without selecting or
changing boot order. Cold power-up can select a different system than a software
reboot, so provisioning only the active system is insufficient.

`install-slot.sh` is the internal per-slot transaction engine. Its exact API is:

```text
install-slot.sh check|install|restore|verify|check-restore ROOT SLOT STAGE
```

SLOT is exactly `system_a` or `system_b`. ROOT is `/`, or the coordinator's
canonical `/tmp/evo-usb-isolation-system-<alphanumeric-token>` mountpoint. The
engine checks the block-device aliases, mount source/type, expected active versus
inactive slot, and every mutable parent path. Check actions require a read-only
mount; install/restore require the coordinator's verified writable mount. Verify
is non-mutating in either mode. STAGE is a canonical
`/tmp/evo-usb-isolation-<alphanumeric-or-hyphen-token>` directory for check/install,
and `-` for verify/restore/check-restore.

The coordinator owns all mount/remount/unmount cleanup and global rollback.
The engine owns file rollback within one slot. It never invokes mount, adbd,
kill, reboot, poweroff or a gadget bind. Activation happens only at a separately
requested reboot after successful provisioning.

The installed bundle is `/usr/lib/deskthing-evo/usb-isolation` in each system.
Original S49 files, hashes and transaction logs persist separately for each slot
under `/var/lib/deskthing-evo/usb-isolation-state/<slot>`. Original backup
directories and replacement files are atomically renamed on their own file
systems. Removed bundles are retained under the same system root as hidden
`.usb-isolation.retired.*` directories; failed preparations are retained too.
No broad directory deletion is part of provisioning or rollback.

The boot manifest covers exactly four files: the library, launcher, S49 and
profile. The host/coordinator separately verify provisioning scripts, avoiding a
self-referential script hash. Exit status 12 means unsupported/unsafe context,
1 means a rejected or locally rolled-back operation, and 74 requires recovery
attention. A per-slot engine success is not a two-slot success or proof of an
active USB connection.

## Source and build provenance

The public C sources, exact binary fixture, compiler provenance, deterministic
build recipe and local tests are in
`tools/usb-isolation/ffs-descriptor-prototype` at the repository root. The source
remains in that historically named folder to keep the audit trail together.

`libevo_ffs_descriptor.so` is 4,236 bytes, SHA256
`a9bf2f1370daf8a28299bbef359ba6e074e6a424bc1d74f1f1033da9faae4421`.
It was built from these repository sources with official portable Zig 0.16.0,
target `arm-linux-gnueabihf.2.17`. ELF inspection reports only libc.so.6 and
libdl.so.2, GLIBC_2.4 imports, one public `write` symbol, and non-executable stack.
No Google adbd binary is included in this device payload or replaced on device.

The local tests cover pure descriptor construction, unchanged non-USB writes,
pinned file descriptions, acceptance/failure paths and installation fixtures.
They cannot replace real two-slot boot/cold-power and Windows enumeration tests.
The operator's temporary device trial confirmed kernel acceptance and automatic
creation of the private Windows GUID through Microsoft OS descriptors. A fresh
Windows installation was **not** tested. The temporary hot-restart rollback did
not restore USB reliably; this installer therefore never reuses that live
FunctionFS restart path. Permanent two-slot activation remains subject to the
operator's separate validation before release, not implied by bundling the file.

Repository-authored source is provided under the repository's [MIT license](../../../../LICENSE)
(Copyright 2024 Riprod). Original adbd and its licensing remain unchanged; the
shim dynamically links the device's existing libc/libdl rather than including
them. The portable compiler archive is an external build dependency, not an
installed product asset.

Primary ABI references: [Linux FunctionFS](https://raw.githubusercontent.com/torvalds/linux/v4.9/include/uapi/linux/usb/functionfs.h),
[Linux FFS parser](https://raw.githubusercontent.com/torvalds/linux/v4.9/drivers/usb/gadget/function/f_fs.c),
[AOSP USB descriptors](https://android.googlesource.com/platform/packages/modules/adb/+/refs/tags/platform-tools-35.0.1/daemon/usb_ffs.cpp),
and [Microsoft automatic WinUSB installation](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/automatic-installation-of-winusb).
