use crate::formula::FormulaConfig;
use crate::number::{contains_persian_digits, parse_price};
use crate::ocr::OcrWord;
use crate::BBox;
use image::DynamicImage;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableColumn {
    pub index: usize,
    pub x1: f32,
    pub x2: f32,
    pub header_text: String,
    pub price_score: f32,
    pub numeric_count: usize,
    pub row_count: usize,
    pub is_price_column: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableCell {
    pub row_index: usize,
    pub col_index: usize,
    pub text: String,
    pub bbox: BBox,
    pub confidence: f32,
    pub parsed_price: Option<f64>,
    pub bg_color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableRow {
    pub row_index: usize,
    pub is_header: bool,
    pub y1: f32,
    pub y2: f32,
    pub cells: Vec<Option<TableCell>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PriceItem {
    pub id: String,
    pub row_index: usize,
    pub col_index: usize,
    pub label: String,
    pub original_price: f64,
    pub calculated_price: f64,
    pub manual_override: Option<f64>,
    pub active: bool,
    pub bbox: BBox,
    pub bg_color: String,
    pub original_text: String,
    pub confidence: f32,
    /// Snapshot of all columns in this row (ordered left-to-right) for Excel & Text export
    pub row_cells: Vec<String>,
    /// True if original OCR text contained Persian/Arabic digits
    pub prefer_persian_digits: bool,
}

impl PriceItem {
    pub fn effective_price(&self) -> f64 {
        self.manual_override.unwrap_or(self.calculated_price)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableAnalysis {
    pub image_width: u32,
    pub image_height: u32,
    pub columns: Vec<TableColumn>,
    pub rows: Vec<TableRow>,
    pub detected_price_col: Option<usize>,
    pub items: Vec<PriceItem>,
    pub raw_words_count: usize,
    pub has_persian_digits: bool,
}

/// Detect dominant background color around the perimeter of a cell bounding box.
pub fn detect_background_color(img: &DynamicImage, bbox: BBox) -> String {
    let rgb = img.to_rgb8();
    let (w, h) = (rgb.width(), rgb.height());
    if w == 0 || h == 0 {
        return "#FFFFFF".to_string();
    }

    // Expand slightly outside the text box so we sample true cell background rather than ink
    let pad = 4.0f32;
    let expanded = BBox::new(bbox.x1 - pad, bbox.y1 - pad, bbox.x2 + pad, bbox.y2 + pad);
    let (x1, y1, x2, y2) = expanded.clamp(w, h);
    if x2 <= x1 + 1 || y2 <= y1 + 1 {
        return "#FFFFFF".to_string();
    }

    let mut counts: HashMap<(u8, u8, u8), u32> = HashMap::new();
    let border = 3u32.min((x2 - x1) / 3).min((y2 - y1) / 3).max(1);

    let mut sample = |px: u32, py: u32| {
        let p = rgb.get_pixel(px, py);
        // Quantize to multiples of 4 to suppress JPEG compression noise
        let key = (p[0] & 0xFC, p[1] & 0xFC, p[2] & 0xFC);
        *counts.entry(key).or_insert(0) += 1;
    };

    for y in y1..(y1 + border).min(y2) {
        for x in x1..x2 {
            sample(x, y);
        }
    }
    for y in y2.saturating_sub(border).max(y1)..y2 {
        for x in x1..x2 {
            sample(x, y);
        }
    }
    for y in y1..y2 {
        for x in x1..(x1 + border).min(x2) {
            sample(x, y);
        }
        for x in x2.saturating_sub(border).max(x1)..x2 {
            sample(x, y);
        }
    }

    if let Some(((r, g, b), _)) = counts.into_iter().max_by_key(|&(_, c)| c) {
        format!("#{:02X}{:02X}{:02X}", r, g, b)
    } else {
        "#FFFFFF".to_string()
    }
}

/// Analyze OCR words on an image to reconstruct table rows, columns, and auto-detect the price column.
pub fn analyze_table(
    img: &DynamicImage,
    words: &[OcrWord],
    formula: &FormulaConfig,
) -> TableAnalysis {
    let img_w = img.width();
    let img_h = img.height();

    if words.is_empty() {
        return TableAnalysis {
            image_width: img_w,
            image_height: img_h,
            columns: Vec::new(),
            rows: Vec::new(),
            detected_price_col: None,
            items: Vec::new(),
            raw_words_count: 0,
            has_persian_digits: false,
        };
    }

    let has_persian_digits = words.iter().any(|w| contains_persian_digits(&w.text));

    // 1. Estimate median token height for scale-invariant clustering
    let mut heights: Vec<f32> = words.iter().map(|w| w.bbox.height()).filter(|&h| h > 2.0).collect();
    heights.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median_h = heights.get(heights.len() / 2).copied().unwrap_or(20.0).max(8.0);

    // 2. Group words into horizontal rows using vertical overlap / center distance
    let mut sorted_words = words.to_vec();
    sorted_words.sort_by(|a, b| {
        a.bbox
            .center_y()
            .partial_cmp(&b.bbox.center_y())
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut raw_rows: Vec<Vec<OcrWord>> = Vec::new();
    for word in sorted_words {
        let mut placed = false;
        for row in raw_rows.iter_mut().rev().take(4) {
            let row_cy = row.iter().map(|w| w.bbox.center_y()).sum::<f32>() / (row.len() as f32);
            let row_y1 = row.iter().map(|w| w.bbox.y1).fold(f32::INFINITY, f32::min);
            let row_y2 = row.iter().map(|w| w.bbox.y2).fold(f32::NEG_INFINITY, f32::max);
            let overlap = (row_y2.min(word.bbox.y2) - row_y1.max(word.bbox.y1)).max(0.0);
            let min_h = word.bbox.height().min((row_y2 - row_y1).max(1.0)).max(1.0);

            if overlap / min_h >= 0.42 || (word.bbox.center_y() - row_cy).abs() <= median_h * 0.55 {
                row.push(word.clone());
                placed = true;
                break;
            }
        }
        if !placed {
            raw_rows.push(vec![word]);
        }
    }

    // Sort rows top-to-bottom and merge split numeric tokens within each row (e.g. "125" + "000")
    raw_rows.sort_by(|a, b| {
        let ya = a.iter().map(|w| w.bbox.center_y()).sum::<f32>() / a.len() as f32;
        let yb = b.iter().map(|w| w.bbox.center_y()).sum::<f32>() / b.len() as f32;
        ya.partial_cmp(&yb).unwrap_or(std::cmp::Ordering::Equal)
    });

    let merged_rows: Vec<Vec<OcrWord>> = raw_rows
        .into_iter()
        .map(|row| merge_adjacent_numeric_fragments(row, median_h))
        .collect();

    // 3. Build horizontal occupancy bins to find column boundaries
    let col_ranges = detect_column_ranges(img, &merged_rows, img_w, median_h);
    let num_cols = col_ranges.len().max(1);

    // 4. Populate TableRows and TableCells
    let mut table_rows: Vec<TableRow> = Vec::with_capacity(merged_rows.len());
    for (row_idx, row_words) in merged_rows.iter().enumerate() {
        let mut col_buckets: Vec<Vec<&OcrWord>> = vec![Vec::new(); num_cols];
        for w in row_words {
            let cx = w.bbox.center_x();
            let col_idx = find_best_column(cx, &col_ranges);
            col_buckets[col_idx].push(w);
        }

        let mut cells: Vec<Option<TableCell>> = Vec::with_capacity(num_cols);
        for (col_idx, mut bucket) in col_buckets.into_iter().enumerate() {
            if bucket.is_empty() {
                cells.push(None);
                continue;
            }
            bucket.sort_by(|a, b| {
                a.bbox
                    .x1
                    .partial_cmp(&b.bbox.x1)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });

            // Determine text order: Persian words read right-to-left, numbers/Latin left-to-right
            let joined_ltr = bucket
                .iter()
                .map(|w| w.text.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            let has_persian_letters = joined_ltr
                .chars()
                .any(|c| ('\u{0600}'..='\u{06FF}').contains(&c) && !('\u{06F0}'..='\u{06F9}').contains(&c) && !('\u{0660}'..='\u{0669}').contains(&c));

            let text = if has_persian_letters && parse_price(&joined_ltr).is_none() {
                // Reverse token order so right-to-left Persian phrases read naturally in logical Unicode order
                bucket
                    .iter()
                    .rev()
                    .map(|w| w.text.as_str())
                    .collect::<Vec<_>>()
                    .join(" ")
            } else {
                joined_ltr
            };

            let mut union_box = bucket[0].bbox;
            let mut conf_sum = 0.0f32;
            for w in &bucket {
                union_box = union_box.union(&w.bbox);
                conf_sum += w.confidence;
            }
            let avg_conf = conf_sum / bucket.len() as f32;
            let parsed_price = parse_price(&text);

            cells.push(Some(TableCell {
                row_index: row_idx,
                col_index: col_idx,
                text,
                bbox: union_box,
                confidence: avg_conf,
                parsed_price,
                bg_color: "#FFFFFF".to_string(),
            }));
        }

        let row_y1 = row_words.iter().map(|w| w.bbox.y1).fold(f32::INFINITY, f32::min);
        let row_y2 = row_words.iter().map(|w| w.bbox.y2).fold(f32::NEG_INFINITY, f32::max);
        let is_header = row_idx == 0 && looks_like_header_row(&cells);

        table_rows.push(TableRow {
            row_index: row_idx,
            is_header,
            y1: row_y1,
            y2: row_y2,
            cells,
        });
    }

    // 5. Score every column to detect the price column automatically
    let mut columns = score_columns(&col_ranges, &table_rows);
    let detected_price_col = columns
        .iter()
        .filter(|c| c.numeric_count > 0)
        .max_by(|a, b| {
            a.price_score
                .partial_cmp(&b.price_score)
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|c| c.index);

    if let Some(best_col) = detected_price_col {
        if let Some(col) = columns.get_mut(best_col) {
            col.is_price_column = true;
        }
    }

    // 6. Detect background color for cells in detected price column and build PriceItems
    let mut items = Vec::new();
    if let Some(price_col) = detected_price_col {
        items = build_price_items(img, &mut table_rows, price_col, formula);
    }

    TableAnalysis {
        image_width: img_w,
        image_height: img_h,
        columns,
        rows: table_rows,
        detected_price_col,
        items,
        raw_words_count: words.len(),
        has_persian_digits,
    }
}

/// Rebuild `PriceItem`s when the user clicks a different column to act as the price column.
pub fn select_price_column(
    img: &DynamicImage,
    analysis: &mut TableAnalysis,
    col_index: usize,
    formula: &FormulaConfig,
) {
    if col_index >= analysis.columns.len() {
        return;
    }
    for col in &mut analysis.columns {
        col.is_price_column = col.index == col_index;
    }
    analysis.detected_price_col = Some(col_index);
    analysis.items = build_price_items(img, &mut analysis.rows, col_index, formula);
}

/// Recalculate all items using a new formula without re-running OCR.
pub fn recalculate_items(items: &mut [PriceItem], formula: &FormulaConfig) {
    for item in items.iter_mut() {
        item.calculated_price = formula.apply(item.original_price);
    }
}

fn build_price_items(
    img: &DynamicImage,
    rows: &mut [TableRow],
    price_col: usize,
    formula: &FormulaConfig,
) -> Vec<PriceItem> {
    let mut items = Vec::new();
    for row in rows.iter_mut() {
        if row.is_header {
            continue;
        }
        let row_texts: Vec<String> = row
            .cells
            .iter()
            .map(|c| c.as_ref().map(|cell| cell.text.clone()).unwrap_or_default())
            .collect();

        if let Some(Some(cell)) = row.cells.get_mut(price_col) {
            if let Some(price) = cell.parsed_price {
                cell.bg_color = detect_background_color(img, cell.bbox);
                let label = row_texts
                    .iter()
                    .enumerate()
                    .filter(|&(idx, t)| idx != price_col && !t.trim().is_empty())
                    .map(|(_, t)| t.trim())
                    .collect::<Vec<_>>()
                    .join(" — ");

                let calculated = formula.apply(price);
                items.push(PriceItem {
                    id: format!("r{}c{}", row.row_index, price_col),
                    row_index: row.row_index,
                    col_index: price_col,
                    label: if label.is_empty() {
                        format!("ردیف {}", row.row_index + 1)
                    } else {
                        label
                    },
                    original_price: price,
                    calculated_price: calculated,
                    manual_override: None,
                    active: true,
                    bbox: cell.bbox,
                    bg_color: cell.bg_color.clone(),
                    original_text: cell.text.clone(),
                    confidence: cell.confidence,
                    row_cells: row_texts,
                    prefer_persian_digits: contains_persian_digits(&cell.text),
                });
            }
        }
    }
    items
}

fn merge_adjacent_numeric_fragments(mut row: Vec<OcrWord>, median_h: f32) -> Vec<OcrWord> {
    if row.len() <= 1 {
        return row;
    }
    row.sort_by(|a, b| {
        a.bbox
            .x1
            .partial_cmp(&b.bbox.x1)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let max_gap = median_h * 0.9;
    let mut merged: Vec<OcrWord> = Vec::with_capacity(row.len());
    for word in row {
        let should_merge = if let Some(prev) = merged.last() {
            let gap = word.bbox.x1 - prev.bbox.x2;
            gap >= -4.0
                && gap <= max_gap
                && is_numeric_fragment(&prev.text)
                && is_numeric_fragment(&word.text)
        } else {
            false
        };

        if should_merge {
            if let Some(prev) = merged.last_mut() {
                prev.text = format!("{}{}", prev.text, word.text);
                prev.bbox = prev.bbox.union(&word.bbox);
                prev.confidence = (prev.confidence + word.confidence) * 0.5;
            }
        } else {
            merged.push(word);
        }
    }
    merged
}

fn is_numeric_fragment(text: &str) -> bool {
    let mut has_digit = false;
    for ch in text.chars() {
        if ch.is_ascii_digit()
            || ('\u{06F0}'..='\u{06F9}').contains(&ch)
            || ('\u{0660}'..='\u{0669}').contains(&ch)
        {
            has_digit = true;
        } else if matches!(ch, ',' | '.' | '\u{066C}' | '\u{066B}' | '\u{060C}' | ' ') {
            continue;
        } else {
            return false;
        }
    }
    has_digit
}

fn detect_column_ranges(
    img: &DynamicImage,
    rows: &[Vec<OcrWord>],
    img_w: u32,
    median_h: f32,
) -> Vec<(f32, f32)> {
    // Try explicit vertical grid lines first if the table clearly has drawn borders
    if let Some(grid_cols) = detect_vertical_grid_columns(img, rows) {
        if grid_cols.len() >= 2 {
            return grid_cols;
        }
    }

    // Fallback (works for borderless AND bordered tables):
    // Build 1D horizontal occupancy of tokens across rows, ignoring full-width title banners.
    let w = img_w.max(1) as usize;
    let mut occupancy = vec![0u32; w];
    let mut numeric_intervals: Vec<(f32, f32)> = Vec::new();

    for row in rows {
        // Skip single-token title banners that span >65% of image width
        if row.len() == 1 && row[0].bbox.width() > (img_w as f32) * 0.65 {
            continue;
        }
        // Within a single row, merge multi-word non-numeric phrases separated by tiny word spaces
        // so spaces between Persian item words don't falsely split a product-name column!
        let phrase_gap = median_h * 1.15;
        let mut sorted = row.clone();
        sorted.sort_by(|a, b| a.bbox.x1.partial_cmp(&b.bbox.x1).unwrap_or(std::cmp::Ordering::Equal));

        let mut groups: Vec<(f32, f32, bool)> = Vec::new();
        for tok in sorted {
            let tok_is_num = parse_price(&tok.text).is_some();
            if let Some(last) = groups.last_mut() {
                let gap = tok.bbox.x1 - last.1;
                if gap <= phrase_gap && last.2 == tok_is_num && !tok_is_num {
                    last.1 = last.1.max(tok.bbox.x2);
                    continue;
                }
            }
            groups.push((tok.bbox.x1, tok.bbox.x2, tok_is_num));
        }

        for (gx1, gx2, is_num) in groups {
            if is_num {
                numeric_intervals.push((gx1, gx2));
            }
            let a = (gx1.floor().max(0.0) as usize).min(w - 1);
            let b = (gx2.ceil().max(0.0) as usize).min(w - 1);
            for slot in &mut occupancy[a..=b] {
                *slot += 1;
            }
        }
    }

    // Find contiguous occupied segments separated by valleys of zero occupancy
    let min_gap_px = (median_h * 0.55).round().max(4.0) as usize;
    let mut segments: Vec<(f32, f32)> = Vec::new();
    let mut in_seg = false;
    let mut seg_start = 0usize;
    let mut zero_run = 0usize;

    for (x, &count) in occupancy.iter().enumerate() {
        if count > 0 {
            if !in_seg {
                in_seg = true;
                seg_start = x;
            }
            zero_run = 0;
        } else if in_seg {
            zero_run += 1;
            if zero_run >= min_gap_px {
                let seg_end = x - zero_run;
                if seg_end > seg_start + 2 {
                    segments.push((seg_start as f32, seg_end as f32));
                }
                in_seg = false;
                zero_run = 0;
            }
        }
    }
    if in_seg {
        let seg_end = w.saturating_sub(1 + zero_run);
        if seg_end > seg_start + 2 {
            segments.push((seg_start as f32, seg_end as f32));
        }
    }

    if segments.is_empty() {
        vec![(0.0, img_w as f32)]
    } else {
        segments
    }
}

/// Detect clear vertical table divider lines by scanning dark-pixel columns within the OCR bounding box.
fn detect_vertical_grid_columns(img: &DynamicImage, rows: &[Vec<OcrWord>]) -> Option<Vec<(f32, f32)>> {
    if rows.len() < 2 {
        return None;
    }
    let gray = img.to_luma8();
    let (w, h) = (gray.width(), gray.height());
    if w < 40 || h < 40 {
        return None;
    }

    let mut min_y = h as f32;
    let mut max_y = 0.0f32;
    for r in rows {
        for tok in r {
            min_y = min_y.min(tok.bbox.y1);
            max_y = max_y.max(tok.bbox.y2);
        }
    }
    let y1 = (min_y.floor().max(0.0) as u32).min(h - 1);
    let y2 = (max_y.ceil().min(h as f32) as u32).min(h);
    let span_h = y2.saturating_sub(y1);
    if span_h < 30 {
        return None;
    }

    // Count dark pixels in each vertical column inside [y1, y2)
    let mut line_xs: Vec<u32> = Vec::new();
    for x in 0..w {
        let mut dark = 0u32;
        for y in y1..y2 {
            if gray.get_pixel(x, y)[0] < 170 {
                dark += 1;
            }
        }
        if (dark as f32) / (span_h as f32) >= 0.72 {
            line_xs.push(x);
        }
    }

    if line_xs.is_empty() {
        return None;
    }

    // Collapse adjacent dark pixels belonging to the same line thickness
    let mut dividers: Vec<f32> = Vec::new();
    let mut group_start = line_xs[0];
    let mut group_prev = line_xs[0];
    for &x in &line_xs[1..] {
        if x <= group_prev + 4 {
            group_prev = x;
        } else {
            dividers.push((group_start + group_prev) as f32 * 0.5);
            group_start = x;
            group_prev = x;
        }
    }
    dividers.push((group_start + group_prev) as f32 * 0.5);

    // Ensure outer borders exist
    if dividers.len() < 3 {
        // Could be internal dividers only; add 0 and w if reasonable
        if dividers.is_empty() {
            return None;
        }
        if dividers[0] > 20.0 {
            dividers.insert(0, 0.0);
        }
        if *dividers.last().unwrap() < (w as f32 - 20.0) {
            dividers.push(w as f32);
        }
    }

    let mut cols = Vec::new();
    for pair in dividers.windows(2) {
        if pair[1] - pair[0] >= 24.0 {
            cols.push((pair[0], pair[1]));
        }
    }

    if cols.len() >= 2 && cols.len() <= 16 {
        Some(cols)
    } else {
        None
    }
}

fn find_best_column(cx: f32, ranges: &[(f32, f32)]) -> usize {
    for (i, &(x1, x2)) in ranges.iter().enumerate() {
        if cx >= x1 && cx <= x2 {
            return i;
        }
    }
    // Nearest column center
    ranges
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| {
            let da = ((a.0 + a.1) * 0.5 - cx).abs();
            let db = ((b.0 + b.1) * 0.5 - cx).abs();
            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(i, _)| i)
        .unwrap_or(0)
}

fn looks_like_header_row(cells: &[Option<TableCell>]) -> bool {
    let header_keywords = [
        "قیمت", "فی", "مبلغ", "بها", "نرخ", "کالا", "محصول", "شرح", "نام", "عنوان", "ردیف",
        "کد", "تعداد", "واحد", "توضیحات", "تومان", "ریال", "price", "item", "name", "product",
        "qty", "code", "row", "total", "cost", "rate", "amount",
    ];
    let mut keyword_hits = 0usize;
    let mut numeric_hits = 0usize;
    let mut non_empty = 0usize;

    for cell in cells.iter().flatten() {
        let lower = cell.text.to_lowercase();
        if lower.trim().is_empty() {
            continue;
        }
        non_empty += 1;
        if header_keywords.iter().any(|kw| lower.contains(kw)) {
            keyword_hits += 1;
        }
        if cell.parsed_price.is_some() {
            numeric_hits += 1;
        }
    }

    if non_empty == 0 {
        return false;
    }
    keyword_hits >= 1 && numeric_hits == 0
}

fn score_columns(ranges: &[(f32, f32)], rows: &[TableRow]) -> Vec<TableColumn> {
    let price_keywords = [
        "قیمت", "فی", "مبلغ", "بها", "نرخ", "فروش", "عمده", "مصرف", "تکی", "تومان", "ریال",
        "price", "cost", "rate", "amount", "usd", "irr", "irt", "toman", "rial",
    ];
    let anti_keywords = [
        "ردیف", "شماره", "کد", "تعداد", "موجودی", "وزن", "سایز", "row", "no", "id", "code",
        "qty", "count", "index", "#",
    ];

    let num_cols = ranges.len();
    let mut columns = Vec::with_capacity(num_cols);

    for (col_idx, &(x1, x2)) in ranges.iter().enumerate() {
        let header_text = rows
            .first()
            .filter(|r| r.is_header)
            .and_then(|r| r.cells.get(col_idx))
            .and_then(|c| c.as_ref())
            .map(|c| c.text.clone())
            .unwrap_or_else(|| format!("ستون {}", col_idx + 1));

        let header_lower = header_text.to_lowercase();

        let mut data_rows = 0usize;
        let mut numeric_vals: Vec<f64> = Vec::new();
        let mut sep_count = 0usize;
        let mut trailing_zeros_count = 0usize;

        for row in rows.iter().filter(|r| !r.is_header) {
            if let Some(Some(cell)) = row.cells.get(col_idx) {
                if !cell.text.trim().is_empty() {
                    data_rows += 1;
                }
                if let Some(val) = cell.parsed_price {
                    numeric_vals.push(val);
                    if cell.text.contains(',') || cell.text.contains('\u{066C}') {
                        sep_count += 1;
                    }
                    if val >= 1000.0 && (val % 100.0).abs() < 1e-6 {
                        trailing_zeros_count += 1;
                    }
                }
            }
        }

        let numeric_count = numeric_vals.len();
        let mut score = 0.0f32;

        if data_rows > 0 {
            let ratio = (numeric_count as f32) / (data_rows as f32);
            score += ratio * 35.0;
        }

        if price_keywords.iter().any(|kw| header_lower.contains(kw)) {
            score += 45.0;
        }
        if anti_keywords.iter().any(|kw| header_lower.contains(kw)) {
            score -= 45.0;
        }

        // Detect sequential 1, 2, 3, ... row numbering and penalize heavily
        if is_sequential_index(&numeric_vals) {
            score -= 60.0;
        }

        if numeric_count > 0 {
            let sep_ratio = (sep_count as f32) / (numeric_count as f32);
            score += sep_ratio * 20.0;

            let tz_ratio = (trailing_zeros_count as f32) / (numeric_count as f32);
            score += tz_ratio * 15.0;

            let mut sorted = numeric_vals.clone();
            sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let median = sorted[sorted.len() / 2];
            if median >= 1000.0 {
                score += 15.0;
            } else if median >= 10.0 {
                score += 5.0;
            }
        }

        columns.push(TableColumn {
            index: col_idx,
            x1,
            x2,
            header_text,
            price_score: score,
            numeric_count,
            row_count: data_rows,
            is_price_column: false,
        });
    }

    columns
}

fn is_sequential_index(vals: &[f64]) -> bool {
    if vals.len() < 3 {
        return false;
    }
    let mut seq_steps = 0usize;
    for pair in vals.windows(2) {
        if ((pair[1] - pair[0]) - 1.0).abs() < 1e-6 {
            seq_steps += 1;
        }
    }
    let starts_small = vals[0] >= 0.0 && vals[0] <= 5.0;
    starts_small && seq_steps * 10 >= (vals.len() - 1) * 7
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    fn word(text: &str, x1: f32, y1: f32, x2: f32, y2: f32) -> OcrWord {
        OcrWord {
            text: text.to_string(),
            bbox: BBox::new(x1, y1, x2, y2),
            confidence: 95.0,
            block_num: 1,
            par_num: 1,
            line_num: 1,
        }
    }

    #[test]
    fn detects_price_column_and_ignores_row_index_column() {
        let img = DynamicImage::ImageRgb8(RgbImage::from_pixel(600, 300, Rgb([255, 255, 255])));
        let words = vec![
            // Header row (RTL layout: Price left, Name middle, Row# right)
            word("قیمت", 40.0, 20.0, 140.0, 48.0),
            word("نام کالا", 240.0, 20.0, 420.0, 48.0),
            word("ردیف", 510.0, 20.0, 560.0, 48.0),
            // Row 1
            word("۱۲۵٬۰۰۰", 40.0, 80.0, 150.0, 108.0),
            word("کابل شارژ", 250.0, 80.0, 410.0, 108.0),
            word("۱", 525.0, 80.0, 545.0, 108.0),
            // Row 2
            word("۴۵۰٬۰۰۰", 40.0, 140.0, 150.0, 168.0),
            word("شارژر سریع", 250.0, 140.0, 420.0, 168.0),
            word("۲", 525.0, 140.0, 545.0, 168.0),
            // Row 3
            word("۸۹۰٬۰۰۰", 40.0, 200.0, 150.0, 228.0),
            word("پاوربانک", 260.0, 200.0, 410.0, 228.0),
            word("۳", 525.0, 200.0, 545.0, 228.0),
        ];

        let formula = FormulaConfig {
            fixed_amount: 10_000.0,
            ..FormulaConfig::default()
        };

        let analysis = analyze_table(&img, &words, &formula);
        assert_eq!(analysis.columns.len(), 3);
        assert_eq!(analysis.detected_price_col, Some(0));
        assert_eq!(analysis.items.len(), 3);
        assert_eq!(analysis.items[0].original_price, 125_000.0);
        assert_eq!(analysis.items[0].calculated_price, 135_000.0);
    }
}
