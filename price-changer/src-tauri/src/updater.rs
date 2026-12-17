use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
#[cfg(not(target_os = "android"))]
use tauri::Emitter;
use tauri::{AppHandle, State};

pub const GITHUB_REPO: &str = "lRezaJl/edit-prices-in-image";
#[cfg(not(target_os = "android"))]
pub const MANIFEST_URL: &str =
    "https://github.com/lRezaJl/edit-prices-in-image/releases/latest/download/update.json";
#[cfg(not(target_os = "android"))]
pub const GITHUB_API_LATEST_URL: &str =
    "https://api.github.com/repos/lRezaJl/edit-prices-in-image/releases/latest";
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

pub struct UpdaterControl {
    pub cancel_flag: Arc<AtomicBool>,
}

impl Default for UpdaterControl {
    fn default() -> Self {
        Self {
            cancel_flag: Arc::new(AtomicBool::new(false)),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppVersionInfo {
    pub version: String,
    pub platform: String,
    pub arch: String,
    pub repo: String,
    pub install_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_notes: String,
    pub published_at: Option<String>,
    pub release_url: String,
    pub download_url: Option<String>,
    pub sha256: Option<String>,
    pub file_size: Option<u64>,
    pub filename: Option<String>,
    pub package_kind: Option<String>,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateProgressEvent {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInstallResult {
    pub status: String,
    pub message: String,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, Deserialize)]
struct ManifestPlatform {
    url: String,
    #[serde(default)]
    sha256: Option<String>,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    filename: Option<String>,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, Deserialize)]
struct UpdateManifest {
    version: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    release_url: Option<String>,
    #[serde(default)]
    platforms: std::collections::HashMap<String, ManifestPlatform>,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
    size: u64,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[cfg(any(not(target_os = "android"), test))]
#[derive(Debug, PartialEq, Eq)]
struct ParsedVersion {
    major: u64,
    minor: u64,
    patch: u64,
    pre: Option<String>,
}

#[cfg(any(not(target_os = "android"), test))]
fn parse_version(raw: &str) -> Option<ParsedVersion> {
    let cleaned = raw.trim().trim_start_matches(['v', 'V']);
    let (core, pre) = match cleaned.split_once('-') {
        Some((c, p)) => (c, Some(p.split('+').next().unwrap_or(p).to_string())),
        None => (cleaned.split('+').next().unwrap_or(cleaned), None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some(ParsedVersion {
        major,
        minor,
        patch,
        pre,
    })
}

#[cfg(any(not(target_os = "android"), test))]
pub fn is_newer_version(current: &str, latest: &str) -> bool {
    let Some(cur) = parse_version(current) else {
        return false;
    };
    let Some(lat) = parse_version(latest) else {
        return false;
    };

    match (lat.major, lat.minor, lat.patch).cmp(&(cur.major, cur.minor, cur.patch)) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        std::cmp::Ordering::Equal => match (&cur.pre, &lat.pre) {
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (Some(a), Some(b)) => b > a,
            (None, None) => false,
        },
    }
}

#[cfg(any(not(target_os = "android"), test))]
pub fn validate_github_download_url(raw_url: &str) -> Result<(), String> {
    let trimmed = raw_url.trim();
    let rest = trimmed
        .strip_prefix("https://")
        .ok_or_else(|| "آدرس دانلود نامعتبر است (باید HTTPS باشد).".to_string())?;
    let authority = rest.split('/').next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err("آدرس دانلود نامعتبر است.".to_string());
    }
    let host = authority
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();

    let allowed = host == "github.com"
        || host == "api.github.com"
        || host == "objects.githubusercontent.com"
        || host == "release-assets.githubusercontent.com"
        || host == "github-releases.githubusercontent.com"
        || host.ends_with(".githubusercontent.com");

    if !allowed {
        return Err(format!(
            "دامنه دانلود ({}) خارج از سرور رسمی GitHub است و به دلایل امنیتی مسدود شد.",
            host
        ));
    }
    Ok(())
}

fn detect_install_mode() -> String {
    #[cfg(target_os = "android")]
    {
        return "android".to_string();
    }

    #[cfg(not(target_os = "android"))]
    {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                if dir.join("uninstall.exe").exists() {
                    return "installed".to_string();
                }
                let lower = dir.to_string_lossy().to_ascii_lowercase();
                if lower.contains("\\program files") || lower.contains("\\appdata\\local\\programs")
                {
                    return "installed".to_string();
                }
            }
        }
        "portable".to_string()
    }
}

#[tauri::command]
pub fn get_app_version() -> AppVersionInfo {
    let platform = if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    };

    AppVersionInfo {
        version: APP_VERSION.to_string(),
        platform: platform.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        repo: GITHUB_REPO.to_string(),
        install_mode: detect_install_mode(),
    }
}

#[tauri::command]
pub fn cancel_update_download(ctrl: State<'_, UpdaterControl>) {
    ctrl.cancel_flag.store(true, Ordering::SeqCst);
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn check_for_update() -> Result<UpdateCheckResult, String> {
    Err("در نسخه اندروید بررسی بروزرسانی از طریق AndroidBridge انجام می‌شود.".to_string())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn download_and_install_update(
    _download_url: String,
    _sha256: Option<String>,
    _filename: Option<String>,
    _package_kind: Option<String>,
    _app: AppHandle,
    _ctrl: State<'_, UpdaterControl>,
) -> Result<UpdateInstallResult, String> {
    Err("در نسخه اندروید دانلود و نصب بروزرسانی از طریق AndroidBridge انجام می‌شود.".to_string())
}

#[cfg(not(target_os = "android"))]
mod desktop_impl {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::fs::{self, File};
    use std::io::{Read, Write};
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    fn build_client(timeout_secs: u64) -> Result<reqwest::blocking::Client, String> {
        let user_agent = format!("PriceChanger/{} (Windows)", APP_VERSION);
        reqwest::blocking::Client::builder()
            .user_agent(user_agent)
            .timeout(Duration::from_secs(timeout_secs))
            .connect_timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 10 {
                    return attempt.error("تعداد تغییر مسیرهای شبکه بیش از حد مجاز است.");
                }
                if attempt.url().scheme() != "https" {
                    return attempt.error("تغییر مسیر ناامن HTTP مجاز نیست.");
                }
                attempt.follow()
            }))
            .build()
            .map_err(|e| format!("خطا در آماده‌سازی اتصال شبکه: {}", e))
    }

    fn emit_progress(
        app: &AppHandle,
        stage: &str,
        downloaded_bytes: u64,
        total_bytes: u64,
        message: impl Into<String>,
    ) {
        let percent = if total_bytes > 0 {
            ((downloaded_bytes.saturating_mul(100)) / total_bytes).min(100) as u8
        } else {
            0
        };
        let _ = app.emit(
            "update-progress",
            UpdateProgressEvent {
                stage: stage.to_string(),
                downloaded_bytes,
                total_bytes,
                percent,
                message: message.into(),
            },
        );
    }

    fn infer_filename_from_url(url: &str) -> String {
        let raw = url
            .split('?')
            .next()
            .unwrap_or(url)
            .rsplit('/')
            .next()
            .unwrap_or("PriceChanger-update.exe");
        let sanitized: String = raw
            .chars()
            .map(|c| match c {
                'a'..='z' | 'A'..='Z' | '0'..='9' | '.' | '-' | '_' => c,
                _ => '_',
            })
            .collect();
        if sanitized.is_empty() {
            "PriceChanger-update.exe".to_string()
        } else {
            sanitized
        }
    }

    fn infer_package_kind(filename: &str, explicit: Option<&str>) -> String {
        if let Some(k) = explicit {
            if !k.trim().is_empty() {
                return k.trim().to_string();
            }
        }
        let lower = filename.to_ascii_lowercase();
        if lower.ends_with(".msi") {
            "msi".to_string()
        } else if lower.ends_with(".zip") {
            "portable_zip".to_string()
        } else if lower.ends_with(".exe")
            && (lower.contains("setup") || lower.contains("installer"))
        {
            "installer_exe".to_string()
        } else {
            "portable_exe".to_string()
        }
    }

    fn select_windows_asset<'a>(
        assets: &'a [GitHubAsset],
        install_mode: &str,
    ) -> Option<(&'a GitHubAsset, String)> {
        let is_setup = |n: &str| n.contains("setup") || n.contains("installer");

        let find_portable_exe = || {
            assets.iter().find(|a| {
                let n = a.name.to_ascii_lowercase();
                n.ends_with(".exe") && !is_setup(&n) && !n.contains("uninstall")
            })
        };
        let find_setup_exe = || {
            assets.iter().find(|a| {
                let n = a.name.to_ascii_lowercase();
                n.ends_with(".exe") && is_setup(&n)
            })
        };
        let find_msi = || {
            assets
                .iter()
                .find(|a| a.name.to_ascii_lowercase().ends_with(".msi"))
        };
        let find_zip = || {
            assets
                .iter()
                .find(|a| {
                    let n = a.name.to_ascii_lowercase();
                    n.ends_with(".zip") && (n.contains("win") || n.contains("x64"))
                })
                .or_else(|| {
                    assets
                        .iter()
                        .find(|a| a.name.to_ascii_lowercase().ends_with(".zip"))
                })
        };

        if install_mode == "installed" {
            if let Some(a) = find_setup_exe() {
                return Some((a, "installer_exe".to_string()));
            }
            if let Some(a) = find_msi() {
                return Some((a, "msi".to_string()));
            }
            if let Some(a) = find_portable_exe() {
                return Some((a, "portable_exe".to_string()));
            }
            if let Some(a) = find_zip() {
                return Some((a, "portable_zip".to_string()));
            }
        } else {
            if let Some(a) = find_portable_exe() {
                return Some((a, "portable_exe".to_string()));
            }
            if let Some(a) = find_zip() {
                return Some((a, "portable_zip".to_string()));
            }
            if let Some(a) = find_setup_exe() {
                return Some((a, "installer_exe".to_string()));
            }
            if let Some(a) = find_msi() {
                return Some((a, "msi".to_string()));
            }
        }
        None
    }

    fn fetch_sha256_from_sums(
        client: &reqwest::blocking::Client,
        assets: &[GitHubAsset],
        target_name: &str,
    ) -> Option<String> {
        let sums = assets.iter().find(|a| {
            let n = a.name.to_ascii_lowercase();
            n.contains("sha256") && n.ends_with(".txt")
        })?;
        validate_github_download_url(&sums.browser_download_url).ok()?;
        let body = client
            .get(&sums.browser_download_url)
            .send()
            .ok()?
            .error_for_status()
            .ok()?
            .text()
            .ok()?;

        for line in body.lines() {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 2 {
                let hash = parts[0].trim();
                let fname = parts[1].trim_start_matches('*').trim();
                if hash.len() == 64 && fname.eq_ignore_ascii_case(target_name) {
                    return Some(hash.to_ascii_lowercase());
                }
            }
        }
        None
    }

    pub fn check_for_update_sync() -> Result<UpdateCheckResult, String> {
        let client = build_client(20)?;
        let install_mode = detect_install_mode();

        // 1. Primary path: rate-limit-free update.json from GitHub Releases latest download
        if let Ok(resp) = client.get(MANIFEST_URL).send() {
            if resp.status().is_success() {
                if let Ok(manifest) = resp.json::<UpdateManifest>() {
                    let chosen = if install_mode == "installed" {
                        manifest
                            .platforms
                            .get("windows-x64-installer")
                            .or_else(|| manifest.platforms.get("windows-x64"))
                    } else {
                        manifest
                            .platforms
                            .get("windows-x64")
                            .or_else(|| manifest.platforms.get("windows-x64-installer"))
                    };

                    let latest_clean = manifest
                        .version
                        .trim()
                        .trim_start_matches(['v', 'V'])
                        .to_string();
                    let update_available =
                        is_newer_version(APP_VERSION, &latest_clean) && chosen.is_some();

                    let (download_url, sha256, file_size, filename, package_kind) =
                        if let Some(p) = chosen {
                            validate_github_download_url(&p.url)?;
                            let fname = p
                                .filename
                                .clone()
                                .filter(|s| !s.trim().is_empty())
                                .unwrap_or_else(|| infer_filename_from_url(&p.url));
                            let kind = infer_package_kind(&fname, p.kind.as_deref());
                            (
                                Some(p.url.clone()),
                                p.sha256.clone().filter(|s| !s.trim().is_empty()),
                                p.size,
                                Some(fname),
                                Some(kind),
                            )
                        } else {
                            (None, None, None, None, None)
                        };

                    let release_url = manifest.release_url.unwrap_or_else(|| {
                        format!(
                            "https://github.com/{}/releases/tag/v{}",
                            GITHUB_REPO, latest_clean
                        )
                    });

                    return Ok(UpdateCheckResult {
                        current_version: APP_VERSION.to_string(),
                        latest_version: latest_clean,
                        update_available,
                        release_notes: manifest.notes,
                        published_at: manifest.published_at,
                        release_url,
                        download_url,
                        sha256,
                        file_size,
                        filename,
                        package_kind,
                    });
                }
            }
        }

        // 2. Fallback path: GitHub Releases REST API (works even for manual releases without update.json)
        let resp = client
            .get(GITHUB_API_LATEST_URL)
            .header("Accept", "application/vnd.github+json")
            .send()
            .map_err(|e| format!("عدم امکان اتصال به سرور GitHub: {}", e))?;

        if resp.status().as_u16() == 404 {
            return Ok(UpdateCheckResult {
                current_version: APP_VERSION.to_string(),
                latest_version: APP_VERSION.to_string(),
                update_available: false,
                release_notes: String::new(),
                published_at: None,
                release_url: format!("https://github.com/{}/releases", GITHUB_REPO),
                download_url: None,
                sha256: None,
                file_size: None,
                filename: None,
                package_kind: None,
            });
        }

        if !resp.status().is_success() {
            return Err(format!(
                "خطای سرور GitHub هنگام بررسی بروزرسانی (کد {}).",
                resp.status().as_u16()
            ));
        }

        let release: GitHubRelease = resp
            .json()
            .map_err(|e| format!("پاسخ نامعتبر از GitHub: {}", e))?;

        let latest_clean = release
            .tag_name
            .trim()
            .trim_start_matches(['v', 'V'])
            .to_string();

        let chosen = select_windows_asset(&release.assets, &install_mode);
        let (download_url, sha256, file_size, filename, package_kind) =
            if let Some((asset, kind)) = chosen {
                validate_github_download_url(&asset.browser_download_url)?;
                let sum = fetch_sha256_from_sums(&client, &release.assets, &asset.name);
                (
                    Some(asset.browser_download_url.clone()),
                    sum,
                    Some(asset.size),
                    Some(asset.name.clone()),
                    Some(kind),
                )
            } else {
                (None, None, None, None, None)
            };

        let update_available =
            is_newer_version(APP_VERSION, &latest_clean) && download_url.is_some();

        Ok(UpdateCheckResult {
            current_version: APP_VERSION.to_string(),
            latest_version: latest_clean.clone(),
            update_available,
            release_notes: release.body.unwrap_or_default(),
            published_at: release.published_at,
            release_url: release.html_url.unwrap_or_else(|| {
                format!("https://github.com/{}/releases/tag/v{}", GITHUB_REPO, latest_clean)
            }),
            download_url,
            sha256,
            file_size,
            filename,
            package_kind,
        })
    }

    fn ps_single_quote(s: &str) -> String {
        format!("'{}'", s.replace('\'', "''"))
    }

    fn verify_magic_bytes(path: &Path, kind: &str) -> Result<(), String> {
        let mut f = File::open(path).map_err(|e| format!("خطا در خواندن فایل دانلودشده: {}", e))?;
        let mut header = [0u8; 4];
        let n = f
            .read(&mut header)
            .map_err(|e| format!("خطا در بررسی ساختار فایل: {}", e))?;
        if n < 2 {
            return Err("فایل دانلودشده ناقص یا خالی است.".to_string());
        }
        match kind {
            "portable_exe" | "installer_exe" => {
                if &header[0..2] != b"MZ" {
                    return Err("فایل دانلودشده یک فایل اجرایی معتبر ویندوز نیست.".to_string());
                }
            }
            "portable_zip" => {
                if n < 4 || &header[0..4] != b"PK\x03\x04" {
                    return Err("فایل دانلودشده یک آرشیو ZIP معتبر نیست.".to_string());
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn extract_portable_zip(zip_path: &Path, dest_dir: &Path) -> Result<(PathBuf, Option<PathBuf>), String> {
        fs::create_dir_all(dest_dir)
            .map_err(|e| format!("خطا در ساخت پوشه استخراج بروزرسانی: {}", e))?;
        let file = File::open(zip_path).map_err(|e| format!("خطا در باز کردن فایل ZIP: {}", e))?;
        let mut archive = zip::ZipArchive::new(file)
            .map_err(|e| format!("آرشیو بروزرسانی آسیب دیده است: {}", e))?;

        let mut exe_candidate: Option<PathBuf> = None;
        let mut dll_candidate: Option<PathBuf> = None;

        for i in 0..archive.len() {
            let mut entry = archive
                .by_index(i)
                .map_err(|e| format!("خطا در استخراج فایل ZIP: {}", e))?;
            let Some(enclosed) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
                continue;
            };
            let out_path = dest_dir.join(&enclosed);
            if entry.is_dir() {
                fs::create_dir_all(&out_path)
                    .map_err(|e| format!("خطا در ایجاد پوشه: {}", e))?;
            } else {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("خطا در ایجاد پوشه والد: {}", e))?;
                }
                let mut out_file = File::create(&out_path)
                    .map_err(|e| format!("خطا در نوشتن فایل استخراج‌شده: {}", e))?;
                std::io::copy(&mut entry, &mut out_file)
                    .map_err(|e| format!("خطا در کپی محتوای ZIP: {}", e))?;

                let fname = out_path
                    .file_name()
                    .map(|s| s.to_string_lossy().to_ascii_lowercase())
                    .unwrap_or_default();
                if fname.ends_with(".exe") && !fname.contains("uninstall") {
                    if exe_candidate.is_none() || fname.contains("price") {
                        exe_candidate = Some(out_path.clone());
                    }
                } else if fname == "webview2loader.dll" {
                    dll_candidate = Some(out_path.clone());
                }
            }
        }

        let exe = exe_candidate
            .ok_or_else(|| "فایل اجرایی برنامه در آرشیو بروزرسانی یافت نشد.".to_string())?;
        Ok((exe, dll_candidate))
    }

    #[cfg(target_os = "windows")]
    fn spawn_windows_self_replace(
        new_exe: &Path,
        new_dll: Option<&Path>,
        work_dir: &Path,
    ) -> Result<(), String> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const DETACHED_PROCESS: u32 = 0x00000008;

        let current_exe = std::env::current_exe()
            .map_err(|e| format!("عدم تشخیص مسیر فایل اجرایی فعلی: {}", e))?;
        let target_dir = current_exe
            .parent()
            .ok_or_else(|| "مسیر پوشه برنامه نامعتبر است.".to_string())?;
        let pid = std::process::id();

        let script_path = work_dir.join("apply_update.ps1");
        let new_exe_ps = ps_single_quote(&new_exe.to_string_lossy());
        let target_exe_ps = ps_single_quote(&current_exe.to_string_lossy());
        let target_dir_ps = ps_single_quote(&target_dir.to_string_lossy());
        let work_dir_ps = ps_single_quote(&work_dir.to_string_lossy());
        let new_dll_ps = match new_dll {
            Some(p) => ps_single_quote(&p.to_string_lossy()),
            None => "''".to_string(),
        };

        let script = format!(
            r#"$ErrorActionPreference = 'Stop'
$OldPid = {pid}
$NewExe = {new_exe_ps}
$NewDll = {new_dll_ps}
$TargetExe = {target_exe_ps}
$TargetDir = {target_dir_ps}
$WorkDir = {work_dir_ps}
$BackupExe = "$TargetExe.bak"

# Wait for the running app process to exit cleanly
for ($i = 0; $i -lt 60; $i++) {{
    if (-not (Get-Process -Id $OldPid -ErrorAction SilentlyContinue)) {{ break }}
    Start-Sleep -Milliseconds 350
}}
Start-Sleep -Milliseconds 350

function Apply-Copy {{
    if (Test-Path $TargetExe) {{
        Copy-Item -LiteralPath $TargetExe -Destination $BackupExe -Force
    }}
    $copied = $false
    for ($try = 0; $try -lt 15; $try++) {{
        try {{
            Copy-Item -LiteralPath $NewExe -Destination $TargetExe -Force
            if ($NewDll -and (Test-Path $NewDll)) {{
                Copy-Item -LiteralPath $NewDll -Destination (Join-Path $TargetDir 'WebView2Loader.dll') -Force
            }}
            $copied = $true
            break
        }} catch {{
            Start-Sleep -Milliseconds 400
        }}
    }}
    if (-not $copied) {{ throw 'Unable to overwrite executable' }}
    if (Test-Path $BackupExe) {{ Remove-Item -LiteralPath $BackupExe -Force -ErrorAction SilentlyContinue }}
}}

try {{
    Apply-Copy
}} catch {{
    # Fallback for protected folders (e.g., Program Files): request UAC elevation once
    try {{
        $elevScript = Join-Path $WorkDir 'elevated_copy.ps1'
        $elevBody = @"
`$ErrorActionPreference = 'Stop'
Copy-Item -LiteralPath $NewExe -Destination $TargetExe -Force
if ($NewDll -and (Test-Path $NewDll)) {{
    Copy-Item -LiteralPath $NewDll -Destination (Join-Path $TargetDir 'WebView2Loader.dll') -Force
}}
"@
        [System.IO.File]::WriteAllText($elevScript, $elevBody, [System.Text.UTF8Encoding]::new($true))
        $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -PassThru -Wait -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',$elevScript)
        if ($p.ExitCode -ne 0) {{ throw 'Elevated update failed' }}
        if (Test-Path $BackupExe) {{ Remove-Item -LiteralPath $BackupExe -Force -ErrorAction SilentlyContinue }}
    }} catch {{
        if (Test-Path $BackupExe) {{
            Copy-Item -LiteralPath $BackupExe -Destination $TargetExe -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $BackupExe -Force -ErrorAction SilentlyContinue
        }}
        exit 1
    }}
}}

Start-Process -FilePath $TargetExe -WorkingDirectory $TargetDir
Start-Sleep -Seconds 2
Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
"#
        );

        // Write UTF-8 with BOM so Windows PowerShell 5.1 parses Persian paths accurately
        let mut f = File::create(&script_path)
            .map_err(|e| format!("خطا در ساخت اسکریپت نصب بروزرسانی: {}", e))?;
        f.write_all(&[0xEF, 0xBB, 0xBF])
            .and_then(|_| f.write_all(script.as_bytes()))
            .map_err(|e| format!("خطا در نوشتن اسکریپت بروزرسانی: {}", e))?;

        std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
            ])
            .arg(&script_path)
            .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
            .spawn()
            .map_err(|e| format!("خطا در اجرای فرآیند جایگزینی نسخه جدید: {}", e))?;

        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    fn spawn_windows_self_replace(
        _new_exe: &Path,
        _new_dll: Option<&Path>,
        _work_dir: &Path,
    ) -> Result<(), String> {
        Err("نصب خودکار درجا در حال حاضر برای ویندوز و اندروید پشتیبانی می‌شود.".to_string())
    }

    pub fn download_and_install_sync(
        download_url: String,
        expected_sha256: Option<String>,
        filename: Option<String>,
        package_kind: Option<String>,
        app: AppHandle,
        cancel_flag: Arc<AtomicBool>,
    ) -> Result<UpdateInstallResult, String> {
        validate_github_download_url(&download_url)?;
        cancel_flag.store(false, Ordering::SeqCst);

        let fname = filename
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| infer_filename_from_url(&download_url));
        let safe_fname = infer_filename_from_url(&fname);
        let kind = infer_package_kind(&safe_fname, package_kind.as_deref());

        emit_progress(&app, "downloading", 0, 0, "در حال اتصال به GitHub برای دانلود...");

        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let work_dir = std::env::temp_dir()
            .join("PriceChanger-Update")
            .join(format!("u_{}", stamp));
        fs::create_dir_all(&work_dir)
            .map_err(|e| format!("خطا در ایجاد پوشه موقت بروزرسانی: {}", e))?;
        let dest_path = work_dir.join(&safe_fname);

        let client = build_client(300)?;
        let mut resp = client
            .get(&download_url)
            .send()
            .map_err(|e| format!("خطا در شروع دانلود بروزرسانی: {}", e))?;

        if !resp.status().is_success() {
            let _ = fs::remove_dir_all(&work_dir);
            return Err(format!(
                "دانلود فایل بروزرسانی ناموفق بود (کد HTTP {}).",
                resp.status().as_u16()
            ));
        }

        let total_bytes = resp.content_length().unwrap_or(0);
        let mut out_file = File::create(&dest_path)
            .map_err(|e| format!("خطا در ایجاد فایل دانلود: {}", e))?;
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 32 * 1024];
        let mut downloaded: u64 = 0;
        let mut last_emit = Instant::now();

        loop {
            if cancel_flag.load(Ordering::SeqCst) {
                drop(out_file);
                let _ = fs::remove_dir_all(&work_dir);
                emit_progress(&app, "cancelled", downloaded, total_bytes, "دانلود لغو شد.");
                return Err("دانلود بروزرسانی توسط کاربر لغو شد.".to_string());
            }

            let n = resp.read(&mut buf).map_err(|e| {
                let _ = fs::remove_dir_all(&work_dir);
                format!("خطا در حین دریافت فایل بروزرسانی: {}", e)
            })?;
            if n == 0 {
                break;
            }

            out_file.write_all(&buf[..n]).map_err(|e| {
                let _ = fs::remove_dir_all(&work_dir);
                format!("خطا در ذخیره فایل دانلودشده: {}", e)
            })?;
            hasher.update(&buf[..n]);
            downloaded += n as u64;

            if last_emit.elapsed() >= Duration::from_millis(90) {
                emit_progress(
                    &app,
                    "downloading",
                    downloaded,
                    total_bytes,
                    "در حال دانلود نسخه جدید...",
                );
                last_emit = Instant::now();
            }
        }
        out_file
            .flush()
            .map_err(|e| format!("خطا در نهایی‌سازی فایل دانلودشده: {}", e))?;
        drop(out_file);

        emit_progress(
            &app,
            "verifying",
            downloaded,
            total_bytes.max(downloaded),
            "در حال بررسی سلامت و اصالت فایل (SHA-256)...",
        );

        // Verify SHA-256 checksum when provided
        if let Some(expected) = expected_sha256
            .as_deref()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| s.len() == 64)
        {
            let digest = hasher.finalize();
            let actual: String = digest.iter().map(|b| format!("{:02x}", b)).collect();
            if actual != expected {
                let _ = fs::remove_dir_all(&work_dir);
                emit_progress(&app, "error", downloaded, total_bytes, "خطای اصالت فایل!");
                return Err(
                    "کد امنیتی SHA-256 فایل دانلودشده مطابقت ندارد. برای امنیت بیشتر نصب متوقف شد."
                        .to_string(),
                );
            }
        }

        if let Err(err) = verify_magic_bytes(&dest_path, &kind) {
            let _ = fs::remove_dir_all(&work_dir);
            emit_progress(&app, "error", downloaded, total_bytes, &err);
            return Err(err);
        }

        emit_progress(
            &app,
            "installing",
            downloaded,
            total_bytes.max(downloaded),
            "در حال آماده‌سازی نصب نسخه جدید...",
        );

        match kind.as_str() {
            "portable_exe" => {
                spawn_windows_self_replace(&dest_path, None, &work_dir)?;
            }
            "portable_zip" => {
                let extract_dir = work_dir.join("extracted");
                let (new_exe, new_dll) = extract_portable_zip(&dest_path, &extract_dir)?;
                spawn_windows_self_replace(&new_exe, new_dll.as_deref(), &work_dir)?;
            }
            "installer_exe" => {
                std::process::Command::new(&dest_path)
                    .spawn()
                    .map_err(|e| format!("خطا در اجرای فایل نصبی بروزرسانی: {}", e))?;
            }
            "msi" => {
                std::process::Command::new("msiexec")
                    .args(["/i"])
                    .arg(&dest_path)
                    .spawn()
                    .map_err(|e| format!("خطا در اجرای بسته نصبی MSI: {}", e))?;
            }
            _ => {
                spawn_windows_self_replace(&dest_path, None, &work_dir)?;
            }
        }

        emit_progress(
            &app,
            "restarting",
            downloaded,
            total_bytes.max(downloaded),
            "در حال نصب و راه‌اندازی مجدد برنامه...",
        );

        let app_exit = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(450));
            app_exit.exit(0);
        });

        Ok(UpdateInstallResult {
            status: "restarting".to_string(),
            message: "نسخه جدید دانلود شد. برنامه برای نصب و راه‌اندازی مجدد بسته می‌شود."
                .to_string(),
        })
    }
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn check_for_update() -> Result<UpdateCheckResult, String> {
    tauri::async_runtime::spawn_blocking(desktop_impl::check_for_update_sync)
        .await
        .map_err(|e| format!("خطای داخلی در بررسی بروزرسانی: {}", e))?
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn download_and_install_update(
    download_url: String,
    sha256: Option<String>,
    filename: Option<String>,
    package_kind: Option<String>,
    app: AppHandle,
    ctrl: State<'_, UpdaterControl>,
) -> Result<UpdateInstallResult, String> {
    let cancel_flag = Arc::clone(&ctrl.cancel_flag);
    tauri::async_runtime::spawn_blocking(move || {
        desktop_impl::download_and_install_sync(
            download_url,
            sha256,
            filename,
            package_kind,
            app,
            cancel_flag,
        )
    })
    .await
    .map_err(|e| format!("خطای داخلی در فرآیند بروزرسانی: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_works() {
        assert!(is_newer_version("2.0.0", "2.0.1"));
        assert!(is_newer_version("2.0.0", "v2.1.0"));
        assert!(is_newer_version("2.0.9", "2.0.10"));
        assert!(is_newer_version("2.0.0-beta.1", "2.0.0"));
        assert!(!is_newer_version("2.0.0", "2.0.0"));
        assert!(!is_newer_version("2.1.0", "2.0.9"));
        assert!(!is_newer_version("2.0.0", "2.0.0-rc.1"));
    }

    #[test]
    fn github_url_allowlist_enforced() {
        assert!(validate_github_download_url(
            "https://github.com/lRezaJl/edit-prices-in-image/releases/download/v2.1.0/app.exe"
        )
        .is_ok());
        assert!(validate_github_download_url(
            "https://objects.githubusercontent.com/github-production-release-asset/foo.exe"
        )
        .is_ok());
        assert!(validate_github_download_url("http://github.com/a/b.exe").is_err());
        assert!(validate_github_download_url("https://evil.example.com/app.exe").is_err());
        assert!(validate_github_download_url("https://github.com@evil.com/app.exe").is_err());
    }
}
