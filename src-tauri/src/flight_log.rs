use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

use jiff::ZonedDateTime;
use serde_json::{Map, Value, json};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::error::HostError;

pub const MAX_FLIGHT_LOG_BYTES: u64 = 64 * 1024 * 1024;

pub struct FlightLogFile {
    pub name: String,
    pub bytes: Vec<u8>,
}

pub struct FlightLogSession {
    pub id: Uuid,
    pub source: String,
    pub name: String,
    pub bytes: Vec<u8>,
    pub flight_log: Value,
}

impl FlightLogSession {
    pub fn public(&self) -> Value {
        json!({
            "id": self.id,
            "source": self.source,
            "name": self.name,
            "size": self.bytes.len(),
            "flightLog": self.flight_log
        })
    }
}

#[derive(Clone)]
struct OnboardLog {
    id: Uuid,
    log_number: Option<u32>,
    name: String,
    location: OnboardLocation,
    size: u64,
}

#[derive(Clone)]
enum OnboardLocation {
    Mounted(PathBuf),
    #[cfg(target_os = "macos")]
    Vega(
        std::sync::Arc<crate::macos_vega_disk::ConnectedVolume>,
        crate::macos_vega_disk::FileEntry,
    ),
}

impl OnboardLocation {
    fn is_read_only(&self) -> bool {
        !matches!(self, Self::Mounted(_))
    }
}

impl OnboardLog {
    fn public(&self) -> Value {
        json!({
            "id": self.id,
            "logNumber": self.log_number,
            "name": self.name,
            "size": self.size,
            "readOnly": self.location.is_read_only()
        })
    }
}

fn public_onboard(logs: &HashMap<Uuid, OnboardLog>) -> Vec<Value> {
    let mut logs = logs.values().collect::<Vec<_>>();
    logs.sort_by(|left, right| {
        right
            .log_number
            .cmp(&left.log_number)
            .then_with(|| right.name.cmp(&left.name))
    });
    logs.into_iter().map(OnboardLog::public).collect()
}

#[derive(Default)]
struct FlightLogState {
    volume_root: Option<PathBuf>,
    protected_roots: HashSet<PathBuf>,
    onboard: HashMap<Uuid, OnboardLog>,
    hidden_names: HashSet<String>,
    session: Option<Arc<FlightLogSession>>,
}

#[derive(Default)]
pub struct FlightLogManager {
    state: Mutex<FlightLogState>,
    #[cfg(target_os = "macos")]
    vega: crate::macos_vega_disk::Cache,
}

fn read_u16(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn read_i16(bytes: &[u8], at: usize) -> Option<i16> {
    Some(i16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn read_u32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

fn read_f32(bytes: &[u8], at: usize) -> Option<f32> {
    Some(f32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

fn push(object: &mut Map<String, Value>, section: &str, record: Value) {
    object
        .get_mut(section)
        .and_then(Value::as_array_mut)
        .expect("flight-log section is an array")
        .push(record);
}

fn scale_section(log: &mut Value, section: &str, zero: f64, scales: &[(&str, f64)]) {
    let Some(records) = log[section].as_array_mut() else {
        return;
    };
    for record in records {
        if let Some(ts) = record["ts"].as_f64() {
            record["ts"] = json!((ts - zero) / 1000.0);
        }
        for (property, scale) in scales {
            if let Some(value) = record[*property].as_f64() {
                record[*property] = json!(value / scale);
            }
        }
    }
}

pub fn parse_flight_log(bytes: &[u8]) -> Value {
    let mut log = json!({
        "imu": [], "baro": [], "flightInfo": [], "orientationInfo": [],
        "filteredDataInfo": [], "gnssInfo": [], "flightStates": [],
        "eventInfo": [], "errorInfo": [], "voltageInfo": [],
        "byteCount": 0, "firstTs": -1, "lastTs": -1
    });
    let object = log.as_object_mut().unwrap();
    let Some(null) = bytes.iter().position(|byte| *byte == 0) else {
        object.insert("byteCount".into(), json!(bytes.len()));
        return log;
    };
    let mut index = null + 1;
    let mut first_ts: Option<u32> = None;
    let mut last_ts: Option<u32> = None;
    while index + 8 <= bytes.len() {
        let Some(ts) = read_u32(bytes, index) else {
            break;
        };
        let Some(record_type) = read_u32(bytes, index + 4) else {
            break;
        };
        index += 8;
        let sensor_id = record_type & 0x0f;
        let kind = record_type & !0x0f;
        let record = match kind {
            0x10 => {
                let Some(values) = (0..6)
                    .map(|offset| read_i16(bytes, index + offset * 2))
                    .collect::<Option<Vec<_>>>()
                else {
                    break;
                };
                index += 12;
                (
                    "imu",
                    json!({ "ts": ts, "id": format!("IMU{sensor_id}"), "Ax": values[0], "Ay": values[1], "Az": values[2], "Gx": values[3], "Gy": values[4], "Gz": values[5] }),
                )
            }
            0x20 => {
                let (Some(pressure), Some(temperature)) =
                    (read_u32(bytes, index), read_u32(bytes, index + 4))
                else {
                    break;
                };
                index += 8;
                (
                    "baro",
                    json!({ "ts": ts, "id": format!("BARO{sensor_id}"), "T": temperature, "P": pressure }),
                )
            }
            0x40 => {
                let (Some(height), Some(velocity), Some(acceleration)) = (
                    read_f32(bytes, index),
                    read_f32(bytes, index + 4),
                    read_f32(bytes, index + 8),
                ) else {
                    break;
                };
                index += 12;
                (
                    "flightInfo",
                    json!({ "ts": ts, "height": height, "velocity": velocity, "acceleration": acceleration }),
                )
            }
            0x80 => {
                let Some(values) = (0..4)
                    .map(|offset| read_i16(bytes, index + offset * 2))
                    .collect::<Option<Vec<_>>>()
                else {
                    break;
                };
                index += 8;
                // Vega firmware has used both 1,000 and 10,000 for quaternion encoding.
                // Normalize to a unit quaternion while preserving zero placeholders.
                let norm = values
                    .iter()
                    .map(|value| f64::from(*value).powi(2))
                    .sum::<f64>()
                    .sqrt()
                    .max(1.0);
                let values = values
                    .iter()
                    .map(|value| f64::from(*value) / norm)
                    .collect::<Vec<_>>();
                (
                    "orientationInfo",
                    json!({ "ts": ts, "q0_estimated": values[0], "q1_estimated": values[1], "q2_estimated": values[2], "q3_estimated": values[3] }),
                )
            }
            0x100 => {
                let (Some(altitude), Some(acceleration)) =
                    (read_f32(bytes, index), read_f32(bytes, index + 4))
                else {
                    break;
                };
                index += 8;
                (
                    "filteredDataInfo",
                    json!({ "ts": ts, "filteredAltitudeAGL": altitude, "filteredAcceleration": acceleration }),
                )
            }
            0x200 => {
                let Some(state) = read_u32(bytes, index) else {
                    break;
                };
                index += 4;
                ("flightStates", json!({ "ts": ts, "state": state }))
            }
            0x400 => {
                let (Some(event), Some(action), Some(argument)) = (
                    read_u32(bytes, index),
                    read_u16(bytes, index + 4),
                    read_u16(bytes, index + 6),
                ) else {
                    break;
                };
                index += 8;
                (
                    "eventInfo",
                    json!({ "ts": ts, "event": event, "action": action, "argument": argument }),
                )
            }
            0x800 => {
                let Some(error) = read_u32(bytes, index) else {
                    break;
                };
                index += 4;
                ("errorInfo", json!({ "ts": ts, "error": error }))
            }
            0x1000 => {
                let (Some(latitude), Some(longitude), Some(satellites)) = (
                    read_f32(bytes, index),
                    read_f32(bytes, index + 4),
                    bytes.get(index + 8).copied(),
                ) else {
                    break;
                };
                index += 9;
                (
                    "gnssInfo",
                    json!({ "ts": ts, "latitude": latitude, "longitude": longitude, "satellites": satellites }),
                )
            }
            0x2000 => {
                let Some(voltage) = read_u16(bytes, index) else {
                    break;
                };
                index += 2;
                ("voltageInfo", json!({ "ts": ts, "voltage": voltage }))
            }
            _ => break,
        };
        push(object, record.0, record.1);
        // Interleaved streams can arrive out of order. Only complete records
        // contribute to the time range shared by the viewer and HTML exports.
        first_ts = Some(first_ts.unwrap_or(ts).min(ts));
        last_ts = Some(last_ts.unwrap_or(ts).max(ts));
    }
    let first = first_ts.map(f64::from).unwrap_or(-1.0);
    let last = last_ts.map(f64::from).unwrap_or(-1.0);
    object.insert("byteCount".into(), json!(index));
    let zero = object["eventInfo"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|event| event["event"] == 2)
        .filter_map(|event| event["ts"].as_f64())
        .min_by(f64::total_cmp)
        .unwrap_or(first);
    object.insert("firstTs".into(), json!((first - zero) / 1000.0));
    object.insert("lastTs".into(), json!((last - zero) / 1000.0));
    scale_section(
        &mut log,
        "imu",
        zero,
        &[
            ("Gx", 14.28),
            ("Gy", 14.28),
            ("Gz", 14.28),
            ("Ax", 1024.0 / 9.81),
            ("Ay", 1024.0 / 9.81),
            ("Az", 1024.0 / 9.81),
        ],
    );
    scale_section(&mut log, "baro", zero, &[("T", 100.0)]);
    scale_section(&mut log, "orientationInfo", zero, &[]);
    scale_section(&mut log, "voltageInfo", zero, &[("voltage", 1000.0)]);
    for section in [
        "flightInfo",
        "filteredDataInfo",
        "gnssInfo",
        "eventInfo",
        "flightStates",
        "errorInfo",
    ] {
        scale_section(&mut log, section, zero, &[]);
    }
    log
}

fn contained(root: &Path, candidate: &Path) -> bool {
    candidate.starts_with(root)
}

fn validate_volume(root: &Path) -> Result<PathBuf, HostError> {
    let requested = fs::symlink_metadata(root).map_err(|_| {
        HostError::new(
            "invalid_cats_volume",
            "Choose the root of the mounted CATS drive.",
        )
    })?;
    if requested.file_type().is_symlink() {
        return Err(HostError::new(
            "invalid_cats_volume",
            "Choose the root of the mounted CATS drive.",
        ));
    }
    let root = fs::canonicalize(root).map_err(|_| {
        HostError::new(
            "invalid_cats_volume",
            "Choose the root of the mounted CATS drive.",
        )
    })?;
    if !fs::symlink_metadata(&root)
        .is_ok_and(|metadata| metadata.is_dir() && !metadata.file_type().is_symlink())
    {
        return Err(HostError::new(
            "invalid_cats_volume",
            "Choose the root of the mounted CATS drive.",
        ));
    }
    let readme = root.join("readme.txt");
    let metadata = fs::symlink_metadata(&readme).map_err(|_| {
        HostError::new(
            "invalid_cats_volume",
            "Choose the root of the mounted CATS drive.",
        )
    })?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 16_384 {
        return Err(HostError::new(
            "invalid_cats_volume",
            "Choose the root of the mounted CATS drive.",
        ));
    }
    let introduction = fs::read_to_string(readme)
        .unwrap_or_default()
        .chars()
        .take(200)
        .collect::<String>();
    if !introduction.to_lowercase().contains("welcome to cats!") {
        return Err(HostError::new(
            "invalid_cats_volume",
            "Choose the root of the mounted CATS drive.",
        ));
    }
    Ok(root)
}

fn list_volume_logs(root: &Path, hidden: &HashSet<String>) -> Result<Vec<OnboardLog>, HostError> {
    let mut logs = Vec::new();
    for entry in fs::read_dir(root)
        .map_err(|error| HostError::new("volume_read_failed", error.to_string()))?
    {
        let Ok(entry) = entry else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        if hidden.contains(&name.to_lowercase()) || !name.to_lowercase().ends_with(".cfl") {
            continue;
        }
        let Ok(metadata) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if !metadata.is_file()
            || metadata.file_type().is_symlink()
            || metadata.len() == 0
            || metadata.len() > MAX_FLIGHT_LOG_BYTES
        {
            continue;
        }
        let Ok(path) = fs::canonicalize(entry.path()) else {
            continue;
        };
        if !contained(root, &path) {
            continue;
        }
        let log_number = name
            .strip_prefix("fl")
            .or_else(|| name.strip_prefix("FL"))
            .and_then(|value| {
                value
                    .strip_suffix(".cfl")
                    .or_else(|| value.strip_suffix(".CFL"))
            })
            .and_then(|value| value.parse().ok());
        logs.push(OnboardLog {
            id: Uuid::new_v4(),
            log_number,
            name,
            location: OnboardLocation::Mounted(path),
            size: metadata.len(),
        });
    }
    logs.sort_by(|left, right| {
        right
            .log_number
            .cmp(&left.log_number)
            .then_with(|| right.name.cmp(&left.name))
    });
    Ok(logs)
}

impl FlightLogManager {
    pub async fn current(&self) -> Option<Value> {
        self.state
            .lock()
            .await
            .session
            .as_deref()
            .map(FlightLogSession::public)
    }

    pub async fn session(&self, id: &str) -> Result<Arc<FlightLogSession>, HostError> {
        let id = Uuid::parse_str(id)
            .map_err(|_| HostError::new("invalid_session", "Flight-log session ID is invalid."))?;
        self.state
            .lock()
            .await
            .session
            .as_ref()
            .filter(|session| session.id == id)
            .cloned()
            .ok_or_else(|| {
                HostError::new(
                    "stale_session",
                    "The selected flight-log session is no longer available.",
                )
            })
    }

    pub async fn original(
        &self,
        session_id: Option<&str>,
        log_id: Option<&str>,
    ) -> Result<FlightLogFile, HostError> {
        match (session_id, log_id) {
            (Some(id), None) => {
                let session = self.session(id).await?;
                Ok(FlightLogFile {
                    name: session.name.clone(),
                    bytes: session.bytes.clone(),
                })
            }
            (None, Some(id)) => self.read_onboard(id).await,
            _ => Err(HostError::new(
                "invalid_log",
                "Select either the current flight log or one onboard flight log.",
            )),
        }
    }

    pub async fn load_path(&self, path: PathBuf, source: &str) -> Result<Value, HostError> {
        self.state.lock().await.session = None;
        let file = Self::read_path(path)?;
        Ok(self.open_file(file, source).await)
    }

    fn read_path(path: PathBuf) -> Result<FlightLogFile, HostError> {
        let requested = fs::symlink_metadata(&path)
            .map_err(|error| HostError::new("flight_log_read_failed", error.to_string()))?;
        if requested.file_type().is_symlink() {
            return Err(HostError::new(
                "invalid_flight_log",
                "Flight-log path is not a regular file.",
            ));
        }
        let path = fs::canonicalize(path)
            .map_err(|error| HostError::new("flight_log_read_failed", error.to_string()))?;
        if path
            .extension()
            .and_then(|value| value.to_str())
            .is_none_or(|value| !value.eq_ignore_ascii_case("cfl"))
        {
            return Err(HostError::new(
                "invalid_flight_log",
                "File does not end with .cfl",
            ));
        }
        let metadata = fs::symlink_metadata(&path)
            .map_err(|error| HostError::new("flight_log_read_failed", error.to_string()))?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err(HostError::new(
                "invalid_flight_log",
                "Flight-log path is not a regular file.",
            ));
        }
        if metadata.len() == 0 {
            return Err(HostError::new("empty_flight_log", "File is empty"));
        }
        if metadata.len() > MAX_FLIGHT_LOG_BYTES {
            return Err(HostError::new(
                "flight_log_too_large",
                "Flight log exceeds the 64 MiB limit.",
            ));
        }
        let bytes = fs::read(&path)
            .map_err(|error| HostError::new("flight_log_read_failed", error.to_string()))?;
        if bytes.is_empty() || bytes.len() as u64 > MAX_FLIGHT_LOG_BYTES {
            return Err(HostError::new(
                "flight_log_changed",
                "Flight log changed while it was being loaded.",
            ));
        }
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        Ok(FlightLogFile { name, bytes })
    }

    async fn open_file(&self, file: FlightLogFile, source: &str) -> Value {
        let session = FlightLogSession {
            id: Uuid::new_v4(),
            source: source.into(),
            name: file.name,
            flight_log: parse_flight_log(&file.bytes),
            bytes: file.bytes,
        };
        let public = session.public();
        self.state.lock().await.session = Some(Arc::new(session));
        public
    }

    pub async fn select_volume(&self, root: PathBuf) -> Result<Value, HostError> {
        let root = validate_volume(&root)?;
        let mut state = self.state.lock().await;
        if state.volume_root.as_ref() != Some(&root) {
            state.hidden_names.clear();
        }
        state.protected_roots.insert(root.clone());
        let logs = list_volume_logs(&root, &state.hidden_names)?;
        state.volume_root = Some(root);
        state.onboard = logs.into_iter().map(|log| (log.id, log)).collect();
        Ok(json!({ "status": "ready", "logs": public_onboard(&state.onboard) }))
    }

    pub async fn discover(&self) -> Value {
        self.find_onboard(false).await
    }

    async fn find_onboard(&self, _refresh_vega: bool) -> Value {
        if let Ok(path) = std::env::var("CATS_FAKE_CATS_DRIVE") {
            return self
                .select_volume(PathBuf::from(path))
                .await
                .unwrap_or_else(|_| json!({ "status": "not-found", "logs": [] }));
        }
        let mut matches = mounted_cats_volumes();
        if matches.len() == 1 {
            return self
                .select_volume(matches.remove(0))
                .await
                .unwrap_or_else(|_| json!({ "status": "unavailable", "logs": [] }));
        }
        let status = if matches.len() > 1 {
            "multiple"
        } else {
            "not-found"
        };
        #[cfg(target_os = "macos")]
        let status = if matches.is_empty() {
            match self.discover_vega_disk(_refresh_vega).await {
                Ok(result) => return result,
                Err(status) => status,
            }
        } else {
            status
        };
        self.clear().await;
        json!({ "status": status, "logs": [] })
    }

    #[cfg(target_os = "macos")]
    async fn discover_vega_disk(&self, refresh: bool) -> Result<Value, &'static str> {
        use crate::macos_vega_disk::Access;
        let volume = match self.vega.get(refresh).await {
            Ok(Access::Missing) => return Err("not-found"),
            Ok(Access::Multiple) => return Err("multiple"),
            Ok(Access::NeedsSetup) => return Err("mac-access-required"),
            Ok(Access::NeedsUpgrade) => return Err("mac-access-upgrade"),
            Ok(Access::Ready(volume)) => volume,
            Err(error) => {
                eprintln!(
                    "Vega log discovery failed ({}): {}",
                    error.code, error.message
                );
                return Err("unavailable");
            }
        };
        let mut state = self.state.lock().await;
        if state.onboard.values().any(|log| {
            matches!(&log.location, OnboardLocation::Vega(previous, _)
                if std::sync::Arc::ptr_eq(previous, &volume))
        }) {
            return Ok(json!({ "status": "ready", "logs": public_onboard(&state.onboard) }));
        }
        let logs = volume.entries().iter().cloned().map(|file| {
            let id = Uuid::new_v4();
            (
                id,
                OnboardLog {
                    id,
                    log_number: file.name[2..5].parse().ok(),
                    name: file.name.clone(),
                    size: u64::from(file.size),
                    location: OnboardLocation::Vega(std::sync::Arc::clone(&volume), file),
                },
            )
        });
        state.volume_root = None;
        state.hidden_names.clear();
        state.onboard = logs.collect();
        Ok(json!({ "status": "ready", "logs": public_onboard(&state.onboard) }))
    }

    pub async fn refresh(&self) -> Value {
        let root = self.state.lock().await.volume_root.clone();
        match root {
            Some(root) => self
                .select_volume(root)
                .await
                .unwrap_or_else(|_| json!({ "status": "unavailable", "logs": [] })),
            None => self.find_onboard(true).await,
        }
    }

    #[cfg(target_os = "macos")]
    pub async fn watch_vega(&self, event_bus: &crate::events::EventBus) {
        use crate::macos_vega_disk::{detected_devices, is_vega};
        use futures_util::StreamExt;
        use nusb::hotplug::HotplugEvent;

        let Ok(mut events) = nusb::watch_devices() else {
            return;
        };
        let mut connected = detected_devices()
            .await
            .map(|devices| devices.map(|device| device.id()).collect::<HashSet<_>>())
            .unwrap_or_default();
        while let Some(event) = events.next().await {
            match event {
                HotplugEvent::Connected(device) if is_vega(&device) => {
                    connected.insert(device.id());
                }
                HotplugEvent::Disconnected(id) if connected.remove(&id) => {
                    self.vega.detach(id).await;
                    let mut state = self.state.lock().await;
                    state.onboard.retain(|_, log| {
                        !matches!(&log.location, OnboardLocation::Vega(volume, _)
                            if volume.matches_attachment(id))
                    });
                }
                _ => continue,
            }
            event_bus.send("flight-log:vega-changed", json!(!connected.is_empty()));
        }
    }

    pub async fn clear(&self) -> Value {
        let mut state = self.state.lock().await;
        state.volume_root = None;
        state.onboard.clear();
        state.hidden_names.clear();
        json!({ "status": "not-found", "logs": [] })
    }

    pub async fn serial_disconnected(&self) -> Value {
        #[cfg(target_os = "macos")]
        {
            let state = self.state.lock().await;
            if let Some(volume) = state.onboard.values().find_map(|log| match &log.location {
                OnboardLocation::Vega(volume, _) => Some(volume),
                _ => None,
            }) && volume.is_attached().await.unwrap_or(false)
            {
                return json!({ "status": "ready", "logs": public_onboard(&state.onboard) });
            }
        }
        self.clear().await
    }

    pub async fn open_onboard(&self, id: &str) -> Result<Value, HostError> {
        let file = self.read_onboard(id).await?;
        Ok(self.open_file(file, "onboard").await)
    }

    async fn read_onboard(&self, id: &str) -> Result<FlightLogFile, HostError> {
        let id = Uuid::parse_str(id)
            .map_err(|_| HostError::new("invalid_log", "Onboard flight-log ID is invalid."))?;
        let (root, log) = {
            let state = self.state.lock().await;
            let log = state.onboard.get(&id).cloned().ok_or_else(|| {
                HostError::new(
                    "stale_log",
                    "This onboard flight log is no longer available.",
                )
            })?;
            (state.volume_root.clone(), log)
        };
        match log.location {
            OnboardLocation::Mounted(path) => {
                let real = fs::canonicalize(path)
                    .map_err(|error| HostError::new("flight_log_read_failed", error.to_string()))?;
                if !root.is_some_and(|root| contained(&root, &real)) {
                    return Err(HostError::new(
                        "path_escape",
                        "Rejected a flight log outside the selected CATS drive.",
                    ));
                }
                Self::read_path(real)
            }
            #[cfg(target_os = "macos")]
            OnboardLocation::Vega(volume, file) => Ok(FlightLogFile {
                name: log.name,
                bytes: volume.read(&file).await?,
            }),
        }
    }

    pub async fn onboard_name(&self, id: &str) -> Result<String, HostError> {
        let id = Uuid::parse_str(id)
            .map_err(|_| HostError::new("invalid_log", "Onboard flight-log ID is invalid."))?;
        self.state
            .lock()
            .await
            .onboard
            .get(&id)
            .filter(|log| !log.location.is_read_only())
            .map(|log| log.name.clone())
            .ok_or_else(|| {
                HostError::new(
                    "stale_log",
                    "This onboard flight log is no longer available.",
                )
            })
    }

    pub async fn hide_onboard(&self, id: &str) -> Result<Value, HostError> {
        let id = Uuid::parse_str(id)
            .map_err(|_| HostError::new("invalid_log", "Onboard flight-log ID is invalid."))?;
        let mut state = self.state.lock().await;
        let log = state.onboard.remove(&id).ok_or_else(|| {
            HostError::new(
                "stale_log",
                "This onboard flight log is no longer available.",
            )
        })?;
        state.hidden_names.insert(log.name.to_lowercase());
        Ok(json!({ "status": "ready", "logs": public_onboard(&state.onboard) }))
    }

    pub async fn assert_destination(&self, destination: &Path) -> Result<PathBuf, HostError> {
        let destination = std::path::absolute(destination)
            .map_err(|error| HostError::new("invalid_destination", error.to_string()))?;
        let parent = fs::canonicalize(destination.parent().unwrap_or(Path::new(".")))
            .map_err(|error| HostError::new("invalid_destination", error.to_string()))?;
        let state = self.state.lock().await;
        if state
            .protected_roots
            .iter()
            .any(|root| contained(root, &parent))
        {
            return Err(HostError::new(
                "protected_destination",
                "Flight logs cannot be written to the mounted CATS drive.",
            ));
        }
        if let Ok(existing) = fs::canonicalize(&destination)
            && state
                .protected_roots
                .iter()
                .any(|root| contained(root, &existing))
        {
            return Err(HostError::new(
                "protected_destination",
                "Flight logs cannot be written to the mounted CATS drive.",
            ));
        }
        Ok(destination)
    }
}

fn mounted_cats_volumes() -> Vec<PathBuf> {
    #[cfg(target_os = "windows")]
    let candidates = ('A'..='Z')
        .map(|letter| PathBuf::from(format!("{letter}:\\")))
        .collect::<Vec<_>>();
    #[cfg(target_os = "macos")]
    let candidates = child_directories(Path::new("/Volumes"), 0);
    #[cfg(all(unix, not(target_os = "macos")))]
    let candidates = ["/media", "/run/media", "/mnt"]
        .into_iter()
        .flat_map(|root| child_directories(Path::new(root), 1))
        .collect::<Vec<_>>();
    let mut matches = candidates
        .into_iter()
        .filter_map(|candidate| validate_volume(&candidate).ok())
        .collect::<Vec<_>>();
    matches.sort();
    matches.dedup();
    matches
}

#[cfg(not(target_os = "windows"))]
fn child_directories(root: &Path, depth: usize) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let direct = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            fs::symlink_metadata(entry.path())
                .ok()
                .filter(|metadata| metadata.is_dir() && !metadata.file_type().is_symlink())
                .map(|_| entry.path())
        })
        .collect::<Vec<_>>();
    if depth == 0 {
        return direct;
    }
    let mut all = direct.clone();
    for directory in direct {
        all.extend(child_directories(&directory, depth - 1));
    }
    all
}

fn collect_columns(value: &Value, prefix: &str, columns: &mut Vec<String>) {
    let Some(object) = value.as_object() else {
        return;
    };
    for (key, value) in object {
        let path = if prefix.is_empty() {
            key.clone()
        } else {
            format!("{prefix}.{key}")
        };
        if value.is_object() {
            collect_columns(value, &path, columns);
        } else if !columns.contains(&path) {
            columns.push(path);
        }
    }
}

fn path_value<'a>(value: &'a Value, path: &str) -> Option<&'a Value> {
    path.split('.')
        .try_fold(value, |current, key| current.get(key))
}

fn csv_field(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return String::new();
    };
    if value.is_null() {
        return String::new();
    }
    let text = value
        .as_str()
        .map(ToString::to_string)
        .unwrap_or_else(|| value.to_string());
    if text.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text
    }
}

pub fn to_csv(records: &Value) -> Result<String, HostError> {
    let records = records
        .as_array()
        .ok_or_else(|| HostError::new("invalid_csv", "CSV input must be an array."))?;
    if records.is_empty() {
        return Ok("No data recorded".into());
    }
    let mut columns = Vec::new();
    for record in records {
        collect_columns(record, "", &mut columns);
    }
    let mut rows = vec![columns.join(",")];
    for record in records {
        rows.push(
            columns
                .iter()
                .map(|column| csv_field(path_value(record, column)))
                .collect::<Vec<_>>()
                .join(","),
        );
    }
    Ok(rows.join("\n"))
}

pub fn export_name(name: &str, suffix: &str) -> String {
    export_name_at(name, suffix, &ZonedDateTime::now())
}

fn export_name_at(name: &str, suffix: &str, local: &ZonedDateTime) -> String {
    format!("{name}_{suffix}_{}", local.strftime("%m%d%Y_%H%M%S"))
}

pub fn standalone_html(
    flight_log: &Value,
    options: &Value,
    viewer: &str,
) -> Result<String, HostError> {
    let template = include_str!("../../templates/plots.html");
    let data = serde_json::to_string(&(flight_log, options))
        .map_err(|error| HostError::new("flight_log_encode_failed", error.to_string()))?
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    Ok(template
        .replacen("/* VIEWER */", &viewer.replace("</script", "<\\/script"), 1)
        .replacen("/* FLIGHT_DATA */", &data, 1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_names_use_local_calendar_date_and_time() {
        let local = "2026-01-01T00:05:09+01:00[+01:00]".parse().unwrap();
        assert_eq!(
            export_name_at("flight", "plots", &local),
            "flight_plots_01012026_000509"
        );
    }

    #[test]
    fn orientation_records_support_both_firmware_scales() {
        for (component, expected) in [(0_i16, 0.0), (500_i16, 0.5), (5000_i16, 0.5)] {
            let mut bytes = b"3.1.0\0".to_vec();
            bytes.extend_from_slice(&1000_u32.to_le_bytes());
            bytes.extend_from_slice(&0x80_u32.to_le_bytes());
            for value in [component, -component, component, -component] {
                bytes.extend_from_slice(&value.to_le_bytes());
            }
            let log = parse_flight_log(&bytes);
            let orientation = &log["orientationInfo"][0];
            assert_eq!(orientation["q0_estimated"], expected);
            assert_eq!(orientation["q1_estimated"], -expected);
            assert_eq!(orientation["q2_estimated"], expected);
            assert_eq!(orientation["q3_estimated"], -expected);
            assert_eq!(orientation["ts"], 0.0);
        }
    }

    #[test]
    fn parses_and_scales_a_flight_record() {
        let mut bytes = b"3.1.0\0".to_vec();
        bytes.extend_from_slice(&1000_u32.to_le_bytes());
        bytes.extend_from_slice(&0x40_u32.to_le_bytes());
        bytes.extend_from_slice(&1.5_f32.to_le_bytes());
        bytes.extend_from_slice(&2.5_f32.to_le_bytes());
        bytes.extend_from_slice(&3.5_f32.to_le_bytes());
        let log = parse_flight_log(&bytes);
        assert_eq!(log["flightInfo"][0]["height"], 1.5);
        assert_eq!(log["flightInfo"][0]["ts"], 0.0);
    }

    #[test]
    fn time_bounds_span_complete_records_in_any_order() {
        let mut bytes = b"3.1.0\0".to_vec();
        for time in [3000_u32, 2000] {
            bytes.extend_from_slice(&time.to_le_bytes());
            bytes.extend_from_slice(&0x400_u32.to_le_bytes());
            bytes.extend_from_slice(&2_u32.to_le_bytes());
            bytes.extend_from_slice(&0_u32.to_le_bytes());
        }
        for time in [1000_u32, 5000, 4000] {
            bytes.extend_from_slice(&time.to_le_bytes());
            bytes.extend_from_slice(&0x40_u32.to_le_bytes());
            bytes.extend_from_slice(&[0; 12]);
        }
        // A trailing header without its payload must not stretch the plot.
        bytes.extend_from_slice(&9000_u32.to_le_bytes());
        bytes.extend_from_slice(&0x40_u32.to_le_bytes());
        let log = parse_flight_log(&bytes);
        assert_eq!(log["firstTs"], -1.0);
        assert_eq!(log["lastTs"], 3.0);
        assert_eq!(log["eventInfo"][0]["ts"], 1.0);
        assert_eq!(log["eventInfo"][1]["ts"], 0.0);
        assert_eq!(log["flightInfo"][1]["ts"], 3.0);
        assert_eq!(log["flightInfo"][2]["ts"], 2.0);
    }

    #[test]
    fn csv_and_inline_html_escape_untrusted_values() {
        let csv = to_csv(&json!([{ "ts": 1, "label": "A, \"quoted\"\nvalue" }])).unwrap();
        assert!(csv.contains("\"A, \"\"quoted\"\"\nvalue\""));
        let html = standalone_html(
            &json!({ "label": "</script>" }),
            &json!({"units": "imperial", "definitions": [{"title":"</script><img>"}]}),
            "const tag = '</script>';",
        )
        .unwrap();
        assert!(!html.contains("\"</script>\""));
        assert!(!html.contains("<img>"));
        assert!(html.contains(r"\u003c/script\u003e"));
        assert!(html.contains(r"<\/script>"));
        assert!(html.contains("\"units\":\"imperial\""));
        assert!(!html.contains("/* FLIGHT_DATA */"));
        assert!(!html.contains("/* VIEWER */"));
    }

    #[test]
    fn onboard_logs_remain_newest_first_after_hash_map_storage() {
        let mut logs = HashMap::new();
        for (number, name) in [(2, "fl002.cfl"), (10, "fl010.cfl"), (1, "fl001.cfl")] {
            let id = Uuid::new_v4();
            logs.insert(
                id,
                OnboardLog {
                    id,
                    log_number: Some(number),
                    name: name.into(),
                    location: OnboardLocation::Mounted(PathBuf::from(name)),
                    size: 1,
                },
            );
        }
        assert_eq!(
            public_onboard(&logs)
                .iter()
                .map(|log| log["name"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["fl010.cfl", "fl002.cfl", "fl001.cfl"]
        );
    }

    #[tokio::test]
    async fn reading_onboard_originals_preserves_the_viewed_session() {
        let root = std::env::temp_dir().join(format!("cats-logs-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        fs::write(root.join("readme.txt"), "Welcome to CATS!").unwrap();
        fs::write(root.join("fl002.cfl"), b"onboard").unwrap();
        let manager = FlightLogManager::default();
        let volume = manager.select_volume(root.clone()).await.unwrap();
        let log_id = volume["logs"][0]["id"].as_str().unwrap();
        let file = manager.original(None, Some(log_id)).await.unwrap();
        assert_eq!(file.name, "fl002.cfl");
        assert_eq!(file.bytes, b"onboard");
        assert!(manager.current().await.is_none());

        fs::write(root.join("local.cfl"), b"local").unwrap();
        let viewed = manager
            .load_path(root.join("local.cfl"), "local")
            .await
            .unwrap();
        let session_id = viewed["id"].as_str().unwrap();
        let file = manager.original(None, Some(log_id)).await.unwrap();
        assert_eq!(file.bytes, b"onboard");
        let local = manager.original(Some(session_id), None).await.unwrap();
        assert_eq!(local.bytes, b"local");
        assert!(manager.original(None, None).await.is_err());
        assert!(
            manager
                .original(Some(session_id), Some(log_id))
                .await
                .is_err()
        );
        manager.clear().await;
        assert!(manager.original(None, Some(log_id)).await.is_err());
        assert_eq!(manager.current().await.unwrap(), viewed);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "requires CATS_VEGA_LOG_PATH pointing to a mounted Vega log"]
    fn hardware_mounted_log_parses_read_only() {
        let path = std::env::var("CATS_VEGA_LOG_PATH").expect("set CATS_VEGA_LOG_PATH");
        let bytes = fs::read(path).unwrap();
        let log = parse_flight_log(&bytes);
        let record_count = [
            "imu",
            "baro",
            "flightInfo",
            "orientationInfo",
            "filteredDataInfo",
            "gnssInfo",
            "flightStates",
            "eventInfo",
            "errorInfo",
            "voltageInfo",
        ]
        .into_iter()
        .map(|section| log[section].as_array().unwrap().len())
        .sum::<usize>();
        assert!(!bytes.is_empty());
        assert!(log["byteCount"].as_u64().unwrap_or_default() > 0);
        assert!(record_count > 0);
        for row in log["orientationInfo"].as_array().unwrap() {
            let norm = [
                "q0_estimated",
                "q1_estimated",
                "q2_estimated",
                "q3_estimated",
            ]
            .into_iter()
            .map(|key| row[key].as_f64().unwrap().powi(2))
            .sum::<f64>()
            .sqrt();
            assert!(norm == 0.0 || (norm - 1.0).abs() < 1e-9);
        }
        eprintln!(
            "Parsed {} bytes into {} records ({:.3}s to {:.3}s).",
            log["byteCount"], record_count, log["firstTs"], log["lastTs"]
        );
    }
}
