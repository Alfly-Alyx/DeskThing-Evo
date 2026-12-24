#!/bin/sh
set -eu
TEST_ROOT=$1
case "$TEST_ROOT" in */ffs-descriptor-prototype/out/startup-fixtures-*) ;; *) exit 99;; esac
for scenario in legacy isolated verify-failure start-failure ready-failure missing-launcher missing-serial; do
    fixture="$TEST_ROOT/$scenario"
    chmod 755 "$fixture/mock-bin/"* "$fixture/sbin/usb_gadget_watchdog" "$fixture/usr/bin/adbd"
    if PATH="$fixture/mock-bin:/usr/bin:/bin" /bin/sh "$fixture/S49.fixture" > "$fixture/stdout" 2> "$fixture/stderr"; then result=0; else result=$?; fi
    gadget="$fixture/sys/kernel/config/usb_gadget/g1"
    case "$scenario" in
        legacy)
            [ "$result" -eq 0 ]
            [ "$(cat "$gadget/UDC")" = fake-udc ]
            [ "$(cat "$gadget/bDeviceClass")" = 0x00 ]
            [ "$(cat "$gadget/bDeviceSubClass")" = 0x00 ]
            [ "$(cat "$gadget/bDeviceProtocol")" = 0x00 ]
            [ "$(cat "$gadget/bcdDevice")" = 0x0100 ]
            [ "$(cat "$gadget/os_desc/use")" = 0 ]
            [ ! -e "$fixture/launcher.calls" ]
            ;;
        isolated)
            [ "$result" -eq 0 ]
            [ "$(cat "$gadget/UDC")" = fake-udc ]
            [ "$(cat "$gadget/bDeviceClass")" = 0xff ]
            [ "$(cat "$gadget/bDeviceSubClass")" = 0x42 ]
            [ "$(cat "$gadget/bDeviceProtocol")" = 0x01 ]
            [ "$(cat "$gadget/bcdDevice")" = 0x0101 ]
            [ "$(cat "$gadget/os_desc/use")" = 1 ]
            [ "$(cat "$gadget/os_desc/b_vendor_code")" = 0xcd ]
            [ "$(cat "$gadget/os_desc/qw_sign")" = MSFT100 ]
            [ "$(readlink -f "$gadget/os_desc/c.1")" = "$gadget/configs/c.1" ]
            [ "$(cat "$gadget/strings/0x409/serialnumber")" = TESTSERIAL ]
            [ "$(tr '\n' ' ' < "$fixture/launcher.calls")" = 'verify start ready ' ]
            ;;
        *)
            [ "$result" -ne 0 ]
            [ -z "$(cat "$gadget/UDC")" ]
            [ ! -e "$fixture/var/run/usb_gadget_done" ]
            ;;
    esac
    printf 'PASS: S49 %s\n' "$scenario"
done
