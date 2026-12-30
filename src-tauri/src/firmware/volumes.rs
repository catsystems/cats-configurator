//! Discover real mounted FAT USB volumes. Read-only mounts can report an
//! installed version, but must never be firmware destinations.
use crate::error::HostError;
use std::path::PathBuf;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::unmount_gs;
#[cfg(any(target_os = "macos", test))]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::unmount_gs;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::unmount_gs;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Volume {
    pub root: PathBuf,
    pub identity: String,
    pub writable: bool,
}

impl Volume {
    // For USB transitions only. Rechecking a write target still compares the
    // full Volume, including its UUID and writability.
    pub fn same_mount(&self, other: &Self) -> bool {
        if self.root != other.root {
            return false;
        }
        // diskutil may not report a FAT volume UUID on every scan. A missing
        // UUID alone cannot establish that a disk left or a new one arrived.
        #[cfg(any(target_os = "macos", test))]
        if let (Some((disk, uuid)), Some((other_disk, other_uuid))) = (
            self.identity.split_once(':'),
            other.identity.split_once(':'),
        ) && disk.starts_with("disk")
            && disk == other_disk
            && (uuid.is_empty() || other_uuid.is_empty())
        {
            return true;
        }
        self.identity == other.identity
    }
}

pub async fn mounted() -> Result<Vec<Volume>, HostError> {
    #[cfg(target_os = "macos")]
    {
        macos().await
    }
    #[cfg(not(target_os = "macos"))]
    {
        tokio::task::spawn_blocking(platform_volumes)
            .await
            .map_err(|e| error(e.to_string()))?
    }
}
fn error(message: impl Into<String>) -> HostError {
    HostError::new("firmware_volumes", message)
}

#[cfg(windows)]
fn platform_volumes() -> Result<Vec<Volume>, HostError> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SetThreadErrorMode(mode: u32, previous: *mut u32) -> i32;
        fn GetDriveTypeW(root: *const u16) -> u32;
        fn GetVolumeInformationW(
            root: *const u16,
            name: *mut u16,
            name_len: u32,
            serial: *mut u32,
            max_component: *mut u32,
            flags: *mut u32,
            filesystem: *mut u16,
            filesystem_len: u32,
        ) -> i32;
    }
    // Empty removable-media readers must not show a Windows modal error dialog.
    // This worker has no early returns between setting and restoring its mode.
    let mut previous_mode = 0;
    let changed_mode = unsafe { SetThreadErrorMode(1, &mut previous_mode) != 0 };
    let mut result = Vec::new();
    for letter in 'A'..='Z' {
        let root = PathBuf::from(format!("{letter}:\\"));
        let wide: Vec<u16> = root.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut serial = 0;
        let mut flags = 0;
        let mut filesystem = [0u16; 32];
        // The API writes only to the supplied, correctly sized local buffers.
        let valid = unsafe {
            GetDriveTypeW(wide.as_ptr()) == 2
                && GetVolumeInformationW(
                    wide.as_ptr(),
                    std::ptr::null_mut(),
                    0,
                    &mut serial,
                    std::ptr::null_mut(),
                    &mut flags,
                    filesystem.as_mut_ptr(),
                    filesystem.len() as u32,
                ) != 0
        };
        let end = filesystem
            .iter()
            .position(|c| *c == 0)
            .unwrap_or(filesystem.len());
        if valid && String::from_utf16_lossy(&filesystem[..end]).starts_with("FAT") {
            const FILE_READ_ONLY_VOLUME: u32 = 0x0008_0000;
            result.push(Volume {
                writable: flags & FILE_READ_ONLY_VOLUME == 0,
                identity: format!("{letter}:{serial:08x}"),
                root,
            });
        }
    }
    if changed_mode {
        unsafe { SetThreadErrorMode(previous_mode, std::ptr::null_mut()) };
    }
    Ok(result)
}

#[cfg(any(target_os = "linux", test))]
fn unescape_mount(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut result = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            let escape = bytes.get(i + 1..i + 4)?;
            if !escape.iter().all(|b| (b'0'..=b'7').contains(b)) {
                return None;
            }
            let value = (escape[0] - b'0') as u16 * 64
                + (escape[1] - b'0') as u16 * 8
                + (escape[2] - b'0') as u16;
            if value == 0 || value > 255 {
                return None;
            }
            result.push(value as u8);
            i += 4;
        } else {
            result.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(result).ok()
}

#[cfg(any(target_os = "linux", test))]
fn linux_mount(line: &str) -> Option<(Volume, String)> {
    let (mount, filesystem) = line.split_once(" - ")?;
    let m: Vec<_> = mount.split_whitespace().collect();
    let f: Vec<_> = filesystem.split_whitespace().collect();
    if m.len() < 6 || f.len() < 3 || f[0] != "vfat" || m[3] != "/" || !f[1].starts_with("/dev/") {
        return None;
    }
    let (major, minor) = m[2].split_once(':')?;
    major.parse::<u32>().ok()?;
    minor.parse::<u32>().ok()?;
    m[0].parse::<u32>().ok()?;
    let decoded = unescape_mount(m[4])?;
    if !decoded.starts_with('/') || decoded == "/" {
        return None;
    }
    let root = PathBuf::from(decoded);
    Some((
        Volume {
            root,
            identity: format!("{}:{}", m[0], m[2]),
            writable: [m[5], f[2]]
                .iter()
                .all(|options| options.split(',').any(|o| o == "rw")),
        },
        m[2].into(),
    ))
}

#[cfg(target_os = "linux")]
fn platform_volumes() -> Result<Vec<Volume>, HostError> {
    // Only expose real, accessible roots for discovery. A mounted drive
    // owned by another session still needs to block an unsafe USB reset.
    Ok(linux::mounts()?
        .into_iter()
        .map(|m| m.volume)
        .filter(|v| std::fs::symlink_metadata(&v.root).is_ok_and(|m| m.is_dir()))
        .collect())
}

#[cfg(any(target_os = "macos", test))]
fn mac_volume(root: PathBuf, bytes: &[u8]) -> Option<Volume> {
    let value = plist::Value::from_reader_xml(bytes).ok()?;
    let info = value.as_dictionary()?;
    let string = |key: &str| info.get(key)?.as_string();
    let flag = |key: &str| info.get(key)?.as_boolean();
    // Require positive evidence and let any explicit read-only flag win.
    let writable = [
        flag("Writable"),
        flag("WritableVolume"),
        flag("ReadOnlyVolume").map(|read_only| !read_only),
    ];
    if string("BusProtocol")? != "USB"
        || string("FilesystemType")? != "msdos"
        || std::path::Path::new(string("MountPoint")?) != root
    {
        return None;
    }
    Some(Volume {
        writable: writable.contains(&Some(true))
            && !writable.contains(&Some(false))
            && flag("ReadOnlyMedia") != Some(true)
            && flag("WritableMedia") != Some(false),
        identity: format!(
            "{}:{}",
            string("DeviceIdentifier").filter(|id| !id.is_empty())?,
            string("VolumeUUID").unwrap_or("")
        ),
        root,
    })
}

#[cfg(target_os = "macos")]
async fn macos() -> Result<Vec<Volume>, HostError> {
    use std::time::Duration;
    // macOS automounts removable media directly under /Volumes. diskutil is a
    // fixed, read-only system query; renderer input never becomes an argument.
    let mut entries = tokio::fs::read_dir("/Volumes")
        .await
        .map_err(|e| error(e.to_string()))?;
    let mut result = Vec::new();
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|e| error(e.to_string()))?
    {
        if !entry
            .file_type()
            .await
            .is_ok_and(|t| t.is_dir() && !t.is_symlink())
        {
            continue;
        }
        let output = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::process::Command::new("/usr/sbin/diskutil")
                .args(["info", "-plist"])
                .arg(entry.path())
                .kill_on_drop(true)
                .output(),
        )
        .await
        .map_err(|_| error("macOS disk discovery timed out. Close disk utilities and retry."))?
        .map_err(|e| error(e.to_string()))?;
        if output.status.success()
            && output.stdout.len() <= 128 * 1024
            && let Some(volume) = mac_volume(entry.path(), &output.stdout)
        {
            result.push(volume);
        }
    }
    Ok(result)
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn platform_volumes() -> Result<Vec<Volume>, HostError> {
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn linux_checks_fat_mount_roots_writability_and_escaped_spaces() {
        let good = "123 40 8:17 / /media/user/CATS\\040GS rw,nosuid - vfat /dev/sdb1 rw";
        let (volume, number) = linux_mount(good).unwrap();
        assert_eq!(volume.root, PathBuf::from("/media/user/CATS GS"));
        assert_eq!(number, "8:17");
        assert!(volume.writable);
        for readonly in [
            good.replace("rw,nosuid", "ro,nosuid"),
            good.replace("sdb1 rw", "sdb1 ro"),
        ] {
            assert!(!linux_mount(&readonly).unwrap().0.writable);
        }
        for bad in [
            good.replace("vfat", "ext4"),
            good.replace("/ /media", "/folder /media"),
            good.replace("/dev/sdb1", "tmpfs"),
            good.replace("\\040", "\\999"),
        ] {
            assert!(linux_mount(&bad).is_none());
        }
        assert_ne!(
            linux_mount(good).unwrap().0.identity,
            linux_mount(&good.replacen("123", "124", 1))
                .unwrap()
                .0
                .identity
        );
    }
    fn mac_xml(fields: &str) -> String {
        format!(
            r#"<?xml version="1.0"?><plist version="1.0"><dict>
            <key>BusProtocol</key><string>USB</string>
            <key>FilesystemType</key><string>msdos</string>
            <key>MountPoint</key><string>/Volumes/CATS</string>
            <key>DeviceIdentifier</key><string>disk3s1</string>
            {fields}</dict></plist>"#
        )
    }

    #[test]
    fn macos_checks_usb_fat_mount_roots_and_writability() {
        let xml = mac_xml("<key>Writable</key><true/>");
        let root = PathBuf::from("/Volumes/CATS");
        for flags in [
            "<key>Writable</key><true/>",
            "<key>WritableVolume</key><true/>",
            "<key>ReadOnlyVolume</key><false/>",
        ] {
            assert!(
                mac_volume(root.clone(), mac_xml(flags).as_bytes())
                    .unwrap()
                    .writable
            );
        }
        for flags in [
            "",
            "<key>Writable</key><false/>",
            "<key>Writable</key><true/><key>ReadOnlyVolume</key><true/>",
            "<key>Writable</key><true/><key>WritableVolume</key><false/>",
            "<key>WritableVolume</key><true/><key>ReadOnlyMedia</key><true/>",
            "<key>WritableMedia</key><false/><key>ReadOnlyVolume</key><false/>",
        ] {
            assert!(
                !mac_volume(root.clone(), mac_xml(flags).as_bytes())
                    .unwrap()
                    .writable
            );
        }
        for invalid in [
            xml.replace("USB", "PCI-Express"),
            xml.replace("msdos", "apfs"),
            xml.replace("disk3s1", ""),
            xml.replace("DeviceIdentifier", "Other"),
        ] {
            assert!(mac_volume(root.clone(), invalid.as_bytes()).is_none());
        }
        assert!(mac_volume(root.join("folder"), xml.as_bytes()).is_none());
    }

    #[test]
    fn macos_optional_uuid_is_not_a_usb_transition() {
        let parse = |data: &str| mac_volume("/Volumes/CATS".into(), data.as_bytes()).unwrap();
        let before = parse(&mac_xml("<key>Writable</key><false/>"));
        let xml = mac_xml("<key>Writable</key><true/><key>VolumeUUID</key><string>ABC</string>");
        let after = parse(&xml);
        assert!(before.same_mount(&after));
        assert!(after.same_mount(&before));
        assert_ne!(after, parse(&mac_xml("<key>Writable</key><true/>")));
        assert!(!after.same_mount(&parse(&xml.replace("ABC", "DEF"))));
        assert!(!before.same_mount(&parse(&xml.replace("disk3s1", "disk4s1"))));
        let mut recovery = after;
        recovery.root = "/Volumes/SAOLA1RBOOT".into();
        assert!(!before.same_mount(&recovery));
    }
}
