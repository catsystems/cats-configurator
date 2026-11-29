// Vega 3.0.2 writes FAT32 metadata even when its virtual disk has a FAT12-sized
// cluster count. The FAT32 BPB and the CATS readme identify the known layout.
use std::{
    fs,
    future::Future,
    io,
    ops::Range,
    os::unix::fs::MetadataExt,
    path::Path,
    process::{Output, Stdio},
    sync::Arc,
    time::Duration,
};

use nusb::{DeviceId, DeviceInfo};
use tokio::{process::Command, sync::Mutex};

use crate::error::HostError;

const HELPER: &str = "/Library/PrivilegedHelperTools/com.catsystems.vega-log-reader";
pub const INSTALLER: &str = "Vega Log Access.pkg";
const MAX_DISK: usize = 64 * 1024 * 1024;
const SECTOR: usize = 512;
const READ_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Clone, Debug)]
pub struct FileEntry {
    pub name: String,
    pub size: u32,
    first_cluster: u32,
}

struct Volume {
    fat_start: usize,
    fat_entries: usize,
    data_start: usize,
    cluster_size: usize,
    clusters: usize,
    root_cluster: u32,
}

fn u16_at(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        bytes.get(offset..offset + 2)?.try_into().ok()?,
    ))
}

fn u32_at(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

fn invalid_disk() -> HostError {
    HostError::new(
        "invalid_vega_disk",
        "The Vega disk could not be read safely.",
    )
}

impl Volume {
    fn parse(boot: &[u8], partition: usize) -> Option<Self> {
        let sectors_per_cluster = boot[13] as usize;
        let reserved = u16_at(boot, 14)? as usize;
        let fats = boot[16] as usize;
        let sectors_per_fat = u32_at(boot, 36)? as usize;
        let sectors = u32_at(boot, 32)? as usize;
        if boot[510..512] != [0x55, 0xaa]
            || boot[82..90] != *b"FAT32   "
            || u16_at(boot, 11)? as usize != SECTOR
            || !sectors_per_cluster.is_power_of_two()
            || reserved < 2
            || !(1..=2).contains(&fats)
            || sectors_per_fat == 0
            || u16_at(boot, 17)? != 0
            || u16_at(boot, 22)? != 0
            || u32_at(boot, 28)? as usize != partition / SECTOR
            || partition.checked_add(sectors.checked_mul(SECTOR)?)? > MAX_DISK
        {
            return None;
        }
        let first_data = reserved.checked_add(fats.checked_mul(sectors_per_fat)?)?;
        let clusters = sectors.checked_sub(first_data)? / sectors_per_cluster;
        if clusters == 0 {
            return None;
        }
        let root_cluster = u32_at(boot, 44)?;
        let volume = Self {
            fat_start: partition + reserved * SECTOR,
            fat_entries: sectors_per_fat * SECTOR / 4,
            data_start: partition + first_data * SECTOR,
            cluster_size: sectors_per_cluster * SECTOR,
            clusters,
            root_cluster,
        };
        volume.cluster_range(root_cluster)?;
        Some(volume)
    }

    fn cluster_range(&self, cluster: u32) -> Option<Range<usize>> {
        let index = cluster.checked_sub(2)? as usize;
        if index >= self.clusters {
            return None;
        }
        let offset = self.data_start + index * self.cluster_size;
        Some(offset..offset + self.cluster_size)
    }

    fn next(&self, fat: &[u8], cluster: u32) -> Option<u32> {
        if cluster as usize >= self.fat_entries {
            return None;
        }
        Some(u32_at(fat, cluster as usize * 4)? & 0x0fff_ffff)
    }

    fn file_ranges(&self, fat: &[u8], file: &FileEntry) -> Result<Vec<Range<usize>>, HostError> {
        let mut remaining = file.size as usize;
        if remaining == 0 || remaining > self.clusters * self.cluster_size {
            return Err(invalid_disk());
        }
        let mut ranges: Vec<Range<usize>> = Vec::new();
        let mut cluster = file.first_cluster;
        let mut seen = std::collections::HashSet::new();
        while remaining > 0 {
            if !seen.insert(cluster) {
                return Err(invalid_disk());
            }
            let block = self.cluster_range(cluster).ok_or_else(invalid_disk)?;
            let take = block.len().min(remaining);
            // The virtual FAT normally stores each log in contiguous clusters.
            // Read neighboring clusters together in one request.
            if let Some(previous) = ranges.last_mut().filter(|range| range.end == block.start) {
                previous.end = block.start + take;
            } else {
                ranges.push(block.start..block.start + take);
            }
            remaining -= take;
            cluster = self.next(fat, cluster).ok_or_else(invalid_disk)?;
        }
        if cluster < 0x0fff_fff8 {
            return Err(invalid_disk());
        }
        Ok(ranges)
    }

    async fn read_file(
        &self,
        reader: &impl SectorReader,
        fat: &[u8],
        file: &FileEntry,
    ) -> Result<Vec<u8>, HostError> {
        let ranges = self.file_ranges(fat, file)?;
        let mut contents = Vec::with_capacity(file.size as usize);
        for range in ranges {
            let bytes = reader
                .sectors(range.start..range.end.next_multiple_of(SECTOR))
                .await?;
            contents.extend_from_slice(bytes.get(..range.len()).ok_or_else(invalid_disk)?);
        }
        Ok(contents)
    }

    async fn logs(
        &self,
        reader: &impl SectorReader,
        fat: &[u8],
    ) -> Result<Vec<FileEntry>, HostError> {
        let mut cluster = self.root_cluster;
        let mut seen = std::collections::HashSet::new();
        let mut logs = Vec::new();
        let mut names = std::collections::HashSet::new();
        let mut readme = None;
        'directory: loop {
            if !seen.insert(cluster) || seen.len() > 32 {
                return Err(invalid_disk());
            }
            let cluster_bytes = reader
                .sectors(self.cluster_range(cluster).ok_or_else(invalid_disk)?)
                .await?;
            for entry in cluster_bytes.as_chunks::<32>().0 {
                if entry[0] == 0 {
                    break 'directory;
                }
                if entry[0] == 0xe5 || entry[11] & 0x18 != 0 {
                    continue;
                }
                let size = u32_at(entry, 28).ok_or_else(invalid_disk)?;
                let first_cluster = u32::from(u16_at(entry, 20).ok_or_else(invalid_disk)?) << 16
                    | u32::from(u16_at(entry, 26).ok_or_else(invalid_disk)?);
                if entry[..11].eq_ignore_ascii_case(b"README  TXT") && (1..=16_384).contains(&size)
                {
                    readme = Some(FileEntry {
                        name: "readme.txt".into(),
                        size,
                        first_cluster,
                    });
                } else if let [
                    b'F' | b'f',
                    b'L' | b'l',
                    a @ b'0'..=b'9',
                    b @ b'0'..=b'9',
                    c @ b'0'..=b'9',
                    b' ',
                    b' ',
                    b' ',
                    b'C' | b'c',
                    b'F' | b'f',
                    b'L' | b'l',
                ] = entry[..11]
                    && size > 0
                    && self.cluster_range(first_cluster).is_some()
                {
                    let name = format!("fl{}{}{}.cfl", a as char, b as char, c as char);
                    if !names.insert(name.clone()) {
                        return Err(invalid_disk());
                    }
                    logs.push(FileEntry {
                        name,
                        size,
                        first_cluster,
                    });
                }
            }
            cluster = self.next(fat, cluster).ok_or_else(invalid_disk)?;
            if cluster >= 0x0fff_fff8 {
                break;
            }
        }
        let readme = readme.ok_or_else(invalid_disk)?;
        let readme = self.read_file(reader, fat, &readme).await?;
        if !String::from_utf8_lossy(&readme)
            .to_ascii_lowercase()
            .contains("welcome to cats!")
        {
            return Err(invalid_disk());
        }
        Ok(logs)
    }
}

trait SectorReader {
    fn sectors(
        &self,
        range: Range<usize>,
    ) -> impl Future<Output = Result<Vec<u8>, HostError>> + Send;
}

enum Attachment {
    Missing,
    Multiple,
    Connected { device: DeviceId, registry_id: u64 },
}

pub fn is_vega(device: &DeviceInfo) -> bool {
    device.vendor_id() == 0xcafe && device.product_id() == 0x4003
}

pub async fn detected_devices() -> Result<impl Iterator<Item = DeviceInfo>, HostError> {
    Ok(nusb::list_devices()
        .await
        .map_err(|error| HostError::new("vega_device_list_failed", error.to_string()))?
        .filter(is_vega))
}

async fn attachment() -> Result<Attachment, HostError> {
    let mut devices = detected_devices().await?;
    Ok(match (devices.next(), devices.next()) {
        (None, _) => Attachment::Missing,
        (Some(_), Some(_)) => Attachment::Multiple,
        (Some(device), None) => Attachment::Connected {
            device: device.id(),
            registry_id: device.registry_entry_id(),
        },
    })
}

struct Catalog {
    volume: Volume,
    fat: Vec<u8>,
    entries: Vec<FileEntry>,
}

impl Catalog {
    async fn read(reader: &impl SectorReader) -> Result<Self, HostError> {
        let mbr = reader.sectors(0..SECTOR).await?;
        if mbr.get(510..512) != Some(&[0x55, 0xaa]) || mbr[450] != 0x0c {
            return Err(invalid_disk());
        }
        let partition = (u32_at(&mbr, 454).ok_or_else(invalid_disk)? as usize)
            .checked_mul(SECTOR)
            .filter(|offset| (SECTOR..MAX_DISK).contains(offset))
            .ok_or_else(invalid_disk)?;
        let boot = reader.sectors(partition..partition + SECTOR).await?;
        let volume = Volume::parse(&boot, partition).ok_or_else(invalid_disk)?;
        let fat = reader
            .sectors(volume.fat_start..volume.fat_start + volume.fat_entries * 4)
            .await?;
        let entries = volume.logs(reader, &fat).await?;
        Ok(Self {
            volume,
            fat,
            entries,
        })
    }
}

pub struct ConnectedVolume {
    device: DeviceId,
    reader: HelperReader,
    catalog: Catalog,
}

impl ConnectedVolume {
    pub fn matches_attachment(&self, id: DeviceId) -> bool {
        self.device == id
    }

    pub fn entries(&self) -> &[FileEntry] {
        &self.catalog.entries
    }

    pub async fn is_attached(&self) -> Result<bool, HostError> {
        Ok(
            matches!(attachment().await?, Attachment::Connected { device, .. } if device == self.device),
        )
    }

    pub async fn read(&self, file: &FileEntry) -> Result<Vec<u8>, HostError> {
        if !self.is_attached().await? {
            return Err(vega_disconnected());
        }
        self.catalog
            .volume
            .read_file(&self.reader, &self.catalog.fat, file)
            .await
    }
}

pub enum Access {
    Missing,
    Multiple,
    NeedsSetup,
    NeedsUpgrade,
    Ready(Arc<ConnectedVolume>),
}

#[derive(Default)]
pub struct Cache {
    // Only FAT and directory metadata is kept between requests.
    connected: Mutex<Option<Arc<ConnectedVolume>>>,
}

impl Cache {
    pub async fn get(&self, refresh: bool) -> Result<Access, HostError> {
        let mut connected = self.connected.lock().await;
        let (device, registry_id) = match attachment().await? {
            Attachment::Connected {
                device,
                registry_id,
            } => (device, registry_id),
            Attachment::Missing => {
                *connected = None;
                return Ok(Access::Missing);
            }
            Attachment::Multiple => {
                *connected = None;
                return Ok(Access::Multiple);
            }
        };
        if let Some(volume) = connected.as_ref()
            && !refresh
            && volume.device == device
        {
            return Ok(Access::Ready(Arc::clone(volume)));
        }
        *connected = None;
        let reader = match installed_helper().await? {
            HelperStatus::Missing => return Ok(Access::NeedsSetup),
            HelperStatus::OlderProtocol => return Ok(Access::NeedsUpgrade),
            HelperStatus::Ready => HelperReader { registry_id },
        };
        let catalog = match Catalog::read(&reader).await {
            Err(error) if error.code == "vega_disk_missing" => return Ok(Access::Missing),
            Err(error) if error.code == "vega_disk_multiple" => return Ok(Access::Multiple),
            result => result?,
        };
        let volume = Arc::new(ConnectedVolume {
            device,
            reader,
            catalog,
        });
        if !volume.is_attached().await? {
            return Ok(Access::Missing);
        }
        *connected = Some(Arc::clone(&volume));
        Ok(Access::Ready(volume))
    }

    pub async fn detach(&self, id: DeviceId) {
        let mut connected = self.connected.lock().await;
        if connected.as_ref().is_some_and(|volume| volume.device == id) {
            *connected = None;
        }
    }
}

fn io_error(error: io::Error) -> HostError {
    HostError::new("vega_reader_failed", error.to_string())
}

fn vega_disconnected() -> HostError {
    HostError::new(
        "vega_disk_missing",
        "Vega disconnected. Reconnect it and refresh its flight logs.",
    )
}

async fn run_helper(args: &[&str]) -> Result<Output, HostError> {
    let mut command = Command::new(HELPER);
    command
        .args(args)
        .env_clear()
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    tokio::time::timeout(READ_TIMEOUT, command.output())
        .await
        .map_err(|_| {
            HostError::new(
                "vega_disk_timeout",
                "Reading Vega timed out. Reconnect it and refresh.",
            )
        })?
        .map_err(io_error)
}

enum HelperStatus {
    Missing,
    OlderProtocol,
    Ready,
}

async fn installed_helper() -> Result<HelperStatus, HostError> {
    let helper = Path::new(HELPER);
    let metadata = match fs::symlink_metadata(helper) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(HelperStatus::Missing),
        Err(error) => return Err(io_error(error)),
    };
    let parent = fs::symlink_metadata(helper.parent().unwrap()).map_err(io_error)?;
    if !metadata.is_file()
        || metadata.uid() != 0
        || metadata.mode() & 0o7777 != 0o2555
        || !parent.is_dir()
        || parent.uid() != 0
        || parent.mode() & 0o022 != 0
    {
        return Err(invalid_disk());
    }
    let output = run_helper(&["--protocol-version"]).await?;
    if output.status.success() && output.stdout == b"2\n" {
        return Ok(HelperStatus::Ready);
    }
    Ok(HelperStatus::OlderProtocol)
}

struct HelperReader {
    registry_id: u64,
}

impl SectorReader for HelperReader {
    async fn sectors(&self, range: Range<usize>) -> Result<Vec<u8>, HostError> {
        if range.is_empty()
            || range.end > MAX_DISK
            || !range.start.is_multiple_of(SECTOR)
            || !range.end.is_multiple_of(SECTOR)
        {
            return Err(invalid_disk());
        }
        let output = run_helper(&[
            "--read",
            &self.registry_id.to_string(),
            &range.start.to_string(),
            &range.len().to_string(),
        ])
        .await?;
        match output.status.code() {
            Some(0) if output.stdout.len() == range.len() => Ok(output.stdout),
            Some(2) => Err(vega_disconnected()),
            Some(3) => Err(HostError::new(
                "vega_disk_multiple",
                "More than one Vega drive is connected.",
            )),
            _ => Err(HostError::new(
                "vega_reader_failed",
                "The Vega sectors could not be read. Reconnect it and refresh.",
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Vec<u8> {
        let mut disk = vec![0; SECTOR * 16];
        disk[450] = 0x0c;
        disk[454..458].copy_from_slice(&1_u32.to_le_bytes());
        disk[510..512].copy_from_slice(&[0x55, 0xaa]);
        let boot = &mut disk[SECTOR..2 * SECTOR];
        boot[11..13].copy_from_slice(&512_u16.to_le_bytes());
        boot[13] = 1;
        boot[14..16].copy_from_slice(&2_u16.to_le_bytes());
        boot[16] = 1;
        boot[28..32].copy_from_slice(&1_u32.to_le_bytes());
        boot[32..36].copy_from_slice(&15_u32.to_le_bytes());
        boot[36..40].copy_from_slice(&1_u32.to_le_bytes());
        boot[44..48].copy_from_slice(&2_u32.to_le_bytes());
        boot[82..90].copy_from_slice(b"FAT32   ");
        boot[510..512].copy_from_slice(&[0x55, 0xaa]);
        let fat = &mut disk[3 * SECTOR..4 * SECTOR];
        for (index, next) in [
            (2, 0x0fff_ffff_u32),
            (3, 0x0fff_ffff),
            (4, 5),
            (5, 0x0fff_ffff),
        ] {
            fat[index * 4..index * 4 + 4].copy_from_slice(&next.to_le_bytes());
        }
        let root = &mut disk[4 * SECTOR..5 * SECTOR];
        root[..11].copy_from_slice(b"README  TXT");
        root[26] = 3;
        root[28] = 16;
        root[32..43].copy_from_slice(b"FL007   CFL");
        root[58] = 4;
        root[60..64].copy_from_slice(&517_u32.to_le_bytes());
        disk[5 * SECTOR..5 * SECTOR + 16].copy_from_slice(b"Welcome to CATS!");
        disk[6 * SECTOR..7 * SECTOR].fill(0x5a);
        disk[7 * SECTOR..7 * SECTOR + 5].copy_from_slice(b"tail!");
        disk
    }

    struct Image {
        disk: Vec<u8>,
        reads: std::sync::Mutex<Vec<Range<usize>>>,
    }

    impl Image {
        fn new(disk: Vec<u8>) -> Self {
            Self {
                disk,
                reads: Default::default(),
            }
        }

        fn take_reads(&self) -> Vec<Range<usize>> {
            std::mem::take(&mut *self.reads.lock().unwrap())
        }
    }

    impl SectorReader for Image {
        async fn sectors(&self, range: Range<usize>) -> Result<Vec<u8>, HostError> {
            self.reads.lock().unwrap().push(range.clone());
            self.disk
                .get(range)
                .map(<[u8]>::to_vec)
                .ok_or_else(invalid_disk)
        }
    }

    #[tokio::test]
    async fn lists_vega_using_only_metadata_then_reads_exact_log_length() {
        let image = Image::new(fixture());
        let catalog = Catalog::read(&image).await.unwrap();
        assert_eq!(catalog.entries.len(), 1);
        let file = &catalog.entries[0];
        assert_eq!(file.name, "fl007.cfl");
        assert_eq!(
            image.take_reads(),
            [
                0..SECTOR,
                SECTOR..2 * SECTOR,
                3 * SECTOR..4 * SECTOR,
                4 * SECTOR..5 * SECTOR,
                5 * SECTOR..6 * SECTOR
            ],
        );
        let bytes = catalog
            .volume
            .read_file(&image, &catalog.fat, file)
            .await
            .unwrap();
        assert_eq!(&bytes[..SECTOR], &[0x5a; SECTOR]);
        assert_eq!(&bytes[SECTOR..], b"tail!");
        assert_eq!(
            image.take_reads(),
            std::iter::once(6 * SECTOR..8 * SECTOR).collect::<Vec<_>>()
        );
    }

    #[tokio::test]
    async fn reads_fragmented_clusters_in_file_order_without_reading_the_gap() {
        let mut disk = fixture();
        let fat = 3 * SECTOR;
        disk[fat + 16..fat + 20].copy_from_slice(&8_u32.to_le_bytes());
        disk[fat + 32..fat + 36].copy_from_slice(&0x0fff_ffff_u32.to_le_bytes());
        disk[10 * SECTOR..10 * SECTOR + 5].copy_from_slice(b"tail!");
        let image = Image::new(disk);
        let catalog = Catalog::read(&image).await.unwrap();
        image.take_reads();
        let bytes = catalog
            .volume
            .read_file(&image, &catalog.fat, &catalog.entries[0])
            .await
            .unwrap();
        assert_eq!(&bytes[..SECTOR], &[0x5a; SECTOR]);
        assert_eq!(&bytes[SECTOR..], b"tail!");
        assert_eq!(
            image.take_reads(),
            [6 * SECTOR..7 * SECTOR, 10 * SECTOR..11 * SECTOR]
        );
    }

    #[tokio::test]
    async fn rejects_corrupt_chains_and_unknown_volumes() {
        let mut disk = fixture();
        let fat = 3 * SECTOR;
        disk[fat + 16..fat + 20].copy_from_slice(&4_u32.to_le_bytes());
        let image = Image::new(disk);
        let catalog = Catalog::read(&image).await.unwrap();
        image.take_reads();
        assert!(
            catalog
                .volume
                .read_file(&image, &catalog.fat, &catalog.entries[0])
                .await
                .is_err()
        );
        assert!(image.take_reads().is_empty());

        let mut disk = fixture();
        disk[5 * SECTOR] = b'X';
        assert!(Catalog::read(&Image::new(disk)).await.is_err());
        assert!(Catalog::read(&Image::new(vec![0; SECTOR])).await.is_err());
    }
}
