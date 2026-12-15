//! Check the public CATS documentation and fetch individual files at one fixed revision.
use std::{collections::BTreeMap, sync::LazyLock, time::Duration};

use reqwest::{Client, StatusCode, header::ACCEPT};
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};

use crate::error::HostError;

const API: &str = "https://api.github.com/repos/catsystems/cats-embedded";
const RAW: &str = "https://raw.githubusercontent.com/catsystems/cats-embedded";
const HTML: &str = "docs/generated/manual.html";
const MIB: usize = 1024 * 1024;

static CLIENT: LazyLock<Result<Client, HostError>> = LazyLock::new(|| {
    Client::builder()
        .user_agent("CATS-Configurator-manual")
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(network_error)
});

#[derive(Debug, Serialize)]
pub struct Catalog {
    revision: String,
    files: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Tree {
    truncated: bool,
    tree: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    path: String,
    mode: String,
    sha: String,
}

fn invalid(message: &str) -> HostError {
    HostError::new("manual_invalid", message)
}

fn network_error(_: reqwest::Error) -> HostError {
    HostError::new(
        "manual_network",
        "Could not reach the manual update service.",
    )
}

fn object_id(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|c| c.is_ascii_hexdigit())
}

// Only accept decoded repository paths, never URLs or escaped separators.
fn file_limit(path: &str) -> Option<usize> {
    if path == HTML {
        return Some(MIB);
    }
    let relative = path.strip_prefix("docs/images/")?;
    if relative.len() > 512
        || relative.split('/').any(|part| {
            matches!(part, "" | "." | "..")
                || !part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._- ()".contains(&c))
        })
    {
        return None;
    }
    match relative.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "png" | "jpg" | "jpeg" | "webp" => Some(8 * MIB),
        _ => None,
    }
}

async fn read_response(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, HostError> {
    if response.status() != StatusCode::OK {
        return Err(HostError::new(
            "manual_network",
            format!("The manual update service returned {}.", response.status()),
        ));
    }
    let too_large = || invalid("The manual download exceeds its size limit.");
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if chunk.len() > limit - bytes.len() {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn fetch(url: String, accept: &str, limit: usize) -> Result<Vec<u8>, HostError> {
    let response = CLIENT
        .as_ref()
        .map_err(Clone::clone)?
        .get(url)
        .header(ACCEPT, accept)
        .send()
        .await
        .map_err(network_error)?;
    read_response(response, limit).await
}

fn parse_catalog(revision: String, bytes: &[u8]) -> Result<Catalog, HostError> {
    let tree: Tree =
        serde_json::from_slice(bytes).map_err(|_| invalid("The manual file list is invalid."))?;
    if tree.truncated {
        return Err(invalid("The manual file list is incomplete."));
    }
    let mut files = BTreeMap::new();
    for entry in tree.tree {
        if entry.mode != "100644" || file_limit(&entry.path).is_none() {
            continue;
        }
        if !object_id(&entry.sha) || files.insert(entry.path, entry.sha).is_some() {
            return Err(invalid("The manual file list is inconsistent."));
        }
    }
    if !files.contains_key(HTML) {
        return Err(invalid("The manual is missing from the file list."));
    }
    Ok(Catalog { revision, files })
}

#[tauri::command]
pub async fn manual_catalog(
    known_revision: String,
    automatic: bool,
) -> Result<Option<Catalog>, HostError> {
    if automatic && cfg!(feature = "desktop-test") {
        return Ok(None);
    }
    // The usual daily response is only a 40-byte commit ID.
    let bytes = fetch(
        format!("{API}/commits/main"),
        "application/vnd.github.sha",
        64,
    )
    .await?;
    let revision = std::str::from_utf8(&bytes).unwrap_or_default().trim();
    if !object_id(revision) {
        return Err(invalid("The manual revision is invalid."));
    }
    if revision == known_revision {
        return Ok(None);
    }
    let tree = fetch(
        format!("{API}/git/trees/{revision}?recursive=1"),
        "application/vnd.github+json",
        2 * MIB,
    )
    .await?;
    parse_catalog(revision.to_owned(), &tree).map(Some)
}

// HTTPS to the fixed GitHub API supplies the trusted tree. Match Git's blob
// identity (including its length header) to reject stale or incomplete bytes.
fn blob_id(bytes: &[u8]) -> String {
    let digest = Sha1::new()
        .chain_update(format!("blob {}\0", bytes.len()))
        .chain_update(bytes)
        .finalize();
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[tauri::command]
pub async fn manual_download(
    revision: String,
    path: String,
    sha: String,
) -> Result<tauri::ipc::Response, HostError> {
    let limit = file_limit(&path)
        .filter(|_| object_id(&revision) && object_id(&sha))
        .ok_or_else(|| invalid("The requested manual file is invalid."))?;
    let bytes = fetch(
        format!("{RAW}/{revision}/{path}"),
        "application/octet-stream",
        limit,
    )
    .await?;
    if bytes.is_empty() || !blob_id(&bytes).eq_ignore_ascii_case(&sha) {
        return Err(invalid(
            "The download does not match the published manual file.",
        ));
    }
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SHA: &str = "ce013625030ba8dba906f756967f9e9ca394464a";

    #[test]
    fn checks_git_blob_ids_and_scopes_paths() {
        assert_eq!(blob_id(b"hello\n"), SHA);
        assert!(object_id(SHA));
        assert!(!object_id("main"));
        assert!(!object_id(&"x".repeat(40)));
        assert_eq!(file_limit(HTML), Some(MIB));
        assert_eq!(
            file_limit("docs/images/How To Use/example.JPG"),
            Some(8 * MIB)
        );
        for name in [
            "docs/images/../image.png",
            "docs/images/%2e%2e/image.png",
            "docs/images/a\\b.jpg",
            "docs/images//other.jpg",
            "docs/images/a?query=.jpg",
            "docs/images/a#b.jpeg",
            "docs/images/other.svg",
            "docs/images2/a.png",
            "docs/generated/other.html",
            "https://example.org/docs/images/example.png",
        ] {
            assert_eq!(file_limit(name), None, "{name}");
        }
    }

    #[test]
    fn catalog_only_contains_regular_manual_files() {
        let parse = |entries, truncated| {
            let tree = json!({"tree": entries, "truncated": truncated});
            parse_catalog(SHA.into(), tree.to_string().as_bytes())
        };
        let html = json!({"mode":"100644", "path":HTML, "sha":SHA});
        let image = "docs/images/How To Use/file.png";
        let entries = json!([
            html, {"mode":"100644", "path": image, "sha": SHA},
            {"mode":"120000", "path":"docs/images/link.png", "sha":SHA},
            {"mode":"100644", "path":"README.md", "sha":SHA}
        ]);
        let catalog = parse(entries.clone(), false).unwrap();
        assert_eq!(catalog.files.len(), 2);
        assert_eq!(catalog.files[image], SHA);
        assert!(parse(entries, true).is_err());
        assert!(parse(json!([html, html]), false).is_err());
        assert!(parse(json!([]), false).is_err());
    }

    #[tokio::test]
    async fn refuses_redirects_and_oversized_responses() {
        let response = |status| {
            tauri::http::Response::builder()
                .status(status)
                .body("text")
                .unwrap()
                .into()
        };
        assert!(read_response(response(302), 4).await.is_err());
        assert!(read_response(response(200), 3).await.is_err());
        assert_eq!(read_response(response(200), 4).await.unwrap(), b"text");
    }

    #[tokio::test]
    #[ignore = "read-only live manual update check, requires network"]
    async fn official_manual_downloads_validate_live() {
        let catalog = manual_catalog(String::new(), false).await.unwrap().unwrap();
        let image = catalog.files.keys().find(|key| key.contains(' ')).unwrap();
        for path in [HTML, image] {
            manual_download(
                catalog.revision.clone(),
                path.to_string(),
                catalog.files[path].clone(),
            )
            .await
            .unwrap();
        }
        assert!(
            manual_catalog(catalog.revision, false)
                .await
                .unwrap()
                .is_none()
        );
    }
}
