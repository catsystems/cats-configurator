#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOBSD.h>
#include <IOKit/IOKitLib.h>
#include <SystemConfiguration/SystemConfiguration.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define MAX_MEDIA_BYTES (64 * 1024 * 1024)
#define SECTOR_BYTES 512

static bool boolean_property(io_registry_entry_t entry, CFStringRef key, bool value) {
    CFTypeRef property = IORegistryEntryCreateCFProperty(entry, key, kCFAllocatorDefault, 0);
    bool matches = property == (value ? kCFBooleanTrue : kCFBooleanFalse);
    if (property) CFRelease(property);
    return matches;
}

static int64_t number_property(io_registry_entry_t entry, CFStringRef key) {
    CFTypeRef property = IORegistryEntryCreateCFProperty(entry, key, kCFAllocatorDefault, 0);
    int64_t number = -1;
    if (property) {
        if (CFGetTypeID(property) == CFNumberGetTypeID()) {
            CFNumberGetValue((CFNumberRef)property, kCFNumberSInt64Type, &number);
        }
        CFRelease(property);
    }
    return number;
}

static uint64_t registry_id(io_registry_entry_t entry) {
    uint64_t id = 0;
    return IORegistryEntryGetRegistryEntryID(entry, &id) == KERN_SUCCESS ? id : 0;
}

static uint64_t vega_usb_id(io_registry_entry_t media) {
    io_registry_entry_t current = media;
    IOObjectRetain(current);
    for (int depth = 0; depth < 32; depth++) {
        if (IOObjectConformsTo(current, "IOUSBHostDevice")) {
            bool match = number_property(current, CFSTR("idVendor")) == 0xcafe &&
                         number_property(current, CFSTR("idProduct")) == 0x4003;
            uint64_t id = match ? registry_id(current) : 0;
            IOObjectRelease(current);
            return id;
        }
        io_registry_entry_t parent;
        kern_return_t result = IORegistryEntryGetParentEntry(current, kIOServicePlane, &parent);
        IOObjectRelease(current);
        if (result != KERN_SUCCESS) return 0;
        current = parent;
    }
    IOObjectRelease(current);
    return 0;
}

static bool raw_disk_path(io_registry_entry_t media, char path[64]) {
    CFTypeRef property = IORegistryEntryCreateCFProperty(media, CFSTR("BSD Name"), kCFAllocatorDefault, 0);
    char name[32] = {0};
    bool valid = property && CFGetTypeID(property) == CFStringGetTypeID() &&
        CFStringGetCString((CFStringRef)property, name, sizeof(name), kCFStringEncodingASCII);
    if (property) CFRelease(property);
    if (!valid || strncmp(name, "disk", 4) || !name[4] ||
        strspn(name + 4, "0123456789") != strlen(name + 4)) return false;
    snprintf(path, 64, "/dev/r%s", name);
    return true;
}

static bool verified_descriptor(io_registry_entry_t media, int fd, const char *bsd_name, uint64_t usb_id) {
    io_service_t live = IOServiceGetMatchingService(
        MACH_PORT_NULL, IOBSDNameMatching(MACH_PORT_NULL, 0, bsd_name));
    if (!live) return false;
    struct stat info;
    uint64_t expected = registry_id(media);
    bool valid = expected && registry_id(live) == expected &&
        fstat(fd, &info) == 0 && S_ISCHR(info.st_mode) &&
        major(info.st_rdev) == number_property(live, CFSTR("BSD Major")) &&
        minor(info.st_rdev) == number_property(live, CFSTR("BSD Minor")) &&
        boolean_property(live, CFSTR("Whole"), true) &&
        boolean_property(live, CFSTR("Writable"), false) &&
        vega_usb_id(live) == usb_id;
    IOObjectRelease(live);
    return valid;
}

static bool decimal_argument(const char *argument, uint64_t *value) {
    if (!*argument || strspn(argument, "0123456789") != strlen(argument)) return false;
    errno = 0;
    *value = strtoull(argument, NULL, 10);
    return errno == 0;
}

static int copy_sectors(int fd, uint64_t offset, uint64_t remaining) {
    unsigned char buffer[64 * 1024];
    while (remaining > 0) {
        size_t requested = remaining < sizeof(buffer) ? (size_t)remaining : sizeof(buffer);
        ssize_t count = pread(fd, buffer, requested, (off_t)offset);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0 || count % SECTOR_BYTES) return 4;
        if (fwrite(buffer, 1, (size_t)count, stdout) != (size_t)count) return 4;
        offset += count;
        remaining -= count;
    }
    return fflush(stdout) == 0 ? 0 : 4;
}

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "--protocol-version") == 0) {
        return puts("2") < 0 ? 4 : 0;
    }
    uint64_t usb_id, offset, length;
    if (argc != 5 || strcmp(argv[1], "--read") ||
        !decimal_argument(argv[2], &usb_id) || !usb_id ||
        !decimal_argument(argv[3], &offset) || offset % SECTOR_BYTES ||
        !decimal_argument(argv[4], &length) || !length || length % SECTOR_BYTES ||
        offset >= MAX_MEDIA_BYTES || length > MAX_MEDIA_BYTES - offset) return 4;
    uid_t console_uid = (uid_t)-1;
    CFStringRef console = SCDynamicStoreCopyConsoleUser(NULL, &console_uid, NULL);
    if (!console) return 4;
    CFRelease(console);
    struct group *operator_group = getgrnam("operator");
    if (console_uid == 0 || console_uid != getuid() || !operator_group ||
        getegid() != operator_group->gr_gid) return 4;

    io_iterator_t iterator;
    if (IOServiceGetMatchingServices(MACH_PORT_NULL, IOServiceMatching("IOMedia"), &iterator) != KERN_SUCCESS) {
        return 4;
    }
    io_registry_entry_t selected = IO_OBJECT_NULL;
    io_registry_entry_t media;
    while ((media = IOIteratorNext(iterator))) {
        if (boolean_property(media, CFSTR("Whole"), true) && vega_usb_id(media)) {
            if (selected) {
                IOObjectRelease(media);
                IOObjectRelease(selected);
                IOObjectRelease(iterator);
                return 3;
            }
            selected = media;
        } else {
            IOObjectRelease(media);
        }
    }
    IOObjectRelease(iterator);
    if (!selected) return 2;

    char path[64];
    int64_t size = number_property(selected, CFSTR("Size"));
    if (vega_usb_id(selected) != usb_id) {
        IOObjectRelease(selected);
        return 2;
    }
    if (size < SECTOR_BYTES || size > MAX_MEDIA_BYTES || size % SECTOR_BYTES ||
        offset + length > (uint64_t)size ||
        !boolean_property(selected, CFSTR("Writable"), false) ||
        !raw_disk_path(selected, path)) {
        IOObjectRelease(selected);
        return 4;
    }
    int fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    bool valid = fd >= 0 && verified_descriptor(selected, fd, path + strlen("/dev/r"), usb_id);
    IOObjectRelease(selected);
    gid_t group = getgid();
    if (!valid || setregid(group, group) != 0 || getegid() != group) {
        if (fd >= 0) close(fd);
        return 4;
    }
    int result = copy_sectors(fd, offset, length);
    close(fd);
    return result;
}
