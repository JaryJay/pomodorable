//! Checks GitHub Releases for a newer version of the app. There's no automatic
//! updater yet: Settings shows a link to the release to download it.

use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const REPO: &str = "JaryJay/pomodorable";
/// How long a check's answer is reused before asking GitHub again.
const RECHECK_AFTER: Duration = Duration::from_secs(60 * 60);

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    /// The running version, e.g. "0.1.0".
    pub current: String,
    /// The newer release's version, if there is one.
    pub latest: Option<String>,
    /// The newer release's page on GitHub.
    pub url: Option<String>,
}

#[derive(Default)]
pub struct UpdateCache(Mutex<Option<(Instant, UpdateInfo)>>);

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
}

/// Parses "v1.2.3" or "1.2.3" (ignoring suffixes like "-beta") into numbers.
fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let text = text.trim().trim_start_matches(['v', 'V']);
    let core = text.split(['-', '+']).next()?;
    let mut parts = core.split('.').map(|p| p.parse::<u64>().ok());
    let major = parts.next()??;
    let minor = parts.next().unwrap_or(Some(0))?;
    let patch = parts.next().unwrap_or(Some(0))?;
    Some((major, minor, patch))
}

fn is_newer(tag: &str, current: &str) -> bool {
    match (parse_version(tag), parse_version(current)) {
        (Some(latest), Some(current)) => latest > current,
        _ => false,
    }
}

/// Only links to this repository's releases are opened.
fn is_release_url(url: &str) -> bool {
    url.starts_with(&format!("https://github.com/{REPO}/releases/"))
}

async fn fetch_latest() -> Result<Release, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("Pomodorable") // GitHub's API requires a User-Agent
        .build()
        .map_err(|e| e.to_string())?
        .get(format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())
}

/// Whether a newer release exists. Answers are cached for an hour unless `force`.
#[tauri::command]
pub async fn check_for_update(app: AppHandle, force: bool) -> Result<UpdateInfo, String> {
    let cache = app.state::<UpdateCache>();
    if !force {
        if let Some((at, info)) = cache.0.lock().unwrap().as_ref() {
            if at.elapsed() < RECHECK_AFTER {
                return Ok(info.clone());
            }
        }
    }

    let current = app.package_info().version.to_string();
    let release = fetch_latest().await?;
    let newer = is_newer(&release.tag_name, &current) && is_release_url(&release.html_url);
    let info = UpdateInfo {
        latest: newer.then(|| release.tag_name.trim_start_matches(['v', 'V']).to_string()),
        url: newer.then_some(release.html_url),
        current,
    };
    *cache.0.lock().unwrap() = Some((Instant::now(), info.clone()));
    Ok(info)
}

/// Opens the newer release's page, as found by the last check.
#[tauri::command]
pub fn open_update(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = app
        .state::<UpdateCache>()
        .0
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|(_, info)| info.url.clone())
        .ok_or("No update found")?;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions() {
        assert!(is_newer("v0.2.0", "0.1.0"));
        assert!(is_newer("v0.1.1", "0.1.0"));
        assert!(is_newer("1.0", "0.9.9"));
        assert!(is_newer("v0.10.0", "0.9.0"), "numeric, not alphabetical");
        assert!(!is_newer("v0.1.0", "0.1.0"));
        assert!(!is_newer("v0.0.1", "0.1.0"), "the old alpha");
        assert!(!is_newer("nightly", "0.1.0"), "unparseable tags never count");
        assert_eq!(parse_version("v1.2.3-beta.1"), Some((1, 2, 3)));
    }

    #[test]
    fn only_opens_this_repos_releases() {
        assert!(is_release_url("https://github.com/JaryJay/pomodorable/releases/tag/v0.2.0"));
        assert!(!is_release_url("https://github.com/someone/else/releases/tag/v9"));
        assert!(!is_release_url("https://evil.example/JaryJay/pomodorable/releases/"));
    }
}
