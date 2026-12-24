#!/bin/sh
# Read-only acceptance observations. The temporary inactive mount is ro,noload.
# This never changes USB, ADB processes, boot environment, or persistent files.
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
G=/sys/kernel/config/usb_gadget/g1
BASE=/usr/lib/deskthing-evo/usb-isolation
test "$(cat "$G/idVendor")" = 0x1d6b
test "$(cat "$G/idProduct")" = 0x1014
test "$(cat "$G/strings/0x409/product")" = Superbird
ACTIVE=$(readlink -f /dev/root)
case "$ACTIVE" in
    /dev/system_a) INACTIVE=/dev/system_b;;
    /dev/system_b) INACTIVE=/dev/system_a;;
    *) echo unsupported-root >&2; exit 1;;
esac
test -b "$INACTIVE"
test "$(readlink -f "$INACTIVE")" = "$INACTIVE"
MOUNT=$(mktemp -d /tmp/evo-usb-verification.XXXXXX)
cleanup() {
    if awk -v mount="$MOUNT" '$2 == mount {found=1} END {exit !found}' /proc/mounts; then
        umount "$MOUNT" || return 1
    fi
    rmdir "$MOUNT"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
printf 'ACTIVE=%s\n' "$ACTIVE"
printf 'BOOT_ID='; cat /proc/sys/kernel/random/boot_id
for property in idVendor idProduct bcdDevice bDeviceClass bDeviceSubClass bDeviceProtocol os_desc/use UDC; do
    printf '%s=' "$property"
    cat "$G/$property"
    printf '\n'
done
printf 'ACTIVE_FILES\n'
sha256sum /usr/bin/adbd /etc/init.d/S49usbgadget
if [ -d "$BASE" ]; then
    (cd "$BASE" && sha256sum -c manifest.sha256)
    cat "$BASE/profile"
fi
printf 'ADB_PID='; pidof adbd
for pid in $(pidof adbd); do
    case "$pid" in ''|*[!0-9]*) exit 1;; esac
    readlink "/proc/$pid/exe"
    awk -v shim="$BASE/libevo_ffs_descriptor.so" '$NF == shim {print "SHIM_MAPPED=" $NF}' "/proc/$pid/maps"
    if [ -f "/var/run/deskthing-evo-usb-isolation/adbd-$pid.log" ]; then
        grep -x EVO_FFS_DESCRIPTOR_ACCEPTED "/var/run/deskthing-evo-usb-isolation/adbd-$pid.log" || true
    fi
done
printf 'INACTIVE=%s\n' "$INACTIVE"
mount -t ext4 -o ro,noload "$INACTIVE" "$MOUNT"
sha256sum "$MOUNT/usr/bin/adbd" "$MOUNT/etc/init.d/S49usbgadget"
printf 'INACTIVE_STARTUP_FILES\n'
for startup in "$MOUNT"/etc/init.d/S49usbgadget*; do ls -l "$startup"; done
if [ -d "$MOUNT$BASE" ]; then
    (cd "$MOUNT$BASE" && sha256sum -c manifest.sha256)
    cat "$MOUNT$BASE/profile"
fi
printf 'BOTH_SLOTS_RECORD\n'
if [ -f /var/lib/deskthing-evo/usb-isolation-state/both-slots ]; then
    cat /var/lib/deskthing-evo/usb-isolation-state/both-slots
fi
printf 'ROOT_MOUNT\n'
awk '$2 == "/" {print}' /proc/mounts
