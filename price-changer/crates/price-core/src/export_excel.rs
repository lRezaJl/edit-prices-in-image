use crate::formula::FormulaConfig;
use crate::table::{PriceItem, TableColumn};
use crate::CoreError;
use rust_xlsxwriter::{Color, Format, FormatAlign, FormatBorder, Formula, Workbook};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExcelExportOptions {
    /// Optional toggle: include all detected table columns vs focused price table
    pub include_all_columns: bool,
    /// Write live Excel formulas (`=(C4+50000)*1.15`) in the New Price column
    pub use_excel_formulas: bool,
    /// Include the Price Difference column (`قیمت جدید - قیمت قبلی`)
    pub include_diff_column: bool,
    pub sheet_name: String,
    pub currency_label: String,
}

impl Default for ExcelExportOptions {
    fn default() -> Self {
        Self {
            include_all_columns: true,
            use_excel_formulas: true,
            include_diff_column: true,
            sheet_name: "لیست قیمت".to_string(),
            currency_label: "تومان".to_string(),
        }
    }
}

/// Generate a styled, RTL `.xlsx` workbook in memory and return its bytes.
pub fn export_excel_bytes(
    columns: &[TableColumn],
    items: &[PriceItem],
    formula: &FormulaConfig,
    opts: &ExcelExportOptions,
) -> Result<Vec<u8>, CoreError> {
    let active_items: Vec<&PriceItem> = items.iter().filter(|i| i.active).collect();
    if active_items.is_empty() {
        return Err(CoreError::InvalidInput(
            "هیچ ردیف فعالی برای خروجی اکسل وجود ندارد.".to_string(),
        ));
    }

    let mut workbook = Workbook::new();
    let worksheet = workbook.add_worksheet();

    let safe_sheet_name: String = opts
        .sheet_name
        .chars()
        .filter(|c| !matches!(c, '[' | ']' | ':' | '*' | '?' | '/' | '\\'))
        .take(31)
        .collect();
    worksheet
        .set_name(if safe_sheet_name.is_empty() {
            "لیست قیمت"
        } else {
            &safe_sheet_name
        })
        .map_err(|e| CoreError::Excel(e.to_string()))?;

    // Native Persian Right-To-Left worksheet layout
    worksheet.set_right_to_left(true);

    // Determine extra table columns (ordered right-to-left for natural Persian reading)
    let price_col = active_items.first().map(|i| i.col_index);
    let extra_cols: Vec<usize> = if opts.include_all_columns && !columns.is_empty() {
        (0..columns.len())
            .rev()
            .filter(|&c| Some(c) != price_col)
            .collect()
    } else {
        Vec::new()
    };

    // Build header list
    let mut headers: Vec<String> = vec!["ردیف".to_string()];
    if opts.include_all_columns {
        if !extra_cols.is_empty() {
            for &c in &extra_cols {
                headers.push(columns[c].header_text.clone());
            }
        } else {
            headers.push("شرح / کالا".to_string());
        }
    }

    let unit_suffix = if opts.currency_label.trim().is_empty() {
        String::new()
    } else {
        format!(" ({})", opts.currency_label.trim())
    };
    let old_price_col_idx = headers.len() as u16;
    headers.push(format!("قیمت قبلی{}", unit_suffix));
    let new_price_col_idx = headers.len() as u16;
    headers.push(format!("قیمت جدید{}", unit_suffix));
    let diff_col_idx = if opts.include_diff_column {
        let idx = headers.len() as u16;
        headers.push("اختلاف".to_string());
        Some(idx)
    } else {
        None
    };

    let total_cols = headers.len() as u16;

    // Styling definitions
    let title_fmt = Format::new()
        .set_bold()
        .set_font_size(14)
        .set_font_color(Color::White)
        .set_background_color(Color::RGB(0x0F766E))
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);

    let meta_fmt = Format::new()
        .set_font_size(10)
        .set_font_color(Color::RGB(0x334155))
        .set_background_color(Color::RGB(0xF0FDFA))
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_border(FormatBorder::Thin)
        .set_border_color(Color::RGB(0xCCFBF1));

    let header_fmt = Format::new()
        .set_bold()
        .set_font_size(11)
        .set_font_color(Color::White)
        .set_background_color(Color::RGB(0x1E293B))
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_border(FormatBorder::Thin)
        .set_border_color(Color::RGB(0x475569));

    let text_even = Format::new()
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_border(FormatBorder::Thin)
        .set_border_color(Color::RGB(0xE2E8F0));

    let text_odd = text_even
        .clone()
        .set_background_color(Color::RGB(0xF8FAFC));

    let center_even = Format::new()
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_border(FormatBorder::Thin)
        .set_border_color(Color::RGB(0xE2E8F0));

    let center_odd = center_even
        .clone()
        .set_background_color(Color::RGB(0xF8FAFC));

    let num_even = Format::new()
        .set_num_format("#,##0")
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_border(FormatBorder::Thin)
        .set_border_color(Color::RGB(0xE2E8F0));

    let num_odd = num_even
        .clone()
        .set_background_color(Color::RGB(0xF8FAFC));

    let new_price_even = num_even
        .clone()
        .set_bold()
        .set_font_color(Color::RGB(0x065F46))
        .set_background_color(Color::RGB(0xECFDF5));

    let new_price_odd = num_even
        .clone()
        .set_bold()
        .set_font_color(Color::RGB(0x065F46))
        .set_background_color(Color::RGB(0xD1FAE5));

    let manual_override_fmt = num_even
        .clone()
        .set_bold()
        .set_font_color(Color::RGB(0x92400E))
        .set_background_color(Color::RGB(0xFEF3C7));

    let total_label_fmt = Format::new()
        .set_bold()
        .set_font_size(11)
        .set_font_color(Color::RGB(0x0F172A))
        .set_background_color(Color::RGB(0xE2E8F0))
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_border(FormatBorder::Medium)
        .set_border_color(Color::RGB(0x94A3B8));

    let total_num_fmt = total_label_fmt.clone().set_num_format("#,##0");

    // Row 0: Title banner
    worksheet
        .set_row_height(0, 30)
        .map_err(|e| CoreError::Excel(e.to_string()))?;
    if total_cols > 1 {
        worksheet
            .merge_range(0, 0, 0, total_cols - 1, "گزارش جدول قیمت‌های به‌روزشده", &title_fmt)
            .map_err(|e| CoreError::Excel(e.to_string()))?;
    } else {
        worksheet
            .write_string_with_format(0, 0, "گزارش جدول قیمت‌های به‌روزشده", &title_fmt)
            .map_err(|e| CoreError::Excel(e.to_string()))?;
    }

    // Row 1: Formula summary
    worksheet
        .set_row_height(1, 22)
        .map_err(|e| CoreError::Excel(e.to_string()))?;
    let meta_text = format!(
        "فرمول محاسبه: {}   |   تعداد ردیف: {}",
        formula.describe_fa(),
        active_items.len()
    );
    if total_cols > 1 {
        worksheet
            .merge_range(1, 0, 1, total_cols - 1, &meta_text, &meta_fmt)
            .map_err(|e| CoreError::Excel(e.to_string()))?;
    } else {
        worksheet
            .write_string_with_format(1, 0, &meta_text, &meta_fmt)
            .map_err(|e| CoreError::Excel(e.to_string()))?;
    }

    // Row 2: Column headers
    let header_row = 2u32;
    worksheet
        .set_row_height(header_row, 26)
        .map_err(|e| CoreError::Excel(e.to_string()))?;
    for (c, title) in headers.iter().enumerate() {
        worksheet
            .write_string_with_format(header_row, c as u16, title, &header_fmt)
            .map_err(|e| CoreError::Excel(e.to_string()))?;
    }

    // Data rows starting at row 3 (Excel row 4)
    let first_data_row = header_row + 1;
    let old_col_letter = col_to_excel_letter(old_price_col_idx);
    let new_col_letter = col_to_excel_letter(new_price_col_idx);

    for (idx, item) in active_items.iter().enumerate() {
        let row = first_data_row + idx as u32;
        let excel_row_num = row + 1; // 1-indexed Excel row number
        let is_odd = idx % 2 == 1;
        worksheet
            .set_row_height(row, 22)
            .map_err(|e| CoreError::Excel(e.to_string()))?;

        let c_fmt = if is_odd { &center_odd } else { &center_even };
        let t_fmt = if is_odd { &text_odd } else { &text_even };
        let n_fmt = if is_odd { &num_odd } else { &num_even };
        let np_fmt = if item.manual_override.is_some() {
            &manual_override_fmt
        } else if is_odd {
            &new_price_odd
        } else {
            &new_price_even
        };

        // Col 0: sequential row number
        worksheet
            .write_number_with_format(row, 0, (idx + 1) as f64, c_fmt)
            .map_err(|e| CoreError::Excel(e.to_string()))?;

        // Optional extra columns
        let mut cursor_col = 1u16;
        if opts.include_all_columns {
            if !extra_cols.is_empty() {
                for &src_c in &extra_cols {
                    let val = item.row_cells.get(src_c).cloned().unwrap_or_default();
                    worksheet
                        .write_string_with_format(row, cursor_col, &val, t_fmt)
                        .map_err(|e| CoreError::Excel(e.to_string()))?;
                    cursor_col += 1;
                }
            } else {
                worksheet
                    .write_string_with_format(row, cursor_col, &item.label, t_fmt)
                    .map_err(|e| CoreError::Excel(e.to_string()))?;
            }
        }

        // Original price
        worksheet
            .write_number_with_format(row, old_price_col_idx, item.original_price, n_fmt)
            .map_err(|e| CoreError::Excel(e.to_string()))?;

        // New price (live Excel formula unless manually overridden or formula mode off)
        let eff = item.effective_price();
        if opts.use_excel_formulas && item.manual_override.is_none() {
            let cell_ref = format!("{}{}", old_col_letter, excel_row_num);
            let expr = formula.to_excel_formula(&cell_ref);
            let xl_formula = Formula::new(&expr).set_result(eff.to_string());
            worksheet
                .write_formula_with_format(row, new_price_col_idx, xl_formula, np_fmt)
                .map_err(|e| CoreError::Excel(e.to_string()))?;
        } else {
            worksheet
                .write_number_with_format(row, new_price_col_idx, eff, np_fmt)
                .map_err(|e| CoreError::Excel(e.to_string()))?;
        }

        // Optional diff column
        if let Some(d_col) = diff_col_idx {
            let diff_val = eff - item.original_price;
            if opts.use_excel_formulas {
                let expr = format!(
                    "={}{}-{}{}",
                    new_col_letter, excel_row_num, old_col_letter, excel_row_num
                );
                let xl_formula = Formula::new(&expr).set_result(diff_val.to_string());
                worksheet
                    .write_formula_with_format(row, d_col, xl_formula, n_fmt)
                    .map_err(|e| CoreError::Excel(e.to_string()))?;
            } else {
                worksheet
                    .write_number_with_format(row, d_col, diff_val, n_fmt)
                    .map_err(|e| CoreError::Excel(e.to_string()))?;
            }
        }
    }

    // Totals summary row
    let last_data_row = first_data_row + (active_items.len() as u32) - 1;
    let total_row = last_data_row + 1;
    worksheet
        .set_row_height(total_row, 26)
        .map_err(|e| CoreError::Excel(e.to_string()))?;

    for c in 0..total_cols {
        worksheet
            .write_blank(total_row, c, &total_label_fmt)
            .map_err(|e| CoreError::Excel(e.to_string()))?;
    }
    worksheet
        .write_string_with_format(total_row, 0, "جمع کل", &total_label_fmt)
        .map_err(|e| CoreError::Excel(e.to_string()))?;

    let sum_old: f64 = active_items.iter().map(|i| i.original_price).sum();
    let sum_new: f64 = active_items.iter().map(|i| i.effective_price()).sum();
    let excel_first = first_data_row + 1;
    let excel_last = last_data_row + 1;

    let old_sum_formula = Formula::new(format!(
        "=SUM({}{}:{}{})",
        old_col_letter, excel_first, old_col_letter, excel_last
    ))
    .set_result(sum_old.to_string());
    worksheet
        .write_formula_with_format(total_row, old_price_col_idx, old_sum_formula, &total_num_fmt)
        .map_err(|e| CoreError::Excel(e.to_string()))?;

    let new_sum_formula = Formula::new(format!(
        "=SUM({}{}:{}{})",
        new_col_letter, excel_first, new_col_letter, excel_last
    ))
    .set_result(sum_new.to_string());
    worksheet
        .write_formula_with_format(total_row, new_price_col_idx, new_sum_formula, &total_num_fmt)
        .map_err(|e| CoreError::Excel(e.to_string()))?;

    if let Some(d_col) = diff_col_idx {
        let diff_letter = col_to_excel_letter(d_col);
        let diff_sum_formula = Formula::new(format!(
            "=SUM({}{}:{}{})",
            diff_letter, excel_first, diff_letter, excel_last
        ))
        .set_result((sum_new - sum_old).to_string());
        worksheet
            .write_formula_with_format(total_row, d_col, diff_sum_formula, &total_num_fmt)
            .map_err(|e| CoreError::Excel(e.to_string()))?;
    }

    // Freeze header row and set crisp column widths
    worksheet
        .set_freeze_panes(first_data_row, 0)
        .map_err(|e| CoreError::Excel(e.to_string()))?;

    worksheet
        .set_column_width(0, 9)
        .map_err(|e| CoreError::Excel(e.to_string()))?;
    for c in 1..old_price_col_idx {
        worksheet
            .set_column_width(c, 26)
            .map_err(|e| CoreError::Excel(e.to_string()))?;
    }
    worksheet
        .set_column_width(old_price_col_idx, 18)
        .map_err(|e| CoreError::Excel(e.to_string()))?;
    worksheet
        .set_column_width(new_price_col_idx, 20)
        .map_err(|e| CoreError::Excel(e.to_string()))?;
    if let Some(d_col) = diff_col_idx {
        worksheet
            .set_column_width(d_col, 16)
            .map_err(|e| CoreError::Excel(e.to_string()))?;
    }

    workbook
        .save_to_buffer()
        .map_err(|e| CoreError::Excel(e.to_string()))
}

fn col_to_excel_letter(mut col: u16) -> String {
    let mut letters = Vec::new();
    loop {
        let rem = (col % 26) as u8;
        letters.push((b'A' + rem) as char);
        if col < 26 {
            break;
        }
        col = col / 26 - 1;
    }
    letters.into_iter().rev().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BBox;

    #[test]
    fn generates_valid_xlsx_zip_both_modes() {
        let cols = vec![
            TableColumn {
                index: 0,
                x1: 0.0,
                x2: 120.0,
                header_text: "قیمت".to_string(),
                price_score: 90.0,
                numeric_count: 1,
                row_count: 1,
                is_price_column: true,
            },
            TableColumn {
                index: 1,
                x1: 140.0,
                x2: 360.0,
                header_text: "نام کالا".to_string(),
                price_score: 0.0,
                numeric_count: 0,
                row_count: 1,
                is_price_column: false,
            },
        ];

        let items = vec![PriceItem {
            id: "r1c0".to_string(),
            row_index: 1,
            col_index: 0,
            label: "کابل شارژ".to_string(),
            original_price: 125_000.0,
            calculated_price: 150_000.0,
            manual_override: None,
            active: true,
            bbox: BBox::new(10.0, 40.0, 110.0, 70.0),
            bg_color: "#FFFFFF".to_string(),
            original_text: "۱۲۵٬۰۰۰".to_string(),
            confidence: 95.0,
            row_cells: vec!["۱۲۵٬۰۰۰".to_string(), "کابل شارژ".to_string()],
            prefer_persian_digits: true,
        }];

        let formula = FormulaConfig {
            fixed_amount: 25_000.0,
            ..FormulaConfig::default()
        };

        // Full table columns mode
        let full_bytes = export_excel_bytes(&cols, &items, &formula, &ExcelExportOptions::default()).unwrap();
        assert_eq!(&full_bytes[0..2], b"PK"); // Valid ZIP / XLSX header

        // Price-only mode (optional toggle off)
        let focused_bytes = export_excel_bytes(
            &cols,
            &items,
            &formula,
            &ExcelExportOptions {
                include_all_columns: false,
                ..ExcelExportOptions::default()
            },
        )
        .unwrap();
        assert_eq!(&focused_bytes[0..2], b"PK");
    }
}
