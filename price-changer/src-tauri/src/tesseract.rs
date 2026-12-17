use image::GrayImage;
use price_core::ocr::OcrEngine;
use price_core::CoreError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrStatus {
    pub available: bool,
    pub binary_path: Option<String>,
    pub version: Option<String>,
    pub languages: Vec<String>,
    pub has_persian: bool,
    pub has_english: bool,
    pub message: String,
}

pub struct DesktopTesseract {
    pub binary: PathBuf,
}

impl DesktopTesseract {
    pub fn discover(custom_path: Option<&str>) -> Option<Self> {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(p) = custom_path {
            if !p.trim().is_empty() {
                candidates.push(PathBuf::from(p.trim()));
            }
        }

        // Bundled portable location next to executable
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("tesseract").join("tesseract.exe"));
                candidates.push(dir.join("tesseract.exe"));
            }
        }

        // Standard Windows install paths
        candidates.push(PathBuf::from(r"C:\Program Files\Tesseract-OCR\tesseract.exe"));
        candidates.push(PathBuf::from(r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe"));

        for c in candidates {
            if c.is_file() {
                return Some(Self { binary: c });
            }
        }

        // Fallback: lookup on PATH
        let probe = PathBuf::from("tesseract");
        if Self::run_command(&probe, &["--version"]).is_ok() {
            return Some(Self { binary: probe });
        }

        None
    }

    fn run_command(binary: &Path, args: &[&str]) -> Result<String, CoreError> {
        let mut cmd = Command::new(binary);
        cmd.args(args);
        #[cfg(target_os = "windows")]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let output = cmd
            .output()
            .map_err(|e| CoreError::Ocr(format!("Failed to run tesseract ({}): {}", binary.display(), e)))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(CoreError::Ocr(format!(
                "Tesseract exited with {}: {}",
                output.status,
                stderr.trim()
            )));
        }

        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    pub fn inspect_status(custom_path: Option<&str>) -> OcrStatus {
        let Some(tess) = Self::discover(custom_path) else {
            return OcrStatus {
                available: false,
                binary_path: None,
                version: None,
                languages: Vec::new(),
                has_persian: false,
                has_english: false,
                message: "موتور Tesseract OCR یافت نشد. لطفاً Tesseract را با زبان فارسی نصب کنید.".to_string(),
            };
        };

        let version = Self::run_command(&tess.binary, &["--version"])
            .ok()
            .and_then(|s| s.lines().next().map(|l| l.trim().to_string()));

        let langs_raw = Self::run_command(&tess.binary, &["--list-langs"]).unwrap_or_default();
        let languages: Vec<String> = langs_raw
            .lines()
            .skip(1)
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();

        let has_persian = languages.iter().any(|l| l == "fas");
        let has_english = languages.iter().any(|l| l == "eng");

        let message = if has_persian && has_english {
            "آماده (فارسی + انگلیسی)".to_string()
        } else if has_persian {
            "آماده (فقط فارسی)".to_string()
        } else if has_english {
            "آماده (فقط انگلیسی — فایل fas.traineddata یافت نشد)".to_string()
        } else {
            "موتور Tesseract نصب است ولی بسته زبانی یافت نشد".to_string()
        };

        OcrStatus {
            available: true,
            binary_path: Some(tess.binary.display().to_string()),
            version,
            languages,
            has_persian,
            has_english,
            message,
        }
    }

    pub fn best_language_pack(&self) -> String {
        let langs_raw = Self::run_command(&self.binary, &["--list-langs"]).unwrap_or_default();
        let has_fas = langs_raw.lines().any(|l| l.trim() == "fas");
        let has_eng = langs_raw.lines().any(|l| l.trim() == "eng");
        match (has_fas, has_eng) {
            (true, true) => "fas+eng".to_string(),
            (true, false) => "fas".to_string(),
            (false, true) => "eng".to_string(),
            (false, false) => "eng".to_string(),
        }
    }
}

impl OcrEngine for DesktopTesseract {
    fn recognize_tsv(&self, image: &GrayImage, languages: &str, psm: u8) -> Result<String, CoreError> {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_path = std::env::temp_dir().join(format!(
            "price_changer_ocr_{}_{}.png",
            std::process::id(),
            ts
        ));

        image.save(&temp_path)?;

        let psm_str = psm.to_string();
        let path_str = temp_path.to_string_lossy().into_owned();
        let result = Self::run_command(
            &self.binary,
            &[
                &path_str,
                "stdout",
                "--oem",
                "3",
                "--psm",
                &psm_str,
                "-l",
                languages,
                "tsv",
            ],
        );

        let _ = std::fs::remove_file(&temp_path);
        result
    }
}
