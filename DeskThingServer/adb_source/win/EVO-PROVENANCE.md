# Windows ADB provenance

The distributed `adb.exe`, `AdbWinApi.dll` and `AdbWinUsbApi.dll` remain the
unmodified Google platform-tools 35.0.1 Windows files originally bundled by
Riprod. The matching complete upstream `NOTICE.txt` is included alongside them.

Official archive:
https://dl.google.com/android/repository/platform-tools_r35.0.1-win.zip

Archive SHA256:
`fecc3f9dd1b4072717c44476314b5c83cf66c46f81ff9a4c91e659f9080c5140`

Source references (including their own licenses and build dependencies):

- https://android.googlesource.com/platform/packages/modules/adb/+/refs/tags/platform-tools-35.0.1/
- https://android.googlesource.com/platform/external/libusb/+/refs/tags/platform-tools-35.0.1/

EVO creates a private derivative locally in its user-data directory. The public
recipe is `src/main/services/adbBundle.ts`; it accepts only the reviewed source
hash, changes the Windows USB interface GUID, and removes the now-inapplicable
Google Authenticode certificate and PE checksum. This derivative is **unsigned**
and is **not signed or endorsed by Google**. No modified ADB binary is included
in the EVO installer.

The wire protocol, native USB transport implementation and DLLs are unchanged.
The server runs on loopback port 5038 with its native Windows backend and network
auto-discovery disabled. These settings do not change the upstream executable's
default port; all EVO invocations explicitly select the private port.

This notice does not replace the upstream component-specific license terms.
