# FunctionFS descriptor interposer — local research prototype

This directory preserves the original research source and audit trail; its
compiler, fixtures and tests are not installed on a device. The reviewed ARM
library is now also a candidate asset in
`DeskThingServer/resources/scripts/usb_isolation`, whose README describes the
device integration and current validation limits. Operator-controlled temporary
kernel/Windows trials are separate from these local tests. Bundling the library
does not itself mean permanent two-slot boot validation is complete.

## Inspected device executable

`../out/device-adbd` is the read-only copy supplied by the hardware-test operator:

- 96,488 bytes; SHA256
  `e27bebab84cb387ff4ba9ae26f9d56bc6bc86e81907f6f79c648a308d9c266f1`.
- ELF32, little-endian, ARM EABI5 hard-float, dynamic interpreter
  `/lib/ld-linux-armhf.so.3`.
- Imports `write` dynamically. Dependencies include glibc, libpthread,
  libcrypto.so.1.1, libz and libcrypt; glibc symbol requirements reach 2.28.
- Contains one legacy FunctionFS descriptor block, 62 bytes at offset 92844.
  The exact block, not a guessed generic template, is `fixture.h`.

Run `node verify_fixture.cjs` to audit the supplied executable without executing
it. Its identity is an explicit prototype boundary: this is not universal adbd
support and must not silently accept a changed firmware executable.

## Pure transformation

`ffs_descriptor.c` accepts only that exact block. It produces the 189-byte Linux
FunctionFS V2 userspace structure: FS+HS+MS_OS flags, unchanged 46 bytes of FS/HS
interface/endpoints, `WINUSB` compatible ID, and the sole private EVO GUID.

The ADB interface stays FF/42/01; endpoints, packet sizes, strings and ADB wire
messages are unchanged. This does not set the DEVICE class; that is a separate
gadget-level choice in S49. This does not itself protect against libusb.

Important ABI details: OS headers are packed 11-byte FFS headers, including the
interface byte; compatible entry Reserved1 is 1; property name/data supplied to
the kernel are ASCII NUL-terminated 20/39-byte arrays, not UTF-16. The kernel
converts them to the Microsoft OS wire representation. These follow Linux 4.9
and AOSP's implementation, not a hand-constructed Windows descriptor layout.

## Interposition architecture and unverified limits

`preload_write.c` resolves libc `write` with `dlsym(RTLD_NEXT)` before main.
Unrelated writes go to libc unchanged. The exact descriptor block is replaced
only when `/proc/self/fd/<fd>` resolves to `/dev/usb-ffs/adb/ep0`. It first pins
the candidate file description with `F_DUPFD_CLOEXEC`, checks the duplicate,
writes through the duplicate, and closes it while preserving write's errno.
Other threads cannot redirect that checked write by reusing the original fd.
A successful
189-byte kernel write is reported to adbd as its original 62-byte write.
Rejection or a short write fails closed: no retry with public descriptors.

An eventual launcher must verify the exact adbd SHA, explicitly set LD_PRELOAD
for that one executable (never `/etc/ld.so.preload`), and verify the shim itself.
The prototype unsets LD_PRELOAD in its constructor so it is not inherited by
adbd's child programs. This assumes the launcher sets only this shim, not an
unrelated pre-existing preload chain.

Only after a successful 189-byte kernel write, the shim emits the exact line
`EVO_FFS_DESCRIPTOR_ACCEPTED` to stderr via the original libc write. A launcher
must require this marker in a fresh per-process log, the expected library in
`/proc/<pid>/maps`, and ep1/ep2 after strings initialization before binding UDC.
A missing or truncated marker is not success. No marker is emitted on rejected
or short descriptor writes. Failure to write the diagnostic does not retry or
change the already accepted descriptors; it must fail the launcher's readiness
gate.

Before any real trial, establish an independent rollback, check the actual
vendor kernel's FunctionFS OS-descriptor support, and gate gadget binding on
successful descriptor initialization. S49 must enable and connect the gadget
Microsoft OS descriptor configuration. Setting os_desc/use alone cannot create
these FFS descriptor payloads. The existing S49 ep0-exists check is not proof of
successful descriptor initialization. A rejected shim must not strand the only
recovery channel. No such deployment is authorized by this prototype.

## Reproducible local build

No installed ARM compiler was found in Debian WSL. A portable official Zig
0.16.0 toolchain was downloaded into `../out/toolchains`, not globally installed:

- [Official release index](https://ziglang.org/download/index.json).
- [Windows archive](https://ziglang.org/download/0.16.0/zig-x86_64-windows-0.16.0.zip),
  97,217,739 bytes, SHA256
  `68659eb5f1e4eb1437a722f1dd889c5a322c9954607f5edcf337bc3684a75a7e`.
- Extracted zig.exe SHA256
  `086ce9d47ba42f33a514e1a6e04eb1d4a8fa1d75e0868e0213caad447c91e864`.

`build_prototype.ps1` checks that compiler identity, uses workspace-local Zig
caches, and builds the ARM library and Linux x86_64 host tests. It installs
nothing and never accesses a device. The ARM target is
`arm-linux-gnueabihf.2.17`; explicit libdl is required because dlsym is not part
of glibc 2.28's libc. `inspect_arm_elf.cjs` verifies the resulting ELF without
executing it: ARM EABI5 hard-float, only libc.so.6 + libdl.so.2, imported versions
at most GLIBC_2.17, non-executable stack, and no exported transformation helper.

Build reviewed on 2026-09-06: `out/libevo_ffs_descriptor.so`, 4,236 bytes,
SHA256 `a9bf2f1370daf8a28299bbef359ba6e074e6a424bc1d74f1f1033da9faae4421`.
All seven imported symbols require only GLIBC_2.4; `write` is the sole export.
This is compatibility evidence, not proof the target loader or kernel accepts
the integration. Generated artifacts and toolchains are not product assets.

## Local tests

Compile `ffs_descriptor.c test_descriptor.c` as C11 with assertions enabled and
run the resulting host test. This checks exact counts/lengths/properties, the
unchanged original FS/HS bytes, output boundaries, deterministic output, all
62 single-byte mutations, invalid lengths, NULLs and insufficient capacity.
`test_interposer.c` runs under the Linux x86_64 shim and checks its constructor,
ordinary writes, unchanged exact fixture writes to a pipe, and invalid fds.
`test_interposer_mock.c` substitutes local fake kernel calls to exercise positive
acceptance, the marker, pinned-fd targeting, failure/short-write branches, cleanup
and errno preservation. All tests require assertions enabled (`-UNDEBUG` when
building with Zig optimization); a build with NDEBUG is deliberately rejected.

MSVC pure transformation and Linux x86_64 transformation/interposition tests
passed locally. None of these tests access USB or prove vendor-kernel parsing,
Windows installation, driver enumeration, transport ownership, or device
stability. Hardware validation remains the operator's separate responsibility.

## Windows descriptor cache

Windows caches a failed Microsoft OS string-descriptor probe under a
VID/PID/bcdDevice-specific `usbflags` entry. An already used device identity may
not be queried again merely because a shim now supplies OS descriptors. A new
firmware descriptor revision (`bcdDevice`) should be evaluated for the new
descriptor set instead of deleting unrelated USB registry state. Clean Windows
has no prior negative cache for that identity. This does not alter ADB's wire
protocol or the original FS/HS interface descriptors.

## Primary references

- [Linux 4.9 FunctionFS ABI](https://raw.githubusercontent.com/torvalds/linux/v4.9/include/uapi/linux/usb/functionfs.h)
- [Linux 4.9 FFS parser](https://raw.githubusercontent.com/torvalds/linux/v4.9/drivers/usb/gadget/function/f_fs.c)
- [AOSP descriptor implementation](https://android.googlesource.com/platform/packages/modules/adb/+/refs/tags/platform-tools-35.0.1/daemon/usb_ffs.cpp)
- [Microsoft automatic WinUSB installation](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/automatic-installation-of-winusb)
- [Microsoft OS descriptor probing and caching](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/microsoft-defined-usb-descriptors)
- [Microsoft per-device USB registry settings](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/usb-device-specific-registry-settings)

Adapting the existing `usb_linux_client.c` directly is the simpler runtime design
if its exact source/dependencies can be rebuilt. The preload approach avoids
replacing adbd but adds the above interposition and dynamic-linker risks.
