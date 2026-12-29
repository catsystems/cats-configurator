//! Some Windows stations use libusb-win32 for the DFU interface. The
//! composite device is accessible to nusb, but claiming DFU requires WinUSB.
//! Only the runtime detach uses this fallback. TinyUF2 copies and verification
//! always use the same code as the other platforms.
use std::time::Duration;

use nusb::transfer::TransferError;
use rusb::{Context, DeviceHandle, Error, UsbContext};

use super::{HostError, LEGACY_GS_PRODUCT};

pub(super) struct Runtime {
    handle: DeviceHandle<Context>,
    number: u8,
}

fn driver_error(error: Error) -> HostError {
    match error {
        Error::Busy => HostError::new(
            "gs_usb_busy",
            "The Ground Station update interface is busy. Close other USB tools and select Retry update.",
        ),
        Error::Access => HostError::new(
            "gs_usb_access",
            "Allow access to the Ground Station USB interface and retry. If the driver cannot open it, use Settings → System → Update Firmware → Ground Station on the device, then select Check for updates and choose the recovery drive.",
        ),
        Error::NotSupported | Error::NotFound => HostError::new(
            "gs_dfu_unsupported",
            "The USB driver cannot restart this Ground Station automatically.",
        ),
        _ => HostError::new(
            "gs_usb_unavailable",
            format!("Cannot open the Ground Station update interface ({error})."),
        ),
    }
}

fn changed() -> HostError {
    HostError::new(
        "firmware_ambiguous",
        "The Ground Station or its update interface changed. Check the USB connection.",
    )
}

fn same_location(ports: &[u8], address: u8, actual: &[u8], actual_address: u8) -> bool {
    !ports.is_empty() && ports == actual && address == actual_address
}

pub(super) fn open(
    expected: &nusb::DeviceInfo,
    serial: Option<&str>,
    number: u8,
) -> Result<Runtime, HostError> {
    let context = Context::new().map_err(driver_error)?;
    let devices = context.devices().map_err(driver_error)?;
    let mut matching = devices.iter().filter_map(|dev| {
        let desc = dev.device_descriptor().ok()?;
        (desc.vendor_id() == expected.vendor_id() && desc.product_id() == expected.product_id())
            .then_some((dev, desc))
    });
    let (dev, desc) = matching
        .next()
        .ok_or_else(|| driver_error(Error::NoDevice))?;
    if matching.next().is_some()
        || !same_location(
            expected.port_chain(),
            expected.device_address(),
            &dev.port_numbers().map_err(driver_error)?,
            dev.address(),
        )
    {
        return Err(changed());
    }
    let config = dev.active_config_descriptor().map_err(driver_error)?;
    let runtime = config
        .interfaces()
        .flat_map(|i| i.descriptors())
        .filter(|d| (d.class_code(), d.sub_class_code(), d.protocol_code()) == (0xfe, 1, 1))
        .map(|d| d.interface_number());
    if !runtime.eq([number]) {
        return Err(changed());
    }
    let handle = dev.open().map_err(driver_error)?;
    let product = handle
        .read_product_string_ascii(&desc)
        .map_err(driver_error)?;
    if !matches!(product.as_str(), "CATS Ground Station" | LEGACY_GS_PRODUCT) {
        return Err(changed());
    }
    if let Some(serial) = serial.filter(|s| !s.is_empty())
        && handle
            .read_serial_number_string_ascii(&desc)
            .map_err(driver_error)?
            != serial
    {
        return Err(changed());
    }
    handle.claim_interface(number).map_err(driver_error)?;
    Ok(Runtime { handle, number })
}

fn transfer_error(error: Error) -> TransferError {
    match error {
        Error::NoDevice => TransferError::Disconnected,
        Error::Pipe => TransferError::Stall,
        Error::Interrupted | Error::Timeout => TransferError::Cancelled,
        _ => TransferError::Fault,
    }
}

impl Runtime {
    pub(super) fn detach(self) -> Option<TransferError> {
        let request = rusb::request_type(
            rusb::Direction::Out,
            rusb::RequestType::Class,
            rusb::Recipient::Interface,
        );
        // Same DFU_DETACH and timeout as the nusb path. Dropping the handle
        // releases the interface. Never reset the composite device or retry.
        self.handle
            .write_control(
                request,
                0,
                700,
                self.number.into(),
                &[],
                Duration::from_secs(5),
            )
            .err()
            .map(transfer_error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shared_serial_cannot_override_a_changed_usb_location() {
        assert!(same_location(&[1, 6], 4, &[1, 6], 4));
        assert!(!same_location(&[1, 6], 4, &[2, 6], 4));
        assert!(!same_location(&[6], 4, &[6], 5));
        assert!(!same_location(&[], 4, &[], 4));
    }

    #[test]
    fn distinguish_unavailable_drivers_from_contention_and_lost_replies() {
        assert_eq!(driver_error(Error::NotSupported).code, "gs_dfu_unsupported");
        assert_eq!(driver_error(Error::Busy).code, "gs_usb_busy");
        assert_eq!(driver_error(Error::Access).code, "gs_usb_access");
        assert_eq!(driver_error(Error::NoDevice).code, "gs_usb_unavailable");
        assert_eq!(transfer_error(Error::NoDevice), TransferError::Disconnected);
        assert_eq!(transfer_error(Error::Pipe), TransferError::Stall);
        assert_eq!(transfer_error(Error::Timeout), TransferError::Cancelled);
    }
}
