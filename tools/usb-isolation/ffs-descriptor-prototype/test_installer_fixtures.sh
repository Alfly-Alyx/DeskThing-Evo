#!/bin/sh
# Run only on generated, path-redirected fixtures; never on the device.
set -eu
TEST_ROOT=$1
case "$TEST_ROOT" in */ffs-descriptor-prototype/out/installer-fixtures-*) ;; *) echo invalid-fixture-root >&2; exit 99;; esac
run_case() {
    label=$1
    shift
    action=$1
    stage_argument=$2
    if /bin/sh "$EVO_TEST_FIXTURE/tmp/evo-usb-isolation-test/install-slot.sh" "$action" / system_a "$stage_argument" > "$EVO_TEST_FIXTURE/$label.stdout" 2> "$EVO_TEST_FIXTURE/$label.stderr"; then RESULT=0; else RESULT=$?; fi
}
set_mode() { printf '%s/dev/root / ext4 %s 0 0\n' "$EVO_TEST_FIXTURE" "$1" > "$EVO_TEST_FIXTURE/proc/mounts"; }
for scenario in cycle bad-vendor bad-adbd composite bad-payload startup-sibling rollback install-requires-rw already-rw stage-symlink; do
    EVO_TEST_FIXTURE="$TEST_ROOT/$scenario"
    export EVO_TEST_FIXTURE
    chmod 755 "$EVO_TEST_FIXTURE/mock-bin/"*
    G="$EVO_TEST_FIXTURE/sys/kernel/config/usb_gadget/g1"
    ln -s "$G/functions/ffs.adb" "$G/configs/c.1/ffs.adb"
    ln -s "$EVO_TEST_FIXTURE/dev/system_a" "$EVO_TEST_FIXTURE/dev/root"
    stage="$EVO_TEST_FIXTURE/tmp/evo-usb-isolation-test"
    if [ "$scenario" = startup-sibling ]; then chmod 755 "$EVO_TEST_FIXTURE/etc/init.d/S49usbgadget.before-test"; fi
    if [ "$scenario" = stage-symlink ]; then
        ln -s "$stage" "$EVO_TEST_FIXTURE/tmp/evo-usb-isolation-alias"
        stage="$EVO_TEST_FIXTURE/tmp/evo-usb-isolation-alias"
    fi
    case "$scenario" in
        bad-vendor|bad-adbd|composite|startup-sibling|already-rw)
            run_case check check "$stage"
            [ "$RESULT" -eq 12 ]
            [ ! -e "$EVO_TEST_FIXTURE/mount.log" ]
            ;;
        bad-payload|stage-symlink)
            run_case check check "$stage"
            [ "$RESULT" -eq 1 ]
            [ ! -e "$EVO_TEST_FIXTURE/mount.log" ]
            ;;
        cycle)
            run_case check check "$stage"
            [ "$RESULT" -eq 0 ]
            grep -qx EVO_USB_ISOLATION_SUPPORTED "$EVO_TEST_FIXTURE/check.stdout"
            [ ! -e "$EVO_TEST_FIXTURE/mount.log" ]
            set_mode rw
            run_case install install "$stage"
            [ "$RESULT" -eq 0 ]
            grep -qx EVO_USB_ISOLATION_INSTALLED "$EVO_TEST_FIXTURE/install.stdout"
            [ ! -e "$EVO_TEST_FIXTURE/mount.log" ]
            cmp -s "$stage/S49usbgadget" "$EVO_TEST_FIXTURE/etc/init.d/S49usbgadget"
            run_case repeat install "$stage"
            [ "$RESULT" -eq 0 ]
            grep -qx EVO_USB_ISOLATION_ALREADY_INSTALLED "$EVO_TEST_FIXTURE/repeat.stdout"
            run_case verify verify -
            [ "$RESULT" -eq 0 ]
            grep -qx EVO_USB_ISOLATION_ALREADY_INSTALLED "$EVO_TEST_FIXTURE/verify.stdout"
            set_mode ro
            run_case pre-restore check-restore -
            [ "$RESULT" -eq 0 ]
            set_mode rw
            run_case restore restore -
            [ "$RESULT" -eq 0 ]
            grep -qx EVO_USB_ISOLATION_RESTORED "$EVO_TEST_FIXTURE/restore.stdout"
            grep -qx 'echo original-startup' "$EVO_TEST_FIXTURE/etc/init.d/S49usbgadget"
            [ ! -e "$EVO_TEST_FIXTURE/usr/lib/deskthing-evo/usb-isolation" ]
            [ -f "$EVO_TEST_FIXTURE/var/lib/deskthing-evo/usb-isolation-state/system_a/original/S49usbgadget" ]
            run_case repeat-restore restore -
            [ "$RESULT" -eq 0 ]
            grep -qx EVO_USB_ISOLATION_ALREADY_RESTORED "$EVO_TEST_FIXTURE/repeat-restore.stdout"
            ;;
        rollback)
            set_mode rw
            run_case install install "$stage"
            [ "$RESULT" -eq 1 ]
            [ ! -e "$EVO_TEST_FIXTURE/mount.log" ]
            grep -qx 'echo original-startup' "$EVO_TEST_FIXTURE/etc/init.d/S49usbgadget"
            [ ! -e "$EVO_TEST_FIXTURE/usr/lib/deskthing-evo/usb-isolation" ]
            grep -q ROLLBACK "$EVO_TEST_FIXTURE/var/lib/deskthing-evo/usb-isolation-state/system_a/install.log"
            ;;
        install-requires-rw)
            run_case install install "$stage"
            [ "$RESULT" -eq 12 ]
            [ ! -e "$EVO_TEST_FIXTURE/mount.log" ]
            ;;
    esac
    [ ! -e "$EVO_TEST_FIXTURE/var/run/deskthing-evo-usb-isolation-install.system_a.lock" ]
    printf 'PASS: %s\n' "$scenario"
done
