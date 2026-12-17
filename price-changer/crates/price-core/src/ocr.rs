use crate::{BBox, CoreError};
use image::{imageops::FilterType, DynamicImage, GrayImage, Luma};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrWord {
    pub text: String,
    pub bbox: BBox,
    pub confidence: f32,
    pub block_num: i32,
    pub par_num: i32,
    pub line_num: i32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct PreprocessOptions {
    pub upscale: u32,
    pub contrast: f32,
    pub sharpen: bool,
    pub binarize: bool,
}

impl Default for PreprocessOptions {
    fn default() -> Self {
        Self {
            upscale: 2,
            contrast: 1.5,
            sharpen: true,
            binarize: false,
        }
    }
}

/// Platform-agnostic OCR backend trait.
/// On Windows desktop this runs local Tesseract CLI (`tesseract.exe`),
/// and on Android it binds cleanly to `tesseract4android` or an ONNX engine.
pub trait OcrEngine {
    fn recognize_tsv(&self, image: &GrayImage, languages: &str, psm: u8) -> Result<String, CoreError>;
}

/// Preprocess an image (or cropped ROI) to maximize Persian + English table OCR accuracy.
/// Returns `(preprocessed_gray_image, scale_factor, offset_x, offset_y)`.
pub fn preprocess_for_ocr(
    img: &DynamicImage,
    roi: Option<BBox>,
    opts: &PreprocessOptions,
) -> (GrayImage, f32, f32, f32) {
    let (cropped, offset_x, offset_y) = if let Some(region) = roi {
        let (x1, y1, x2, y2) = region.clamp(img.width(), img.height());
        if x2 > x1 + 4 && y2 > y1 + 4 {
            (img.crop_imm(x1, y1, x2 - x1, y2 - y1), x1 as f32, y1 as f32)
        } else {
            (img.clone(), 0.0, 0.0)
        }
    } else {
        (img.clone(), 0.0, 0.0)
    };

    let mut gray = cropped.to_luma8();

    // Erase long thin table borders (horizontal & vertical lines) on the OCR copy so
    // Tesseract never drops rows or merges cells inside bordered tables.
    remove_table_gridlines(&mut gray);

    // Limit extreme upscaling on already huge 4K images to keep OCR fast
    let max_dim = gray.width().max(gray.height());
    let scale = if opts.upscale <= 1 || max_dim >= 2400 {
        1u32
    } else if max_dim >= 1500 && opts.upscale > 2 {
        2u32
    } else {
        opts.upscale.min(3)
    };

    if scale > 1 {
        let new_w = gray.width() * scale;
        let new_h = gray.height() * scale;
        gray = image::imageops::resize(&gray, new_w, new_h, FilterType::Lanczos3);
    }

    // Contrast enhancement around mean luminance
    if (opts.contrast - 1.0).abs() > 0.05 {
        let factor = opts.contrast;
        let sum: u64 = gray.pixels().map(|p| p[0] as u64).sum();
        let mean = (sum as f32) / (gray.width().max(1) as f32 * gray.height().max(1) as f32);
        for p in gray.pixels_mut() {
            let v = ((p[0] as f32 - mean) * factor + mean).clamp(0.0, 255.0);
            p[0] = v as u8;
        }
    }

    // Mild 3x3 unsharp mask to crisp thin Persian & numeric strokes
    if opts.sharpen && gray.width() >= 3 && gray.height() >= 3 {
        let src = gray.clone();
        let (w, h) = (src.width(), src.height());
        for y in 1..h - 1 {
            for x in 1..w - 1 {
                let center = src.get_pixel(x, y)[0] as i32;
                let blur = (src.get_pixel(x - 1, y)[0] as i32
                    + src.get_pixel(x + 1, y)[0] as i32
                    + src.get_pixel(x, y - 1)[0] as i32
                    + src.get_pixel(x, y + 1)[0] as i32)
                    / 4;
                let sharp = (center + (center - blur) / 2).clamp(0, 255) as u8;
                gray.put_pixel(x, y, Luma([sharp]));
            }
        }
    }

    // Optional Otsu global binarization (useful for noisy camera scans)
    if opts.binarize {
        let thresh = otsu_threshold(&gray);
        for p in gray.pixels_mut() {
            p[0] = if p[0] >= thresh { 255 } else { 0 };
        }
    }

    (gray, scale as f32, offset_x, offset_y)
}

/// Replace long continuous straight horizontal/vertical table border lines with local background.
fn remove_table_gridlines(gray: &mut GrayImage) {
    let (w, h) = (gray.width(), gray.height());
    if w < 40 || h < 40 {
        return;
    }

    let min_h_run = ((w as f32) * 0.45) as u32;
    let min_v_run = ((h as f32) * 0.35) as u32;
    let dark_thresh = 195u8;

    let src = gray.clone();

    // 1. Horizontal gridlines
    for y in 0..h {
        let mut x = 0u32;
        while x < w {
            if src.get_pixel(x, y)[0] < dark_thresh {
                let start = x;
                while x < w && src.get_pixel(x, y)[0] < dark_thresh {
                    x += 1;
                }
                if x - start >= min_h_run {
                    let mid = start + (x - start) / 2;
                    let above = if y >= 5 { src.get_pixel(mid, y - 5)[0] } else { 255 };
                    let below = if y + 5 < h { src.get_pixel(mid, y + 5)[0] } else { 255 };
                    // Only erase thin border lines (not thick dark header banners!)
                    if above >= dark_thresh || below >= dark_thresh {
                        let fill = above.max(below).max(235);
                        for px in start..x {
                            gray.put_pixel(px, y, Luma([fill]));
                        }
                    }
                }
            } else {
                x += 1;
            }
        }
    }

    // 2. Vertical gridlines
    for x in 0..w {
        let mut y = 0u32;
        while y < h {
            if src.get_pixel(x, y)[0] < dark_thresh {
                let start = y;
                while y < h && src.get_pixel(x, y)[0] < dark_thresh {
                    y += 1;
                }
                if y - start >= min_v_run {
                    let mid = start + (y - start) / 2;
                    let left = if x >= 5 { src.get_pixel(x - 5, mid)[0] } else { 255 };
                    let right = if x + 5 < w { src.get_pixel(x + 5, mid)[0] } else { 255 };
                    if left >= dark_thresh || right >= dark_thresh {
                        let fill = left.max(right).max(235);
                        for py in start..y {
                            gray.put_pixel(x, py, Luma([fill]));
                        }
                    }
                }
            } else {
                y += 1;
            }
        }
    }
}

fn otsu_threshold(gray: &GrayImage) -> u8 {
    let mut hist = [0u64; 256];
    for p in gray.pixels() {
        hist[p[0] as usize] += 1;
    }
    let total = (gray.width() as u64) * (gray.height() as u64);
    if total == 0 {
        return 128;
    }
    let mut sum = 0.0f64;
    for (i, &c) in hist.iter().enumerate() {
        sum += (i as f64) * (c as f64);
    }
    let mut sum_b = 0.0f64;
    let mut w_b = 0u64;
    let mut max_var = -1.0f64;
    let mut best_t = 128u8;
    for (t, &count) in hist.iter().enumerate() {
        w_b += count;
        if w_b == 0 {
            continue;
        }
        let w_f = total - w_b;
        if w_f == 0 {
            break;
        }
        sum_b += (t as f64) * (count as f64);
        let m_b = sum_b / (w_b as f64);
        let m_f = (sum - sum_b) / (w_f as f64);
        let var_between = (w_b as f64) * (w_f as f64) * (m_b - m_f).powi(2);
        if var_between > max_var {
            max_var = var_between;
            best_t = t as u8;
        }
    }
    best_t
}

/// Parse Tesseract `--psm 6 tsv` output back into original image coordinates.
pub fn parse_tesseract_tsv(
    tsv: &str,
    scale: f32,
    offset_x: f32,
    offset_y: f32,
    min_confidence: f32,
) -> Vec<OcrWord> {
    let mut words = Vec::new();
    let inv_scale = if scale > 0.0 { 1.0 / scale } else { 1.0 };

    for (idx, line) in tsv.lines().enumerate() {
        if idx == 0 && line.starts_with("level\t") {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 12 {
            continue;
        }
        let level: i32 = cols[0].trim().parse().unwrap_or(0);
        if level != 5 {
            // Level 5 = word
            continue;
        }
        let block_num: i32 = cols[2].trim().parse().unwrap_or(0);
        let par_num: i32 = cols[3].trim().parse().unwrap_or(0);
        let line_num: i32 = cols[4].trim().parse().unwrap_or(0);
        let left: f32 = cols[6].trim().parse().unwrap_or(0.0);
        let top: f32 = cols[7].trim().parse().unwrap_or(0.0);
        let width: f32 = cols[8].trim().parse().unwrap_or(0.0);
        let height: f32 = cols[9].trim().parse().unwrap_or(0.0);
        let conf: f32 = cols[10].trim().parse().unwrap_or(-1.0);
        let text = cols[11..].join("\t").trim().to_string();

        if text.is_empty() || width <= 1.0 || height <= 1.0 || conf < min_confidence {
            continue;
        }

        // Strip standalone table border artifacts that Tesseract occasionally reads as `|` or `_`
        if text.chars().all(|c| matches!(c, '|' | '_' | '—' | '–' | '─' | '│' | '┌' | '┐' | '└' | '┘' | '[' | ']')) {
            continue;
        }

        let x1 = offset_x + left * inv_scale;
        let y1 = offset_y + top * inv_scale;
        let x2 = x1 + width * inv_scale;
        let y2 = y1 + height * inv_scale;

        words.push(OcrWord {
            text,
            bbox: BBox::new(x1, y1, x2, y2),
            confidence: conf,
            block_num,
            par_num,
            line_num,
        });
    }

    words
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tsv_words_and_scales_coords() {
        let sample = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n\
5\t1\t1\t1\t1\t1\t100\t200\t120\t40\t92.5\t۱۲۵٬۰۰۰\n\
5\t1\t1\t1\t1\t2\t50\t200\t10\t40\t88.0\t|\n";
        let words = parse_tesseract_tsv(sample, 2.0, 10.0, 20.0, 20.0);
        assert_eq!(words.len(), 1);
        assert_eq!(words[0].text, "۱۲۵٬۰۰۰");
        assert!((words[0].bbox.x1 - 60.0).abs() < 0.01);
        assert!((words[0].bbox.y1 - 120.0).abs() < 0.01);
        assert!((words[0].bbox.width() - 60.0).abs() < 0.01);
    }
}
