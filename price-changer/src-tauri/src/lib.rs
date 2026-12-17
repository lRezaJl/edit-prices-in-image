mod tesseract;
mod updater;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
use price_core::export_excel::{export_excel_bytes, ExcelExportOptions};
use price_core::export_text::{export_text, TextExportOptions};
use price_core::formula::FormulaConfig;
use price_core::ocr::{parse_tesseract_tsv, preprocess_for_ocr, OcrEngine, PreprocessOptions};
use price_core::renderer::{encode_image_bytes, render_edited_image, OutputImageFormat, RenderOptions};
use price_core::table::{
    analyze_table, detect_background_color, recalculate_items, select_price_column, PriceItem,
    TableAnalysis, TableColumn,
};
use price_core::BBox;
use serde::{Deserialize, Serialize};
use std::io::Cursor;
use std::path::Path;
use std::sync::Mutex;
use tauri::State;
use tesseract::{DesktopTesseract, OcrStatus};

#[derive(Default)]
struct WorkspaceState {
    image: Option<DynamicImage>,
    filename: Option<String>,
    analysis: Option<TableAnalysis>,
    custom_tesseract_path: Option<String>,
}

struct AppState(Mutex<WorkspaceState>);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadedImageInfo {
    pub filename: String,
    pub width: u32,
    pub height: u32,
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveResult {
    pub path: String,
    pub bytes_written: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreparedOcrImage {
    pub png_base64: String,
    pub scale: f32,
    pub offset_x: f32,
    pub offset_y: f32,
    pub width: u32,
    pub height: u32,
}

fn encode_png_data_url(img: &DynamicImage) -> Result<String, String> {
    let mut buf = Cursor::new(Vec::new());
    img.write_to(&mut buf, ImageFormat::Png)
        .map_err(|e| format!("خطا در کدگذاری پیش‌نمایش تصویر: {}", e))?;
    Ok(format!("data:image/png;base64,{}", BASE64.encode(buf.into_inner())))
}

#[tauri::command]
fn check_ocr_status(state: State<'_, AppState>) -> OcrStatus {
    let guard = state.0.lock().unwrap();
    DesktopTesseract::inspect_status(guard.custom_tesseract_path.as_deref())
}

#[tauri::command]
fn set_tesseract_path(path: String, state: State<'_, AppState>) -> OcrStatus {
    let mut guard = state.0.lock().unwrap();
    let trimmed = path.trim().to_string();
    guard.custom_tesseract_path = if trimmed.is_empty() { None } else { Some(trimmed) };
    DesktopTesseract::inspect_status(guard.custom_tesseract_path.as_deref())
}

#[tauri::command]
fn load_image_from_path(path: String, state: State<'_, AppState>) -> Result<LoadedImageInfo, String> {
    let img = image::open(&path).map_err(|e| format!("خطا در باز کردن تصویر: {}", e))?;
    let filename = Path::new(&path)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "image.png".to_string());
    let width = img.width();
    let height = img.height();
    let data_url = encode_png_data_url(&img)?;

    let mut guard = state.0.lock().unwrap();
    guard.image = Some(img);
    guard.filename = Some(filename.clone());
    guard.analysis = None;

    Ok(LoadedImageInfo {
        filename,
        width,
        height,
        data_url,
    })
}

#[tauri::command]
fn load_image_from_bytes(
    base64_data: String,
    filename: String,
    state: State<'_, AppState>,
) -> Result<LoadedImageInfo, String> {
    let clean_b64 = base64_data
        .split_once(',')
        .map(|(_, b)| b)
        .unwrap_or(&base64_data);
    let raw = BASE64
        .decode(clean_b64.trim())
        .map_err(|e| format!("داده تصویر نامعتبر است: {}", e))?;
    let img = image::load_from_memory(&raw)
        .map_err(|e| format!("فرمت تصویر پشتیبانی نمی‌شود: {}", e))?;

    let width = img.width();
    let height = img.height();
    let data_url = encode_png_data_url(&img)?;

    let mut guard = state.0.lock().unwrap();
    guard.image = Some(img);
    guard.filename = Some(filename.clone());
    guard.analysis = None;

    Ok(LoadedImageInfo {
        filename,
        width,
        height,
        data_url,
    })
}

/// Generate a crisp, realistic synthetic table PNG so users can test OCR + auto column detection in 1 click.
#[tauri::command]
fn generate_sample_table_image(state: State<'_, AppState>) -> Result<LoadedImageInfo, String> {
    use ab_glyph::{point, Font, FontRef, PxScale, ScaleFont};

    const FONT_BYTES: &[u8] = include_bytes!("../../assets/fonts/Vazirmatn-Bold.ttf");
    let font = FontRef::try_from_slice(FONT_BYTES).map_err(|e| e.to_string())?;

    let (w, h) = (900u32, 480u32);
    let mut img = RgbImage::from_pixel(w, h, Rgb([255, 255, 255]));

    let draw_rect = |im: &mut RgbImage, x1: u32, y1: u32, x2: u32, y2: u32, col: Rgb<u8>| {
        for y in y1..y2.min(im.height()) {
            for x in x1..x2.min(im.width()) {
                im.put_pixel(x, y, col);
            }
        }
    };

    let draw_text = |im: &mut RgbImage, text: &str, cx: f32, cy: f32, size: f32, col: [u8; 3]| {
        let scale = PxScale::from(size);
        let scaled = font.as_scaled(scale);
        let mut tw = 0.0f32;
        for ch in text.chars() {
            tw += scaled.h_advance(font.glyph_id(ch));
        }
        let mut caret = cx - tw * 0.5;
        let baseline = cy + (scaled.ascent() + scaled.descent()) * 0.5;
        for ch in text.chars() {
            let gid = font.glyph_id(ch);
            let g = gid.with_scale_and_position(scale, point(caret, baseline));
            if let Some(outlined) = font.outline_glyph(g) {
                let b = outlined.px_bounds();
                outlined.draw(|gx, gy, cov| {
                    let a = cov.clamp(0.0, 1.0);
                    if a < 0.02 {
                        return;
                    }
                    let px = b.min.x.floor() as i32 + gx as i32;
                    let py = b.min.y.floor() as i32 + gy as i32;
                    if px >= 0 && py >= 0 && px < im.width() as i32 && py < im.height() as i32 {
                        let dst = im.get_pixel(px as u32, py as u32);
                        let inv = 1.0 - a;
                        im.put_pixel(
                            px as u32,
                            py as u32,
                            Rgb([
                                (col[0] as f32 * a + dst[0] as f32 * inv) as u8,
                                (col[1] as f32 * a + dst[1] as f32 * inv) as u8,
                                (col[2] as f32 * a + dst[2] as f32 * inv) as u8,
                            ]),
                        );
                    }
                });
            }
            caret += scaled.h_advance(gid);
        }
    };

    // Table geometry: 4 columns (Price | Wholesale | Product | Row#)
    let x_bounds = [30u32, 230, 420, 770, 870];
    let row_h = 64u32;
    let top_y = 36u32;

    // Header bar
    draw_rect(&mut img, 30, top_y, 870, top_y + row_h, Rgb([26, 43, 68]));
    draw_text(&mut img, "Price", 130.0, (top_y + 32) as f32, 26.0, [255, 255, 255]);
    draw_text(&mut img, "Stock", 325.0, (top_y + 32) as f32, 26.0, [255, 255, 255]);
    draw_text(&mut img, "Product Name", 595.0, (top_y + 32) as f32, 26.0, [255, 255, 255]);
    draw_text(&mut img, "No", 820.0, (top_y + 32) as f32, 26.0, [255, 255, 255]);

    let rows_data = [
        ("1", "USB-C Fast Cable 100W", "42", "185,000"),
        ("2", "GaN Charger 65W Pro", "18", "1,250,000"),
        ("3", "PowerBank 20000mAh", "25", "1,680,000"),
        ("4", "Wireless Mouse Silent", "31", "540,000"),
        ("5", "Laptop Stand Aluminum", "14", "790,000"),
        ("6", "Bluetooth Earbuds ANC", "9", "2,450,000"),
    ];

    for (i, (no, name, stock, price)) in rows_data.iter().enumerate() {
        let y1 = top_y + row_h * (i as u32 + 1);
        let y2 = y1 + row_h;
        let bg = if i % 2 == 0 {
            Rgb([255, 255, 255])
        } else {
            Rgb([241, 245, 249])
        };
        draw_rect(&mut img, 30, y1, 870, y2, bg);
        let cy = (y1 + row_h / 2) as f32;
        draw_text(&mut img, price, 130.0, cy, 27.0, [15, 23, 42]);
        draw_text(&mut img, stock, 325.0, cy, 24.0, [51, 65, 85]);
        draw_text(&mut img, name, 595.0, cy, 24.0, [15, 23, 42]);
        draw_text(&mut img, no, 820.0, cy, 24.0, [71, 85, 105]);
    }

    // Crisp table gridlines
    let grid_col = Rgb([148, 163, 184]);
    let bottom_y = top_y + row_h * (rows_data.len() as u32 + 1);
    for &x in &x_bounds {
        draw_rect(&mut img, x, top_y, x + 2, bottom_y, grid_col);
    }
    for r in 0..=(rows_data.len() as u32 + 1) {
        let y = top_y + r * row_h;
        draw_rect(&mut img, 30, y, 872, y + 2, grid_col);
    }

    let dyn_img = DynamicImage::ImageRgb8(img);
    let data_url = encode_png_data_url(&dyn_img)?;

    let mut guard = state.0.lock().unwrap();
    guard.image = Some(dyn_img);
    guard.filename = Some("sample_price_table.png".to_string());
    guard.analysis = None;

    Ok(LoadedImageInfo {
        filename: "sample_price_table.png".to_string(),
        width: w,
        height: h,
        data_url,
    })
}

#[tauri::command]
fn analyze_image(
    roi: Option<BBox>,
    formula: FormulaConfig,
    preprocess: Option<PreprocessOptions>,
    lang: Option<String>,
    state: State<'_, AppState>,
) -> Result<TableAnalysis, String> {
    let (img, custom_tess) = {
        let guard = state.0.lock().unwrap();
        let img = guard
            .image
            .clone()
            .ok_or_else(|| "ابتدا یک تصویر جدول بارگذاری کنید.".to_string())?;
        (img, guard.custom_tesseract_path.clone())
    };

    let tess = DesktopTesseract::discover(custom_tess.as_deref()).ok_or_else(|| {
        "موتور Tesseract OCR یافت نشد. لطفاً Tesseract را نصب یا مسیر آن را در تنظیمات وارد کنید."
            .to_string()
    })?;

    let opts = preprocess.unwrap_or_default();
    let (gray, scale, ox, oy) = preprocess_for_ocr(&img, roi, &opts);
    let lang_pack = lang
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| tess.best_language_pack());

    // PSM 6 works cleanly for uniform tables; fall back to PSM 11 (sparse text) if empty
    let tsv = tess
        .recognize_tsv(&gray, &lang_pack, 6)
        .map_err(|e| e.to_string())?;
    let mut words = parse_tesseract_tsv(&tsv, scale, ox, oy, 22.0);
    if words.is_empty() {
        if let Ok(tsv_sparse) = tess.recognize_tsv(&gray, &lang_pack, 11) {
            words = parse_tesseract_tsv(&tsv_sparse, scale, ox, oy, 20.0);
        }
    }

    let analysis = analyze_table(&img, &words, &formula);

    let mut guard = state.0.lock().unwrap();
    guard.analysis = Some(analysis.clone());
    Ok(analysis)
}

/// Preprocess the currently loaded image (gridline removal, Lanczos3 upscale, contrast/sharpen)
/// and return a PNG base64 buffer for external/mobile OCR engines (e.g., Android tesseract4android).
#[tauri::command]
fn prepare_ocr_image(
    roi: Option<BBox>,
    preprocess: Option<PreprocessOptions>,
    state: State<'_, AppState>,
) -> Result<PreparedOcrImage, String> {
    let img = {
        let guard = state.0.lock().unwrap();
        guard
            .image
            .clone()
            .ok_or_else(|| "ابتدا یک تصویر جدول بارگذاری کنید.".to_string())?
    };

    let opts = preprocess.unwrap_or_default();
    let (gray, scale, offset_x, offset_y) = preprocess_for_ocr(&img, roi, &opts);
    let width = gray.width();
    let height = gray.height();

    let mut buf = Cursor::new(Vec::new());
    DynamicImage::ImageLuma8(gray)
        .write_to(&mut buf, ImageFormat::Png)
        .map_err(|e| format!("خطا در آماده‌سازی تصویر برای OCR: {}", e))?;

    Ok(PreparedOcrImage {
        png_base64: BASE64.encode(buf.into_inner()),
        scale,
        offset_x,
        offset_y,
        width,
        height,
    })
}

/// Parse TSV output produced by mobile/external Tesseract OCR and run full table & price-column analysis.
#[tauri::command]
fn analyze_from_tsv(
    tsv: String,
    scale: f32,
    offset_x: f32,
    offset_y: f32,
    formula: FormulaConfig,
    state: State<'_, AppState>,
) -> Result<TableAnalysis, String> {
    let img = {
        let guard = state.0.lock().unwrap();
        guard
            .image
            .clone()
            .ok_or_else(|| "ابتدا یک تصویر جدول بارگذاری کنید.".to_string())?
    };

    let mut words = parse_tesseract_tsv(&tsv, scale, offset_x, offset_y, 20.0);
    if words.is_empty() {
        words = parse_tesseract_tsv(&tsv, scale, offset_x, offset_y, 10.0);
    }

    let analysis = analyze_table(&img, &words, &formula);

    let mut guard = state.0.lock().unwrap();
    guard.analysis = Some(analysis.clone());
    Ok(analysis)
}

#[tauri::command]
fn select_price_col(
    col_index: usize,
    formula: FormulaConfig,
    state: State<'_, AppState>,
) -> Result<TableAnalysis, String> {
    let mut guard = state.0.lock().unwrap();
    let img = guard
        .image
        .clone()
        .ok_or_else(|| "تصویری بارگذاری نشده است.".to_string())?;
    let analysis = guard
        .analysis
        .as_mut()
        .ok_or_else(|| "ابتدا تحلیل جدول را اجرا کنید.".to_string())?;
    select_price_column(&img, analysis, col_index, &formula);
    Ok(analysis.clone())
}

#[tauri::command]
fn detect_box_bg(bbox: BBox, state: State<'_, AppState>) -> Result<String, String> {
    let guard = state.0.lock().unwrap();
    let img = guard
        .image
        .as_ref()
        .ok_or_else(|| "تصویری بارگذاری نشده است.".to_string())?;
    Ok(detect_background_color(img, bbox))
}

#[tauri::command]
fn recalculate_prices(mut items: Vec<PriceItem>, formula: FormulaConfig) -> Vec<PriceItem> {
    recalculate_items(&mut items, &formula);
    items
}

#[tauri::command]
fn render_preview(
    items: Vec<PriceItem>,
    opts: RenderOptions,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let img = {
        let guard = state.0.lock().unwrap();
        guard
            .image
            .clone()
            .ok_or_else(|| "تصویری بارگذاری نشده است.".to_string())?
    };

    let rendered = render_edited_image(&img, &items, &opts).map_err(|e| e.to_string())?;
    let bytes = encode_image_bytes(&rendered, OutputImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(format!("data:image/png;base64,{}", BASE64.encode(bytes)))
}

#[tauri::command]
fn save_edited_image(
    path: String,
    items: Vec<PriceItem>,
    opts: RenderOptions,
    format: OutputImageFormat,
    state: State<'_, AppState>,
) -> Result<SaveResult, String> {
    let img = {
        let guard = state.0.lock().unwrap();
        guard
            .image
            .clone()
            .ok_or_else(|| "تصویری بارگذاری نشده است.".to_string())?
    };

    let rendered = render_edited_image(&img, &items, &opts).map_err(|e| e.to_string())?;
    let bytes = encode_image_bytes(&rendered, format).map_err(|e| e.to_string())?;
    let len = bytes.len();
    std::fs::write(&path, bytes).map_err(|e| format!("خطا در ذخیره فایل تصویر: {}", e))?;
    Ok(SaveResult {
        path,
        bytes_written: len,
    })
}

#[tauri::command]
fn generate_text_output(
    columns: Vec<TableColumn>,
    items: Vec<PriceItem>,
    formula: FormulaConfig,
    opts: TextExportOptions,
) -> String {
    export_text(&columns, &items, &formula, &opts)
}

#[tauri::command]
fn save_text_file(path: String, content: String) -> Result<SaveResult, String> {
    let bytes = content.into_bytes();
    let len = bytes.len();
    std::fs::write(&path, bytes).map_err(|e| format!("خطا در ذخیره فایل متنی: {}", e))?;
    Ok(SaveResult {
        path,
        bytes_written: len,
    })
}

#[tauri::command]
fn save_excel_file(
    path: String,
    columns: Vec<TableColumn>,
    items: Vec<PriceItem>,
    formula: FormulaConfig,
    opts: ExcelExportOptions,
) -> Result<SaveResult, String> {
    let bytes = export_excel_bytes(&columns, &items, &formula, &opts).map_err(|e| e.to_string())?;
    let len = bytes.len();
    std::fs::write(&path, bytes).map_err(|e| format!("خطا در ذخیره فایل اکسل: {}", e))?;
    Ok(SaveResult {
        path,
        bytes_written: len,
    })
}

#[tauri::command]
fn export_image_base64(
    items: Vec<PriceItem>,
    opts: RenderOptions,
    format: OutputImageFormat,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let img = {
        let guard = state.0.lock().unwrap();
        guard
            .image
            .clone()
            .ok_or_else(|| "تصویری بارگذاری نشده است.".to_string())?
    };

    let rendered = render_edited_image(&img, &items, &opts).map_err(|e| e.to_string())?;
    let bytes = encode_image_bytes(&rendered, format).map_err(|e| e.to_string())?;
    Ok(BASE64.encode(bytes))
}

#[tauri::command]
fn export_excel_base64(
    columns: Vec<TableColumn>,
    items: Vec<PriceItem>,
    formula: FormulaConfig,
    opts: ExcelExportOptions,
) -> Result<String, String> {
    let bytes = export_excel_bytes(&columns, &items, &formula, &opts).map_err(|e| e.to_string())?;
    Ok(BASE64.encode(bytes))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState(Mutex::new(WorkspaceState::default())))
        .manage(updater::UpdaterControl::default())
        .invoke_handler(tauri::generate_handler![
            check_ocr_status,
            set_tesseract_path,
            load_image_from_path,
            load_image_from_bytes,
            generate_sample_table_image,
            analyze_image,
            prepare_ocr_image,
            analyze_from_tsv,
            select_price_col,
            detect_box_bg,
            recalculate_prices,
            render_preview,
            save_edited_image,
            export_image_base64,
            generate_text_output,
            save_text_file,
            save_excel_file,
            export_excel_base64,
            updater::get_app_version,
            updater::check_for_update,
            updater::download_and_install_update,
            updater::cancel_update_download,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Price Changer");
}
