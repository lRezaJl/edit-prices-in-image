use ab_glyph::{point, Font, FontRef, PxScale, ScaleFont};
use image::{DynamicImage, Rgb, RgbImage};
use price_core::export_excel::{export_excel_bytes, ExcelExportOptions};
use price_core::export_text::{export_text, TextExportFormat, TextExportOptions};
use price_core::formula::{FormulaConfig, FormulaOrder, MultiplyMode, RoundingConfig, RoundingMode};
use price_core::number::DigitStyle;
use price_core::ocr::{parse_tesseract_tsv, preprocess_for_ocr, PreprocessOptions};
use price_core::renderer::{encode_image_bytes, render_edited_image, OutputImageFormat, RenderOptions};
use price_core::table::analyze_table;
use std::path::Path;
use std::process::Command;

const FONT_BYTES: &[u8] = include_bytes!("../../../assets/fonts/Vazirmatn-Bold.ttf");

fn draw_rect(im: &mut RgbImage, x1: u32, y1: u32, x2: u32, y2: u32, col: Rgb<u8>) {
    for y in y1..y2.min(im.height()) {
        for x in x1..x2.min(im.width()) {
            im.put_pixel(x, y, col);
        }
    }
}

fn draw_centered(im: &mut RgbImage, font: &FontRef<'_>, text: &str, cx: f32, cy: f32, size: f32, col: [u8; 3]) {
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
}

#[test]
fn end_to_end_real_tesseract_table_pipeline() {
    let tess = Path::new(r"C:\Program Files\Tesseract-OCR\tesseract.exe");
    if !tess.is_file() {
        eprintln!("Skipping live Tesseract E2E test: binary not found");
        return;
    }

    let font = FontRef::try_from_slice(FONT_BYTES).unwrap();
    let mut img = RgbImage::from_pixel(860, 360, Rgb([255, 255, 255]));
    let row_h = 62u32;
    let top_y = 24u32;

    // Header
    draw_rect(&mut img, 20, top_y, 840, top_y + row_h, Rgb([30, 41, 59]));
    draw_centered(&mut img, &font, "Price", 130.0, (top_y + 31) as f32, 26.0, [255, 255, 255]);
    draw_centered(&mut img, &font, "Product", 480.0, (top_y + 31) as f32, 26.0, [255, 255, 255]);
    draw_centered(&mut img, &font, "Row", 780.0, (top_y + 31) as f32, 26.0, [255, 255, 255]);

    let rows = [
        ("1", "USB-C Cable", "150,000"),
        ("2", "Fast Charger", "450,000"),
        ("3", "Power Bank", "900,000"),
        ("4", "Wireless Mouse", "320,000"),
    ];
    for (i, (no, name, price)) in rows.iter().enumerate() {
        let y1 = top_y + row_h * (i as u32 + 1);
        let bg = if i % 2 == 0 { Rgb([255, 255, 255]) } else { Rgb([241, 245, 249]) };
        draw_rect(&mut img, 20, y1, 840, y1 + row_h, bg);
        let cy = (y1 + row_h / 2) as f32;
        draw_centered(&mut img, &font, price, 130.0, cy, 27.0, [15, 23, 42]);
        draw_centered(&mut img, &font, name, 480.0, cy, 24.0, [15, 23, 42]);
        draw_centered(&mut img, &font, no, 780.0, cy, 24.0, [15, 23, 42]);
    }
    // Table lines
    let bottom = top_y + row_h * 5;
    for x in [20u32, 240, 720, 840] {
        draw_rect(&mut img, x, top_y, x + 2, bottom, Rgb([148, 163, 184]));
    }
    for r in 0..=5 {
        let y = top_y + r * row_h;
        draw_rect(&mut img, 20, y, 842, y + 2, Rgb([148, 163, 184]));
    }

    let dyn_img = DynamicImage::ImageRgb8(img);
    let (gray, scale, ox, oy) = preprocess_for_ocr(&dyn_img, None, &PreprocessOptions::default());

    let tmp = tempfile::NamedTempFile::with_suffix(".png").unwrap();
    gray.save(tmp.path()).unwrap();

    let out = Command::new(tess)
        .args([
            tmp.path().to_str().unwrap(),
            "stdout",
            "--oem",
            "3",
            "--psm",
            "6",
            "-l",
            "fas+eng",
            "tsv",
        ])
        .output()
        .unwrap();
    assert!(out.status.success());
    let tsv = String::from_utf8_lossy(&out.stdout);
    let words = parse_tesseract_tsv(&tsv, scale, ox, oy, 20.0);
    assert!(words.len() >= 8, "Expected OCR words, got {}", words.len());

    // Formula: (price + 50,000) * 1.10, rounded UP to nearest 5,000
    let formula = FormulaConfig {
        fixed_amount: 50_000.0,
        multiply_mode: MultiplyMode::Multiplier,
        multiply_value: 1.1,
        order: FormulaOrder::AddThenMultiply,
        rounding: RoundingConfig {
            enabled: true,
            step: 5000.0,
            mode: RoundingMode::Up,
        },
        clamp_non_negative: true,
    };

    let analysis = analyze_table(&dyn_img, &words, &formula);
    assert_eq!(analysis.detected_price_col, Some(0), "Price column should auto-detect as col 0");
    assert_eq!(analysis.items.len(), 4, "All 4 price rows should be extracted");

    // Verify math on row 0: (150,000 + 50,000) * 1.1 = 220,000
    assert_eq!(analysis.items[0].original_price, 150_000.0);
    assert_eq!(analysis.items[0].calculated_price, 220_000.0);

    // Verify all 3 outputs: Image, Text, Excel
    let edited = render_edited_image(&dyn_img, &analysis.items, &RenderOptions::default()).unwrap();
    let png = encode_image_bytes(&edited, OutputImageFormat::Png).unwrap();
    assert!(png.len() > 1000);

    let text = export_text(
        &analysis.columns,
        &analysis.items,
        &formula,
        &TextExportOptions {
            format: TextExportFormat::ChatList,
            digit_style: DigitStyle::Persian,
            ..TextExportOptions::default()
        },
    );
    assert!(text.contains("۲۲۰٬۰۰۰"));

    let xlsx = export_excel_bytes(
        &analysis.columns,
        &analysis.items,
        &formula,
        &ExcelExportOptions::default(),
    )
    .unwrap();
    assert_eq!(&xlsx[0..2], b"PK");
    assert!(xlsx.len() > 2000);
}
