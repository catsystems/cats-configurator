//! Match the selected GS serial and storage interfaces by their physical USB
//! parent. A drive label or version.json alone is not proof of ownership.
use super::{HostError, Volume, error, linux_mount};
use dbus::{arg, blocking::Connection, blocking::stdintf::org_freedesktop_dbus::Properties};
use std::{
    fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(PartialEq, Eq)]
pub(super) struct Mount {
    pub volume: Volume,
    usb: PathBuf,
    block: PathBuf,
}

fn usb_parent(device: &Path) -> Option<&Path> {
    device
        .ancestors()
        .find(|path| path.join("idVendor").is_file() && path.join("idProduct").is_file())
}

pub(super) fn mounts() -> Result<Vec<Mount>, HostError> {
    let mounts = fs::read_to_string("/proc/self/mountinfo").map_err(|e| error(e.to_string()))?;
    Ok(mounts
        .lines()
        .filter_map(linux_mount)
        .filter_map(|(mut volume, number)| {
            let block = fs::canonicalize(format!("/sys/dev/block/{number}")).ok()?;
            let usb = usb_parent(&block)?.to_owned();
            volume.identity.push_str(&format!(":{}", usb.display()));
            Some(Mount { volume, usb, block })
        })
        .collect())
}

fn drive_busy() -> HostError {
    HostError::new(
        "gs_usb_busy",
        "Close files on the Ground Station drive and select Retry update. If needed, unmount the drive in your file manager and leave USB connected.",
    )
}

fn writable_mount(usb: &Path, mounts: Vec<Mount>) -> Result<Option<Mount>, HostError> {
    let mut matching = mounts
        .into_iter()
        .filter(|m| m.usb == usb && m.volume.writable);
    let first = matching.next();
    if matching.next().is_some() {
        return Err(drive_busy());
    }
    Ok(first)
}

fn release(port: &str) -> Result<(), HostError> {
    let tty = Path::new(port).file_name().ok_or_else(drive_busy)?;
    let path = fs::canonicalize(Path::new("/sys/class/tty").join(tty).join("device"))
        .map_err(|_| drive_busy())?;
    let usb = usb_parent(&path).ok_or_else(drive_busy)?;
    let id = |key: &str| fs::read_to_string(usb.join(key)).unwrap_or_default();
    if id("idVendor").trim() != "239a" || id("idProduct").trim() != "80ab" {
        return Err(HostError::new(
            "gs_usb_unavailable",
            "The Ground Station connection changed.",
        ));
    }
    let current = || writable_mount(usb, mounts()?);
    let Some(mount) = current()? else {
        return Ok(());
    };

    // Request a normal unmount only. Ejecting or powering off the device
    // would remove the runtime DFU interface that must receive DETACH.
    let name = mount
        .block
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| n.bytes().all(|b| b.is_ascii_alphanumeric()))
        .ok_or_else(drive_busy)?;
    let system = Connection::new_system().map_err(|_| drive_busy())?;
    let proxy = system.with_proxy(
        "org.freedesktop.UDisks2",
        format!("/org/freedesktop/UDisks2/block_devices/{name}"),
        Duration::from_secs(10),
    );
    let number: u64 = proxy
        .get("org.freedesktop.UDisks2.Block", "DeviceNumber")
        .map_err(|_| drive_busy())?;
    let root = fs::symlink_metadata(&mount.volume.root).map_err(|_| drive_busy())?;
    if !root.is_dir() || root.dev() != number || current()?.as_ref() != Some(&mount) {
        return Err(drive_busy());
    }
    let mut options = arg::PropMap::new();
    options.insert(
        "auth.no_user_interaction".into(),
        arg::Variant(Box::new(true)),
    );
    let _: () = proxy
        .method_call("org.freedesktop.UDisks2.Filesystem", "Unmount", (options,))
        .map_err(|_| drive_busy())?;
    if current()?.is_some() {
        return Err(drive_busy());
    }
    Ok(())
}

pub async fn unmount_gs(port: &str) -> Result<(), HostError> {
    let port = port.to_owned();
    tokio::task::spawn_blocking(move || release(&port))
        .await
        .map_err(|_| drive_busy())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mount(usb: &str, writable: bool) -> Mount {
        Mount {
            volume: Volume {
                root: "/media/CATS GS".into(),
                identity: "123".into(),
                writable,
            },
            usb: usb.into(),
            block: format!("{usb}/block/sdb").into(),
        }
    }

    #[test]
    fn only_releases_writable_storage_on_the_selected_usb_device() {
        let usb = Path::new("/sys/devices/3-3");
        let other = mount("/sys/devices/3-30", true);
        let selected = mount("/sys/devices/3-3", true);
        let found = writable_mount(usb, vec![other, selected]).unwrap().unwrap();
        assert_eq!(found.usb, usb);
        assert!(writable_mount(usb, vec![]).unwrap().is_none());
        assert!(
            writable_mount(usb, vec![mount("/sys/devices/3-3", false)])
                .unwrap()
                .is_none()
        );
        assert!(
            writable_mount(usb, vec![mount("/sys/devices/3-30", true)])
                .unwrap()
                .is_none()
        );
        assert!(
            writable_mount(usb, vec![found, mount("/sys/devices/3-3", true)])
                .is_err_and(|err| err.code == "gs_usb_busy")
        );
    }
}
