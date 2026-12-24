#!/bin/sh
# Internal single-slot transaction. The dual-slot coordinator owns all mounts.
# Never stops adbd, binds USB, restarts, or powers off.
# Deliberately no `set -e`: every safety-critical operation is checked explicitly.
set -u
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077

G=/sys/kernel/config/usb_gadget/g1
ACTION=${1-}
ROOT=${2-}
SLOT=${3-}
STAGE=${4-}
PREFIX=${ROOT%/}
PARENT="$PREFIX/usr/lib/deskthing-evo"
BASE="$PARENT/usb-isolation"
STATE_PARENT=/var/lib/deskthing-evo
STATE_GROUP="$STATE_PARENT/usb-isolation-state"
STATE="$STATE_GROUP/$SLOT"
BACKUP_DIR="$STATE/original"
BACKUP="$BACKUP_DIR/S49usbgadget"
TARGET="$PREFIX/etc/init.d/S49usbgadget"
LOCK="/var/run/deskthing-evo-usb-isolation-install.$SLOT.lock"
PROFILE=deskthing-evo-ffs-msos-v1
ADBD_HASH=e27bebab84cb387ff4ba9ae26f9d56bc6bc86e81907f6f79c648a308d9c266f1
SHIM_HASH=a9bf2f1370daf8a28299bbef359ba6e074e6a424bc1d74f1f1033da9faae4421
LAUNCHER_HASH=e9409c2cf5b74752b94d319e3d15776bdc829cb455a219493a0aaa829a258975
STARTUP_HASH=b1638f2f3e91af3fa248cd8f811b685d311fe04d823dd6d137a0381e2dae3529
PROFILE_HASH=39ba908915cd392c789de6d0112496f1d4a440b859c059f9d856c0d6cf1846e7
NEXT="$PARENT/.usb-isolation.next.$$"
S49_NEXT="$PREFIX/etc/init.d/.S49usbgadget.evo-$$.next"
SNAPSHOT="$STATE/transaction-S49.$$"
RETIRED="$PARENT/.usb-isolation.retired.$$"
TRANSACTION_STARTED=0
S49_CHANGED=0
BUNDLE_CHANGED=0
BUNDLE_RETIRED=0
FINISHED=0
SUCCESS_TOKEN=
# A power cut between the two commits of an earlier run leaves a state this
# script recognises exactly; it then completes only the missing commit.
RESUME=0

fail() { echo "EVO_USB_ISOLATION_ERROR: $*" >&2; exit 1; }
unsupported() { echo "EVO_USB_ISOLATION_UNSUPPORTED: $*" >&2; exit 12; }
digest() { sha256sum "$1" | awk '{print $1}'; }
regular() { [ ! -L "$1" ] && [ -f "$1" ]; }
root_flags() { awk -v target="$ROOT" '$2 == target {print $4; exit}' /proc/mounts; }
root_is_ro() { case ",$(root_flags)," in *,ro,*) return 0;; *) return 1;; esac; }
root_is_rw() { case ",$(root_flags)," in *,rw,*) return 0;; *) return 1;; esac; }
record() {
    printf '%s pid=%s slot=%s action=%s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$$" "$SLOT" "$ACTION" "$*" >> "$STATE/install.log"
}

guard_slot_mount() {
    case "$SLOT" in system_a|system_b) ;; *) return 1;; esac
    for slot_device in /dev/system_a /dev/system_b; do [ -b "$slot_device" ] || return 1; done
    active_device=$(readlink -f /dev/root) || return 1
    device_a=$(readlink -f /dev/system_a) || return 1
    device_b=$(readlink -f /dev/system_b) || return 1
    [ "$device_a" != "$device_b" ] || return 1
    [ "$active_device" = "$device_a" ] || [ "$active_device" = "$device_b" ] || return 1
    wanted_device=$(readlink -f "/dev/$SLOT") || return 1
    if [ "$ROOT" = / ]; then
        [ "$wanted_device" = "$active_device" ] || return 1
    else
        case "$ROOT" in /tmp/evo-usb-isolation-system-*) ;; *) return 1;; esac
        mount_token=${ROOT#/tmp/evo-usb-isolation-system-}
        case "$mount_token" in ''|*[!A-Za-z0-9]*) return 1;; esac
        [ ! -L "$ROOT" ] && [ -d "$ROOT" ] || return 1
        [ "$(readlink -f "$ROOT")" = "$ROOT" ] || return 1
        [ "$wanted_device" != "$active_device" ] || return 1
    fi
    [ "$(awk -v target="$ROOT" '$2 == target {n++} END {print n+0}' /proc/mounts)" -eq 1 ] || return 1
    mount_device=$(awk -v target="$ROOT" '$2 == target {print $1}' /proc/mounts) || return 1
    [ "$(readlink -f "$mount_device")" = "$wanted_device" ] || return 1
    [ "$(awk -v target="$ROOT" '$2 == target {print $3}' /proc/mounts)" = ext4 ] || return 1
    case "$ACTION" in
        check|check-restore) root_is_ro || return 1;;
        install|restore) root_is_rw || return 1;;
        verify) root_is_ro || root_is_rw || return 1;;
    esac
    return 0
}

guard_device() {
    guard_slot_mount || return 1
    [ "$(id -u)" = 0 ] || return 1
    regular "$PREFIX/usr/bin/adbd" || return 1
    [ "$(digest "$PREFIX/usr/bin/adbd")" = "$ADBD_HASH" ] || return 1
    [ -r "$PREFIX/lib/ld-linux-armhf.so.3" ] || return 1
    [ "$(cat "$G/idVendor" 2>/dev/null)" = 0x1d6b ] || return 1
    [ "$(cat "$G/idProduct" 2>/dev/null)" = 0x1014 ] || return 1
    [ "$(cat "$G/strings/0x409/product" 2>/dev/null)" = Superbird ] || return 1
    [ -d "$G/functions/ffs.adb" ] || return 1
    for entry in "$G/functions/"*; do
        [ "$entry" = "$G/functions/ffs.adb" ] || return 1
    done
    for entry in "$G/configs/"*; do
        [ "$entry" = "$G/configs/c.1" ] || return 1
    done
    [ -L "$G/configs/c.1/ffs.adb" ] || return 1
    [ "$(readlink -f "$G/configs/c.1/ffs.adb")" = "$G/functions/ffs.adb" ] || return 1
    for entry in "$G/configs/c.1/"*; do
        if [ -L "$entry" ]; then
            [ "$entry" = "$G/configs/c.1/ffs.adb" ] || return 1
        fi
    done
    regular "$TARGET" || return 1
    # BusyBox rcS executes S??* in lexical order: a saved executable startup
    # could bind public ADB after this one fails. Never silently retain it.
    for entry in "$PREFIX"/etc/init.d/S49usbgadget*; do
        [ "$entry" = "$TARGET" ] && continue
        if [ -x "$entry" ]; then
            echo "EVO_USB_ISOLATION_UNSAFE_STARTUP_SIBLING: $entry" >&2
            return 1
        fi
        case "$entry" in *.sh) echo "EVO_USB_ISOLATION_UNSAFE_STARTUP_SIBLING: $entry" >&2; return 1;; esac
    done
    if awk -v target="$TARGET" '$2 == target {found=1} END {exit !found}' /proc/mounts; then return 1; fi
    for component in "$PREFIX/usr" "$PREFIX/usr/lib" "$PREFIX/etc" "$PREFIX/etc/init.d"; do
        [ ! -L "$component" ] && [ -d "$component" ] || return 1
    done
    for component in "$PARENT" "$BASE" "$STATE_PARENT" "$STATE_GROUP" "$STATE"; do
        [ ! -L "$component" ] || return 1
        if [ -e "$component" ]; then [ -d "$component" ] || return 1; fi
    done
    if [ -e "$PARENT" ]; then [ -d "$PARENT" ] || return 1; fi
    if [ -e "$STATE" ]; then [ -d "$STATE" ] || return 1; fi
    if [ -e "$STATE/install.log" ] || [ -L "$STATE/install.log" ]; then regular "$STATE/install.log" || return 1; fi
    return 0
}

verify_payload() {
    directory=$1
    [ ! -L "$directory" ] && [ -d "$directory" ] || return 1
    for name in launch-adbd.sh libevo_ffs_descriptor.so profile manifest.sha256 S49usbgadget; do
        regular "$directory/$name" || return 1
    done
    [ "$(digest "$directory/libevo_ffs_descriptor.so")" = "$SHIM_HASH" ] || return 1
    [ "$(digest "$directory/launch-adbd.sh")" = "$LAUNCHER_HASH" ] || return 1
    [ "$(digest "$directory/S49usbgadget")" = "$STARTUP_HASH" ] || return 1
    [ "$(digest "$directory/profile")" = "$PROFILE_HASH" ] || return 1
    [ "$(wc -l < "$directory/manifest.sha256")" -eq 4 ] || return 1
    grep -qx "$SHIM_HASH  libevo_ffs_descriptor.so" "$directory/manifest.sha256" || return 1
    grep -qx "$LAUNCHER_HASH  launch-adbd.sh" "$directory/manifest.sha256" || return 1
    grep -qx "$STARTUP_HASH  S49usbgadget" "$directory/manifest.sha256" || return 1
    grep -qx "$PROFILE_HASH  profile" "$directory/manifest.sha256" || return 1
    (cd "$directory" && sha256sum -c manifest.sha256 >/dev/null 2>&1) || return 1
    /bin/sh -n "$directory/launch-adbd.sh" || return 1
    /bin/sh -n "$directory/S49usbgadget" || return 1
    return 0
}

verify_backup() {
    [ ! -L "$BACKUP_DIR" ] && [ -d "$BACKUP_DIR" ] || return 1
    regular "$BACKUP" && regular "$BACKUP_DIR/S49.sha256" || return 1
    old_hash=$(cat "$BACKUP_DIR/S49.sha256") || return 1
    case "$old_hash" in ''|*[!0-9a-f]*) return 1;; esac
    [ "${#old_hash}" -eq 64 ] || return 1
    [ "$(digest "$BACKUP")" = "$old_hash" ] || return 1
    return 0
}

copy_startup() {
    source_file=$1
    [ ! -e "$S49_NEXT" ] && [ ! -L "$S49_NEXT" ] || return 1
    if ! cp -p "$source_file" "$S49_NEXT" || ! cmp -s "$source_file" "$S49_NEXT" || ! mv "$S49_NEXT" "$TARGET"; then
        # This is only the duplicate created above at our previously absent,
        # PID-specific path. Keep all original backups and committed files.
        if regular "$S49_NEXT"; then rm "$S49_NEXT" || :; fi
        return 1
    fi
    return 0
}

cleanup() {
    result=$?
    trap - EXIT HUP INT TERM
    cleanup_failed=0
    if [ "$TRANSACTION_STARTED" -eq 1 ]; then
        if [ "$FINISHED" -eq 0 ]; then
            # Restore the files from this transaction, never change live USB.
            if [ "$BUNDLE_RETIRED" -eq 1 ] && [ -d "$RETIRED" ]; then
                if ! mv "$RETIRED" "$BASE"; then cleanup_failed=1; fi
            fi
            if [ "$S49_CHANGED" -eq 1 ]; then
                if ! copy_startup "$SNAPSHOT"; then cleanup_failed=1; fi
            fi
            if [ "$BUNDLE_CHANGED" -eq 1 ] && [ -d "$BASE" ]; then
                if ! mv "$BASE" "$PARENT/.usb-isolation.failed.$$"; then cleanup_failed=1; fi
            fi
            if [ -d "$NEXT" ] && [ ! -L "$NEXT" ]; then
                if ! mv "$NEXT" "$PARENT/.usb-isolation.failed-preparation.$$"; then cleanup_failed=1; fi
            fi
            if [ -d "$STATE" ]; then record "ROLLBACK original_exit=$result errors=$cleanup_failed" || cleanup_failed=1; fi
        fi
        sync || cleanup_failed=1
    fi
    rmdir "$LOCK" 2>/dev/null || cleanup_failed=1
    if [ "$cleanup_failed" -ne 0 ]; then
        echo "EVO_USB_ISOLATION_RECOVERY_REQUIRED: backups and transaction files retained at $STATE; coordinator must finish mount cleanup" >&2
        exit 74
    fi
    if [ "$result" -eq 0 ] && [ "$FINISHED" -eq 1 ]; then echo "$SUCCESS_TOKEN"; fi
    exit "$result"
}

[ "$#" -eq 4 ] || fail 'usage: install-slot.sh ACTION ROOT system_a|system_b STAGE'
case "$ACTION" in
    check|install) ;;
    restore|check-restore|verify) [ "$STAGE" = - ] || fail 'this action requires STAGE=-';;
    *) fail 'unsupported action';;
esac
guard_device || unsupported 'requires exact system slot mount/mode, reviewed adbd, ADB-only gadget and normal startup paths'

if [ "$ACTION" = verify ]; then
    if [ ! -e "$BASE" ]; then echo EVO_USB_ISOLATION_ABSENT; exit 10; fi
    verify_payload "$BASE" || fail 'installed bundle integrity failed'
    [ "$(digest "$TARGET")" = "$STARTUP_HASH" ] || fail 'installed startup integrity failed'
    echo EVO_USB_ISOLATION_ALREADY_INSTALLED
    exit 0
fi

if [ "$ACTION" = check ] || [ "$ACTION" = install ]; then
    case "$STAGE" in /tmp/evo-usb-isolation-*) ;; *) fail 'invalid staging prefix';; esac
    token=${STAGE#/tmp/evo-usb-isolation-}
    case "$token" in ''|*[!A-Za-z0-9-]*) fail 'invalid staging token';; esac
    [ "$(readlink -f "$STAGE")" = "$STAGE" ] || fail 'staging path is not canonical'
    [ "$(stat -c %u "$STAGE" 2>/dev/null)" = 0 ] || fail 'staging directory must be root-owned'
    regular "$STAGE/install.sh" || fail 'installer is not a regular staged file'
    regular "$STAGE/install-slot.sh" || fail 'slot engine is not a regular staged file'
    verify_payload "$STAGE" || fail 'staged payload integrity or syntax failed'
    if [ -e "$BASE" ]; then
        verify_payload "$BASE" || fail 'existing installation differs; explicit recovery required'
        if [ "$(digest "$TARGET")" = "$STARTUP_HASH" ]; then
            echo EVO_USB_ISOLATION_ALREADY_INSTALLED
            exit 0
        fi
        # Bundle committed, startup still the verified original: finish it.
        verify_backup && cmp -s "$TARGET" "$BACKUP" || fail 'startup file differs from installed bundle'
        RESUME=1
        if [ "$ACTION" = check ]; then echo EVO_USB_ISOLATION_SUPPORTED; exit 0; fi
    fi
    if [ "$RESUME" -eq 1 ]; then
        :
    elif [ -e "$BACKUP_DIR" ] || [ -L "$BACKUP_DIR" ]; then
        verify_backup || fail 'existing original backup failed validation'
        cmp -s "$TARGET" "$BACKUP" || fail 'original startup changed since backup'
    fi
    if [ "$ACTION" = check ]; then echo EVO_USB_ISOLATION_SUPPORTED; exit 0; fi
else
    verify_backup || fail 'no valid original backup'
    if [ ! -e "$BASE" ]; then
        cmp -s "$TARGET" "$BACKUP" || fail 'no managed bundle and startup is not the backup'
        echo EVO_USB_ISOLATION_ALREADY_RESTORED
        exit 0
    fi
    verify_payload "$BASE" || fail 'managed bundle differs; refusing ambiguous restore'
    if [ "$(digest "$TARGET")" != "$STARTUP_HASH" ]; then
        # Startup already restored, bundle not yet retired: finish it.
        cmp -s "$TARGET" "$BACKUP" || fail 'startup changed outside this installation'
        RESUME=1
    fi
    if [ "$ACTION" = check-restore ]; then echo EVO_USB_ISOLATION_SUPPORTED; exit 0; fi
fi

[ ! -e "$NEXT" ] && [ ! -L "$NEXT" ] || fail 'temporary bundle path already exists'
[ ! -e "$S49_NEXT" ] && [ ! -L "$S49_NEXT" ] || fail 'temporary startup path already exists'
mkdir "$LOCK" || fail 'another persistent installation is active'
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
TRANSACTION_STARTED=1
mkdir -p "$STATE" || fail 'cannot create persistent state directory'
chmod 700 "$STATE" || fail 'cannot protect persistent state'
record BEGIN || fail 'cannot persist transaction log'
mkdir -p "$PARENT" || fail 'cannot create bundle parent directory'
[ ! -e "$SNAPSHOT" ] && [ ! -L "$SNAPSHOT" ] || fail 'transaction snapshot already exists'
cp -p "$TARGET" "$SNAPSHOT" || fail 'cannot snapshot current startup'
cmp -s "$TARGET" "$SNAPSHOT" || fail 'transaction snapshot differs'

if [ "$ACTION" = install ]; then
    if [ ! -e "$BACKUP_DIR" ]; then
        backup_next="$STATE/.original.next.$$"
        mkdir "$backup_next" || fail 'cannot prepare original backup directory'
        cp -p "$TARGET" "$backup_next/S49usbgadget" || fail 'cannot prepare original backup'
        cmp -s "$TARGET" "$backup_next/S49usbgadget" || fail 'original backup differs'
        digest "$TARGET" > "$backup_next/S49.sha256" || fail 'cannot hash original backup'
        mv "$backup_next" "$BACKUP_DIR" || fail 'cannot commit original backup atomically'
    fi
    verify_backup || fail 'persistent original backup failed verification'
  if [ "$RESUME" -eq 1 ]; then
    S49_CHANGED=1
    copy_startup "$BASE/S49usbgadget" || fail 'cannot commit startup'
    sync || fail 'cannot flush committed startup'
  else
    mkdir "$NEXT" || fail 'cannot prepare new bundle'
    for name in launch-adbd.sh libevo_ffs_descriptor.so profile manifest.sha256 S49usbgadget install.sh install-slot.sh; do
        cp "$STAGE/$name" "$NEXT/$name" || fail "cannot copy $name"
        chmod 644 "$NEXT/$name" || fail "cannot protect $name"
    done
    chmod 755 "$NEXT/launch-adbd.sh" "$NEXT/install.sh" "$NEXT/install-slot.sh" "$NEXT/S49usbgadget" || fail 'cannot set script modes'
    chmod 755 "$NEXT" || fail 'cannot set bundle directory mode'
    verify_payload "$NEXT" || fail 'prepared bundle failed verification'
    cmp -s "$STAGE/install.sh" "$NEXT/install.sh" || fail 'installer copy differs'
    cmp -s "$STAGE/install-slot.sh" "$NEXT/install-slot.sh" || fail 'slot engine copy differs'
    sync || fail 'cannot flush prepared files'
    BUNDLE_CHANGED=1
    mv "$NEXT" "$BASE" || fail 'cannot commit bundle'
    S49_CHANGED=1
    copy_startup "$BASE/S49usbgadget" || fail 'cannot commit startup'
    sync || fail 'cannot flush committed startup'
  fi
    verify_payload "$BASE" || fail 'committed bundle failed verification'
    [ "$(digest "$TARGET")" = "$STARTUP_HASH" ] || fail 'committed startup failed verification'
    SUCCESS_TOKEN=EVO_USB_ISOLATION_INSTALLED
else
    if [ "$RESUME" -eq 0 ]; then
        S49_CHANGED=1
        copy_startup "$BACKUP" || fail 'cannot restore original startup'
        sync || fail 'cannot flush restored startup'
    fi
    BUNDLE_RETIRED=1
    mv "$BASE" "$RETIRED" || fail 'cannot retire managed bundle'
    cmp -s "$TARGET" "$BACKUP" || fail 'restored startup differs'
    SUCCESS_TOKEN=EVO_USB_ISOLATION_RESTORED
fi
record "COMMITTED $SUCCESS_TOKEN activation=next-explicit-reboot retired=$RETIRED" || fail 'cannot persist commit log'
FINISHED=1
exit 0
