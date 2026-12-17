use crate::number::{format_price, DigitStyle};
use crate::table::PriceItem;
use crate::CoreError;
use ab_glyph::{point, Font, FontRef, GlyphId, PxScale, ScaleFont};
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use std::io::Cursor;

const VAZIRMATN_BOLD: &[u8] = include_bytes!("../../../assets/fonts/Vazirmatn-Bold.ttf");
const VAZIRMATN_REGULAR: &[u8] = include_bytes!("../../../assets/fonts/Vazirmatn-Regular.ttf");

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenderOptions {
    pub digit_style: DigitStyle,
    pub use_thousands_sep: bool,
    pub auto_fit_font: bool,
    pub font_size: f32,
    pub bold: bool,
    pub text_color: String,
    pub fallback_bg_color: String,
    pub auto_detect_bg: bool,
    pub text_shadow: bool,
    pub padding_px: f32,
}

impl Default for RenderOptions {
    fn default() -> Self {
        Self {
            digit_style: DigitStyle::Auto,
            use_thousands_sep: true,
            auto_fit_font: true,
            font_size: 24.0,
            bold: true,
            text_color: "#111827".to_string(),
            fallback_bg_color: "#FFFFFF".to_string(),
            auto_detect_bg: true,
            text_shadow: false,
            padding_px: 3.0,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OutputImageFormat {
    Png,
    Jpeg,
}

/// Render all active price updates directly onto a copy of the source image.
pub fn render_edited_image(
    original: &DynamicImage,
    items: &[PriceItem],
    opts: &RenderOptions,
) -> Result<RgbaImage, CoreError> {
    let font_bytes = if opts.bold {
        VAZIRMATN_BOLD
    } else {
        VAZIRMATN_REGULAR
    };
    let font = FontRef::try_from_slice(font_bytes)
        .map_err(|e| CoreError::Font(format!("Failed to load bundled Vazirmatn font: {}", e)))?;

    let mut canvas = original.to_rgba8();
    let (img_w, img_h) = (canvas.width(), canvas.height());
    let text_rgb = parse_hex_color(&opts.text_color).unwrap_or([17, 24, 39]);
    let default_bg = parse_hex_color(&opts.fallback_bg_color).unwrap_or([255, 255, 255]);

    for item in items {
        if !item.active {
            continue;
        }

        let price_val = item.effective_price();
        let price_text = format_price(
            price_val,
            opts.digit_style,
            opts.use_thousands_sep,
            item.prefer_persian_digits,
        );

        let pad = opts.padding_px.max(0.0);
        let x1 = (item.bbox.x1 - pad).floor().clamp(0.0, img_w as f32) as u32;
        let y1 = (item.bbox.y1 - pad).floor().clamp(0.0, img_h as f32) as u32;
        let x2 = (item.bbox.x2 + pad).ceil().clamp(0.0, img_w as f32) as u32;
        let y2 = (item.bbox.y2 + pad).ceil().clamp(0.0, img_h as f32) as u32;

        if x2 <= x1 + 1 || y2 <= y1 + 1 {
            continue;
        }

        let bg_rgb = if opts.auto_detect_bg {
            parse_hex_color(&item.bg_color).unwrap_or(default_bg)
        } else {
            default_bg
        };

        // Fill clean background patch over old price
        fill_rect(
            &mut canvas,
            x1,
            y1,
            x2,
            y2,
            Rgba([bg_rgb[0], bg_rgb[1], bg_rgb[2], 255]),
        );

        let box_w = (x2 - x1) as f32;
        let box_h = (y2 - y1) as f32;

        // Compute best font size: auto-fit inside cell bounds so text never clips or overflows
        let font_px = if opts.auto_fit_font {
            compute_autofit_size(&font, &price_text, box_w, box_h)
        } else {
            opts.font_size.clamp(8.0, 140.0)
        };

        let (text_w, ascent, descent) = measure_text(&font, &price_text, font_px);
        let text_h = ascent - descent;
        let origin_x = x1 as f32 + (box_w - text_w) * 0.5;
        let baseline_y = y1 as f32 + (box_h - text_h) * 0.5 + ascent;

        if opts.text_shadow {
            let offset = (font_px / 22.0).max(1.0);
            draw_text_aa(
                &mut canvas,
                &font,
                &price_text,
                font_px,
                origin_x + offset,
                baseline_y + offset,
                [100, 100, 100],
                0.42,
            );
        }

        draw_text_aa(
            &mut canvas,
            &font,
            &price_text,
            font_px,
            origin_x,
            baseline_y,
            text_rgb,
            1.0,
        );
    }

    Ok(canvas)
}

/// Encode rendered image to PNG or JPEG bytes.
pub fn encode_image_bytes(
    img: &RgbaImage,
    format: OutputImageFormat,
) -> Result<Vec<u8>, CoreError> {
    let mut buf = Cursor::new(Vec::new());
    match format {
        OutputImageFormat::Png => {
            DynamicImage::ImageRgba8(img.clone()).write_to(&mut buf, ImageFormat::Png)?;
        }
        OutputImageFormat::Jpeg => {
            DynamicImage::ImageRgba8(img.clone())
                .to_rgb8()
                .write_to(&mut buf, ImageFormat::Jpeg)?;
        }
    }
    Ok(buf.into_inner())
}

fn fill_rect(img: &mut RgbaImage, x1: u32, y1: u32, x2: u32, y2: u32, color: Rgba<u8>) {
    let (w, h) = (img.width(), img.height());
    for y in y1..y2.min(h) {
        for x in x1..x2.min(w) {
            img.put_pixel(x, y, color);
        }
    }
}

fn compute_autofit_size(font: &FontRef<'_>, text: &str, box_w: f32, box_h: f32) -> f32 {
    // Target ~88% of box height, then shrink horizontally if the new price has more digits
    let target_h = (box_h * 0.92).clamp(10.0, 120.0);
    let (w_at_target, _, _) = measure_text(font, text, target_h);
    let max_w = (box_w * 0.96).max(8.0);
    if w_at_target > max_w && w_at_target > 0.0 {
        (target_h * (max_w / w_at_target)).clamp(9.0, target_h)
    } else {
        target_h
    }
}

fn measure_text(font: &FontRef<'_>, text: &str, px_size: f32) -> (f32, f32, f32) {
    let scale = PxScale::from(px_size);
    let scaled = font.as_scaled(scale);
    let mut width = 0.0f32;
    let mut prev: Option<GlyphId> = None;

    for ch in text.chars() {
        let gid = font.glyph_id(ch);
        if let Some(p) = prev {
            width += scaled.kern(p, gid);
        }
        width += scaled.h_advance(gid);
        prev = Some(gid);
    }

    (width, scaled.ascent(), scaled.descent())
}

#[allow(clippy::too_many_arguments)]
fn draw_text_aa(
    canvas: &mut RgbaImage,
    font: &FontRef<'_>,
    text: &str,
    px_size: f32,
    start_x: f32,
    baseline_y: f32,
    rgb: [u8; 3],
    opacity: f32,
) {
    let scale = PxScale::from(px_size);
    let scaled = font.as_scaled(scale);
    let (img_w, img_h) = (canvas.width() as i32, canvas.height() as i32);

    let mut caret_x = start_x;
    let mut prev: Option<GlyphId> = None;

    for ch in text.chars() {
        let gid = font.glyph_id(ch);
        if let Some(p) = prev {
            caret_x += scaled.kern(p, gid);
        }

        let glyph = gid.with_scale_and_position(scale, point(caret_x, baseline_y));
        if let Some(outlined) = font.outline_glyph(glyph) {
            let bounds = outlined.px_bounds();
            outlined.draw(|gx, gy, cov| {
                let alpha = (cov * opacity).clamp(0.0, 1.0);
                if alpha <= 0.005 {
                    return;
                }
                let px = bounds.min.x.floor() as i32 + gx as i32;
                let py = bounds.min.y.floor() as i32 + gy as i32;
                if px < 0 || py < 0 || px >= img_w || py >= img_h {
                    return;
                }
                let dst = canvas.get_pixel(px as u32, py as u32);
                let inv = 1.0 - alpha;
                let r = (rgb[0] as f32 * alpha + dst[0] as f32 * inv).round().clamp(0.0, 255.0) as u8;
                let g = (rgb[1] as f32 * alpha + dst[1] as f32 * inv).round().clamp(0.0, 255.0) as u8;
                let b = (rgb[2] as f32 * alpha + dst[2] as f32 * inv).round().clamp(0.0, 255.0) as u8;
                canvas.put_pixel(px as u32, py as u32, Rgba([r, g, b, 255]));
            });
        }

        caret_x += scaled.h_advance(gid);
        prev = Some(gid);
    }
}

pub fn parse_hex_color(hex: &str) -> Option<[u8; 3]> {
    let h = hex.trim().trim_start_matches('#');
    if h.len() == 6 {
        let r = u8::from_str_radix(&h[0..2], 16).ok()?;
        let g = u8::from_str_radix(&h[2..4], 16).ok()?;
        let b = u8::from_str_radix(&h[4..6], 16).ok()?;
        Some([r, g, b])
    } else if h.len() == 3 {
        let r = u8::from_str_radix(&h[0..1], 16).ok()? * 17;
        let g = u8::from_str_radix(&h[1..2], 16).ok()? * 17;
        let b = u8::from_str_radix(&h[2..3], 16).ok()? * 17;
        Some([r, g, b])
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BBox;
    use image::{Rgb, RgbImage};

    #[test]
    fn renders_persian_and_english_prices_without_panic() {
        let img = DynamicImage::ImageRgb8(RgbImage::from_pixel(300, 120, Rgb([245, 247, 250])));
        let items = vec![PriceItem {
            id: "r1c0".to_string(),
            row_index: 1,
            col_index: 0,
            label: "کابل شارژ".to_string(),
            original_price: 125_000.0,
            calculated_price: 150_000.0,
            manual_override: None,
            active: true,
            bbox: BBox::new(30.0, 30.0, 180.0, 75.0),
            bg_color: "#F5F7FA".to_string(),
            original_text: "۱۲۵٬۰۰۰".to_string(),
            confidence: 95.0,
            row_cells: vec!["۱۲۵٬۰۰۰".to_string(), "کابل شارژ".to_string()],
            prefer_persian_digits: true,
        }];

        let rendered = render_edited_image(&img, &items, &RenderOptions::default()).unwrap();
        let bytes = encode_image_bytes(&rendered, OutputImageFormat::Png).unwrap();
        assert!(bytes.len() > 200);
        // Verify dark text pixels were actually drawn inside the bounding box
        let mut dark_pixels = 0usize;
        for y in 30..75 {
            for x in 30..180 {
                let p = rendered.get_pixel(x, y);
                if p[0] < 100 && p[1] < 100 && p[2] < 100 {
                    dark_pixels += 1;
                }
            }
        }
        assert!(dark_pixels > 50, "Expected rendered glyphs inside box, got {} dark pixels", dark_pixels);
    }
}
