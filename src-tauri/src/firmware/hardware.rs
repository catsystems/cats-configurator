use std::{
    io::{self, Write},
    path::Path,
    time::Duration,
};

use nusb::transfer::{ControlOut, ControlType, Recipient, TransferError};

use super::{assets::hash, telemetry, volumes};
use crate::{error::HostError, serial::SerialPortSummary};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecoveryDrive {
    pub volume: volumes::Volume,
    info_hash: String,
    application_bytes: Option<usize>,
}

impl RecoveryDrive {
    // A read-only remount or an unreadable INFO_UF2.TXT during reset does
    // not establish a disconnect. Use the OS mount identity for that.
    pub fn same_mount(&self, volume: &volumes::Volume) -> bool {
        self.volume.same_mount(volume)
    }
}

pub fn gs_port(port: &SerialPortSummary) -> bool {
    port.vendor_id.as_deref() == Some("239A") && port.product_id.as_deref() == Some("80AB")
}
// GS 1.0.1 and 1.1.0 predate version.json and used the one-word USB name.
const LEGACY_GS_PRODUCT: &str = "CATS Groundstation";

pub fn legacy_gs(port: &SerialPortSummary) -> bool {
    gs_port(port) && port.friendly_name.as_deref() == Some(LEGACY_GS_PRODUCT)
}

pub fn vega_port(port: &SerialPortSummary) -> bool {
    port.vendor_id.as_deref() == Some("CAFE") && port.product_id.as_deref() == Some("4003")
}
pub fn same_port(a: &SerialPortSummary, b: &SerialPortSummary) -> bool {
    a.vendor_id == b.vendor_id
        && a.product_id == b.product_id
        && match (&a.serial_number, &b.serial_number) {
            (Some(a), Some(b)) if !a.is_empty() && !b.is_empty() => a == b,
            _ => a.path == b.path,
        }
}

pub fn small_file(path: &Path) -> Option<String> {
    let info = std::fs::symlink_metadata(path).ok()?;
    if !info.is_file() || info.file_type().is_symlink() || info.len() > 4096 {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn recovery_info(text: &str) -> bool {
    // These are the WROOM/WROVER identities in the pinned TinyUF2 bootloaders
    // shipped by cats-embedded. An unrelated ESP32-S2 board is not a GS target.
    let mut board_ids = text
        .lines()
        .filter_map(|line| line.trim().strip_prefix("Board-ID:").map(str::trim));
    text.lines()
        .any(|line| line.trim().starts_with("TinyUF2 Bootloader"))
        && matches!(
            board_ids.next(),
            Some("ESP32S2-Saola1M-v1.2" | "ESP32S2-Saola1R-v1.2")
        )
        && board_ids.next().is_none()
}

// TinyUF2 0.35.0 reports the size of OTA_0 in INFO_UF2.TXT. Older
// Saola builds (including 0.10.2) omit it. The FAT disk is synthetic.
fn application_bytes(text: &str) -> Option<usize> {
    let size = text
        .lines()
        .find_map(|line| line.trim().strip_prefix("Flash Size:"))?;
    let hex = size.trim().strip_prefix("0x")?.split_whitespace().next()?;
    usize::from_str_radix(hex, 16).ok().filter(|&size| size > 0)
}

pub async fn recovery_drives() -> Result<Vec<RecoveryDrive>, HostError> {
    Ok(volumes::mounted()
        .await?
        .into_iter()
        .filter(|volume| volume.writable)
        .filter_map(|volume| {
            let text = small_file(&volume.root.join("INFO_UF2.TXT"))?;
            recovery_info(&text).then(|| RecoveryDrive {
                volume,
                info_hash: hash(text.as_bytes()),
                application_bytes: application_bytes(&text),
            })
        })
        .collect())
}

pub async fn read_gs_drive() -> Result<Option<telemetry::Drive>, HostError> {
    let count = crate::serial::SerialManager::list()?
        .iter()
        .filter(|port| gs_port(port))
        .count();
    let drives = telemetry::readable_drives().await?;
    Ok(select_gs_drive(&drives, count)?.cloned())
}

pub fn select_gs_drive(
    drives: &[telemetry::Drive],
    gs_count: usize,
) -> Result<Option<&telemetry::Drive>, HostError> {
    if gs_count > 1 || drives.len() > 1 {
        return Err(HostError::new(
            "firmware_ambiguous",
            "Connect only the intended Ground Station and its USB drive to check version.json.",
        ));
    }
    Ok(if gs_count == 1 { drives.first() } else { None })
}

fn gs_usb_error(error: nusb::Error) -> HostError {
    use nusb::ErrorKind;
    match error.kind() {
        ErrorKind::PermissionDenied if cfg!(target_os = "linux") => HostError::new(
            "gs_usb_permission_denied",
            "Linux denied USB access. Complete the USB access setup, reconnect the Ground Station, then select Retry update.",
        ),
        ErrorKind::PermissionDenied => HostError::new(
            "gs_usb_access",
            format!("Allow access to the Ground Station USB interface and retry ({error})."),
        ),
        ErrorKind::Busy => HostError::new(
            "gs_usb_busy",
            "The Ground Station update interface is busy. Close other USB tools and select Retry update.",
        ),
        _ => HostError::new(
            "gs_usb_unavailable",
            format!("Could not open the Ground Station update interface ({error})."),
        ),
    }
}

fn gs_driver_error(error: nusb::Error) -> HostError {
    // A failed enumeration or descriptor read says nothing about DFU support.
    // Only ask for a restart on the GS after identifying the intended device.
    if error.kind() == nusb::ErrorKind::Unsupported {
        HostError::new(
            "gs_dfu_unsupported",
            "The USB driver cannot restart this Ground Station automatically.",
        )
    } else {
        gs_usb_error(error)
    }
}

fn gs_identity_matches(
    port_serial: Option<&str>,
    usb_serial: Option<&str>,
    product: Option<&str>,
) -> bool {
    match (
        port_serial.filter(|s| !s.is_empty()),
        usb_serial.filter(|s| !s.is_empty()),
    ) {
        (Some(port), Some(usb)) => port == usb,
        // Some systems omit the serial on the CDC endpoint. This fallback is
        // only for a single GS port and a single USB device with the GS IDs.
        _ => matches!(product, Some("CATS Ground Station" | LEGACY_GS_PRODUCT)),
    }
}

#[cfg(windows)]
mod windows_dfu;

enum GsRuntime {
    Native(nusb::Interface),
    #[cfg(windows)]
    Libusb(windows_dfu::Runtime),
    OnDevice(HostError),
}

async fn open_gs_runtime(
    port: &SerialPortSummary,
) -> Result<(nusb::DeviceInfo, GsRuntime), HostError> {
    let mut devices = nusb::list_devices()
        .await
        .map_err(gs_usb_error)?
        .filter(|d| d.vendor_id() == 0x239a && d.product_id() == 0x80ab);
    let info = devices.next().ok_or_else(|| {
        HostError::new(
            "gs_usb_unavailable",
            "The Ground Station USB device is not available.",
        )
    })?;
    if devices.next().is_some() {
        return Err(HostError::new(
            "firmware_ambiguous",
            "More than one Ground Station USB device is connected.",
        ));
    }

    // A descriptor missing from the OS cache may still be readable over USB.
    let serial = info
        .get_serial_number_string()
        .await
        .map_err(gs_usb_error)?;
    let expected = port.serial_number.as_deref();
    let product =
        if expected.is_none_or(str::is_empty) || serial.as_deref().is_none_or(str::is_empty) {
            info.get_product_string().await.map_err(gs_usb_error)?
        } else {
            None
        };
    if !gs_identity_matches(expected, serial.as_deref(), product.as_deref()) {
        return Err(HostError::new(
            "firmware_ambiguous",
            "The USB device could not be matched to the selected Ground Station.",
        ));
    }
    // Keep the exact USB parent for storage matching, even when this
    // station requires the user to initiate the restart on its screen.
    let runtime = match claim_gs_interface(info.clone(), serial).await {
        Err(e) if e.code == "gs_dfu_unsupported" => GsRuntime::OnDevice(e),
        other => other?,
    };
    Ok((info, runtime))
}

async fn claim_gs_interface(
    info: nusb::DeviceInfo,
    _serial: Option<String>,
) -> Result<GsRuntime, HostError> {
    let device = info.open().await.map_err(gs_driver_error)?;
    let config = device
        .active_configuration()
        .map_err(|e| gs_usb_error(e.into()))?;
    let mut interfaces = config
        .interface_alt_settings()
        .filter(|alt| (alt.class(), alt.subclass(), alt.protocol()) == (0xfe, 1, 1))
        .map(|alt| alt.interface_number());
    let number = interfaces.next().ok_or_else(|| {
        HostError::new(
            "gs_dfu_unsupported",
            "Automatic USB restart is unavailable on this Ground Station.",
        )
    })?;
    if interfaces.next().is_some() {
        return Err(HostError::new(
            "firmware_ambiguous",
            "Multiple Ground Station runtime DFU interfaces were found.",
        ));
    }
    match device.claim_interface(number).await {
        Ok(interface) => Ok(GsRuntime::Native(interface)),
        // Only fall back before a detach, on an explicitly unsupported driver.
        // Never bypass an access error, busy interface or identity mismatch.
        #[cfg(windows)]
        Err(error) if error.kind() == nusb::ErrorKind::Unsupported => {
            tokio::task::spawn_blocking(move || {
                windows_dfu::open(&info, _serial.as_deref(), number)
            })
            .await
            .map_err(|e| HostError::new("gs_usb_unavailable", e.to_string()))?
            .map(GsRuntime::Libusb)
        }
        Err(error) => Err(gs_driver_error(error)),
    }
}

pub struct GsRestart {
    pub reply: Result<Option<TransferError>, HostError>,
    // Keep the lock until the USB transition finishes, including when
    // waiting for an on-device restart. Closing early allows a remount.
    #[cfg(windows)]
    _volume: Option<std::fs::File>,
}

pub async fn enter_gs(port: &SerialPortSummary) -> Result<GsRestart, HostError> {
    // Retry transient enumeration/claim failures only. Never send a second
    // detach when the first may already have reset the device.
    let mut retries = 4;
    let (_device, runtime) = loop {
        match open_gs_runtime(port).await {
            Err(e) if retries > 0 && matches!(e.code, "gs_usb_unavailable" | "gs_usb_busy") => {
                retries -= 1;
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            result => break result?,
        }
    };
    // A failed unmount must never become a manual restart prompt.
    #[cfg(target_os = "linux")]
    volumes::unmount_gs(&port.path).await?;
    #[cfg(target_os = "macos")]
    volumes::unmount_gs(_device.registry_entry_id()).await?;
    #[cfg(windows)]
    let volume = volumes::unmount_gs(_device.instance_id().to_owned()).await?;

    let reply = match runtime {
        GsRuntime::OnDevice(error) => Err(error),
        GsRuntime::Native(interface) => Ok(detach_gs(interface).await),
        #[cfg(windows)]
        GsRuntime::Libusb(runtime) => {
            // Once submitted, even a failed reply must go through the normal
            // USB transition checks, never a second restart request.
            Ok(tokio::task::spawn_blocking(move || runtime.detach())
                .await
                .unwrap_or(Some(TransferError::Fault)))
        }
    };
    Ok(GsRestart {
        reply,
        #[cfg(windows)]
        _volume: volume,
    })
}

async fn detach_gs(interface: nusb::Interface) -> Option<TransferError> {
    let result = interface
        .control_out(
            ControlOut {
                control_type: ControlType::Class,
                recipient: Recipient::Interface,
                request: 0, // DFU_DETACH invokes the GS 0x11F2 TinyUF2 reset hint.
                value: 700,
                index: interface.interface_number().into(),
                data: &[],
            },
            Duration::from_secs(5),
        )
        .await;
    // ESP restart can race the status packet. Preserve the USB error for
    // diagnostics if the application stays connected, then observe the bus.
    result.err()
}

pub fn gs_recovery_target(
    before: &[volumes::Volume],
    drives: Vec<RecoveryDrive>,
    application_present: bool,
    detach_error: Option<TransferError>,
    elapsed: Duration,
) -> Result<Option<RecoveryDrive>, HostError> {
    let mut new = drives
        .into_iter()
        .filter(|d| !before.iter().any(|old| d.same_mount(old)));
    let drive = new.next();
    if new.next().is_some() {
        return Err(HostError::new(
            "firmware_ambiguous",
            "Multiple new TinyUF2 drives appeared. No firmware was copied.",
        ));
    }
    if !application_present {
        if drive.is_some() {
            return Ok(drive);
        }
        if elapsed >= Duration::from_secs(45) {
            return Err(HostError::new(
                "gs_mount_timeout",
                "The Ground Station disconnected, but no compatible writable TinyUF2 drive appeared.",
            ));
        }
    } else if let Some(error) = detach_error
        && error != TransferError::Disconnected
        && elapsed >= Duration::from_secs(5)
    {
        if error == TransferError::Stall {
            return Err(HostError::new(
                "gs_dfu_unsupported",
                "The Ground Station did not accept the automatic USB restart.",
            ));
        }
        return Err(HostError::new(
            "gs_restart_failed",
            format!(
                "The Ground Station stayed in application mode after the USB restart request ({error})."
            ),
        ));
    } else if elapsed >= Duration::from_secs(30) {
        return Err(HostError::new(
            "gs_restart_failed",
            "The Ground Station did not leave application mode after the USB restart request.",
        ));
    }
    Ok(None)
}

fn check_uf2_capacity(drive: &RecoveryDrive, file_bytes: usize) -> Result<(), HostError> {
    // Each validated 512-byte UF2 block carries 256 application bytes.
    let payload = file_bytes / 2;
    if let Some(capacity) = drive.application_bytes
        && payload > capacity
    {
        return Err(HostError::new(
            "gs_image_too_large",
            format!(
                "The firmware needs {payload} bytes. This Ground Station reports only {capacity} bytes of application space."
            ),
        ));
    }
    Ok(())
}

fn validate_copy_target(
    expected: &RecoveryDrive,
    drives: &[RecoveryDrive],
    application_present: bool,
    metadata_present: bool,
) -> Result<(), HostError> {
    // GS units can share a serial number. An existing application port
    // or version.json could otherwise satisfy the post-restart check.
    if application_present || metadata_present || drives.len() > 1 {
        return Err(HostError::new(
            "firmware_ambiguous",
            "Disconnect other Ground Stations and USB drives containing Ground Station metadata before updating.",
        ));
    }
    if drives.first() != Some(expected) {
        return Err(HostError::new(
            "gs_drive_changed",
            "The selected recovery drive is no longer present.",
        ));
    }
    Ok(())
}

async fn check_copy_target(drive: &RecoveryDrive) -> Result<(), HostError> {
    let ports = super::gs_scan(async || crate::serial::SerialManager::list()).await?;
    let metadata = super::gs_scan(telemetry::readable_drives).await?;
    let drives = super::gs_scan(recovery_drives).await?;
    validate_copy_target(
        drive,
        &drives,
        ports.iter().any(gs_port),
        !metadata.is_empty(),
    )
}

pub async fn copy_uf2(drive: &RecoveryDrive, bytes: Vec<u8>) -> Result<(), HostError> {
    check_uf2_capacity(drive, bytes.len())?;
    check_copy_target(drive).await?;
    let destination = drive.volume.root.join("NEW.UF2");
    if std::fs::symlink_metadata(&destination)
        .is_ok_and(|m| !m.is_file() || m.file_type().is_symlink())
    {
        return Err(HostError::new("gs_copy", "Unsafe recovery destination."));
    }
    let mut options = tokio::fs::OpenOptions::new();
    options.write(true).create(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW);
    #[cfg(windows)]
    options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    let output = options.open(destination).await.map_err(copy_error)?;
    let metadata = output.metadata().await.map_err(copy_error)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err(HostError::new(
                "gs_copy",
                "Recovery destination is a reparse point.",
            ));
        }
    }
    if !metadata.is_file() {
        return Err(HostError::new(
            "gs_drive_changed",
            "Recovery volume changed before writing.",
        ));
    }
    check_copy_target(drive).await?;
    output.set_len(0).await.map_err(copy_error)?;
    // Tokio can report a buffered write before the OS completes it. Use an
    // unbuffered file on a blocking worker to keep write errors separate from sync.
    let mut output = output.into_std().await;
    tokio::task::spawn_blocking(move || write_and_sync(&mut output, &bytes, |file| file.sync_all()))
        .await
        .map_err(copy_error)?
}

fn write_and_sync<W: Write>(
    output: &mut W,
    bytes: &[u8],
    sync: impl FnOnce(&mut W) -> io::Result<()>,
) -> Result<(), HostError> {
    output
        .write_all(bytes)
        .map_err(|error| HostError::new("gs_copy", format!("Writing NEW.UF2 failed: {error}.")))?;
    uf2_finalization(sync(output))
}

#[cfg(windows)]
const UF2_DISCONNECT_ERRORS: &[i32] = &[433, 1167];
#[cfg(target_os = "linux")]
const UF2_DISCONNECT_ERRORS: &[i32] = &[libc::EIO, libc::ENODEV];
#[cfg(target_os = "macos")]
const UF2_DISCONNECT_ERRORS: &[i32] = &[libc::ENXIO];
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
const UF2_DISCONNECT_ERRORS: &[i32] = &[];

fn uf2_finalization(result: io::Result<()>) -> Result<(), HostError> {
    match result {
        Ok(()) => Ok(()),
        // TinyUF2 may remove the drive before the host finishes syncing.
        // The caller still requires the drive to disappear and the restarted
        // device to report the selected version.
        Err(error)
            if error
                .raw_os_error()
                .is_some_and(|code| UF2_DISCONNECT_ERRORS.contains(&code)) =>
        {
            Ok(())
        }
        Err(error) => Err(copy_error(error)),
    }
}
fn copy_error(e: impl std::fmt::Display) -> HostError {
    HostError::new(
        "gs_copy",
        format!("The firmware copy did not finish ({e})."),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gs_runtime_identity_requires_positive_evidence_and_never_overrides_a_conflict() {
        let product = Some("CATS Ground Station");
        assert!(gs_identity_matches(Some("0"), Some("0"), None));
        assert!(gs_identity_matches(None, Some("0"), product));
        assert!(gs_identity_matches(Some(""), None, product));
        assert!(!gs_identity_matches(Some("1"), Some("0"), product));
        assert!(!gs_identity_matches(None, Some("0"), Some("ESP32")));
        assert!(!gs_identity_matches(None, None, None));
        let older = Some("CATS Groundstation");
        assert!(gs_identity_matches(None, Some("0"), older));
        assert!(!gs_identity_matches(Some("1"), Some("0"), older));
        assert!(!gs_identity_matches(
            None,
            None,
            Some("CATS Groundstation Pro")
        ));
    }

    fn recovery(name: &str) -> RecoveryDrive {
        RecoveryDrive {
            volume: volumes::Volume {
                root: name.into(),
                identity: name.into(),
                writable: true,
            },
            info_hash: "INFO_UF2.TXT".into(),
            application_bytes: None,
        }
    }

    #[test]
    fn changing_recovery_metadata_does_not_count_as_a_usb_transition() {
        let old = recovery("SAOLA1RBOOT");
        let mut updated = old.clone();
        updated.info_hash = "other".into();
        assert_ne!(old, updated); // A write would fail the identity recheck.
        assert!(
            gs_recovery_target(
                std::slice::from_ref(&old.volume),
                vec![updated.clone()],
                false,
                None,
                Duration::ZERO
            )
            .unwrap()
            .is_none()
        );
        updated.volume.writable = false;
        assert!(old.same_mount(&updated.volume));
        updated.volume.identity = "new mount".into();
        assert!(!old.same_mount(&updated.volume));
    }

    #[test]
    fn an_existing_mount_cannot_become_the_target_by_becoming_writable() {
        let drive = recovery("E:");
        let mut before = drive.volume.clone();
        before.writable = false;
        assert!(
            gs_recovery_target(&[before], vec![drive], false, None, Duration::ZERO)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn a_reused_drive_letter_with_new_mount_identity_is_eligible() {
        let drive = recovery("E:");
        let mut before = drive.volume.clone();
        before.identity = "E:12345678".into();
        assert_eq!(
            gs_recovery_target(&[before], vec![drive.clone()], false, None, Duration::ZERO)
                .unwrap(),
            Some(drive)
        );
    }

    #[test]
    fn copying_requires_one_recovery_drive_and_no_preexisting_application_or_metadata() {
        let drive = recovery("SAOLA1RBOOT");
        let one = std::slice::from_ref(&drive);
        validate_copy_target(&drive, one, false, false).unwrap();
        for (port, metadata) in [(true, false), (false, true), (true, true)] {
            let err = validate_copy_target(&drive, one, port, metadata).unwrap_err();
            assert_eq!(err.code, "firmware_ambiguous");
        }
        let both = [drive.clone(), recovery("SAOLA1MBOOT")];
        assert_eq!(
            validate_copy_target(&drive, &both, false, false)
                .unwrap_err()
                .code,
            "firmware_ambiguous"
        );
        for changed in [&both[1..], &both[..0]] {
            assert_eq!(
                validate_copy_target(&drive, changed, false, false)
                    .unwrap_err()
                    .code,
                "gs_drive_changed"
            );
        }
    }

    #[test]
    fn a_lost_detach_reply_can_still_reach_one_new_recovery_drive() {
        let old = recovery("old");
        let new = recovery("new");
        let before = std::slice::from_ref(&old.volume);
        for reply in [
            None,
            Some(TransferError::Disconnected),
            Some(TransferError::Fault),
            Some(TransferError::Cancelled),
            Some(TransferError::Stall),
            Some(TransferError::Unknown(71)),
        ] {
            // The application must leave even if a drive has already appeared.
            assert!(
                gs_recovery_target(
                    before,
                    vec![new.clone()],
                    true,
                    reply,
                    Duration::from_secs(1)
                )
                .unwrap()
                .is_none()
            );
            // A late mount is independent of the USB request's status packet.
            assert!(
                gs_recovery_target(
                    before,
                    vec![old.clone()],
                    false,
                    reply,
                    Duration::from_secs(35)
                )
                .unwrap()
                .is_none()
            );
            assert_eq!(
                gs_recovery_target(
                    before,
                    vec![old.clone(), new.clone()],
                    false,
                    reply,
                    Duration::from_secs(36)
                )
                .unwrap(),
                Some(new.clone())
            );
        }
    }

    #[test]
    fn gs_restart_failure_mount_timeout_and_ambiguous_drives_are_distinct() {
        for (present, reply, code) in [
            (false, None, "gs_mount_timeout"),
            (false, Some(TransferError::Fault), "gs_mount_timeout"),
            (true, None, "gs_restart_failed"),
            (true, Some(TransferError::Fault), "gs_restart_failed"),
            (true, Some(TransferError::Stall), "gs_dfu_unsupported"),
        ] {
            let err = gs_recovery_target(&[], vec![], present, reply, Duration::from_secs(45))
                .unwrap_err();
            assert_eq!(err.code, code);
        }
        let drives = vec![recovery("one"), recovery("two")];
        let err = gs_recovery_target(&[], drives, false, None, Duration::ZERO).unwrap_err();
        assert_eq!(err.code, "firmware_ambiguous");
    }

    #[test]
    fn version_json_requires_one_ground_station_and_one_metadata_volume() {
        let drive = telemetry::Drive {
            volume: super::super::volumes::Volume {
                root: "CATS GS".into(),
                identity: "mount".into(),
                writable: false,
            },
            versions: telemetry::Versions {
                ground_station: "1.3.0".into(),
                telemetry_1: None,
                telemetry_2: None,
            },
        };
        let one = std::slice::from_ref(&drive);
        assert_eq!(select_gs_drive(one, 1).unwrap(), Some(&drive));
        assert!(select_gs_drive(one, 0).unwrap().is_none());
        assert!(select_gs_drive(&[], 1).unwrap().is_none());
        assert!(select_gs_drive(one, 2).is_err());
        assert!(select_gs_drive(&[drive.clone(), drive], 1).is_err());
    }

    #[tokio::test]
    #[ignore = "read-only Ground Station version.json check; requires connected GS USB drive"]
    async fn gs_version_json_read_only() {
        for attempt in 1..=3 {
            let version = read_gs_drive()
                .await
                .unwrap()
                .map(|d| d.versions.ground_station);
            assert!(version.is_some(), "Mount the Ground Station USB drive");
            println!("GS version.json check {attempt}: {version:?}");
        }
    }

    #[tokio::test]
    #[ignore = "opens the single GS runtime interface without issuing a restart"]
    async fn gs_restart_preflight_read_only() {
        let ports: Vec<_> = crate::serial::SerialManager::list()
            .unwrap()
            .into_iter()
            .filter(gs_port)
            .collect();
        assert_eq!(ports.len(), 1, "Connect one Ground Station");
        // Only open the runtime interface. Never send DFU_DETACH in this probe.
        match open_gs_runtime(&ports[0]).await {
            Ok((_, GsRuntime::Native(interface))) => println!(
                "Runtime DFU interface {} opened. No restart requested.",
                interface.interface_number()
            ),
            #[cfg(windows)]
            Ok((_, GsRuntime::Libusb(_))) => {
                println!("Windows libusb runtime DFU interface opened. No restart requested.")
            }
            Ok((_, GsRuntime::OnDevice(e))) => {
                println!("On-device restart required: {}", e.message)
            }
            Err(e) => panic!("Cannot prepare the GS update: {} ({})", e.message, e.code),
        }
    }

    struct CopySink {
        bytes: Vec<u8>,
        fail_write: bool,
        fail_sync: bool,
        synced: bool,
        error_code: Option<i32>,
    }

    impl CopySink {
        fn error(&self, message: &str) -> io::Error {
            self.error_code
                .map(io::Error::from_raw_os_error)
                .unwrap_or_else(|| io::Error::other(message))
        }

        fn sync(&mut self) -> io::Result<()> {
            self.synced = true;
            if self.fail_sync {
                return Err(self.error("sync failed"));
            }
            Ok(())
        }
    }

    impl Write for CopySink {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if self.fail_write && !self.bytes.is_empty() {
                return Err(self.error("device disconnected"));
            }
            let count = bytes.len().min(19); // Exercise short successful writes too.
            self.bytes.extend_from_slice(&bytes[..count]);
            Ok(count)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn uf2_copy_propagates_partial_write_and_sync_failures() {
        let bytes = vec![0xa5; 512];
        for (fail_write, fail_sync) in [(false, false), (true, false), (false, true)] {
            let mut sink = CopySink {
                bytes: Vec::new(),
                fail_write,
                fail_sync,
                synced: false,
                error_code: None,
            };
            let result = write_and_sync(&mut sink, &bytes, CopySink::sync);
            if fail_write || fail_sync {
                assert_eq!(result.unwrap_err().code, "gs_copy");
            } else {
                result.unwrap();
            }
            assert_eq!(sink.synced, !fail_write);
            if !fail_write {
                assert_eq!(sink.bytes, bytes);
            }
        }
    }

    #[test]
    fn uf2_disconnect_during_partial_write_is_always_a_copy_failure() {
        for code in [5, 6, 19, 433, 1167] {
            let mut sink = CopySink {
                bytes: Vec::new(),
                fail_write: true,
                fail_sync: false,
                synced: false,
                error_code: Some(code),
            };
            let error = write_and_sync(&mut sink, &[0xa5; 512], CopySink::sync).unwrap_err();
            assert_eq!(error.code, "gs_copy");
            assert_eq!(sink.bytes.len(), 19);
            assert!(!sink.synced);
        }
    }

    #[test]
    fn uf2_disconnect_after_full_write_can_proceed_to_verification() {
        let bytes = [0xa5; 512];
        for code in [5, 6, 19, 433, 1167] {
            let mut sink = CopySink {
                bytes: Vec::new(),
                fail_write: false,
                fail_sync: true,
                synced: false,
                error_code: Some(code),
            };
            let result = write_and_sync(&mut sink, &bytes, CopySink::sync);
            assert_eq!(sink.bytes, bytes);
            assert!(sink.synced);
            if (cfg!(windows) && matches!(code, 433 | 1167))
                || (cfg!(target_os = "linux") && matches!(code, 5 | 19))
                || (cfg!(target_os = "macos") && code == 6)
            {
                result.unwrap();
            } else {
                assert_eq!(result.unwrap_err().code, "gs_copy");
            }
        }
    }

    #[test]
    fn uf2_sync_only_allows_platform_device_disappearance_errors() {
        uf2_finalization(Ok(())).unwrap();
        for code in [5, 6, 19, 28, 112, 433, 995, 1167] {
            let result = uf2_finalization(Err(io::Error::from_raw_os_error(code)));
            if (cfg!(windows) && matches!(code, 433 | 1167))
                || (cfg!(target_os = "linux") && matches!(code, 5 | 19))
                || (cfg!(target_os = "macos") && code == 6)
            {
                result.unwrap();
            } else {
                assert_eq!(result.unwrap_err().code, "gs_copy");
            }
        }
    }

    #[test]
    fn saola_info_accepts_both_modules_and_legacy_bootloaders_without_a_size() {
        for (board, module) in [("1M", "WROOM"), ("1R", "WROVER")] {
            let identity = format!(
                "Model: Espressif Saola {board} {module}\r\nBoard-ID: ESP32S2-Saola{board}-v1.2\r\n"
            );
            let older = format!(
                "TinyUF2 Bootloader 0.10.2 - tinyusb (0.12.0-203-ga4cfd1c69)\r\n{identity}"
            );
            let current = format!(
                "TinyUF2 Bootloader 0.35.0 - tinyusb (2a364ca27)\r\n{identity}Date: Oct 1 2026\r\nFlash Size: 0x00160000 bytes"
            );
            assert!(recovery_info(&older));
            assert!(recovery_info(&current));
            assert_eq!(application_bytes(&older), None);
            assert_eq!(
                application_bytes(&current),
                Some(super::super::assets::GS_IMAGE_LIMIT)
            );
        }
    }

    #[test]
    fn saola_capacity_is_checked_against_the_payload_before_opening_new_uf2() {
        let mut drive = recovery("/media/SAOLA1RBOOT 1");
        check_uf2_capacity(&drive, 1_254_912).unwrap();
        drive.application_bytes = application_bytes("Flash Size: 0x00100000 bytes");
        check_uf2_capacity(&drive, 1_254_912).unwrap();
        check_uf2_capacity(&drive, 2 * 0x10_0000).unwrap();
        let err = check_uf2_capacity(&drive, 2 * 0x10_0000 + 512).unwrap_err();
        assert_eq!(err.code, "gs_image_too_large");
        assert_eq!(application_bytes("Flash Size: unknown"), None);
    }

    #[test]
    fn bootloader_info_is_not_firmware_metadata() {
        assert!(recovery_info(
            "TinyUF2 Bootloader 0.35.0\nBoard-ID: ESP32S2-Saola1M-v1.2\n"
        ));
        assert!(recovery_info(
            "TinyUF2 Bootloader 0.35.0\r\nBoard-ID: ESP32S2-Saola1R-v1.2\r\n"
        ));
        assert!(!recovery_info("UF2 Bootloader\nBoard-ID: RP2040"));
        assert!(!recovery_info(
            "TinyUF2 Bootloader\nBoard-ID: ESP32S2-Feather"
        ));
        assert!(!recovery_info(
            "TinyUF2 Bootloader\nBoard-ID: ESP32S2-Saola1M-v1.2\nBoard-ID: other"
        ));
        assert!(!recovery_info(
            "TinyUF2 Bootloader\nBoard-ID: ESP32S2-Saola1M-v1.2-extra"
        ));
    }
}
