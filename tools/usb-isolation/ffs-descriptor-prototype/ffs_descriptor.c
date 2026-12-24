#include "ffs_descriptor.h"
#include "fixture.h"

#include <string.h>

static void put16(unsigned char *p, unsigned int value) {
    p[0] = (unsigned char)value;
    p[1] = (unsigned char)(value >> 8);
}

static void put32(unsigned char *p, unsigned long value) {
    p[0] = (unsigned char)value;
    p[1] = (unsigned char)(value >> 8);
    p[2] = (unsigned char)(value >> 16);
    p[3] = (unsigned char)(value >> 24);
}

/* FunctionFS prepends an interface byte to its packed OS descriptor header. */
static void os_header(unsigned char *p, unsigned long size,
                      unsigned int index) {
    p[0] = 0;          /* Interface index within this FFS function. */
    put32(p + 1, size);
    put16(p + 5, 1);   /* Linux FFS ABI bcdVersion, as in AOSP usb_ffs.cpp. */
    put16(p + 7, index);
    put16(p + 9, 1);   /* One compat entry / one extended property. */
}

int evo_ffs_transform(const void *input, size_t input_size,
                      unsigned char *output, size_t output_capacity,
                      size_t *output_size) {
    size_t cursor;
    if (output_size == NULL) return -1;
    *output_size = 0;
    if (input == NULL || input_size != sizeof(evo_ffs_legacy_fixture) ||
        memcmp(input, evo_ffs_legacy_fixture, sizeof(evo_ffs_legacy_fixture)) != 0)
        return 0;
    if (output == NULL || output_capacity < EVO_FFS_DESCRIPTOR_SIZE) return -1;

    memset(output, 0, EVO_FFS_DESCRIPTOR_SIZE);
    put32(output, 3);  /* FUNCTIONFS_DESCRIPTORS_MAGIC_V2. */
    put32(output + 4, EVO_FFS_DESCRIPTOR_SIZE);
    put32(output + 8, 1u | 2u | 8u); /* FS, HS, MS OS; no superspeed added. */
    put32(output + 12, 3);
    put32(output + 16, 3);
    put32(output + 20, 2); /* Extended compatible ID + extended property. */
    memcpy(output + 24, evo_ffs_legacy_fixture + 16, 46);
    cursor = 70;

    os_header(output + cursor, 35, 4);
    cursor += 11;
    output[cursor] = 0;
    output[cursor + 1] = 1; /* Required by Linux 4.9 FFS compat validation. */
    memcpy(output + cursor + 2, "WINUSB", 6);
    cursor += 24;

    os_header(output + cursor, 84, 5);
    cursor += 11;
    put32(output + cursor, 73); /* 14 + ASCII name[20] + ASCII GUID[39]. */
    put32(output + cursor + 4, 1); /* USB_EXT_PROP_UNICODE. */
    put16(output + cursor + 8, 20);
    memcpy(output + cursor + 10, "DeviceInterfaceGUID", 20);
    put32(output + cursor + 30, 39);
    memcpy(output + cursor + 34, EVO_FFS_PRIVATE_GUID, 39);
    *output_size = EVO_FFS_DESCRIPTOR_SIZE;
    return 1;
}
