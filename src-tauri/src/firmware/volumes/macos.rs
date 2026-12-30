//! Resolve the mounted FAT volume through its IOKit parents. Only the USB
//! registry entry already matched by nusb can authorize an unmount.
use super::{HostError, Volume};

fn drive_busy() -> HostError {
    HostError::new(
        "gs_usb_busy",
        "Close files on the Ground Station drive and select Retry update. If needed, unmount the volume in Disk Utility and leave USB connected.",
    )
}

fn writable_mount(
    volumes: &[Volume],
    usb_id: u64,
    registry_path: impl Fn(&str) -> Result<Vec<u64>, HostError>,
) -> Result<Option<(&str, u64)>, HostError> {
    let mut selected = None;
    for volume in volumes.iter().filter(|v| v.writable) {
        // diskutil reports diskN for unpartitioned FAT or diskNsM for a slice.
        // Never pass a label, mount path or arbitrary argument to diskutil.
        let (disk, _) = volume.identity.split_once(':').ok_or_else(drive_busy)?;
        let numbers = disk.strip_prefix("disk").ok_or_else(drive_busy)?;
        if !numbers
            .split('s')
            .all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(drive_busy());
        }
        let path = registry_path(disk)?;
        let Some((&media, parents)) = path.split_first() else {
            return Err(drive_busy());
        };
        if parents.contains(&usb_id) && selected.replace((disk, media)).is_some() {
            return Err(drive_busy());
        }
    }
    Ok(selected)
}

#[cfg(target_os = "macos")]
fn registry_path(disk: &str) -> Result<Vec<u64>, HostError> {
    use std::ffi::{CString, c_char, c_void};

    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOBSDNameMatching(port: u32, options: u32, name: *const c_char) -> *mut c_void;
        fn IOServiceGetMatchingService(port: u32, matching: *mut c_void) -> u32;
        fn IORegistryEntryGetRegistryEntryID(entry: u32, id: *mut u64) -> i32;
        fn IORegistryEntryGetParentEntry(entry: u32, plane: *const c_char, parent: *mut u32)
        -> i32;
        fn IOObjectRelease(entry: u32) -> i32;
    }

    let name = CString::new(disk).map_err(|_| drive_busy())?;
    // Port 0 selects the default IOKit port. GetMatchingService consumes
    // the dictionary, including when the disk disappears during the lookup.
    let matching = unsafe { IOBSDNameMatching(0, 0, name.as_ptr()) };
    if matching.is_null() {
        return Err(drive_busy());
    }
    let mut entry = unsafe { IOServiceGetMatchingService(0, matching) };
    let mut path = Vec::new();
    while entry != 0 {
        let mut id = 0;
        let mut parent = 0;
        // The service and each successfully returned parent are owned
        // references. Release the current one before every exit or advance.
        let found = unsafe { IORegistryEntryGetRegistryEntryID(entry, &mut id) } == 0;
        let has_parent = found
            && unsafe { IORegistryEntryGetParentEntry(entry, c"IOService".as_ptr(), &mut parent) }
                == 0;
        unsafe { IOObjectRelease(entry) };
        if !found {
            return Err(drive_busy());
        }
        path.push(id);
        if !has_parent {
            break;
        }
        entry = parent;
    }
    Ok(path)
}

#[cfg(target_os = "macos")]
pub async fn unmount_gs(usb_registry_id: u64) -> Result<(), HostError> {
    use std::time::Duration;
    let volumes = super::mounted().await?;
    let Some(target) = writable_mount(&volumes, usb_registry_id, registry_path)? else {
        return Ok(());
    };
    // BSD names can be reused. Recheck both the media and its USB parent
    // immediately before requesting a normal, single-volume unmount.
    let current = super::mounted().await?;
    if writable_mount(&current, usb_registry_id, registry_path)? != Some(target) {
        return Err(drive_busy());
    }
    let result = tokio::time::timeout(
        Duration::from_secs(15),
        tokio::process::Command::new("/usr/sbin/diskutil")
            .arg("unmount")
            .arg(format!("/dev/{}", target.0))
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| drive_busy())?
    .map_err(|_| drive_busy())?;
    if !result.status.success()
        || writable_mount(&super::mounted().await?, usb_registry_id, registry_path)?.is_some()
    {
        return Err(drive_busy());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn volume(disk: &str) -> Volume {
        Volume {
            root: "/Volumes/CATS GS".into(),
            identity: format!("{disk}:ABC"),
            writable: true,
        }
    }

    #[test]
    fn matches_the_selected_usb_parent_and_detects_reused_disk_names() {
        let lookup = |name: &str| match name {
            "disk3s1" => Ok(vec![11, 10, 7, 2]),
            "disk4" => Ok(vec![12, 8, 2]),
            _ => panic!("unexpected disk"),
        };
        let mounts = [volume("disk4"), volume("disk3s1")];
        let matched = writable_mount(&mounts, 7, lookup).unwrap();
        assert_eq!(matched, Some(("disk3s1", 11)));
        assert_eq!(
            writable_mount(&mounts, 8, lookup).unwrap(),
            Some(("disk4", 12))
        );
        assert!(writable_mount(&mounts, 9, lookup).unwrap().is_none());
        assert_ne!(
            writable_mount(&mounts[1..], 7, |_| Ok(vec![13, 10, 7, 2])).unwrap(),
            matched
        );
    }

    #[test]
    fn skips_absent_or_read_only_storage_and_rejects_ambiguous_or_invalid_disks() {
        let mut read_only = volume("disk3s1");
        read_only.writable = false;
        let skip = |_: &str| panic!("unexpected disk lookup");
        assert!(writable_mount(&[], 7, skip).unwrap().is_none());
        assert!(writable_mount(&[read_only], 7, skip).unwrap().is_none());
        let mounts = [volume("disk3s1"), volume("disk3s2")];
        assert!(writable_mount(&mounts, 7, |_| Ok(vec![11, 7])).is_err());
        assert!(writable_mount(&mounts, 7, |_| Ok(vec![])).is_err());
        for name in ["disk", "disk1s", "disk3/../disk1", "force", "/dev/disk0"] {
            assert!(writable_mount(&[volume(name)], 7, skip).is_err());
        }
    }
}
