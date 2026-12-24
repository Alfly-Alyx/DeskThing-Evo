/* Local Linux host test only: pipes and invalid FDs, never a USB endpoint. */
#ifdef NDEBUG
#error These tests require assertions enabled (compile with -UNDEBUG).
#endif
#include <assert.h>
#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "fixture.h"

int main(void) {
    int descriptors[2];
    unsigned char data[sizeof(evo_ffs_legacy_fixture)];
    const char ordinary[] = "ordinary write remains unchanged";
    char ordinary_copy[sizeof(ordinary)];
    assert(getenv("LD_PRELOAD") == NULL); /* Constructor prevents child inheritance. */
    assert(pipe(descriptors) == 0);
    assert(write(descriptors[1], ordinary, sizeof(ordinary)) == sizeof(ordinary));
    assert(read(descriptors[0], ordinary_copy, sizeof(ordinary_copy)) == sizeof(ordinary));
    assert(memcmp(ordinary, ordinary_copy, sizeof(ordinary)) == 0);
    /* Even an exact descriptor block must pass unchanged on a non-ep0 FD. */
    assert(write(descriptors[1], evo_ffs_legacy_fixture, sizeof(evo_ffs_legacy_fixture)) == sizeof(evo_ffs_legacy_fixture));
    assert(read(descriptors[0], data, sizeof(data)) == sizeof(data));
    assert(memcmp(data, evo_ffs_legacy_fixture, sizeof(data)) == 0);
    errno = 0;
    assert(write(-1, evo_ffs_legacy_fixture, sizeof(evo_ffs_legacy_fixture)) == -1);
    assert(errno == EBADF);
    assert(close(descriptors[0]) == 0);
    assert(close(descriptors[1]) == 0);
    return 0;
}
