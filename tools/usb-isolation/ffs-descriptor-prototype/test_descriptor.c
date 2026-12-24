#include "ffs_descriptor.h"
#include "fixture.h"

#ifdef NDEBUG
#error These tests require assertions enabled (compile with -UNDEBUG).
#endif
#include <assert.h>
#include <stdio.h>
#include <string.h>

static unsigned long get32(const unsigned char *p) {
    return (unsigned long)p[0] | ((unsigned long)p[1] << 8) |
           ((unsigned long)p[2] << 16) | ((unsigned long)p[3] << 24);
}

int main(void) {
    unsigned char input[sizeof(evo_ffs_legacy_fixture)];
    unsigned char output[EVO_FFS_DESCRIPTOR_SIZE + 8];
    unsigned char second[EVO_FFS_DESCRIPTOR_SIZE];
    size_t size = 999, index;
    memcpy(input, evo_ffs_legacy_fixture, sizeof(input));
    memset(output, 0xa5, sizeof(output));
    assert(evo_ffs_transform(input, sizeof(input), output, sizeof(output), &size) == 1);
    assert(size == 189 && get32(output) == 3 && get32(output + 4) == size);
    assert(get32(output + 8) == 11);
    assert(get32(output + 12) == 3 && get32(output + 16) == 3 && get32(output + 20) == 2);
    assert(memcmp(input, evo_ffs_legacy_fixture, sizeof(input)) == 0);
    assert(memcmp(output + 24, input + 16, 46) == 0);
    assert(output[70] == 0 && get32(output + 71) == 35);
    assert(output[75] == 1 && output[77] == 4 && output[79] == 1);
    assert(output[81] == 0 && output[82] == 1);
    assert(memcmp(output + 83, "WINUSB\0\0", 8) == 0);
    for (index = 91; index < 105; ++index) assert(output[index] == 0);
    assert(output[105] == 0 && get32(output + 106) == 84);
    assert(output[110] == 1 && output[112] == 5 && output[114] == 1);
    assert(get32(output + 116) == 73 && get32(output + 120) == 1);
    assert(output[124] == 20 && output[125] == 0);
    assert(memcmp(output + 126, "DeviceInterfaceGUID", 20) == 0);
    assert(get32(output + 146) == 39);
    assert(memcmp(output + 150, EVO_FFS_PRIVATE_GUID, 39) == 0);
    for (index = 189; index < sizeof(output); ++index) assert(output[index] == 0xa5);
    assert(evo_ffs_transform(input, sizeof(input), second, sizeof(second), &size) == 1);
    assert(memcmp(second, output, sizeof(second)) == 0);

    /* The transform refuses every one-byte mutation of this firmware fixture. */
    for (index = 0; index < sizeof(input); ++index) {
        input[index] ^= 1;
        assert(evo_ffs_transform(input, sizeof(input), output, sizeof(output), &size) == 0);
        assert(size == 0 && memcmp(output, second, sizeof(second)) == 0);
        input[index] ^= 1;
    }
    assert(evo_ffs_transform(input, sizeof(input) - 1, output, sizeof(output), &size) == 0);
    assert(evo_ffs_transform(second, sizeof(second), output, sizeof(output), &size) == 0);
    assert(evo_ffs_transform(input, sizeof(input), output, 188, &size) == -1);
    assert(size == 0 && memcmp(output, second, sizeof(second)) == 0);
    assert(evo_ffs_transform(NULL, sizeof(input), output, sizeof(output), &size) == 0);
    assert(evo_ffs_transform(input, sizeof(input), NULL, 189, &size) == -1);
    assert(evo_ffs_transform(input, sizeof(input), output, sizeof(output), NULL) == -1);
    puts("PASS: exact firmware fixture, unchanged FS/HS, FFS V2 OS fields, boundaries, 62 mutations.");
    return 0;
}
