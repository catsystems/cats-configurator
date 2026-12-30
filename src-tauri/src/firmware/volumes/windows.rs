//! Release the GS filesystem while keeping the composite USB device online
//! for DFU_DETACH. Only the disk below the selected USB instance qualifies.
use super::{HostError, platform_volumes};
use std::{
    ffi::{OsStr, OsString},
    fs::{File, OpenOptions},
    io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::AsRawHandle,
    },
    ptr,
};
use windows_sys::Win32::{
    Devices::DeviceAndDriverInstallation::{
        CM_GET_DEVICE_INTERFACE_LIST_PRESENT, CM_Get_Child, CM_Get_Device_IDW,
        CM_Get_Device_Interface_List_SizeW, CM_Get_Device_Interface_ListW, CM_Get_Sibling,
        CM_LOCATE_DEVNODE_NORMAL, CM_Locate_DevNodeW, CR_NO_SUCH_DEVNODE, CR_SUCCESS,
        MAX_DEVICE_ID_LEN,
    },
    Foundation::{ERROR_INVALID_PARAMETER, ERROR_PRIVILEGE_NOT_HELD},
    Storage::FileSystem::FILE_READ_ATTRIBUTES,
    System::{
        IO::DeviceIoControl,
        Ioctl::{
            FSCTL_DISMOUNT_VOLUME, FSCTL_LOCK_VOLUME, GUID_DEVINTERFACE_DISK,
            IOCTL_STORAGE_GET_DEVICE_NUMBER, STORAGE_DEVICE_NUMBER,
        },
    },
};

fn changed() -> HostError {
    HostError::new(
        "gs_usb_unavailable",
        "Windows could not identify the Ground Station drive.",
    )
}

fn busy() -> HostError {
    HostError::new(
        "gs_usb_busy",
        "Windows could not release the Ground Station drive. Close its files and File Explorer windows, then select Retry update.",
    )
}

fn access() -> HostError {
    HostError::new(
        "gs_usb_access",
        "Windows denied access to the Ground Station drive. Close apps using it and select Retry update. If this continues, check your computer’s removable storage permissions.",
    )
}

// Each interface of a composite device has a separate PnP node. Walk only
// this GS's descendants, including the mass-storage interface and its disk.
fn disk_interface(instance: &OsStr) -> Result<Option<OsString>, HostError> {
    let id: Vec<u16> = instance.encode_wide().chain([0]).collect();
    let mut root = 0;
    // SAFETY: The instance ID comes from nusb and is NUL-terminated. CM
    // writes the node ID to the provided output and retains no pointers.
    if unsafe { CM_Locate_DevNodeW(&mut root, id.as_ptr(), CM_LOCATE_DEVNODE_NORMAL) } != CR_SUCCESS
    {
        return Err(changed());
    }
    let mut nodes = vec![root];
    let mut disk = None;
    while let Some(parent) = nodes.pop() {
        let mut child = 0;
        // SAFETY: Both calls write a single node ID for a live parent or sibling.
        let mut status = unsafe { CM_Get_Child(&mut child, parent, 0) };
        while status == CR_SUCCESS {
            nodes.push(child);
            let mut id = [0u16; MAX_DEVICE_ID_LEN as usize];
            let mut len = 0;
            let flags = CM_GET_DEVICE_INTERFACE_LIST_PRESENT;
            // SAFETY: All buffer lengths count UTF-16 code units. The second
            // call only runs if the first filled a terminated device ID.
            unsafe {
                if CM_Get_Device_IDW(child, id.as_mut_ptr(), MAX_DEVICE_ID_LEN, 0) != CR_SUCCESS
                    || CM_Get_Device_Interface_List_SizeW(
                        &mut len,
                        &GUID_DEVINTERFACE_DISK,
                        id.as_ptr(),
                        flags,
                    ) != CR_SUCCESS
                {
                    return Err(changed());
                }
            }
            if len > 1 {
                let mut paths = vec![0u16; len as usize];
                // SAFETY: The output buffer has the exact size passed to CM.
                if unsafe {
                    CM_Get_Device_Interface_ListW(
                        &GUID_DEVINTERFACE_DISK,
                        id.as_ptr(),
                        paths.as_mut_ptr(),
                        len,
                        flags,
                    )
                } != CR_SUCCESS
                {
                    return Err(changed());
                }
                for path in paths.split(|&c| c == 0).filter(|p| !p.is_empty()) {
                    if disk.replace(OsString::from_wide(path)).is_some() {
                        return Err(changed());
                    }
                }
            }
            // SAFETY: The input is passed by value, and the output is one node ID.
            status = unsafe { CM_Get_Sibling(&mut child, child, 0) };
        }
        if status != CR_NO_SUCH_DEVNODE {
            return Err(changed());
        }
    }
    Ok(disk)
}

fn ioctl(file: &File, code: u32, output: Option<&mut STORAGE_DEVICE_NUMBER>) -> io::Result<()> {
    let (buffer, size) = output.map_or((ptr::null_mut(), 0), |number| {
        (
            ptr::from_mut(number).cast(),
            size_of::<STORAGE_DEVICE_NUMBER>() as u32,
        )
    });
    let mut written = 0;
    // SAFETY: The handle is live and synchronous. The only output buffer
    // is a writable STORAGE_DEVICE_NUMBER with the size passed to Windows.
    if unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            code,
            ptr::null(),
            0,
            buffer,
            size,
            &mut written,
            ptr::null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    if size != 0 && written != size {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(())
}

fn device_number(file: &File) -> io::Result<(u32, u32)> {
    let mut number = STORAGE_DEVICE_NUMBER::default();
    ioctl(file, IOCTL_STORAGE_GET_DEVICE_NUMBER, Some(&mut number))?;
    // The drive letter can refer to a partition on the selected disk.
    Ok((number.DeviceType, number.DeviceNumber))
}

fn query_device(path: &OsStr) -> io::Result<(u32, u32)> {
    // Query the device number without requesting access to its contents.
    device_number(&OpenOptions::new().access_mode(0).open(path)?)
}

fn lock_and_dismount(mut control: impl FnMut(u32) -> io::Result<()>) -> Result<(), HostError> {
    // Lock flushes cached writes and fails if files are open. DISMOUNT alone
    // would forcibly invalidate open files, so never continue after failure.
    let failed = |e: io::Error| match e.raw_os_error().map(|code| code as u32) {
        // FastFAT also reports an invalid parameter for missing volume rights.
        Some(ERROR_INVALID_PARAMETER | ERROR_PRIVILEGE_NOT_HELD) => access(),
        _ => busy(),
    };
    control(FSCTL_LOCK_VOLUME).map_err(failed)?;
    control(FSCTL_DISMOUNT_VOLUME).map_err(failed)
}

fn release(instance: &OsStr) -> Result<Option<File>, HostError> {
    let volumes = platform_volumes()?;
    if !volumes.iter().any(|v| v.writable) {
        return Ok(None);
    }
    let Some(path) = disk_interface(instance)? else {
        return Ok(None);
    };
    let expected = query_device(&path).map_err(|_| changed())?;
    let mut selected = None;
    let mut unreadable = false;
    for volume in volumes.into_iter().filter(|v| v.writable) {
        let mut volume_path = OsString::from(r"\\.\");
        // platform_volumes only returns roots of the form X:\.
        volume_path.push(
            volume
                .root
                .components()
                .next()
                .ok_or_else(changed)?
                .as_os_str(),
        );
        let Ok(number) = query_device(&volume_path) else {
            unreadable = true;
            continue;
        };
        if number == expected && selected.replace(volume_path).is_some() {
            return Err(changed());
        }
    }
    let Some(volume) = selected else {
        return if unreadable { Err(busy()) } else { Ok(None) };
    };
    // FastFAT checks for an explicitly granted device right before it allows
    // a lock. Request attributes only, with normal read/write sharing.
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .open(volume)
        .map_err(|e| {
            if e.kind() == io::ErrorKind::PermissionDenied {
                access()
            } else {
                busy()
            }
        })?;
    // Device numbers can be reused after unplug. Re-open the original PnP
    // interface after acquiring the candidate volume handle.
    if device_number(&file).ok() != Some(expected) || query_device(&path).ok() != Some(expected) {
        return Err(changed());
    }
    lock_and_dismount(|code| ioctl(&file, code, None))?;
    Ok(Some(file))
}

/// Keep the returned handle alive through the USB restart so Windows
/// cannot remount the drive. Closing the handle releases the lock.
pub async fn unmount_gs(instance: OsString) -> Result<Option<File>, HostError> {
    tokio::task::spawn_blocking(move || release(&instance))
        .await
        .map_err(|_| changed())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_denied_volume_rights_stop_before_dismount() {
        let denied = lock_and_dismount(|code| {
            assert_eq!(code, FSCTL_LOCK_VOLUME);
            Err(io::Error::from_raw_os_error(ERROR_INVALID_PARAMETER as i32))
        });
        assert_eq!(denied.unwrap_err().code, "gs_usb_access");
    }

    #[test]
    fn windows_never_dismounts_an_unlocked_volume() {
        let mut calls = vec![];
        let denied = lock_and_dismount(|code| {
            calls.push(code);
            Err(io::ErrorKind::PermissionDenied.into())
        });
        assert_eq!(denied.unwrap_err().code, "gs_usb_busy");
        assert_eq!(calls, [FSCTL_LOCK_VOLUME]);
        calls.clear();
        lock_and_dismount(|code| {
            calls.push(code);
            Ok(())
        })
        .unwrap();
        assert_eq!(calls, [FSCTL_LOCK_VOLUME, FSCTL_DISMOUNT_VOLUME]);
    }
}
