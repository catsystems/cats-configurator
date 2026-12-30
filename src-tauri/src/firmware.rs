pub mod assets;
mod dfu;
mod hardware;
mod telemetry;
mod volumes;

#[cfg(test)]
mod acceptance;

use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::AsyncWriteExt,
    sync::Notify,
    time::{Instant, sleep},
};
use uuid::Uuid;

use crate::{
    error::HostError,
    events::EventBus,
    serial::{CommandOptions, SerialManager, SerialPortSummary},
};
use assets::{Asset, Target};
use dfu::Dfu;
use hardware::RecoveryDrive;
#[cfg(feature = "desktop-test")]
pub(crate) use hardware::gs_port;

const GS_MOUNT_GRACE: Duration = Duration::from_secs(9);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub target: Target,
    pub label: String,
    pub mode: String,
    pub version: Option<String>,
    pub version_source: String,
    pub notice: Option<String>,
    #[serde(skip)]
    port: Option<SerialPortSummary>,
    #[serde(skip)]
    drive: Option<RecoveryDrive>,
    #[serde(skip)]
    telemetry_drive: Option<telemetry::Drive>,
    pub telemetry_versions: Option<[Option<String>; 2]>,
}

impl Device {
    fn radio_destination(drive: telemetry::Drive) -> Option<Self> {
        if !drive.volume.writable {
            return None;
        }
        Some(Self {
            id: Uuid::new_v4().to_string(),
            target: Target::Telemetry,
            label: format!(
                "GS radio firmware destination ({})",
                drive.volume.root.display()
            ),
            mode: "storage".into(),
            version: None,
            version_source: "file-unverified".into(),
            notice: None,
            port: None,
            drive: None,
            telemetry_versions: Some([
                drive.versions.telemetry_1.clone(),
                drive.versions.telemetry_2.clone(),
            ]),
            telemetry_drive: Some(drive),
        })
    }

    fn set_gs_version(&mut self, drive: Option<&telemetry::Drive>) {
        self.version = drive.map(|d| d.versions.ground_station.clone());
        self.version_source = if self.version.is_some() {
            "version-json"
        } else {
            "unknown"
        }
        .into();
        self.notice = self.version.is_none().then(|| {
            if self.port.as_ref().is_some_and(hardware::legacy_gs) {
                "This Ground Station does not report its installed version. You can still update.".into()
            } else {
                "You can still update. To see the installed version first, mount the Ground Station drive and select Check for updates.".into()
            }
        });
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub revision: u64,
    pub busy: bool,
    pub cancellable: bool,
    pub stage: String,
    pub progress: Option<u8>,
    pub message: String,
    pub error: Option<HostError>,
    pub failed_stage: Option<String>,
    pub can_retry: bool,
    pub retry_connection_only: bool,
    pub review_device_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verified_gs_port: Option<SerialPortSummary>,
    pub devices: Vec<Device>,
    pub available: Vec<Asset>,
    pub releases_checked: bool,
    pub telemetry_version: Option<String>,
    pub platform_supported: bool,
}
impl Default for Snapshot {
    fn default() -> Self {
        Self {
            revision: 0,
            busy: false,
            cancellable: false,
            stage: "idle".into(),
            progress: None,
            message: "Check for updates.".into(),
            error: None,
            failed_stage: None,
            can_retry: false,
            retry_connection_only: false,
            review_device_id: None,
            verified_gs_port: None,
            devices: Vec::new(),
            available: Vec::new(),
            releases_checked: false,
            telemetry_version: None,
            platform_supported: platform_enabled(),
        }
    }
}

fn platform_enabled() -> bool {
    cfg!(any(windows, target_os = "linux", target_os = "macos"))
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartRequest {
    pub device_id: String,
    pub asset_id: u64,
    pub no_unsaved_changes: bool,
    pub safety_confirmed: bool,
    pub reinstall_confirmed: bool,
    pub unknown_version_confirmed: bool,
}

#[derive(Clone)]
struct Job {
    device: Device,
    asset: Asset,
    request: StartRequest,
    dfu: Option<Dfu>,
    vega_dfu_timed_out: bool,
    awaiting_reconnect: bool,
}

pub struct FirmwareManager {
    events: Arc<EventBus>,
    serial: Arc<SerialManager>,
    snapshot: Mutex<Snapshot>,
    job: Mutex<Option<Job>>,
    cache: Mutex<Option<PathBuf>>,
    cache_hashes: Mutex<HashMap<u64, String>>,
    cancelled: AtomicBool,
    cancel_notify: Notify,
}

impl FirmwareManager {
    pub fn new(events: Arc<EventBus>, serial: Arc<SerialManager>) -> Self {
        Self {
            events,
            serial,
            snapshot: Mutex::new(Snapshot::default()),
            job: Mutex::new(None),
            cache: Mutex::new(None),
            cache_hashes: Mutex::new(HashMap::new()),
            cancelled: AtomicBool::new(false),
            cancel_notify: Notify::new(),
        }
    }
    pub fn set_cache(&self, directory: PathBuf) {
        *self.cache.lock().unwrap() = Some(directory.join("firmware"));
    }
    pub fn current(&self) -> Snapshot {
        self.snapshot.lock().unwrap().clone()
    }
    pub fn busy(&self) -> bool {
        self.serial.firmware_active.load(Ordering::SeqCst)
    }
    fn emit(&self) {
        self.snapshot.lock().unwrap().revision += 1;
        self.events.send(
            "firmware:state",
            serde_json::to_value(self.current()).unwrap(),
        );
    }
    fn stage(&self, stage: &str, message: &str, cancellable: bool) {
        {
            let mut state = self.snapshot.lock().unwrap();
            state.stage = stage.into();
            state.message = message.into();
            state.cancellable = cancellable;
            state.progress = None;
        }
        self.emit();
    }
    fn begin(&self) -> Result<(), HostError> {
        self.serial.reserve_firmware()?;
        self.cancelled.store(false, Ordering::SeqCst);
        {
            let mut state = self.snapshot.lock().unwrap();
            state.busy = true;
            state.error = None;
            state.failed_stage = None;
            state.can_retry = false;
            state.retry_connection_only = false;
            state.review_device_id = None;
            state.verified_gs_port = None;
        }
        Ok(())
    }
    fn finish(&self, result: Result<(), HostError>) {
        {
            let mut state = self.snapshot.lock().unwrap();
            state.busy = false;
            state.cancellable = false;
            state.progress = None;
            match result {
                Ok(()) => {
                    if state.stage != "prepared" {
                        state.stage = "succeeded".into();
                    }
                }
                Err(error) if error.code == "firmware_cancelled" => {
                    state.stage = "cancelled".into();
                    state.message = "Cancelled. No firmware was written.".into();
                }
                Err(error) => {
                    let job = self.job.lock().unwrap();
                    let gs = job
                        .as_ref()
                        .filter(|job| job.device.target == Target::GroundStation);
                    if let Some(job) = gs
                        && matches!(
                            error.code,
                            "firmware_reinstall_confirmation"
                                | "firmware_unknown_confirmation"
                                | "gs_new_downgrade"
                        )
                    {
                        // version.json may have appeared (or disappeared) since
                        // discovery. Replaying the old approval can never fix it.
                        state.stage = "review-needed".into();
                        state.message = "The installed version information changed. Review the update before continuing.".into();
                        state.review_device_id = Some(job.device.id.clone());
                    } else {
                        if error.code == "firmware_verification" {
                            state.stage = "verifying".into();
                        }
                        state.failed_stage = Some(state.stage.clone());
                        let guidance =
                            gs.and_then(|_| gs_recovery_advice(&state.stage, error.code));
                        let (message, retry) = guidance
                            .unwrap_or_else(|| (recovery_message(&state.stage, error.code), true));
                        state.message = message.into();
                        state.stage = "failed".into();
                        state.error = Some(error);
                        state.can_retry = retry && job.is_some();
                        state.retry_connection_only =
                            job.as_ref().is_some_and(|job| job.awaiting_reconnect);
                    }
                }
            }
        }
        self.serial.firmware_active.store(false, Ordering::SeqCst);
        self.emit();
    }
    fn check_cancelled(&self) -> Result<(), HostError> {
        if self.cancelled.load(Ordering::SeqCst) {
            Err(HostError::new(
                "firmware_cancelled",
                "Firmware operation cancelled.",
            ))
        } else {
            Ok(())
        }
    }
    async fn cancellation(&self) -> HostError {
        // Register before checking the flag so an accepted cancellation cannot
        // be lost between spawning the job and polling its cancellation branch.
        loop {
            let notified = self.cancel_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if let Err(error) = self.check_cancelled() {
                return error;
            }
            notified.await;
        }
    }
    pub fn cancel(&self) -> Result<Snapshot, HostError> {
        let state = self.snapshot.lock().unwrap();
        if !state.busy || !state.cancellable {
            return Err(HostError::new(
                "firmware_not_cancellable",
                "A device transition or write cannot be interrupted.",
            ));
        }
        self.cancelled.store(true, Ordering::SeqCst);
        self.cancel_notify.notify_waiters();
        Ok(state.clone())
    }

    pub fn check(self: &Arc<Self>) -> Result<Snapshot, HostError> {
        self.begin()?;
        self.begin_check();
        let manager = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let result = tokio::select! {
                result=manager.refresh() => result,
                error=manager.cancellation() => Err(error),
            };
            manager.finish(result);
        });
        Ok(self.current())
    }
    fn begin_check(&self) {
        *self.job.lock().unwrap() = None;
        // Discovery may finish even if fetching releases fails. Never pair
        // newly discovered devices with the previous check's offers.
        {
            let mut state = self.snapshot.lock().unwrap();
            state.available.clear();
            state.releases_checked = false;
        }
        self.stage("checking", "Checking for updates…", true);
    }
    async fn refresh(&self) -> Result<(), HostError> {
        self.check_cancelled()?;
        let (devices, available) = tokio::join!(self.discover(), assets::releases());
        let (devices, telemetry) = devices?;
        {
            let mut state = self.snapshot.lock().unwrap();
            state.devices = devices;
            state.telemetry_version = telemetry;
        }
        let available = available?;
        {
            let mut state = self.snapshot.lock().unwrap();
            state.available = available;
            state.releases_checked = true;
            state.message = "Devices and releases checked.".into();
        }
        Ok(())
    }

    // A USB reconnect exposes the port first, then version.json. Both
    // discovery and preparation remain cancellable throughout this grace.
    async fn application_devices(
        &self,
        preparing_gs: Option<&Job>,
    ) -> Result<(Vec<SerialPortSummary>, usize, Vec<telemetry::Drive>), HostError> {
        let started = Instant::now();
        let mut waiting = false;
        loop {
            self.check_cancelled()?;
            let ports = gs_scan(async || SerialManager::list()).await?;
            let drives = gs_scan(telemetry::readable_drives).await?;
            if !gs_startup_pending(&ports, !drives.is_empty(), preparing_gs)
                || started.elapsed() >= GS_MOUNT_GRACE
            {
                if waiting && preparing_gs.is_none() {
                    self.stage("checking", "Checking for updates…", true);
                }
                let count = ports.iter().filter(|p| hardware::gs_port(p)).count();
                return Ok((ports, count, drives));
            }
            if !waiting {
                waiting = true;
                if preparing_gs.is_some() {
                    self.stage(
                        "preparing",
                        "Waiting for the Ground Station and its USB drive…",
                        true,
                    );
                } else {
                    self.stage("checking", "Ground Station connected. Waiting for its USB drive to report the installed version…", true);
                }
            }
            sleep(Duration::from_millis(500)).await;
        }
    }

    async fn discover(&self) -> Result<(Vec<Device>, Option<String>), HostError> {
        let (ports, gs_count, drives) = self.application_devices(None).await?;
        let connected = self.serial.connected_path().await;
        let mut devices = Vec::new();
        let mut telemetry = None;
        for port in ports
            .into_iter()
            .filter(|p| hardware::vega_port(p) || hardware::gs_port(p))
        {
            self.check_cancelled()?;
            let target = if hardware::vega_port(&port) {
                Target::Vega
            } else {
                Target::GroundStation
            };
            let mut device = Device {
                id: Uuid::new_v4().to_string(),
                target,
                label: format!(
                    "{} ({})",
                    if target == Target::Vega {
                        "Vega"
                    } else {
                        "Ground Station"
                    },
                    port.path
                ),
                mode: "application".into(),
                version: None,
                version_source: "unknown".into(),
                notice: None,
                port: Some(port.clone()),
                drive: None,
                telemetry_drive: None,
                telemetry_versions: None,
            };
            if target == Target::Vega && connected.as_deref() == Some(&port.path) {
                match self.vega_versions().await {
                    Ok((version, tele)) => {
                        device.version = version;
                        telemetry = tele;
                        device.version_source = "serial".into();
                    }
                    Err(error) => device.notice = Some(error.message),
                }
            } else if target == Target::GroundStation {
                match hardware::select_gs_drive(&drives, gs_count) {
                    Ok(drive) => device.set_gs_version(drive),
                    Err(error) => device.notice = Some(error.message),
                }
            }
            devices.push(device);
        }
        for drive in hardware::recovery_drives().await? {
            devices.push(Device {
                id: Uuid::new_v4().to_string(),
                target: Target::GroundStation,
                label: format!("Ground Station recovery ({})", drive.volume.root.display()),
                mode: "recovery".into(),
                version: None,
                version_source: "unknown".into(),
                notice: Some("Ground Station is in TinyUF2 recovery mode.".into()),
                port: None,
                drive: Some(drive),
                telemetry_drive: None,
                telemetry_versions: None,
            });
        }
        devices.extend(drives.into_iter().filter_map(Device::radio_destination));
        Ok((devices, telemetry))
    }

    async fn vega_versions(&self) -> Result<(Option<String>, Option<String>), HostError> {
        let lines = self
            .serial
            .execute_for_firmware("version".into(), CommandOptions::default())
            .await?;
        if !lines.iter().any(|line| line.trim() == "Board: CATS Vega") {
            return Err(HostError::new(
                "not_vega",
                "The connected device did not identify itself as CATS Vega.",
            ));
        }
        Ok((
            reported_version(&lines, "Code version:"),
            reported_version(&lines, "Telemetry Code version:"),
        ))
    }

    pub fn start(self: &Arc<Self>, request: StartRequest) -> Result<Snapshot, HostError> {
        if !platform_enabled() {
            return Err(HostError::new(
                "firmware_platform",
                "Firmware updates are supported on Windows, Linux, and macOS.",
            ));
        }
        let state = self.current();
        let device = state
            .devices
            .iter()
            .find(|d| d.id == request.device_id)
            .cloned()
            .ok_or_else(|| {
                HostError::new(
                    "firmware_device",
                    "Check for updates again and select your device.",
                )
            })?;
        let asset = state
            .available
            .iter()
            .find(|a| a.id == request.asset_id && a.target == device.target)
            .cloned()
            .ok_or_else(|| {
                HostError::new(
                    "firmware_asset",
                    "Select an available official asset for this device.",
                )
            })?;
        validate_confirmations(&request, device.target)?;
        self.begin()?;
        *self.job.lock().unwrap() = Some(Job {
            device,
            asset,
            request,
            dfu: None,
            vega_dfu_timed_out: false,
            awaiting_reconnect: false,
        });
        self.spawn_update();
        Ok(self.current())
    }
    pub fn retry(self: &Arc<Self>) -> Result<Snapshot, HostError> {
        if !self.current().can_retry || self.job.lock().unwrap().is_none() {
            return Err(HostError::new(
                "firmware_retry",
                "No failed firmware operation is available to retry.",
            ));
        }
        self.begin()?;
        self.spawn_update();
        Ok(self.current())
    }
    fn spawn_update(self: &Arc<Self>) {
        if self
            .job
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .awaiting_reconnect
        {
            self.stage(
                "reconnecting",
                "Retrying the running-version check; firmware will not be rewritten.",
                false,
            );
        } else {
            self.stage("preparing", "Preparing the firmware update…", true);
        }
        let manager = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut job = manager.job.lock().unwrap().clone().unwrap();
            if job.awaiting_reconnect {
                // A verified write must not be repeated just because startup
                // reporting was late or the USB connection temporarily failed.
                let result = manager.reconnect(&mut job).await;
                *manager.job.lock().unwrap() = Some(job);
                manager.finish(result);
                return;
            }
            let prepared = tokio::select! {
                result=manager.prepare(&mut job)=>result,
                error=manager.cancellation()=>Err(error),
            };
            let result = match prepared {
                Ok(bytes) => match manager.check_cancelled() {
                    Ok(()) => manager.update_device(&mut job, bytes).await,
                    Err(error) => Err(error),
                },
                Err(error) => Err(error),
            };
            *manager.job.lock().unwrap() = Some(job);
            manager.finish(result);
        });
    }

    async fn prepare(&self, job: &mut Job) -> Result<Vec<u8>, HostError> {
        self.check_cancelled()?;
        validate_confirmations(&job.request, job.device.target)?;
        if job.device.target == Target::Telemetry {
            let drive = job.device.telemetry_drive.as_ref().ok_or_else(|| {
                HostError::new(
                    "telemetry_staging",
                    "Check for updates and select the Ground Station USB drive.",
                )
            })?;
            telemetry::check_drive(drive).await?;
            telemetry_version_policy(&drive.versions, &job.asset.version, &job.request)?;
            return self.download(&job.asset).await;
        }
        if job.dfu.is_none() && job.device.mode != "recovery" {
            let original = job.device.port.as_ref().ok_or_else(|| {
                HostError::new("firmware_device", "Application device identity is missing.")
            })?;
            let shown = job.device.version.clone();
            let port = if job.device.target == Target::Vega {
                let port = if job.vega_dfu_timed_out {
                    let port = self.wait_for_vega_application(original).await?;
                    job.vega_dfu_timed_out = false;
                    self.stage("preparing", "Preparing the firmware update…", true);
                    port
                } else {
                    unique_port(original)?
                };
                if self.serial.connected_path().await.as_deref() != Some(&port.path) {
                    self.serial.connect_for_firmware(port.path.clone()).await?;
                }
                let (version, telemetry) = self.vega_versions().await?;
                self.snapshot.lock().unwrap().telemetry_version = telemetry;
                let status = self
                    .serial
                    .execute_for_firmware("status".into(), CommandOptions::default())
                    .await?;
                safe_vega_status(&status)?;
                job.device.label = format!("Vega ({})", port.path);
                job.device.version = version;
                job.device.version_source = if job.device.version.is_some() {
                    "serial"
                } else {
                    "unknown"
                }
                .into();
                port
            } else {
                let (ports, gs_count, drives) = self.application_devices(Some(job)).await?;
                if gs_count == 0 {
                    return Err(HostError::new(
                        "gs_usb_unavailable",
                        "The selected Ground Station has not reconnected.",
                    ));
                }
                let drive = hardware::select_gs_drive(&drives, gs_count)?;
                let port = matching_port(original, ports)?.ok_or_else(|| {
                    HostError::new(
                        "firmware_ambiguous",
                        "The connected Ground Station does not match your selection.",
                    )
                })?;
                job.device.label = format!("Ground Station ({})", port.path);
                job.device.set_gs_version(drive);
                port
            };
            job.device.port = Some(port);
            {
                let mut state = self.snapshot.lock().unwrap();
                if let Some(device) = state.devices.iter_mut().find(|d| d.id == job.device.id) {
                    *device = job.device.clone();
                }
            }
            self.emit();
            if job.device.target == Target::GroundStation {
                review_new_gs_downgrade(
                    shown.as_deref(),
                    job.device.version.as_deref(),
                    &job.asset.version,
                )?;
            }
            version_policy(
                job.device.version.as_deref(),
                &job.asset.version,
                &job.request,
            )?;
        } else if job.dfu.is_none() {
            // Retain the checked version established before a failed GS copy.
            // Entering recovery does not revoke that retry approval.
            let installed = job.device.version.as_deref().filter(|_| {
                matches!(
                    job.device.version_source.as_str(),
                    "serial" | "version-json"
                )
            });
            version_policy(installed, &job.asset.version, &job.request)?;
        }
        self.download(&job.asset).await
    }

    async fn wait_for_vega_application(
        &self,
        original: &SerialPortSummary,
    ) -> Result<SerialPortSummary, HostError> {
        self.stage("waiting-for-vega", "Waiting for Vega to reconnect…", true);
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            self.check_cancelled()?;
            if let Some(port) = matching_port(original, SerialManager::list()?)? {
                return Ok(port);
            }
            if Instant::now() >= deadline {
                return Err(HostError::new(
                    "vega_retry_timeout",
                    "Vega is still disconnected. No firmware was written.",
                ));
            }
            sleep(Duration::from_millis(500)).await;
        }
    }

    async fn download(&self, asset: &Asset) -> Result<Vec<u8>, HostError> {
        let root =
            self.cache.lock().unwrap().clone().ok_or_else(|| {
                HostError::new("firmware_cache", "Firmware cache is unavailable.")
            })?;
        tokio::fs::create_dir_all(&root)
            .await
            .map_err(cache_error)?;
        if std::fs::symlink_metadata(&root)
            .map_err(cache_error)?
            .file_type()
            .is_symlink()
        {
            return Err(cache_error("Firmware cache must not be a link."));
        }
        let path = root.join(format!("{}-{}", asset.id, asset.name));
        if let Ok(metadata) = std::fs::symlink_metadata(&path) {
            if !metadata.is_file() || metadata.file_type().is_symlink() {
                return Err(cache_error("Unsafe cache entry."));
            }
            if metadata.len() == asset.size {
                let bytes = tokio::fs::read(&path).await.map_err(cache_error)?;
                let known_digest = asset.digest.is_some()
                    || self
                        .cache_hashes
                        .lock()
                        .unwrap()
                        .get(&asset.id)
                        .is_some_and(|expected| *expected == assets::hash(&bytes));
                if known_digest && assets::validate(asset, &bytes).is_ok() {
                    return Ok(bytes);
                }
            }
            tokio::fs::remove_file(&path).await.map_err(cache_error)?;
        }
        self.stage("downloading", "Downloading firmware…", true);
        let mut response = assets::client(true)?
            .get(&asset.url)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|e| HostError::new("firmware_download", e.to_string()))?;
        if response
            .content_length()
            .is_some_and(|length| length != asset.size)
        {
            return Err(assets::error(
                "Download Content-Length differs from the release asset.",
            ));
        }
        let mut bytes = Vec::with_capacity(asset.size as usize);
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| HostError::new("firmware_download", e.to_string()))?
        {
            self.check_cancelled()?;
            if bytes.len() + chunk.len() > asset.size as usize {
                return Err(assets::error(
                    "Firmware download exceeds the expected size.",
                ));
            }
            bytes.extend_from_slice(&chunk);
            self.snapshot.lock().unwrap().progress =
                Some((bytes.len() as u64 * 100 / asset.size) as u8);
            self.emit();
        }
        self.stage("validating", "Checking the download…", true);
        assets::validate(asset, &bytes)?;
        self.cache_hashes
            .lock()
            .unwrap()
            .insert(asset.id, assets::hash(&bytes));
        let temporary = root.join(format!("{}.part", Uuid::new_v4()));
        let mut file = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .await
            .map_err(cache_error)?;
        file.write_all(&bytes).await.map_err(cache_error)?;
        file.flush().await.map_err(cache_error)?;
        file.sync_all().await.map_err(cache_error)?;
        drop(file);
        tokio::fs::rename(temporary, &path)
            .await
            .map_err(cache_error)?;
        Ok(bytes)
    }

    // Lock out cancellation atomically with checking the last request. This
    // applies both to automatic entry and to a restart from the GS screen.
    fn begin_transition(&self, message: &str) -> Result<(), HostError> {
        {
            let mut state = self.snapshot.lock().unwrap();
            self.check_cancelled()?;
            state.stage = "awaiting-bootloader".into();
            state.message = message.into();
            state.cancellable = false;
            state.progress = None;
        }
        self.emit();
        Ok(())
    }

    async fn update_device(&self, job: &mut Job, bytes: Vec<u8>) -> Result<(), HostError> {
        self.begin_transition(match job.device.target {
            Target::GroundStation if job.device.drive.is_none() => {
                "Restarting the Ground Station for the update…"
            }
            Target::GroundStation => "Checking the Ground Station update drive…",
            _ => "Entering recovery mode…",
        })?;
        match job.device.target {
            Target::Vega => self.update_vega(job, &bytes).await,
            Target::GroundStation => self.update_gs(job, bytes).await,
            Target::Telemetry => {
                self.stage("staging-telemetry", "Copying radio firmware to USB…", false);
                let drive = job.device.telemetry_drive.as_ref().ok_or_else(|| {
                    HostError::new("telemetry_staging", "Ground Station drive is missing.")
                })?;
                telemetry::stage(drive, &job.asset, &bytes).await?;
                self.stage("prepared", &format!(
                    "Copied {} to telemetry_firmware. Safely eject the drive and keep the Ground Station powered. On the Ground Station, open Settings → System → Update Firmware → Radio Receivers, select the file, and check the result for both radios.",
                    job.asset.name
                ), false);
                Ok(())
            }
        }
    }
    async fn update_vega(&self, job: &mut Job, bytes: &[u8]) -> Result<(), HostError> {
        let device = if let Some(previous) = &job.dfu {
            let matches: Vec<_> = dfu::list()
                .await?
                .into_iter()
                .filter(|d| d.serial == previous.serial)
                .collect();
            exactly_one(
                matches,
                "Reconnect the same Vega in DFU mode before retrying.",
            )?
        } else {
            let original = job.device.port.as_ref().unwrap();
            unique_port(original)?;
            // Recheck immediately before the transition, after any download delay.
            safe_vega_status(
                &self
                    .serial
                    .execute_for_firmware("status".into(), CommandOptions::default())
                    .await?,
            )?;
            let before = dfu::list().await?;
            let result = self
                .serial
                .execute_for_firmware(
                    "bl".into(),
                    CommandOptions {
                        timeout: Duration::from_secs(5),
                        retries: 0,
                        ..Default::default()
                    },
                )
                .await;
            self.serial.disconnect_for_firmware().await;
            if let Err(error) = result
                && !matches!(
                    error.code,
                    "serial_disconnected"
                        | "serial_read_failed"
                        | "serial_write_failed"
                        | "board_timeout"
                )
            {
                return Err(error);
            }
            let deadline = Instant::now() + Duration::from_secs(30);
            loop {
                let found: Vec<_> = dfu::list()
                    .await?
                    .into_iter()
                    .filter(|d| !before.iter().any(|b| b.serial == d.serial))
                    .collect();
                let application_present = SerialManager::list()?
                    .iter()
                    .any(|port| hardware::same_port(original, port));
                if !found.is_empty() && !application_present {
                    break exactly_one(
                        found,
                        "Multiple new DFU devices detected; no firmware was written.",
                    )?;
                }
                if Instant::now() >= deadline {
                    job.vega_dfu_timed_out = true;
                    return Err(HostError::new(
                        "dfu_timeout",
                        "Vega’s USB bootloader did not appear. No firmware was written.",
                    ));
                }
                sleep(Duration::from_millis(500)).await;
            }
        };
        job.dfu = Some(device.clone());
        self.stage(
            "opening-dfu",
            "Checking Vega's USB DFU interface and flash capacity…",
            false,
        );
        dfu::flash(&device, bytes, |stage, progress| {
            {
                let mut state = self.snapshot.lock().unwrap();
                if state.stage == stage && state.progress == Some(progress) {
                    return;
                }
                state.stage = stage.into();
                state.progress = Some(progress);
                state.message = match stage {
                    "erasing" => "Erasing Vega firmware…",
                    "programming" => "Writing Vega firmware…",
                    "verifying" => "Verifying Vega firmware…",
                    _ => "Starting Vega…",
                }
                .into();
            }
            self.emit();
        })
        .await?;
        job.dfu = None;
        job.awaiting_reconnect = true;
        self.reconnect(job).await
    }

    async fn reconnect(&self, job: &mut Job) -> Result<(), HostError> {
        self.stage(
            "reconnecting",
            "Waiting for the device and checking its running firmware version…",
            false,
        );
        match job.device.target {
            Target::Vega => self.reconnect_vega(job).await,
            Target::GroundStation => self.reconnect_gs(job).await,
            Target::Telemetry => Err(HostError::new(
                "telemetry_on_device",
                "Confirm both radio update results on the Ground Station. Configurator only prepares the firmware file.",
            )),
        }
    }
    async fn reconnect_vega(&self, job: &mut Job) -> Result<(), HostError> {
        self.stage(
            "reconnecting",
            "Waiting for Vega to report its firmware version…",
            false,
        );
        let original = job.device.port.as_ref().unwrap();
        let deadline = Instant::now() + Duration::from_secs(40);
        loop {
            if let Ok(port) = unique_port(original)
                && (self.serial.connected_path().await.as_deref() == Some(&port.path)
                    || self.serial.connect_for_firmware(port.path).await.is_ok())
            {
                match self.vega_versions().await {
                    Ok((Some(installed), telemetry)) => {
                        verify_running_version(Some(&installed), &job.asset.version)?;
                        self.snapshot.lock().unwrap().telemetry_version = telemetry;
                        job.device.version = Some(installed);
                        job.device.version_source = "serial".into();
                        job.device.notice = None;
                        self.complete_device(job, None);
                        return Ok(());
                    }
                    _ => {
                        self.serial.disconnect_for_firmware().await;
                    }
                }
            }
            if Instant::now() >= deadline {
                return Err(HostError::new(
                    "firmware_reconnect",
                    "The image was verified, but Vega did not reconnect. Reconnect USB and check its version; do not assume the write failed.",
                ));
            }
            sleep(Duration::from_millis(500)).await;
        }
    }

    async fn update_gs(&self, job: &mut Job, bytes: Vec<u8>) -> Result<(), HostError> {
        let drive = if let Some(expected) = &job.device.drive {
            // copy_uf2 rechecks the target for both direct recovery and retry.
            expected.clone()
        } else {
            let port = unique_port(job.device.port.as_ref().unwrap())?;
            if SerialManager::list()?
                .iter()
                .filter(|p| hardware::gs_port(p))
                .count()
                != 1
            {
                return Err(HostError::new(
                    "firmware_ambiguous",
                    "Disconnect other Ground Stations before entering TinyUF2.",
                ));
            }
            // A pre-existing volume can become writable or finish loading
            // INFO_UF2.TXT during the restart. It isn't a new recovery mount.
            let mut before = gs_scan(volumes::mounted).await?;
            let restart = hardware::enter_gs(&port).await?;
            let result = match restart.reply {
                Ok(reply) => self.wait_for_gs_drive(&before, reply).await,
                Err(error) => Err(error),
            };
            match result {
                Err(error) if error.code == "gs_dfu_unsupported" => {
                    // No automatic reset was accepted. Keep the validated
                    // image and track mounts until the user restarts the GS.
                    self.wait_for_gs_restart(&port, &error.message, &mut before)
                        .await?;
                    self.wait_for_gs_drive(&before, None).await?
                }
                result => result?,
            }
        };
        job.device.drive = Some(drive.clone());
        job.device.mode = "recovery".into();
        self.stage("copying", "Copying Ground Station firmware…", false);
        hardware::copy_uf2(&drive, bytes).await?;
        // The recovery drive can disappear during final sync after the
        // full image was submitted. Verify the restarted device either way.
        job.awaiting_reconnect = true;
        self.reconnect(job).await
    }

    async fn wait_for_gs_restart(
        &self,
        port: &SerialPortSummary,
        reason: &str,
        before: &mut Vec<volumes::Volume>,
    ) -> Result<(), HostError> {
        self.stage("gs-restart-needed", reason, true);
        let deadline = Instant::now() + Duration::from_secs(120);
        loop {
            self.check_cancelled()?;
            // Sample mounts first. Once the GS has left, its own TinyUF2
            // drive may already be mounted and must not enter the baseline.
            let mounts = gs_scan(volumes::mounted).await?;
            let ports: Vec<_> = gs_scan(async || SerialManager::list())
                .await?
                .into_iter()
                .filter(hardware::gs_port)
                .collect();
            if ports.is_empty() {
                return self.begin_transition("Waiting for the Ground Station update drive…");
            }
            if ports.len() != 1 || !hardware::same_port(&ports[0], port) {
                return Err(HostError::new(
                    "firmware_ambiguous",
                    "The selected Ground Station changed while waiting for the restart.",
                ));
            }
            for mount in mounts {
                if !before.contains(&mount) {
                    before.push(mount);
                }
            }
            if Instant::now() >= deadline {
                return Err(HostError::new(
                    "gs_restart_timeout",
                    "The Ground Station is still running normally. No firmware was written.",
                ));
            }
            tokio::select! {
                _ = sleep(Duration::from_millis(300)) => {},
                error = self.cancellation() => return Err(error),
            }
        }
    }

    async fn wait_for_gs_drive(
        &self,
        before: &[volumes::Volume],
        detach_error: Option<nusb::transfer::TransferError>,
    ) -> Result<RecoveryDrive, HostError> {
        let started = Instant::now();
        let mut mounting = None;
        let mut mount_hint = false;
        loop {
            let drives = gs_scan(hardware::recovery_drives).await?;
            let application_present = gs_scan(async || SerialManager::list())
                .await?
                .iter()
                .any(hardware::gs_port);
            // A slow shutdown must not use up the mount timeout.
            let elapsed = if application_present {
                started.elapsed()
            } else {
                mounting
                    .get_or_insert_with(|| {
                        self.stage(
                            "awaiting-bootloader",
                            "Waiting for the Ground Station update drive…",
                            false,
                        );
                        Instant::now()
                    })
                    .elapsed()
            };
            if let Some(drive) = hardware::gs_recovery_target(
                before,
                drives,
                application_present,
                detach_error,
                elapsed,
            )? {
                return Ok(drive);
            }
            if !application_present && !mount_hint && elapsed >= Duration::from_secs(6) {
                mount_hint = true;
                self.stage("awaiting-bootloader", "Waiting for the update drive. Open SAOLA1RBOOT or SAOLA1MBOOT in your file manager if it hasn’t mounted automatically.", false);
            }
            sleep(Duration::from_millis(300)).await;
        }
    }

    async fn reconnect_gs(&self, job: &mut Job) -> Result<(), HostError> {
        self.stage(
            "reconnecting",
            "Waiting for the Ground Station to restart…",
            false,
        );
        let deadline = Instant::now() + Duration::from_secs(45);
        while let Some(drive) = job.device.drive.as_ref() {
            if !gs_scan(volumes::mounted)
                .await?
                .iter()
                .any(|v| drive.same_mount(v))
            {
                break;
            }
            if Instant::now() >= deadline {
                return Err(HostError::new(
                    "gs_recovery_timeout",
                    "The update drive is still connected. Configurator could not verify that the Ground Station restarted.",
                ));
            }
            sleep(Duration::from_millis(300)).await;
        }
        job.device.drive = None;
        job.device.mode = "application".into();
        // Give application startup its full allowance after the drive leaves.
        let deadline = Instant::now() + Duration::from_secs(45);
        let mut checking_version = None;
        let mut mount_hint = false;
        loop {
            let ports: Vec<_> = gs_scan(async || SerialManager::list())
                .await?
                .into_iter()
                .filter(hardware::gs_port)
                .filter(|port| {
                    job.device
                        .port
                        .as_ref()
                        .is_none_or(|original| hardware::same_port(original, port))
                })
                .collect();
            let application_present = !ports.is_empty();
            if application_present {
                let port = exactly_one(
                    ports,
                    "Multiple Ground Stations appeared after the update; installation is not verified.",
                )?;
                let since_reconnect = checking_version.get_or_insert_with(|| {
                    self.stage(
                        "reconnecting",
                        "Ground Station reconnected. Checking the installed version…",
                        false,
                    );
                    Instant::now()
                });
                job.device.label = format!("Ground Station ({})", port.path);
                job.device.port = Some(port);
                match hardware::read_gs_drive().await {
                    Ok(Some(drive)) => {
                        verify_running_version(
                            Some(&drive.versions.ground_station),
                            &job.asset.version,
                        )?;
                        job.device.set_gs_version(Some(&drive));
                        self.complete_device(job, Some(drive));
                        return Ok(());
                    }
                    Ok(None)
                        if !mount_hint && since_reconnect.elapsed() >= Duration::from_secs(10) =>
                    {
                        mount_hint = true;
                        self.stage("reconnecting", "Waiting for the installed version. Open the CATS GS drive in your file manager if it hasn’t mounted automatically.", false);
                    }
                    Ok(None) => {}
                    Err(_) if Instant::now() < deadline => {}
                    Err(error) => return Err(error),
                }
            }
            if Instant::now() >= deadline {
                return Err(HostError::new(
                    "firmware_reconnect",
                    if application_present {
                        "Could not verify the installed version. Make sure the normal Ground Station USB drive is mounted."
                    } else {
                        "The selected Ground Station has not reconnected. Check its USB connection."
                    },
                ));
            }
            sleep(Duration::from_millis(500)).await;
        }
    }
    fn complete_device(&self, job: &Job, gs_drive: Option<telemetry::Drive>) {
        let mut state = self.snapshot.lock().unwrap();
        if let Some(drive) = gs_drive {
            state.verified_gs_port = job.device.port.clone();
            // USB remounts change the volume identity. Retire the old radio
            // destination and use the same fresh metadata that verified the GS.
            state.devices.retain(|d| d.target != Target::Telemetry);
            state.devices.extend(Device::radio_destination(drive));
        }
        if let Some(device) = state.devices.iter_mut().find(|d| d.id == job.device.id) {
            *device = job.device.clone();
        }
        state.message = format!("Firmware {} installed and verified.", job.asset.version);
    }
}

fn gs_startup_pending(
    ports: &[SerialPortSummary],
    has_drive: bool,
    preparing_gs: Option<&Job>,
) -> bool {
    let mut stations = ports.iter().filter(|p| hardware::gs_port(p));
    let Some(port) = stations.next() else {
        // On Retry the user may have just plugged the GS back in.
        return preparing_gs.is_some();
    };
    if has_drive || stations.next().is_some() || hardware::legacy_gs(port) {
        return false;
    }
    preparing_gs.is_none_or(|job| {
        job.device.version.is_some()
            && !job.request.unknown_version_confirmed
            && job
                .device
                .port
                .as_ref()
                .is_some_and(|selected| hardware::same_port(selected, port))
    })
}

// A bad sample during USB enumeration is not evidence of a disconnect.
// Only retry read-only scans, never the restart request or firmware write.
async fn gs_scan<T>(mut scan: impl AsyncFnMut() -> Result<T, HostError>) -> Result<T, HostError> {
    for _ in 0..2 {
        match scan().await {
            Err(e) if matches!(e.code, "serial_list_failed" | "firmware_volumes") => {
                sleep(Duration::from_millis(200)).await;
            }
            result => return result,
        }
    }
    scan().await
}

fn cache_error(error: impl std::fmt::Display) -> HostError {
    HostError::new("firmware_cache", error.to_string())
}
fn unique_port(original: &SerialPortSummary) -> Result<SerialPortSummary, HostError> {
    matching_port(original, SerialManager::list()?)?
        .ok_or_else(|| HostError::new("firmware_ambiguous", "The selected device is missing."))
}
fn matching_port(
    original: &SerialPortSummary,
    ports: Vec<SerialPortSummary>,
) -> Result<Option<SerialPortSummary>, HostError> {
    let mut matches = ports
        .into_iter()
        .filter(|port| hardware::same_port(original, port));
    let port = matches.next();
    if matches.next().is_some() {
        return Err(HostError::new(
            "firmware_ambiguous",
            "More than one device matches the selected USB identity.",
        ));
    }
    Ok(port)
}
fn exactly_one<T>(mut values: Vec<T>, message: &str) -> Result<T, HostError> {
    if values.len() == 1 {
        Ok(values.remove(0))
    } else {
        Err(HostError::new("firmware_ambiguous", message))
    }
}
fn reported_version(lines: &[String], prefix: &str) -> Option<String> {
    lines.iter().find_map(|line| {
        line.trim()
            .strip_prefix(prefix)
            .and_then(|v| Version::parse(v.trim()).ok())
            .map(|v| v.to_string())
    })
}
fn safe_vega_status(lines: &[String]) -> Result<(), HostError> {
    let state = lines
        .iter()
        .find_map(|line| line.trim().strip_prefix("State:").map(str::trim));
    if matches!(state, Some("CALIBRATING" | "READY")) {
        Ok(())
    } else {
        Err(HostError::new(
            "firmware_unsafe",
            format!(
                "Vega must report CALIBRATING or READY before updating. Reported state: {}. Never update during flight or simulation.",
                state.filter(|state| !state.is_empty()).unwrap_or("unknown")
            ),
        ))
    }
}
fn validate_confirmations(request: &StartRequest, _target: Target) -> Result<(), HostError> {
    if !request.no_unsaved_changes || !request.safety_confirmed {
        return Err(HostError::new(
            "firmware_confirmation",
            "Save/discard configurator changes and confirm that deployment charges are disconnected, or that Ground Station tracking/recording has stopped and its files are closed.",
        ));
    }
    Ok(())
}
fn telemetry_version_policy(
    versions: &telemetry::Versions,
    available: &str,
    request: &StartRequest,
) -> Result<(), HostError> {
    // Copying a file does not flash the receivers. Missing readings are OK,
    // but a known match on either receiver still requires reinstall consent.
    for installed in [&versions.telemetry_1, &versions.telemetry_2]
        .into_iter()
        .flatten()
    {
        version_policy(Some(installed), available, request)?;
    }
    Ok(())
}
fn review_new_gs_downgrade(
    shown: Option<&str>,
    installed: Option<&str>,
    offered: &str,
) -> Result<(), HostError> {
    let offered =
        Version::parse(offered).map_err(|_| assets::error("Invalid release firmware version."))?;
    let newer = |s: Option<&str>| {
        s.and_then(|s| Version::parse(s).ok())
            .is_some_and(|v| v.cmp_precedence(&offered).is_gt())
    };
    if newer(installed) && !newer(shown) {
        return Err(HostError::new(
            "gs_new_downgrade",
            "The installed Ground Station version is newer than the selected release.",
        ));
    }
    Ok(())
}

fn version_policy(
    installed: Option<&str>,
    available: &str,
    request: &StartRequest,
) -> Result<(), HostError> {
    let available = Version::parse(available)
        .map_err(|_| assets::error("Invalid release firmware version."))?;
    match installed.and_then(|v| Version::parse(v).ok()) {
        Some(version)
            if version.cmp_precedence(&available).is_eq() && !request.reinstall_confirmed =>
        {
            Err(HostError::new(
                "firmware_reinstall_confirmation",
                "Confirm reinstalling the same firmware version.",
            ))
        }
        None if !request.unknown_version_confirmed => Err(HostError::new(
            "firmware_unknown_confirmation",
            "Installed version is unknown. Confirm continuing without a verified installed version.",
        )),
        _ => Ok(()),
    }
}
fn verify_running_version(installed: Option<&str>, expected: &str) -> Result<(), HostError> {
    if installed == Some(expected) {
        Ok(())
    } else {
        Err(HostError::new(
            "firmware_version_mismatch",
            format!(
                "Expected running firmware {expected}; device reported {}. Installation is not verified.",
                installed.unwrap_or("no version")
            ),
        ))
    }
}
// A retry reuses the original request and device identity. If either needs
// refreshing, direct the user to the corresponding action instead.
fn gs_recovery_advice(stage: &str, code: &str) -> Option<(&'static str, bool)> {
    match code {
        "gs_restart_timeout" => Some((
            "Select Retry update when you’re ready to restart using the Ground Station screen.",
            true,
        )),
        "gs_mount_timeout" => Some((
            "Open SAOLA1RBOOT or SAOLA1MBOOT in your file manager, then select Check for updates and choose the recovery drive. No firmware was copied.",
            false,
        )),
        "gs_image_too_large" => Some((
            "No firmware was copied. Check that the connected device is the intended Ground Station and that its bootloader uses the GS partition layout.",
            false,
        )),
        "gs_recovery_timeout" => Some((
            "If the Ground Station restarted, select Check version again. If the update drive stays open, select Check for updates and choose the recovery drive to retry the same firmware.",
            true,
        )),
        "gs_copy" => Some((
            "If the update drive is still connected, select Retry update to send the same firmware again. If the drive has changed, select Check for updates.",
            true,
        )),
        "gs_drive_changed" | "firmware_ambiguous" if stage != "reconnecting" => Some((
            "Connect only the intended Ground Station and select Check for updates to identify it again.",
            false,
        )),
        "gs_usb_permission_denied" | "gs_usb_access" | "gs_usb_busy" => {
            Some(("No firmware was written.", true))
        }
        "gs_restart_failed" | "gs_usb_unavailable" => Some((
            "No firmware was written. Reconnect the same Ground Station, close other USB tools and select Retry update.",
            true,
        )),
        _ if stage == "reconnecting" => Some((
            "Keep USB connected and select Check version again. This only reads the running version and won’t reinstall the firmware.",
            true,
        )),
        _ if stage == "awaiting-bootloader" || stage == "gs-restart-needed" => Some((
            "No firmware was written. Check the USB connection and select Check for updates.",
            false,
        )),
        _ => None,
    }
}

fn recovery_message(stage: &str, code: &str) -> &'static str {
    if matches!(code, "dfu_timeout" | "vega_retry_timeout") {
        return "Unplug Vega and reconnect the same board to a different USB port if available. Once Vega is back, select Retry update.";
    }
    match stage {
        "staging-telemetry" => {
            "Telemetry preparation failed. Keep the Ground Station drive connected and retry. Do not select a partial file on the device."
        }
        "opening-dfu" | "erasing" | "programming" | "verifying" => {
            "Keep Vega in DFU. Retry the validated firmware; do not reset an unverified image."
        }
        "copying" => {
            "Check the USB connection and TinyUF2 drive, then retry. Do not assume that an interrupted copy installed firmware."
        }
        "reconnecting" => {
            "The device did not confirm the expected running version. Check its USB connection and recovery mode. A connection-only retry does not rewrite firmware."
        }
        "awaiting-bootloader" => {
            "No target was selected safely. Disconnect other devices, enter the correct recovery mode, and check devices again."
        }
        _ => {
            "No firmware write was started. Resolve the reported problem and retry or check devices again."
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    fn standard_desktop_build_supports_firmware_updates() {
        assert!(Snapshot::default().platform_supported);
    }
    fn request() -> StartRequest {
        StartRequest {
            device_id: "device".into(),
            asset_id: 1,
            no_unsaved_changes: true,
            safety_confirmed: true,
            reinstall_confirmed: false,
            unknown_version_confirmed: false,
        }
    }
    fn recovery_job() -> Job {
        Job {
            device: Device {
                id: "device".into(),
                target: Target::GroundStation,
                label: "Ground Station".into(),
                mode: "recovery".into(),
                version: Some("1.0.0".into()),
                version_source: "serial".into(),
                notice: None,
                port: None,
                drive: None,
                telemetry_drive: None,
                telemetry_versions: None,
            },
            asset: Asset {
                id: 1,
                target: Target::GroundStation,
                version: "1.1.0".into(),
                name: "ground_station-1.1.0.UF2".into(),
                size: 512,
                release_url: String::new(),
                notes: String::new(),
                url: "invalid-url".into(),
                digest: None,
            },
            request: request(),
            dfu: None,
            vega_dfu_timed_out: false,
            awaiting_reconnect: false,
        }
    }
    fn gs_manager() -> FirmwareManager {
        let events = Arc::new(EventBus::default());
        let manager = FirmwareManager::new(events.clone(), Arc::new(SerialManager::new(events)));
        *manager.job.lock().unwrap() = Some(recovery_job());
        manager
    }

    #[test]
    fn a_failed_refresh_does_not_offer_previous_firmware_to_a_new_station() {
        let manager = Arc::new(gs_manager());
        {
            let mut state = manager.snapshot.lock().unwrap();
            state.available.push(recovery_job().asset);
            state.releases_checked = true;
        }
        manager.begin().unwrap();
        manager.begin_check();
        manager
            .snapshot
            .lock()
            .unwrap()
            .devices
            .push(recovery_job().device);
        manager.finish(Err(HostError::new("firmware_network", "Offline")));
        let state = manager.current();
        assert_eq!(state.failed_stage.as_deref(), Some("checking"));
        assert!(!state.releases_checked);
        assert!(state.available.is_empty());
        assert_eq!(
            manager.start(request()).err().unwrap().code,
            "firmware_asset"
        );
    }

    fn gs_application_port() -> SerialPortSummary {
        SerialPortSummary {
            path: "COM7".into(),
            vendor_id: Some("239A".into()),
            product_id: Some("80AB".into()),
            serial_number: None,
            location_id: None,
            manufacturer: None,
            friendly_name: Some("CATS Ground Station".into()),
        }
    }

    #[test]
    fn gs_waits_for_reconnect_and_known_metadata_without_delaying_ready_or_legacy_units() {
        let port = gs_application_port();
        let mut job = recovery_job();
        job.device.port = Some(port.clone());
        let one = std::slice::from_ref(&port);
        assert!(!gs_startup_pending(&[], false, None));
        assert!(gs_startup_pending(&[], false, Some(&job)));
        assert!(gs_startup_pending(one, false, None));
        assert!(gs_startup_pending(one, false, Some(&job)));
        assert!(!gs_startup_pending(one, true, Some(&job)));
        assert!(!gs_startup_pending(
            &[port.clone(), port.clone()],
            false,
            Some(&job)
        ));
        job.device.version = None;
        job.request.unknown_version_confirmed = true;
        assert!(!gs_startup_pending(one, false, Some(&job)));
        let older = SerialPortSummary {
            friendly_name: Some("CATS Groundstation".into()),
            ..port
        };
        assert!(!gs_startup_pending(&[older], false, None));
    }

    #[tokio::test]
    async fn gs_retries_transient_enumeration_and_preserves_the_last_error() {
        let mut attempts = 0;
        let result = gs_scan(async || {
            attempts += 1;
            if attempts == 1 {
                Err(HostError::new("serial_list_failed", "restarting"))
            } else {
                Ok("ready")
            }
        })
        .await;
        assert_eq!(result.unwrap(), "ready");
        let mut attempts = 0;
        let err = gs_scan(async || {
            attempts += 1;
            Err::<(), _>(HostError::new(
                "firmware_volumes",
                format!("scan {attempts}"),
            ))
        })
        .await
        .unwrap_err();
        assert_eq!(err.message, "scan 3");
    }

    #[test]
    fn gs_only_reviews_a_downgrade_that_the_user_has_not_already_seen() {
        let manager = gs_manager();
        for shown in [None, Some("1.3.0"), Some("1.4.0+local")] {
            manager.begin().unwrap();
            manager.stage("preparing", "preparing", true);
            manager.finish(review_new_gs_downgrade(shown, Some("1.5.0"), "1.4.0"));
            let state = manager.current();
            assert_eq!(state.stage, "review-needed");
            assert_eq!(state.review_device_id.as_deref(), Some("device"));
            assert!(!state.can_retry);
        }
        review_new_gs_downgrade(Some("1.5.0"), Some("1.5.1"), "1.4.0").unwrap();
        review_new_gs_downgrade(None, Some("1.4.0+local"), "1.4.0").unwrap();
        review_new_gs_downgrade(None, Some("1.4.0-rc.1"), "1.4.0").unwrap();
    }

    #[test]
    fn gs_late_metadata_prompts_for_review_instead_of_replaying_the_old_request() {
        let manager = gs_manager();
        for installed in [Some("1.1.0"), None] {
            manager.begin().unwrap();
            manager.stage("preparing", "preparing", true);
            manager.finish(version_policy(installed, "1.1.0", &request()));
            let state = manager.current();
            assert_eq!(state.stage, "review-needed");
            assert_eq!(state.review_device_id.as_deref(), Some("device"));
            assert!(state.error.is_none() && !state.can_retry && !state.busy);
        }
        manager.begin().unwrap();
        assert!(manager.current().review_device_id.is_none());
    }

    #[test]
    fn gs_recovery_guidance_offers_only_valid_actions() {
        let manager = gs_manager();
        for (code, retry) in [
            ("gs_usb_busy", true),
            ("gs_usb_permission_denied", true),
            ("gs_restart_failed", true),
            ("gs_mount_timeout", false),
            ("gs_image_too_large", false),
            ("gs_drive_changed", false),
            ("firmware_ambiguous", false),
        ] {
            manager.begin().unwrap();
            manager.stage("awaiting-bootloader", "waiting", false);
            manager.finish(Err(HostError::new(code, "USB error")));
            let state = manager.current();
            assert_eq!(state.can_retry, retry, "{code}");
            assert!(!state.message.contains("enter the correct recovery mode"));
            assert!(!state.message.contains("Settings"));
        }
        manager.begin().unwrap();
        manager.stage("copying", "copying", false);
        manager.finish(Err(HostError::new("gs_copy", "write failed")));
        let state = manager.current();
        assert!(state.can_retry && !state.retry_connection_only);
        assert!(state.message.contains("same firmware"));
        manager
            .job
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .awaiting_reconnect = true;
        manager.begin().unwrap();
        manager.stage("reconnecting", "waiting", false);
        manager.finish(Err(HostError::new("firmware_ambiguous", "USB error")));
        let state = manager.current();
        assert!(state.can_retry && state.retry_connection_only);
        assert!(state.message.contains("Check version again"));
    }

    #[test]
    fn gs_on_device_restart_honors_cancellation_up_to_the_transition() {
        let manager = gs_manager();
        manager.begin().unwrap();
        manager.stage("gs-restart-needed", "waiting", true);
        manager.cancel().unwrap();
        let result = manager.begin_transition("copying");
        assert_eq!(result.as_ref().unwrap_err().code, "firmware_cancelled");
        manager.finish(result);
        assert_eq!(manager.current().stage, "cancelled");
        manager.begin().unwrap();
        manager.stage("gs-restart-needed", "waiting", true);
        manager.begin_transition("copying").unwrap();
        assert!(manager.cancel().is_err());
    }

    #[tokio::test]
    async fn gs_read_only_metadata_verifies_version_but_never_enables_radio_writes() {
        let drive = telemetry::Drive {
            volume: volumes::Volume {
                root: "CATS GS".into(),
                identity: "new".into(),
                writable: false,
            },
            versions: telemetry::Versions {
                ground_station: "1.1.0".into(),
                telemetry_1: Some("1.2.0".into()),
                telemetry_2: None,
            },
        };
        let manager = gs_manager();
        let mut job = recovery_job();
        let mut old = drive.clone();
        old.volume.writable = true;
        old.volume.identity = "old".into();
        manager.snapshot.lock().unwrap().devices =
            vec![job.device.clone(), Device::radio_destination(old).unwrap()];
        job.device.port = Some(gs_application_port());
        job.device.set_gs_version(Some(&drive));
        manager.complete_device(&job, Some(drive.clone()));
        manager.finish(Ok(()));
        let state = manager.current();
        let snapshot = serde_json::to_value(&state).unwrap();
        assert_eq!(snapshot["verifiedGsPort"]["path"], "COM7");
        let devices = state.devices;
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].version.as_deref(), Some("1.1.0"));
        assert_eq!(devices[0].version_source, "version-json");
        assert!(telemetry::check_drive(&drive).await.is_err());
        manager.begin().unwrap();
        assert!(manager.current().verified_gs_port.is_none());
    }

    #[test]
    fn matches_a_reconnected_port_and_rejects_ambiguous_matches() {
        let original = SerialPortSummary {
            path: "/dev/ttyACM0".into(),
            vendor_id: Some("CAFE".into()),
            product_id: Some("4003".into()),
            serial_number: Some("vega-serial".into()),
            location_id: None,
            manufacturer: None,
            friendly_name: None,
        };
        let moved = SerialPortSummary {
            path: "/dev/ttyACM2".into(),
            ..original.clone()
        };
        let other = SerialPortSummary {
            serial_number: Some("other-serial".into()),
            ..original.clone()
        };
        assert!(
            matching_port(&original, vec![other.clone()])
                .unwrap()
                .is_none()
        );
        let reconnected = matching_port(&original, vec![other, moved.clone()])
            .unwrap()
            .unwrap();
        assert_eq!(reconnected.path, moved.path);
        assert!(
            matching_port(&original, vec![original.clone(), moved])
                .is_err_and(|error| error.code == "firmware_ambiguous")
        );
    }

    #[test]
    fn bootloader_timeout_keeps_retry_and_reconnect_guidance() {
        let events = Arc::new(EventBus::default());
        let manager = FirmwareManager::new(events.clone(), Arc::new(SerialManager::new(events)));
        let mut job = recovery_job();
        job.device.target = Target::Vega;
        job.vega_dfu_timed_out = true;
        *manager.job.lock().unwrap() = Some(job);
        for (stage, code) in [
            ("awaiting-bootloader", "dfu_timeout"),
            ("waiting-for-vega", "vega_retry_timeout"),
        ] {
            manager.begin().unwrap();
            manager.stage(stage, "test", stage == "waiting-for-vega");
            manager.finish(Err(HostError::new(code, "No firmware was written.")));
            let state = manager.current();
            assert!(state.can_retry && !state.retry_connection_only);
            assert!(!state.busy && !state.cancellable);
            assert!(state.message.contains("different USB port"));
            assert!(state.message.contains("Retry update"));
        }
    }

    #[tokio::test]
    async fn recovery_retry_retains_checked_version_json_approval() {
        let events = Arc::new(EventBus::default());
        let manager = FirmwareManager::new(events.clone(), Arc::new(SerialManager::new(events)));
        let mut job = recovery_job();
        job.device.version_source = "version-json".into();
        // Reaches download without demanding unknown-version confirmation again.
        assert_eq!(
            manager.prepare(&mut job).await.unwrap_err().code,
            "firmware_cache"
        );
        job.device.version_source = "file-unverified".into();
        assert_eq!(
            manager.prepare(&mut job).await.unwrap_err().code,
            "firmware_unknown_confirmation"
        );
        job.device.version_source = "serial".into();
        job.device.version = Some("2.0.0".into());
        // A downgrade also reaches download using the retained checked version.
        assert_eq!(
            manager.prepare(&mut job).await.unwrap_err().code,
            "firmware_cache"
        );
    }
    #[tokio::test]
    async fn reconnect_retry_does_not_prepare_or_download_another_image() {
        let events = Arc::new(EventBus::default());
        let manager = Arc::new(FirmwareManager::new(
            events.clone(),
            Arc::new(SerialManager::new(events)),
        ));
        let mut job = recovery_job();
        job.awaiting_reconnect = true;
        // This target has no connection implementation. It fails immediately,
        // without opening hardware; preparing this job would reach a cache error.
        job.device.target = Target::Telemetry;
        *manager.job.lock().unwrap() = Some(job);
        manager.begin().unwrap();
        manager.spawn_update();
        tokio::time::timeout(Duration::from_secs(2), async {
            while manager.busy() {
                sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        let state = manager.current();
        assert_eq!(state.error.unwrap().code, "telemetry_on_device");
        assert_eq!(state.failed_stage.as_deref(), Some("reconnecting"));
        assert!(state.can_retry && state.retry_connection_only);
        assert!(!state.cancellable);
    }
    #[tokio::test]
    async fn cancellation_before_the_worker_starts_is_not_lost() {
        let events = Arc::new(EventBus::default());
        let manager = FirmwareManager::new(events.clone(), Arc::new(SerialManager::new(events)));
        manager.begin().unwrap();
        manager.stage("checking", "check", true);
        manager.cancel().unwrap();
        let error = tokio::time::timeout(Duration::from_millis(200), manager.cancellation())
            .await
            .unwrap();
        assert_eq!(error.code, "firmware_cancelled");
        manager.finish(Err(error));
        assert_eq!(manager.current().stage, "cancelled");
        assert!(!manager.busy());
    }
    #[test]
    fn telemetry_staging_checks_either_radio_for_reinstall_without_version_acknowledgement() {
        let mut versions = telemetry::Versions {
            ground_station: "1.3.0".into(),
            telemetry_1: Some("1.1.0".into()),
            telemetry_2: Some("1.2.0".into()),
        };
        let mut req = request();
        for offered in ["1.2.0", "1.1.0"] {
            assert_eq!(
                telemetry_version_policy(&versions, offered, &req)
                    .unwrap_err()
                    .code,
                "firmware_reinstall_confirmation"
            );
        }
        req.reinstall_confirmed = true;
        telemetry_version_policy(&versions, "1.2.0", &req).unwrap();
        telemetry_version_policy(&versions, "1.1.0", &req).unwrap();
        req.reinstall_confirmed = false;
        telemetry_version_policy(&versions, "1.0.0", &req).unwrap();
        versions.telemetry_1 = None;
        telemetry_version_policy(&versions, "1.3.0", &req).unwrap();
        assert_eq!(
            telemetry_version_policy(&versions, "1.2.0", &req)
                .unwrap_err()
                .code,
            "firmware_reinstall_confirmation"
        );
        versions.telemetry_2 = None;
        telemetry_version_policy(&versions, "1.2.0", &req).unwrap();
    }

    #[test]
    fn versions_allow_downgrades_and_require_reinstall_and_unknown_confirmation() {
        let mut req = request();
        assert!(version_policy(Some("1.0.0"), "1.1.0", &req).is_ok());
        assert!(version_policy(Some("2.0.0"), "1.1.0", &req).is_ok());
        assert!(version_policy(Some("3.1.0"), "3.0.2", &req).is_ok());
        assert!(version_policy(Some("3.1.0+local"), "3.0.2", &req).is_ok());
        assert!(version_policy(Some("1.1.0"), "1.1.0", &req).is_err());
        assert_eq!(
            version_policy(Some("1.1.0+local"), "1.1.0", &req)
                .unwrap_err()
                .code,
            "firmware_reinstall_confirmation"
        );
        req.reinstall_confirmed = true;
        assert!(version_policy(Some("1.1.0"), "1.1.0", &req).is_ok());
        assert!(version_policy(Some("1.1.0+local"), "1.1.0", &req).is_ok());
        assert!(version_policy(None, "1.1.0", &req).is_err());
        req.unknown_version_confirmed = true;
        assert!(version_policy(None, "1.1.0", &req).is_ok());
    }
    #[test]
    fn safety_fails_closed_and_verification_requires_live_exact_version() {
        for state in ["CALIBRATING", "READY"] {
            assert!(safe_vega_status(&[format!("State:       {state}")]).is_ok());
        }
        for state in [
            "THRUSTING",
            "COASTING",
            "DROGUE",
            "MAIN",
            "TOUCHDOWN",
            "INVALID",
            "",
        ] {
            assert!(safe_vega_status(&[format!("State: {state}")]).is_err());
        }
        assert!(
            safe_vega_status(&["State: COASTING".into()])
                .unwrap_err()
                .message
                .contains("Reported state: COASTING")
        );
        assert!(
            safe_vega_status(&[])
                .unwrap_err()
                .message
                .contains("Reported state: unknown")
        );
        assert!(verify_running_version(None, "1.2.3").is_err());
        assert!(verify_running_version(Some("1.2.2"), "1.2.3").is_err());
        assert!(verify_running_version(Some("1.2.3"), "1.2.3").is_ok());
        let mut req = request();
        req.no_unsaved_changes = false;
        assert!(validate_confirmations(&req, Target::Vega).is_err());
        assert!(validate_confirmations(&request(), Target::Telemetry).is_ok());
    }
    #[test]
    fn ambiguity_never_picks_first_device() {
        assert!(exactly_one::<u8>(vec![], "missing").is_err());
        assert!(exactly_one(vec![1, 2], "ambiguous").is_err());
        assert_eq!(exactly_one(vec![1], "ok").unwrap(), 1);
    }
    #[tokio::test]
    async fn cache_requires_matching_digest_and_revalidates_binary_on_retry() {
        let events = Arc::new(EventBus::default());
        let manager = FirmwareManager::new(events.clone(), Arc::new(SerialManager::new(events)));
        let root = std::env::temp_dir().join(format!("cats-firmware-test-{}", Uuid::new_v4()));
        manager.set_cache(root.clone());
        let directory = root.join("firmware");
        std::fs::create_dir_all(&directory).unwrap();
        let mut bytes = vec![0; 256];
        bytes[..4].copy_from_slice(&0x2002_0000u32.to_le_bytes());
        bytes[4..8].copy_from_slice(&0x0800_0021u32.to_le_bytes());
        let mut asset = Asset {
            id: 1,
            target: Target::Vega,
            version: "1.2.3".into(),
            name: "flight_computer-1.2.3.bin".into(),
            size: 256,
            release_url: String::new(),
            notes: String::new(),
            // A rejected cache must fail locally, without any network request.
            url: "invalid-url".into(),
            digest: Some(format!("sha256:{}", assets::hash(&bytes))),
        };
        let path = directory.join(format!("{}-{}", asset.id, asset.name));
        std::fs::write(&path, &bytes).unwrap();
        let validated = manager.download(&asset).await.unwrap();
        assert_eq!(validated, bytes);
        let mut corrupt = bytes.clone();
        corrupt[100] ^= 1; // Still structurally valid, but no longer the official content.
        std::fs::write(&path, &corrupt).unwrap();
        assert_eq!(validated, bytes); // A cache mutation cannot change the bytes passed to USB.
        assert!(assets::validate(&asset, &validated).is_ok());
        assert!(manager.download(&asset).await.is_err());
        assert!(!path.exists());

        asset.digest = None;
        std::fs::write(&path, &bytes).unwrap();
        assert!(manager.download(&asset).await.is_err()); // No persisted trust without a GitHub digest.
        manager
            .cache_hashes
            .lock()
            .unwrap()
            .insert(asset.id, assets::hash(&bytes));
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(manager.download(&asset).await.unwrap(), bytes);
        corrupt[0] = 1; // Invalid stack vector must fail even with a matching session hash.
        manager
            .cache_hashes
            .lock()
            .unwrap()
            .insert(asset.id, assets::hash(&corrupt));
        std::fs::write(&path, &corrupt).unwrap();
        assert!(manager.download(&asset).await.is_err());
        assert!(!path.exists());
        std::fs::remove_dir(directory).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[tokio::test]
    async fn native_lock_blocks_commands_and_cancel_cannot_interrupt_a_write() {
        let events = Arc::new(EventBus::default());
        let serial = Arc::new(SerialManager::new(events.clone()));
        let manager = FirmwareManager::new(events, serial.clone());
        manager.begin().unwrap();
        assert!(manager.begin().is_err());
        assert!(serial.ensure_available().is_err());
        manager.stage("downloading", "download", true);
        assert!(manager.cancel().is_ok());
        assert!(manager.check_cancelled().is_err());
        manager.stage("copying", "copy", false);
        assert!(manager.cancel().is_err());
        manager.finish(Err(HostError::new("gs_copy", "failed")));
        assert!(!manager.busy());
        assert_eq!(manager.current().failed_stage.as_deref(), Some("copying"));
        assert!(serial.ensure_available().is_ok());
    }
}
