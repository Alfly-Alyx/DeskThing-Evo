#!/bin/sh
# Persistent, two-slot installation only. No boot environment, adbd, USB, or reboot actions.
# Every critical operation is checked explicitly; do not add set -e.
set -u
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077

ENGINE_HASH=e591eeacf9849b25a9ee0a9a8845a07da7eb3bfdd9d415cf1367a3a2aa48817d
PROFILE=deskthing-evo-ffs-msos-v1
STATE=/var/lib/deskthing-evo/usb-isolation-state
ATTESTATION="$STATE/both-slots"
LOCK=/var/run/deskthing-evo-usb-isolation-dual.lock
ACTION=${1-}
STAGE=${2-}
WORK=
INACTIVE_ROOT=
ACTIVE_SLOT=
INACTIVE_SLOT=
ACTIVE_DEVICE=
INACTIVE_DEVICE=
LOCKED=0
ACTIVE_CHANGED=0
INACTIVE_CHANGED=0
ATTESTATION_SAVED=0
ATTESTATION_COMMITTED=0
PREVIOUS_ATTESTATION="$STATE/.both-slots.previous.$$"
NEXT_ATTESTATION="$STATE/.both-slots.next.$$"
FAILED_ATTESTATION="$STATE/.both-slots.failed.$$"
FINISHED=0
SUCCESS_TOKEN=

fail() { echo "EVO_USB_ISOLATION_ERROR: $*" >&2; exit 1; }
unsupported() { echo "EVO_USB_ISOLATION_UNSUPPORTED: $*" >&2; exit 12; }
regular() { [ ! -L "$1" ] && [ -f "$1" ]; }
digest() {
    digest_line=$(sha256sum "$1") || return 1
    digest_value=${digest_line%% *}
    case "$digest_value" in ''|*[!0-9a-f]*) return 1;; esac
    [ "${#digest_value}" -eq 64 ] || return 1
    printf '%s\n' "$digest_value"
}
root_flags() { awk '$2 == "/" {print $4}' /proc/mounts; }
is_ro() { case ",$1," in *,ro,*) return 0;; *) return 1;; esac; }
root_is_ro() { is_ro "$(root_flags)"; }

persistent_state_ready() {
    settings_device=$(readlink -f /dev/settings) || return 1
    [ -b "$settings_device" ] || return 1
    [ "$(awk '$2 == "/var/lib" {print $3}' /proc/mounts)" = ext4 ] || return 1
    settings_source=$(awk '$2 == "/var/lib" {print $1}' /proc/mounts) || return 1
    [ "$(readlink -f "$settings_source")" = "$settings_device" ] || return 1
    case ",$(awk '$2 == "/var/lib" {print $4}' /proc/mounts)," in *,rw,*) ;; *) return 1;; esac
    # A nested bind/tmpfs mount must not hide the persistent backup directory.
    if awk '$2 == "/var/lib/deskthing-evo" || index($2,"/var/lib/deskthing-evo/") == 1 {found=1} END {exit !found}' /proc/mounts; then return 1; fi
    return 0
}

same_devices() {
    [ "$(readlink -f /dev/root)" = "$ACTIVE_DEVICE" ] || return 1
    [ "$(readlink -f "/dev/$ACTIVE_SLOT")" = "$ACTIVE_DEVICE" ] || return 1
    [ "$(readlink -f "/dev/$INACTIVE_SLOT")" = "$INACTIVE_DEVICE" ] || return 1
    [ -b "$ACTIVE_DEVICE" ] && [ -b "$INACTIVE_DEVICE" ] || return 1
    [ "$(awk '$2 == "/" {print $1 " " $3}' /proc/mounts)" = '/dev/root ext4' ] || return 1
    return 0
}

inactive_is_mounted() {
    [ -n "$INACTIVE_ROOT" ] || return 1
    awk -v p="$INACTIVE_ROOT" '$2 == p {found=1} END {exit !found}' /proc/mounts
}

verify_inactive_mount() {
    [ -n "$INACTIVE_ROOT" ] && [ ! -L "$INACTIVE_ROOT" ] && [ -d "$INACTIVE_ROOT" ] || return 1
    [ "$(readlink -f "$INACTIVE_ROOT")" = "$INACTIVE_ROOT" ] || return 1
    [ "$(awk -v p="$INACTIVE_ROOT" '$2 == p {print $1 " " $3}' /proc/mounts)" = "$INACTIVE_DEVICE ext4" ] || return 1
    # Never unmount a tree with an unexpected child mount.
    if awk -v p="$INACTIVE_ROOT/" 'index($2,p) == 1 {found=1} END {exit !found}' /proc/mounts; then return 1; fi
    same_devices || return 1
    return 0
}

inactive_flags() { awk -v p="$INACTIVE_ROOT" '$2 == p {print $4}' /proc/mounts; }

stage_signature() {
    hash_lines=
    for name in install.sh install-slot.sh launch-adbd.sh libevo_ffs_descriptor.so profile manifest.sha256 S49usbgadget; do
        file_hash=$(digest "$STAGE/$name") || return 1
        hash_lines="$hash_lines$file_hash  $name
"
    done
    signature_line=$(printf '%s' "$hash_lines" | sha256sum) || return 1
    printf '%s\n' "${signature_line%% *}"
}

run_engine() {
    ENGINE_RESULT=1
    ENGINE_OUTPUT=
    operation=$1
    selected_root=$2
    selected_slot=$3
    selected_stage=$4
    regular "$STAGE/install-slot.sh" || return 1
    [ "$(digest "$STAGE/install-slot.sh")" = "$ENGINE_HASH" ] || return 1
    same_devices || return 1
    persistent_state_ready || return 1
    if [ "$selected_root" != / ]; then verify_inactive_mount || return 1; fi
    ENGINE_OUTPUT=$(/bin/sh "$STAGE/install-slot.sh" "$operation" "$selected_root" "$selected_slot" "$selected_stage")
    ENGINE_RESULT=$?
    return "$ENGINE_RESULT"
}

make_writable() {
    same_devices || return 1
    # A read-only,noload ext4 probe must be unmounted before the writable mount.
    if inactive_is_mounted; then
        verify_inactive_mount || return 1
        if is_ro "$(inactive_flags)"; then
            umount "$INACTIVE_ROOT" || return 1
        fi
    fi
    if ! inactive_is_mounted; then
        mount -t ext4 -o rw "$INACTIVE_DEVICE" "$INACTIVE_ROOT" || return 1
    fi
    verify_inactive_mount || return 1
    case ",$(inactive_flags)," in *,rw,*) ;; *) return 1;; esac
    if root_is_ro; then mount -o remount,rw / || return 1; fi
    case ",$(root_flags)," in *,rw,*) ;; *) return 1;; esac
    same_devices || return 1
    return 0
}

make_readonly() {
    readonly_failed=0
    sync || readonly_failed=1
    attempt=0
    while ! root_is_ro && [ "$attempt" -lt 3 ]; do
        same_devices || return 1
        mount -o remount,ro / || :
        attempt=$((attempt + 1))
    done
    root_is_ro || readonly_failed=1
    if inactive_is_mounted; then
        verify_inactive_mount || return 1
        attempt=0
        while ! is_ro "$(inactive_flags)" && [ "$attempt" -lt 3 ]; do
            mount -o remount,ro "$INACTIVE_ROOT" || :
            attempt=$((attempt + 1))
        done
        is_ro "$(inactive_flags)" || readonly_failed=1
    fi
    return "$readonly_failed"
}

release_mount() {
    if inactive_is_mounted; then
        verify_inactive_mount || return 1
        umount "$INACTIVE_ROOT" || return 1
        inactive_is_mounted && return 1
    fi
    return 0
}

rollback_slot() {
    rollback_root=$1
    rollback_name=$2
    if [ "$ACTION" = restore ]; then
        run_engine install "$rollback_root" "$rollback_name" "$STAGE" || return 1
        case "$ENGINE_OUTPUT" in EVO_USB_ISOLATION_INSTALLED|EVO_USB_ISOLATION_ALREADY_INSTALLED) ;; *) return 1;; esac
    else
        run_engine restore "$rollback_root" "$rollback_name" - || return 1
        case "$ENGINE_OUTPUT" in EVO_USB_ISOLATION_RESTORED|EVO_USB_ISOLATION_ALREADY_RESTORED) ;; *) return 1;; esac
    fi
    return 0
}

cleanup() {
    result=$?
    trap - EXIT HUP INT TERM
    recovery_failed=0
    if [ "$FINISHED" -eq 0 ] && { [ "$ACTIVE_CHANGED" -eq 1 ] || [ "$INACTIVE_CHANGED" -eq 1 ]; }; then
        if make_writable; then
            # Reverse transaction order; continue restoring the other slot on error.
            if [ "$ACTIVE_CHANGED" -eq 1 ]; then rollback_slot / "$ACTIVE_SLOT" || recovery_failed=1; fi
            if [ "$INACTIVE_CHANGED" -eq 1 ]; then rollback_slot "$INACTIVE_ROOT" "$INACTIVE_SLOT" || recovery_failed=1; fi
        else
            recovery_failed=1
        fi
    fi
    if [ -n "$ACTIVE_SLOT" ]; then make_readonly || recovery_failed=1; fi
    release_mount || recovery_failed=1
    if [ "$FINISHED" -eq 0 ] && [ "$ATTESTATION_SAVED" -eq 1 ]; then
        if [ "$ATTESTATION_COMMITTED" -eq 1 ]; then
            if regular "$ATTESTATION" && cmp -s "$ATTESTATION" "$WORK/expected-attestation"; then
                mv "$ATTESTATION" "$FAILED_ATTESTATION" || recovery_failed=1
            else
                recovery_failed=1
            fi
        fi
        # An incomplete recovery must never restore an assertion of full isolation.
        if [ "$recovery_failed" -eq 0 ] && regular "$PREVIOUS_ATTESTATION"; then
            if [ ! -e "$ATTESTATION" ] && [ ! -L "$ATTESTATION" ]; then
                mv "$PREVIOUS_ATTESTATION" "$ATTESTATION" || recovery_failed=1
            else
                recovery_failed=1
            fi
        fi
        sync || recovery_failed=1
    fi
    if [ -n "$INACTIVE_ROOT" ] && ! inactive_is_mounted; then rmdir "$INACTIVE_ROOT" 2>/dev/null || recovery_failed=1; fi
    if [ -n "$WORK" ]; then
        if regular "$WORK/expected-attestation"; then rm "$WORK/expected-attestation" || recovery_failed=1; fi
        rmdir "$WORK" 2>/dev/null || recovery_failed=1
    fi
    if [ "$LOCKED" -eq 1 ]; then rmdir "$LOCK" 2>/dev/null || recovery_failed=1; fi
    if [ "$recovery_failed" -ne 0 ]; then
        echo "EVO_USB_ISOLATION_RECOVERY_REQUIRED: verify both system slots and read-only mounts; per-slot backups and prior attestations retained at $STATE" >&2
        exit 74
    fi
    if [ "$result" -eq 0 ] && [ "$FINISHED" -eq 1 ]; then echo "$SUCCESS_TOKEN"; fi
    exit "$result"
}

case "$ACTION" in check|install|restore) ;; *) fail 'usage: install.sh check|install|restore /tmp/evo-usb-isolation-<token>';; esac
[ "$#" -eq 2 ] || fail 'exactly two arguments required'
[ "$(id -u)" = 0 ] || unsupported 'root privileges required'
case "$STAGE" in /tmp/evo-usb-isolation-*) ;; *) fail 'invalid staging prefix';; esac
token=${STAGE#/tmp/evo-usb-isolation-}
case "$token" in ''|*[!A-Za-z0-9-]*) fail 'invalid staging token';; esac
[ ! -L "$STAGE" ] && [ -d "$STAGE" ] || fail 'invalid staging directory'
[ "$(readlink -f "$STAGE")" = "$STAGE" ] || fail 'staging path must be canonical'
[ "$(stat -c %u "$STAGE" 2>/dev/null)" = 0 ] || fail 'staging directory must be root-owned'
for name in install.sh install-slot.sh launch-adbd.sh libevo_ffs_descriptor.so profile manifest.sha256 S49usbgadget; do
    regular "$STAGE/$name" || fail "payload file is not regular: $name"
done
[ "$(digest "$STAGE/install-slot.sh")" = "$ENGINE_HASH" ] || fail 'slot engine integrity failed'
INITIAL_STAGE_SIGNATURE=$(stage_signature) || fail 'cannot snapshot payload integrity'

device_a=$(readlink -f /dev/system_a) || unsupported 'cannot resolve system_a'
device_b=$(readlink -f /dev/system_b) || unsupported 'cannot resolve system_b'
root_device=$(readlink -f /dev/root) || unsupported 'cannot resolve active root'
[ -b "$device_a" ] && [ -b "$device_b" ] && [ "$device_a" != "$device_b" ] || unsupported 'requires two distinct system block devices'
case "$root_device" in
    "$device_a") ACTIVE_SLOT=system_a; INACTIVE_SLOT=system_b; ACTIVE_DEVICE=$device_a; INACTIVE_DEVICE=$device_b;;
    "$device_b") ACTIVE_SLOT=system_b; INACTIVE_SLOT=system_a; ACTIVE_DEVICE=$device_b; INACTIVE_DEVICE=$device_a;;
    *) unsupported 'active root is not a reviewed system slot';;
esac
same_devices && root_is_ro || unsupported 'requires the expected read-only ext4 system root'
persistent_state_ready || unsupported 'per-slot backups require the writable persistent settings partition at /var/lib'
# Refuse an inactive partition already mounted anywhere, including alternate aliases.
while read -r source location rest; do
    case "$source" in /dev/*)
        if [ "$(readlink -f "$source" 2>/dev/null)" = "$INACTIVE_DEVICE" ]; then unsupported 'inactive system slot is already mounted'; fi
        ;;
    esac
done < /proc/mounts
for directory in /var/lib/deskthing-evo "$STATE"; do
    [ ! -L "$directory" ] || fail 'persistent state directory is a symlink'
    if [ -e "$directory" ]; then [ -d "$directory" ] || fail 'persistent state path is not a directory'; fi
done
if [ -e "$ATTESTATION" ] || [ -L "$ATTESTATION" ]; then regular "$ATTESTATION" || fail 'attestation is not a regular file'; fi
for path in "$PREVIOUS_ATTESTATION" "$NEXT_ATTESTATION" "$FAILED_ATTESTATION"; do
    [ ! -e "$path" ] && [ ! -L "$path" ] || fail 'transaction attestation path already exists'
done
mkdir "$LOCK" || fail 'another two-slot operation is active'
LOCKED=1
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
WORK=$(mktemp -d /tmp/evo-usb-isolation-transaction-XXXXXX) || fail 'cannot create transaction directory'
[ "$(readlink -f "$WORK")" = "$WORK" ] && [ ! -L "$WORK" ] || fail 'transaction path is not canonical'
INACTIVE_ROOT=$(mktemp -d /tmp/evo-usb-isolation-system-XXXXXX) || fail 'cannot create inactive mountpoint'
[ "$(readlink -f "$INACTIVE_ROOT")" = "$INACTIVE_ROOT" ] && [ ! -L "$INACTIVE_ROOT" ] || fail 'inactive mountpoint is not canonical'
mount -t ext4 -o ro,noload "$INACTIVE_DEVICE" "$INACTIVE_ROOT" || fail 'cannot inspect inactive system slot read-only'
verify_inactive_mount && is_ro "$(inactive_flags)" || fail 'inactive probe mount does not match the intended read-only slot'

check_action=check
if [ "$ACTION" = restore ]; then check_action=check-restore; fi
check_stage=$STAGE
if [ "$ACTION" = restore ]; then check_stage=-; fi
run_engine "$check_action" / "$ACTIVE_SLOT" "$check_stage" || unsupported 'active slot preflight failed'
ACTIVE_BEFORE=$ENGINE_OUTPUT
run_engine "$check_action" "$INACTIVE_ROOT" "$INACTIVE_SLOT" "$check_stage" || unsupported 'inactive slot preflight failed'
INACTIVE_BEFORE=$ENGINE_OUTPUT
for status in "$ACTIVE_BEFORE" "$INACTIVE_BEFORE"; do
    case "$status" in EVO_USB_ISOLATION_SUPPORTED|EVO_USB_ISOLATION_ALREADY_INSTALLED|EVO_USB_ISOLATION_ALREADY_RESTORED) ;; *) fail 'unexpected slot preflight result';; esac
done
ACTIVE_ADBD=$(digest /usr/bin/adbd) || fail 'cannot snapshot active adbd'
ACTIVE_STARTUP=$(digest /etc/init.d/S49usbgadget) || fail 'cannot snapshot active startup'
INACTIVE_ADBD=$(digest "$INACTIVE_ROOT/usr/bin/adbd") || fail 'cannot snapshot inactive adbd'
INACTIVE_STARTUP=$(digest "$INACTIVE_ROOT/etc/init.d/S49usbgadget") || fail 'cannot snapshot inactive startup'
startup_hash=$(digest "$STAGE/S49usbgadget") || fail 'cannot hash expected startup'
manifest_hash=$(digest "$STAGE/manifest.sha256") || fail 'cannot hash expected manifest'
installer_hash=$(digest "$STAGE/install.sh") || fail 'cannot hash orchestrator'
printf '%s\nsystem_a=%s\nsystem_b=%s\nmanifest=%s\nengine=%s\ninstaller=%s\n' "$PROFILE" "$startup_hash" "$startup_hash" "$manifest_hash" "$ENGINE_HASH" "$installer_hash" > "$WORK/expected-attestation" || fail 'cannot prepare attestation'

if [ "$ACTION" != restore ] && [ "$ACTIVE_BEFORE" = EVO_USB_ISOLATION_ALREADY_INSTALLED ] && [ "$INACTIVE_BEFORE" = EVO_USB_ISOLATION_ALREADY_INSTALLED ] && regular "$ATTESTATION" && cmp -s "$ATTESTATION" "$WORK/expected-attestation"; then
    FINISHED=1; SUCCESS_TOKEN=EVO_USB_ISOLATION_ALREADY_INSTALLED; exit 0
fi
if [ "$ACTION" = check ]; then FINISHED=1; SUCCESS_TOKEN=EVO_USB_ISOLATION_SUPPORTED; exit 0; fi
if [ "$ACTION" = restore ] && [ "$ACTIVE_BEFORE" = EVO_USB_ISOLATION_ALREADY_RESTORED ] && [ "$INACTIVE_BEFORE" = EVO_USB_ISOLATION_ALREADY_RESTORED ] && [ ! -e "$ATTESTATION" ]; then
    FINISHED=1; SUCCESS_TOKEN=EVO_USB_ISOLATION_ALREADY_RESTORED; exit 0
fi
[ "$(stage_signature)" = "$INITIAL_STAGE_SIGNATURE" ] || fail 'payload changed after preflight'
persistent_state_ready || fail 'persistent settings mount changed after preflight'
mkdir -p "$STATE" || fail 'cannot create persistent transaction state'
chmod 700 "$STATE" || fail 'cannot protect persistent transaction state'
if regular "$ATTESTATION"; then mv "$ATTESTATION" "$PREVIOUS_ATTESTATION" || fail 'cannot preserve previous attestation'; fi
ATTESTATION_SAVED=1
sync || fail 'cannot flush transaction state'
make_writable || fail 'cannot open the two validated slots for persistent installation'
# Journal replay on the inactive writable mount must not invalidate the probe.
[ "$(digest /usr/bin/adbd)" = "$ACTIVE_ADBD" ] && [ "$(digest /etc/init.d/S49usbgadget)" = "$ACTIVE_STARTUP" ] || fail 'active slot changed after preflight'
[ "$(digest "$INACTIVE_ROOT/usr/bin/adbd")" = "$INACTIVE_ADBD" ] && [ "$(digest "$INACTIVE_ROOT/etc/init.d/S49usbgadget")" = "$INACTIVE_STARTUP" ] || fail 'inactive slot changed after preflight or journal replay'

# Inactive first, active last. A failed second slot rolls the first one back.
for selected in inactive active; do
    if [ "$selected" = inactive ]; then selected_root=$INACTIVE_ROOT; selected_slot=$INACTIVE_SLOT; before=$INACTIVE_BEFORE
    else selected_root=/; selected_slot=$ACTIVE_SLOT; before=$ACTIVE_BEFORE; fi
    if [ "$before" != EVO_USB_ISOLATION_SUPPORTED ]; then continue; fi
    if [ "$selected" = inactive ]; then INACTIVE_CHANGED=1; else ACTIVE_CHANGED=1; fi
    operation_stage=$STAGE
    if [ "$ACTION" = restore ]; then operation_stage=-; fi
    if ! run_engine "$ACTION" "$selected_root" "$selected_slot" "$operation_stage"; then
        # Engine exit 1 guarantees its local transaction was restored. Exit 74
        # or an interruption is uncertain and must be retried by outer rollback.
        if [ "$ENGINE_RESULT" -eq 1 ]; then
            if [ "$selected" = inactive ]; then INACTIVE_CHANGED=0; else ACTIVE_CHANGED=0; fi
        fi
        fail "$selected_slot operation failed; rolling back all changed slots"
    fi
    case "$ACTION:$ENGINE_OUTPUT" in install:EVO_USB_ISOLATION_INSTALLED|restore:EVO_USB_ISOLATION_RESTORED) ;; *) fail 'unexpected mutation result; restoring transaction';; esac
done
make_readonly || fail 'cannot verify both system mounts read-only'
if [ "$ACTION" = restore ]; then
    run_engine check-restore / "$ACTIVE_SLOT" - && [ "$ENGINE_OUTPUT" = EVO_USB_ISOLATION_ALREADY_RESTORED ] || fail 'active restore verification failed'
    run_engine check-restore "$INACTIVE_ROOT" "$INACTIVE_SLOT" - && [ "$ENGINE_OUTPUT" = EVO_USB_ISOLATION_ALREADY_RESTORED ] || fail 'inactive restore verification failed'
else
    run_engine verify / "$ACTIVE_SLOT" - || fail 'active installation verification failed'
    [ "$ENGINE_OUTPUT" = EVO_USB_ISOLATION_ALREADY_INSTALLED ] || fail 'unexpected active verification'
    run_engine verify "$INACTIVE_ROOT" "$INACTIVE_SLOT" - || fail 'inactive installation verification failed'
    [ "$ENGINE_OUTPUT" = EVO_USB_ISOLATION_ALREADY_INSTALLED ] || fail 'unexpected inactive verification'
fi
sync || fail 'cannot flush verified system slots'
release_mount || fail 'cannot release inactive system mount'
persistent_state_ready || fail 'persistent settings mount changed before attestation'
if [ "$ACTION" = install ]; then
    cp "$WORK/expected-attestation" "$NEXT_ATTESTATION" || fail 'cannot prepare persistent attestation'
    chmod 600 "$NEXT_ATTESTATION" || fail 'cannot protect attestation'
    cmp -s "$NEXT_ATTESTATION" "$WORK/expected-attestation" || fail 'attestation copy differs'
    [ ! -e "$ATTESTATION" ] && [ ! -L "$ATTESTATION" ] || fail 'attestation changed concurrently'
    mv "$NEXT_ATTESTATION" "$ATTESTATION" || fail 'cannot commit two-slot attestation'
    ATTESTATION_COMMITTED=1
    sync || fail 'cannot flush two-slot attestation'
    SUCCESS_TOKEN=EVO_USB_ISOLATION_INSTALLED
else
    [ ! -e "$ATTESTATION" ] && [ ! -L "$ATTESTATION" ] || fail 'unexpected attestation during restore'
    sync || fail 'cannot flush restored state'
    SUCCESS_TOKEN=EVO_USB_ISOLATION_RESTORED
fi
FINISHED=1
exit 0
