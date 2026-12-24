#!/bin/sh
# Start the original, reviewed adbd with only EVO's descriptor interposer.
# No server kill, gadget reset, reboot, or public-descriptor fallback here.
set -u
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH

BASE=/usr/lib/deskthing-evo/usb-isolation
RUN=/var/run/deskthing-evo-usb-isolation
PID_FILE="$RUN/adbd.pid"
ADBD=/usr/bin/adbd
SHIM="$BASE/libevo_ffs_descriptor.so"
ADBD_HASH=e27bebab84cb387ff4ba9ae26f9d56bc6bc86e81907f6f79c648a308d9c266f1
SHIM_HASH=a9bf2f1370daf8a28299bbef359ba6e074e6a424bc1d74f1f1033da9faae4421

fail() { echo "EVO_USB_ISOLATION_LAUNCH_FAILED: $*" >&2; exit 1; }
digest() { sha256sum "$1" | awk '{print $1}'; }

verify() {
    [ ! -L "$BASE" ] && [ -d "$BASE" ] || return 1
    [ ! -L "$SHIM" ] && [ -f "$SHIM" ] || return 1
    [ ! -L "$BASE/manifest.sha256" ] && [ -f "$BASE/manifest.sha256" ] || return 1
    [ "$(readlink -f "$0")" = "$BASE/launch-adbd.sh" ] || return 1
    [ "$(digest "$ADBD")" = "$ADBD_HASH" ] || return 1
    [ "$(digest "$SHIM")" = "$SHIM_HASH" ] || return 1
    [ "$(cat "$BASE/profile" 2>/dev/null)" = deskthing-evo-ffs-msos-v1 ] || return 1
    (cd "$BASE" && sha256sum -c manifest.sha256 >/dev/null 2>&1) || return 1
    cmp -s "$BASE/S49usbgadget" /etc/init.d/S49usbgadget || return 1
    return 0
}

read_pid() {
    [ ! -L "$RUN" ] && [ -d "$RUN" ] || return 1
    [ ! -L "$PID_FILE" ] && [ -f "$PID_FILE" ] || return 1
    LAUNCH_PID=$(cat "$PID_FILE") || return 1
    case "$LAUNCH_PID" in ''|*[!0-9]*) return 1;; esac
    [ "$LAUNCH_PID" -gt 1 ] || return 1
    kill -0 "$LAUNCH_PID" 2>/dev/null || return 1
    [ "$(readlink "/proc/$LAUNCH_PID/exe")" = "$ADBD" ] || return 1
    [ "$(pidof adbd)" = "$LAUNCH_PID" ] || return 1
    awk -v shim="$SHIM" '$NF == shim {found=1} END {exit !found}' "/proc/$LAUNCH_PID/maps" || return 1
    return 0
}

ready() {
    read_pid || return 1
    [ ! -L "$RUN/adbd-$LAUNCH_PID.log" ] || return 1
    grep -qx EVO_FFS_DESCRIPTOR_ACCEPTED "$RUN/adbd-$LAUNCH_PID.log" || return 1
    [ -e /dev/usb-ffs/adb/ep1 ] && [ -e /dev/usb-ffs/adb/ep2 ] || return 1
    return 0
}

[ "$#" -eq 1 ] || fail 'usage: launch-adbd.sh verify|start|ready'
case "$1" in verify|start|ready) ;; *) fail 'unsupported action';; esac
verify || fail 'installed files or original adbd failed verification'
if [ "$1" = verify ]; then echo EVO_USB_ISOLATION_VERIFIED; exit 0; fi
if [ "$1" = ready ]; then ready || exit 1; echo EVO_USB_ISOLATION_READY; exit 0; fi

if pidof adbd >/dev/null 2>&1; then
    ready || fail 'another or unverified adbd is already running; no process stopped'
    echo EVO_USB_ISOLATION_READY
    exit 0
fi
[ ! -L "$RUN" ] || fail 'runtime directory is a symlink'
mkdir -p "$RUN" || fail 'cannot create runtime directory'
chmod 700 "$RUN" || fail 'cannot secure runtime directory'
[ ! -L "$PID_FILE" ] || fail 'PID file is a symlink'
[ ! -e "$RUN/launch.lock" ] || fail 'another startup is in progress'
mkdir "$RUN/launch.lock" || fail 'cannot lock startup'
cleanup() { rmdir "$RUN/launch.lock" 2>/dev/null || :; }
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# The child shell creates its own freshly truncated PID log before exec. Its
# PID remains the adbd PID; LD_PRELOAD is applied to adbd only, not to that shell.
/bin/sh -c '
    umask 077
    log="/var/run/deskthing-evo-usb-isolation/adbd-$$.log"
    [ ! -L "$log" ] || exit 125
    exec >"$log" 2>&1
    exec env LD_PRELOAD=/usr/lib/deskthing-evo/usb-isolation/libevo_ffs_descriptor.so LD_BIND_NOW=1 /usr/bin/adbd
' &
LAUNCH_PID=$!
printf '%s\n' "$LAUNCH_PID" > "$PID_FILE" || fail 'cannot record adbd PID'
WAIT=0
while [ "$WAIT" -lt 20 ]; do
    if ready; then echo EVO_USB_ISOLATION_READY; exit 0; fi
    kill -0 "$LAUNCH_PID" 2>/dev/null || fail 'adbd exited before readiness'
    WAIT=$((WAIT + 1))
    sleep 1
done
# Leave recovery decisions to the operator. Never bind an unverified gadget.
fail 'descriptor readiness timed out; USB must remain unbound'
