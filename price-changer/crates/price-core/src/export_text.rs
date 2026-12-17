use crate::formula::FormulaConfig;
use crate::number::{format_price, DigitStyle};
use crate::table::{PriceItem, TableColumn};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TextExportFormat {
    /// Clean messaging list ideal for WhatsApp / Telegram
    ChatList,
    /// Markdown / tabular view
    Table,
    /// Comma-separated values (UTF-8 with BOM for Excel compatibility)
    Csv,
}

impl Default for TextExportFormat {
    fn default() -> Self {
        Self::ChatList
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TextExportOptions {
    pub format: TextExportFormat,
    pub digit_style: DigitStyle,
    pub use_thousands_sep: bool,
    pub include_all_columns: bool,
    pub include_original_price: bool,
    pub currency_label: String,
    pub include_summary: bool,
}

impl Default for TextExportOptions {
    fn default() -> Self {
        Self {
            format: TextExportFormat::ChatList,
            digit_style: DigitStyle::Persian,
            use_thousands_sep: true,
            include_all_columns: true,
            include_original_price: true,
            currency_label: "تومان".to_string(),
            include_summary: true,
        }
    }
}

/// Export detected & updated table prices as clean text (ChatList, Table, or CSV).
pub fn export_text(
    columns: &[TableColumn],
    items: &[PriceItem],
    formula: &FormulaConfig,
    opts: &TextExportOptions,
) -> String {
    let active_items: Vec<&PriceItem> = items.iter().filter(|i| i.active).collect();
    if active_items.is_empty() {
        return "هیچ ردیف فعالی برای خروجی متن وجود ندارد.".to_string();
    }

    let suffix = if opts.currency_label.trim().is_empty() {
        String::new()
    } else {
        format!(" {}", opts.currency_label.trim())
    };

    match opts.format {
        TextExportFormat::ChatList => build_chat_list(&active_items, formula, opts, &suffix),
        TextExportFormat::Table => build_markdown_table(columns, &active_items, formula, opts, &suffix),
        TextExportFormat::Csv => build_csv(columns, &active_items, opts),
    }
}

fn build_chat_list(
    items: &[&PriceItem],
    formula: &FormulaConfig,
    opts: &TextExportOptions,
    suffix: &str,
) -> String {
    let mut lines = Vec::with_capacity(items.len() + 6);
    lines.push("📋 لیست قیمت‌های به‌روزشده".to_string());
    lines.push(format!("⚙️ فرمول: {}", formula.describe_fa()));
    lines.push("────────────────────────".to_string());

    let mut total_old = 0.0f64;
    let mut total_new = 0.0f64;

    for (idx, item) in items.iter().enumerate() {
        let old_str = format_price(
            item.original_price,
            opts.digit_style,
            opts.use_thousands_sep,
            item.prefer_persian_digits,
        );
        let new_val = item.effective_price();
        let new_str = format_price(
            new_val,
            opts.digit_style,
            opts.use_thousands_sep,
            item.prefer_persian_digits,
        );
        total_old += item.original_price;
        total_new += new_val;

        let num_label = format_price(
            (idx + 1) as f64,
            opts.digit_style,
            false,
            item.prefer_persian_digits,
        );

        let title = if opts.include_all_columns {
            item.label.clone()
        } else {
            format!("ردیف {}", num_label)
        };

        if opts.include_original_price {
            lines.push(format!(
                "{}. {} | {} ← {}{}",
                num_label, title, old_str, new_str, suffix
            ));
        } else {
            lines.push(format!("{}. {} : {}{}", num_label, title, new_str, suffix));
        }
    }

    if opts.include_summary {
        lines.push("────────────────────────".to_string());
        let sum_new = format_price(total_new, opts.digit_style, opts.use_thousands_sep, true);
        if opts.include_original_price {
            let sum_old = format_price(total_old, opts.digit_style, opts.use_thousands_sep, true);
            lines.push(format!(
                "جمع کل ({} مورد): {} ← {}{}",
                items.len(),
                sum_old,
                sum_new,
                suffix
            ));
        } else {
            lines.push(format!("جمع کل ({} مورد): {}{}", items.len(), sum_new, suffix));
        }
    }

    lines.join("\n")
}

fn build_markdown_table(
    columns: &[TableColumn],
    items: &[&PriceItem],
    formula: &FormulaConfig,
    opts: &TextExportOptions,
    suffix: &str,
) -> String {
    let mut out = Vec::new();
    let price_col = items.first().map(|i| i.col_index);

    // Order extra columns right-to-left (natural Persian reading order)
    let extra_cols: Vec<usize> = if opts.include_all_columns && !columns.is_empty() {
        (0..columns.len())
            .rev()
            .filter(|&c| Some(c) != price_col)
            .collect()
    } else {
        Vec::new()
    };

    let mut headers: Vec<String> = Vec::new();
    headers.push("ردیف".to_string());
    if opts.include_all_columns && !extra_cols.is_empty() {
        for &c in &extra_cols {
            headers.push(columns[c].header_text.clone());
        }
    } else if opts.include_all_columns {
        headers.push("شرح".to_string());
    }
    if opts.include_original_price {
        headers.push("قیمت قبلی".to_string());
    }
    headers.push(format!("قیمت جدید{}", if suffix.is_empty() { "" } else { suffix }));

    out.push(format!("| {} |", headers.join(" | ")));
    out.push(format!(
        "| {} |",
        headers.iter().map(|_| "---").collect::<Vec<_>>().join(" | ")
    ));

    for (idx, item) in items.iter().enumerate() {
        let mut row = Vec::new();
        row.push(format_price(
            (idx + 1) as f64,
            opts.digit_style,
            false,
            item.prefer_persian_digits,
        ));

        if opts.include_all_columns && !extra_cols.is_empty() {
            for &c in &extra_cols {
                let txt = item.row_cells.get(c).cloned().unwrap_or_default();
                row.push(txt.replace('|', "/"));
            }
        } else if opts.include_all_columns {
            row.push(item.label.replace('|', "/"));
        }

        if opts.include_original_price {
            row.push(format_price(
                item.original_price,
                opts.digit_style,
                opts.use_thousands_sep,
                item.prefer_persian_digits,
            ));
        }

        row.push(format_price(
            item.effective_price(),
            opts.digit_style,
            opts.use_thousands_sep,
            item.prefer_persian_digits,
        ));

        out.push(format!("| {} |", row.join(" | ")));
    }

    if opts.include_summary {
        out.push(String::new());
        out.push(format!("فرمول اعمال‌شده: {}", formula.describe_fa()));
    }

    out.join("\n")
}

fn build_csv(columns: &[TableColumn], items: &[&PriceItem], opts: &TextExportOptions) -> String {
    let price_col = items.first().map(|i| i.col_index);
    let extra_cols: Vec<usize> = if opts.include_all_columns && !columns.is_empty() {
        (0..columns.len())
            .rev()
            .filter(|&c| Some(c) != price_col)
            .collect()
    } else {
        Vec::new()
    };

    let mut lines = Vec::with_capacity(items.len() + 1);
    let mut headers: Vec<String> = vec!["ردیف".to_string()];
    if opts.include_all_columns && !extra_cols.is_empty() {
        for &c in &extra_cols {
            headers.push(columns[c].header_text.clone());
        }
    } else if opts.include_all_columns {
        headers.push("شرح".to_string());
    }
    if opts.include_original_price {
        headers.push("قیمت قبلی".to_string());
    }
    headers.push("قیمت جدید".to_string());
    lines.push(headers.iter().map(|s| csv_escape(s)).collect::<Vec<_>>().join(","));

    for (idx, item) in items.iter().enumerate() {
        let mut cells: Vec<String> = vec![(idx + 1).to_string()];
        if opts.include_all_columns && !extra_cols.is_empty() {
            for &c in &extra_cols {
                cells.push(item.row_cells.get(c).cloned().unwrap_or_default());
            }
        } else if opts.include_all_columns {
            cells.push(item.label.clone());
        }
        if opts.include_original_price {
            cells.push(format_price(item.original_price, DigitStyle::English, false, false));
        }
        cells.push(format_price(item.effective_price(), DigitStyle::English, false, false));
        lines.push(cells.iter().map(|s| csv_escape(s)).collect::<Vec<_>>().join(","));
    }

    // UTF-8 BOM so Microsoft Excel detects Persian text immediately
    format!("\u{FEFF}{}", lines.join("\r\n"))
}

fn csv_escape(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}
