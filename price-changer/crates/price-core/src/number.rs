use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DigitStyle {
    Persian,
    English,
    Auto,
}

impl Default for DigitStyle {
    fn default() -> Self {
        Self::Persian
    }
}

/// Convert Persian (`۰-۹`) and Arabic-Indic (`٠-٩`) digits to ASCII `0-9`,
/// and normalize Persian/Arabic separators.
pub fn normalize_digits(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let mapped = match ch {
            '\u{06F0}'..='\u{06F9}' => char::from_u32(('0' as u32) + (ch as u32 - 0x06F0)).unwrap_or(ch),
            '\u{0660}'..='\u{0669}' => char::from_u32(('0' as u32) + (ch as u32 - 0x0660)).unwrap_or(ch),
            '\u{066C}' | '\u{060C}' => ',', // Persian/Arabic thousands separator
            '\u{066B}' => '.',              // Arabic decimal separator
            '\u{200C}' | '\u{200F}' | '\u{200E}' | '\u{FEFF}' => continue, // zero-width marks
            _ => ch,
        };
        out.push(mapped);
    }
    out
}

/// Detect whether the majority of digits in a string are Persian/Arabic-Indic.
pub fn contains_persian_digits(input: &str) -> bool {
    let mut persian = 0usize;
    let mut latin = 0usize;
    for ch in input.chars() {
        if ('\u{06F0}'..='\u{06F9}').contains(&ch) || ('\u{0660}'..='\u{0669}').contains(&ch) {
            persian += 1;
        } else if ch.is_ascii_digit() {
            latin += 1;
        }
    }
    persian > 0 && persian >= latin
}

/// Convert ASCII digits `0-9` and `,` to Persian digits `۰-۹` and `٬`.
pub fn to_persian_digits(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for ch in input.chars() {
        match ch {
            '0'..='9' => {
                let code = 0x06F0 + (ch as u32 - '0' as u32);
                out.push(char::from_u32(code).unwrap_or(ch));
            }
            ',' => out.push('\u{066C}'),
            _ => out.push(ch),
        }
    }
    out
}

/// Parse a numeric price from Persian/Arabic/English OCR text.
/// Handles thousands separators (`,` / `٬` / `.` before 3-digit groups), decimal points,
/// and strips common currency labels while rejecting dates and phone numbers.
pub fn parse_price(raw: &str) -> Option<f64> {
    let norm = normalize_digits(raw);
    let trimmed = norm.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Reject obvious dates like 1404/05/12 or 2026-12-16
    if trimmed.contains('/') && trimmed.matches('/').count() >= 1 {
        let parts: Vec<&str> = trimmed.split('/').collect();
        if parts.len() >= 2 && parts.iter().all(|p| p.trim().chars().all(|c| c.is_ascii_digit()) && !p.trim().is_empty()) {
            return None;
        }
    }

    // Reject Iranian mobile phone numbers like 09123456789
    let digits_only: String = trimmed.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits_only.len() == 11 && digits_only.starts_with("09") {
        return None;
    }
    if digits_only.is_empty() {
        return None;
    }

    // Reject tokens that are mostly alphabetic product codes (e.g. "A55", "RTX4090", "M2")
    let alpha_count = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .count();
    let digit_count = digits_only.len();
    let lower = trimmed.to_lowercase();
    let is_known_currency_alpha = lower.contains("usd")
        || lower.contains("irr")
        || lower.contains("irt")
        || lower.contains("eur")
        || lower.contains("tmn");
    if alpha_count > 0 && !is_known_currency_alpha {
        // If letters are attached directly to digits, likely a model number
        if alpha_count >= 1 && digit_count <= 4 {
            return None;
        }
    }

    // Extract longest contiguous numeric span (digits + `,` + `.` + space between 3-digit groups)
    let mut best_span = String::new();
    let mut current = String::new();
    for ch in trimmed.chars() {
        if ch.is_ascii_digit() || ch == ',' || ch == '.' {
            current.push(ch);
        } else if ch == ' ' && !current.is_empty() {
            current.push(' ');
        } else {
            if current.chars().filter(|c| c.is_ascii_digit()).count()
                > best_span.chars().filter(|c| c.is_ascii_digit()).count()
            {
                best_span = current.clone();
            }
            current.clear();
        }
    }
    if current.chars().filter(|c| c.is_ascii_digit()).count()
        > best_span.chars().filter(|c| c.is_ascii_digit()).count()
    {
        best_span = current;
    }

    let cleaned = best_span.trim().trim_matches(|c| c == ',' || c == '.');
    if cleaned.is_empty() {
        return None;
    }

    // Remove internal spaces between digit groups (e.g. "125 000")
    let compact: String = cleaned.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.is_empty() {
        return None;
    }

    let parsed = parse_separated_number(&compact)?;
    if parsed.is_finite() && parsed > 0.0 {
        Some(parsed)
    } else {
        None
    }
}

fn parse_separated_number(s: &str) -> Option<f64> {
    let comma_count = s.matches(',').count();
    let dot_count = s.matches('.').count();

    let canonical = match (comma_count, dot_count) {
        (0, 0) => s.to_string(),
        (_, 0) => {
            // Commas only: check if single comma with 1-2 trailing digits (European decimal) vs thousands
            let parts: Vec<&str> = s.split(',').collect();
            if parts.len() == 2 && parts[1].len() <= 2 && parts[0].len() <= 3 {
                format!("{}.{}", parts[0], parts[1])
            } else {
                s.replace(',', "")
            }
        }
        (0, 1) => {
            // Single dot: in Iranian price tables "125.000" (exact 3 digits after dot, leading >=1 digit) is thousands!
            let parts: Vec<&str> = s.split('.').collect();
            if parts.len() == 2 && parts[1].len() == 3 && !parts[0].is_empty() && parts[0] != "0" {
                format!("{}{}", parts[0], parts[1])
            } else {
                s.to_string()
            }
        }
        (0, _) => {
            // Multiple dots => definitely thousands separators (e.g. 1.250.000)
            s.replace('.', "")
        }
        (_, _) => {
            // Both comma and dot present: whichever comes last is decimal if <=2 digits follow it
            let last_comma = s.rfind(',').unwrap_or(0);
            let last_dot = s.rfind('.').unwrap_or(0);
            if last_dot > last_comma {
                let after = &s[last_dot + 1..];
                if after.len() <= 2 {
                    s.replace(',', "")
                } else {
                    s.replace([',', '.'], "")
                }
            } else {
                let after = &s[last_comma + 1..];
                if after.len() <= 2 {
                    s.replace('.', "").replace(',', ".")
                } else {
                    s.replace([',', '.'], "")
                }
            }
        }
    };

    canonical.parse::<f64>().ok()
}

/// Format a price cleanly with thousands separators and optional decimals.
pub fn format_price(value: f64, style: DigitStyle, use_thousands_sep: bool, prefer_persian_auto: bool) -> String {
    let negative = value < 0.0;
    let abs_val = value.abs();

    let is_whole = (abs_val - abs_val.round()).abs() < 1e-6;
    let formatted_ascii = if is_whole {
        let int_str = format!("{}", abs_val.round() as u64);
        if use_thousands_sep {
            insert_commas(&int_str)
        } else {
            int_str
        }
    } else {
        let s = format!("{:.2}", abs_val);
        let s = s.trim_end_matches('0').trim_end_matches('.');
        if let Some((int_part, frac_part)) = s.split_once('.') {
            if use_thousands_sep {
                format!("{}.{}", insert_commas(int_part), frac_part)
            } else {
                format!("{}.{}", int_part, frac_part)
            }
        } else if use_thousands_sep {
            insert_commas(s)
        } else {
            s.to_string()
        }
    };

    let signed = if negative {
        format!("-{}", formatted_ascii)
    } else {
        formatted_ascii
    };

    let use_persian = match style {
        DigitStyle::Persian => true,
        DigitStyle::English => false,
        DigitStyle::Auto => prefer_persian_auto,
    };

    if use_persian {
        to_persian_digits(&signed)
    } else {
        signed
    }
}

fn insert_commas(digits: &str) -> String {
    let bytes = digits.as_bytes();
    let len = bytes.len();
    if len <= 3 {
        return digits.to_string();
    }
    let mut out = String::with_capacity(len + len / 3);
    for (i, &b) in bytes.iter().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            out.push(',');
        }
        out.push(b as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_persian_arabic_and_english_prices() {
        assert_eq!(parse_price("۱۲۵٬۰۰۰"), Some(125_000.0));
        assert_eq!(parse_price("1,250,000 تومان"), Some(1_250_000.0));
        assert_eq!(parse_price("۴۵۰.۰۰۰"), Some(450_000.0));
        assert_eq!(parse_price("١٬٥٠٠٬٠٠٠"), Some(1_500_000.0));
        assert_eq!(parse_price("125 000"), Some(125_000.0));
        assert_eq!(parse_price("12.50"), Some(12.5));
        assert_eq!(parse_price("1404/05/12"), None);
        assert_eq!(parse_price("09123456789"), None);
        assert_eq!(parse_price("A55"), None);
    }

    #[test]
    fn formats_persian_and_english_prices() {
        assert_eq!(format_price(1_250_000.0, DigitStyle::Persian, true, false), "۱٬۲۵۰٬۰۰۰");
        assert_eq!(format_price(1_250_000.0, DigitStyle::English, true, true), "1,250,000");
        assert_eq!(format_price(1250.5, DigitStyle::English, true, false), "1,250.5");
    }
}
