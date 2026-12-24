/* RESEARCH PROTOTYPE ONLY: locally cross-compiled, not a device integration.
 * A launcher MUST verify the exact reviewed /usr/bin/adbd hash before preload.
 * This intercepts only the reviewed legacy descriptor write to the exact ep0.
 * No fallback to an unisolated descriptor set after a rejected rewrite. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "ffs_descriptor.h"
#include "fixture.h"

static ssize_t (*original_write)(int, const void *, size_t);

__attribute__((constructor)) static void init_write_interposer(void) {
    void *symbol = dlsym(RTLD_NEXT, "write");
    /* POSIX dlsym supports function pointers; copy avoids a cast diagnostic. */
    _Static_assert(sizeof(symbol) == sizeof(original_write), "pointer ABI");
    memcpy(&original_write, &symbol, sizeof(symbol));
    if (original_write == NULL) _exit(125);
    /* The dedicated launcher sets ONLY this shim in LD_PRELOAD. The loader has
     * already consumed it; do not inject this library into adbd's children. */
    if (unsetenv("LD_PRELOAD") != 0) _exit(125);
}

__attribute__((visibility("default")))
ssize_t write(int fd, const void *buffer, size_t count) {
    static const char expected_ep0[] = "/dev/usb-ffs/adb/ep0";
    static const char accepted[] = "EVO_FFS_DESCRIPTOR_ACCEPTED\n";
    unsigned char rewritten[EVO_FFS_DESCRIPTOR_SIZE];
    char fd_path[48] = "/proc/self/fd/";
    char digits[16];
    char link_target[128];
    size_t used = sizeof("/proc/self/fd/") - 1, digit_count = 0;
    size_t rewritten_size = 0;
    unsigned int fd_number;
    ssize_t target_length, result;
    int saved_errno = errno, pinned_fd, result_errno;

    if (original_write == NULL) { errno = ENOSYS; return -1; }
    if (fd < 0) return original_write(fd, buffer, count);
    if (count != sizeof(evo_ffs_legacy_fixture) || buffer == NULL ||
        memcmp(buffer, evo_ffs_legacy_fixture, count) != 0)
        return original_write(fd, buffer, count);

    /* Pin the file description before identification: another thread closing
     * and reusing the caller's fd cannot redirect the checked write. */
    pinned_fd = fcntl(fd, F_DUPFD_CLOEXEC, 3);
    if (pinned_fd < 0) return -1;
    fd_number = (unsigned int)pinned_fd;
    do { digits[digit_count++] = (char)('0' + fd_number % 10); fd_number /= 10; }
    while (fd_number != 0);
    while (digit_count != 0) fd_path[used++] = digits[--digit_count];
    fd_path[used] = '\0';
    target_length = readlink(fd_path, link_target, sizeof(link_target));
    if (target_length < 0 || target_length == (ssize_t)sizeof(link_target)) {
        /* An indistinguishable descriptor block must not bypass an unknown FD. */
        close(pinned_fd);
        errno = EIO;
        return -1;
    }
    if (target_length != (ssize_t)(sizeof(expected_ep0) - 1) ||
        memcmp(link_target, expected_ep0, sizeof(expected_ep0) - 1) != 0) {
        errno = saved_errno;
        result = original_write(pinned_fd, buffer, count);
        result_errno = errno;
        close(pinned_fd);
        errno = result_errno;
        return result;
    }
    if (evo_ffs_transform(buffer, count, rewritten, sizeof(rewritten),
                          &rewritten_size) != 1) {
        close(pinned_fd);
        errno = EINVAL;
        return -1;
    }
    errno = saved_errno;
    result = original_write(pinned_fd, rewritten, rewritten_size);
    result_errno = errno;
    close(pinned_fd);
    errno = result_errno;
    if (result < 0) return result;
    if ((size_t)result != rewritten_size) { errno = EIO; return -1; }
    /* Only a successful kernel acceptance emits this marker. The launcher must
     * use a fresh per-process log AND verify this shim in /proc/<pid>/maps.
     * A missing/short log write gives no readiness signal; never bind on ep0
     * existence alone. Do not let the diagnostic change write's errno. */
    (void)original_write(STDERR_FILENO, accepted, sizeof(accepted) - 1);
    errno = result_errno;
    return (ssize_t)count; /* adbd checks the original 62-byte count. */
}
