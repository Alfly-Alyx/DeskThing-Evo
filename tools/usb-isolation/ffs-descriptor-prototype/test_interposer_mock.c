/* Local Linux test with mocked kernel calls: never opens any USB endpoint. */
#define _GNU_SOURCE
#ifdef NDEBUG
#error These tests require assertions enabled (compile with -UNDEBUG).
#endif
#include <assert.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int mock_fcntl(int fd, int operation, ...);
static ssize_t mock_readlink(const char *path, char *target, size_t capacity);
static int mock_close(int fd);
#define fcntl mock_fcntl
#define readlink mock_readlink
#define close mock_close
#define write tested_interposed_write
#include "preload_write.c"
#undef fcntl
#undef readlink
#undef close
#undef write

enum link_mode { LINK_EP0, LINK_PIPE, LINK_FAILED, LINK_TRUNCATED };
static enum link_mode mode;
static int pin_failure, data_failure, data_short, log_failure;
static int pins, links, closes, writes, markers;
static size_t expected_data_size;

static void reset_case(void) {
    mode = LINK_EP0;
    pin_failure = data_failure = data_short = log_failure = 0;
    pins = links = closes = writes = markers = 0;
    expected_data_size = EVO_FFS_DESCRIPTOR_SIZE;
    errno = EDOM;
}

static int mock_fcntl(int fd, int operation, ...) {
    va_list arguments;
    assert(fd == 7 && operation == F_DUPFD_CLOEXEC);
    va_start(arguments, operation);
    assert(va_arg(arguments, int) == 3);
    va_end(arguments);
    ++pins;
    if (pin_failure) { errno = EMFILE; return -1; }
    errno = EBUSY; /* Internal calls must not leak errno. */
    return 42;
}

static ssize_t mock_readlink(const char *path, char *target, size_t capacity) {
    const char *value = mode == LINK_EP0 ? "/dev/usb-ffs/adb/ep0" : "pipe:[123]";
    size_t length = strlen(value);
    assert(strcmp(path, "/proc/self/fd/42") == 0);
    ++links;
    if (mode == LINK_FAILED) { errno = ENOENT; return -1; }
    if (mode == LINK_TRUNCATED) return (ssize_t)capacity;
    assert(capacity > length);
    memcpy(target, value, length);
    errno = ENOTTY;
    return (ssize_t)length;
}

static int mock_close(int fd) {
    assert(fd == 42);
    ++closes;
    errno = EPIPE;
    return 0;
}

static ssize_t mock_original_write(int fd, const void *buffer, size_t count) {
    ++writes;
    if (fd < 0) { errno = EBADF; return -1; }
    if (fd == STDERR_FILENO) {
        static const char accepted[] = "EVO_FFS_DESCRIPTOR_ACCEPTED\n";
        assert(count == sizeof(accepted) - 1);
        assert(memcmp(buffer, accepted, count) == 0);
        ++markers;
        if (log_failure) { errno = ENOSPC; return -1; }
        return (ssize_t)count;
    }
    assert(fd == (pins ? 42 : 7));
    assert(count == expected_data_size);
    assert(errno == EDOM);
    if (count == EVO_FFS_DESCRIPTOR_SIZE) {
        unsigned char expected[EVO_FFS_DESCRIPTOR_SIZE];
        size_t expected_size;
        assert(evo_ffs_transform(evo_ffs_legacy_fixture,
                                sizeof(evo_ffs_legacy_fixture), expected,
                                sizeof(expected), &expected_size) == 1);
        assert(memcmp(buffer, expected, count) == 0);
    }
    if (data_failure) { errno = ENODEV; return -1; }
    return (ssize_t)(data_short ? count - 1 : count);
}

static ssize_t candidate_write(void) {
    return tested_interposed_write(7, evo_ffs_legacy_fixture,
                                   sizeof(evo_ffs_legacy_fixture));
}

int main(void) {
    original_write = mock_original_write;

    reset_case();
    assert(candidate_write() == 62);
    assert(pins == 1 && links == 1 && closes == 1 && writes == 2 && markers == 1);
    assert(errno == EDOM);

    reset_case(); log_failure = 1;
    assert(candidate_write() == 62 && markers == 1 && closes == 1);
    assert(errno == EDOM); /* Missing marker is a launcher readiness failure. */

    reset_case(); data_failure = 1;
    assert(candidate_write() == -1 && errno == ENODEV);
    assert(closes == 1 && writes == 1 && markers == 0);

    reset_case(); data_short = 1;
    assert(candidate_write() == -1 && errno == EIO);
    assert(closes == 1 && writes == 1 && markers == 0);

    reset_case(); pin_failure = 1;
    assert(candidate_write() == -1 && errno == EMFILE);
    assert(pins == 1 && links == 0 && closes == 0 && writes == 0);

    reset_case(); mode = LINK_FAILED;
    assert(candidate_write() == -1 && errno == EIO);
    assert(closes == 1 && writes == 0 && markers == 0);

    reset_case(); mode = LINK_TRUNCATED;
    assert(candidate_write() == -1 && errno == EIO);
    assert(closes == 1 && writes == 0 && markers == 0);

    reset_case(); mode = LINK_PIPE; expected_data_size = 62;
    assert(candidate_write() == 62 && errno == EDOM);
    assert(closes == 1 && writes == 1 && markers == 0);

    reset_case(); mode = LINK_PIPE; expected_data_size = 62; data_failure = 1;
    assert(candidate_write() == -1 && errno == ENODEV);
    assert(closes == 1 && writes == 1 && markers == 0);

    reset_case(); expected_data_size = 3;
    assert(tested_interposed_write(7, "abc", 3) == 3 && errno == EDOM);
    assert(pins == 0 && closes == 0 && writes == 1 && markers == 0);

    reset_case();
    assert(tested_interposed_write(-1, (const void *)1, 62) == -1 && errno == EBADF);
    assert(pins == 0 && closes == 0 && writes == 1 && markers == 0);
    puts("PASS: pinned fd, positive acceptance marker, negative/short writes, all cleanup paths and errno.");
    return 0;
}
