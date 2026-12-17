import type { DigitStyle, FormulaConfig } from "./types";

const PERSIAN_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];

export function normalizeDigits(input: string): string {
  return input
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u066C\u060C]/g, ",")
    .replace(/\u066B/g, ".")
    .replace(/[\u2212\u2013\u2014]/g, "-");
}

export function parseLocalizedNumber(input: string, fallback = 0): number {
  const normalized = normalizeDigits(input)
    .replace(/[,\s\u200c\u200f\u200e]/g, "")
    .trim();
  if (!normalized || normalized === "-" || normalized === "+" || normalized === ".") {
    return fallback;
  }
  const match = normalized.match(/^[+-]?\d*(?:\.\d+)?/);
  const candidate = match && match[0] ? match[0] : normalized;
  const n = Number(candidate);
  return Number.isFinite(n) ? n : fallback;
}

export function toPersianDigits(input: string): string {
  return input
    .replace(/[0-9]/g, (d) => PERSIAN_DIGITS[Number(d)])
    .replace(/,/g, "٬");
}

/**
 * Formats a number for display inside an editable LTR input with standard `,` thousand separators.
 * Preserves negative sign and optional decimals cleanly.
 */
export function formatEditableNumber(
  val: number,
  options: { allowDecimal?: boolean; grouping?: boolean } = {}
): string {
  const { allowDecimal = true, grouping = true } = options;
  if (!Number.isFinite(val)) return "";
  const rounded = allowDecimal
    ? Math.abs(val - Math.round(val)) < 1e-6
      ? Math.round(val)
      : Number(val.toFixed(4))
    : Math.round(val);

  if (!grouping) return String(rounded);

  const negative = rounded < 0;
  const absStr = String(Math.abs(rounded));
  const [intPart, decPart] = absStr.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const combined = decPart !== undefined ? `${grouped}.${decPart}` : grouped;
  return negative ? `-${combined}` : combined;
}

/**
 * Produces a concise Persian magnitude hint for large prices (e.g. 1,250,000 -> "۱.۲۵ میلیون تومان").
 */
export function formatPersianMagnitude(val: number, unit = "تومان"): string {
  if (!Number.isFinite(val) || val === 0) return "";
  const sign = val < 0 ? "کاهش " : "";
  const abs = Math.abs(val);
  const suffix = unit.trim() ? ` ${unit.trim()}` : "";

  if (abs >= 1_000_000_000) {
    const num = Number((abs / 1_000_000_000).toFixed(2));
    return `${sign}${toPersianDigits(String(num))} میلیارد${suffix}`;
  }
  if (abs >= 1_000_000) {
    const millions = Math.floor(abs / 1_000_000);
    const thousands = Math.round((abs % 1_000_000) / 1_000);
    if (thousands === 0) {
      return `${sign}${toPersianDigits(String(millions))} میلیون${suffix}`;
    }
    if (thousands === 1000) {
      return `${sign}${toPersianDigits(String(millions + 1))} میلیون${suffix}`;
    }
    return `${sign}${toPersianDigits(String(millions))} میلیون و ${toPersianDigits(String(thousands))} هزار${suffix}`;
  }
  if (abs >= 1_000) {
    const num = Number((abs / 1_000).toFixed(2));
    return `${sign}${toPersianDigits(String(num))} هزار${suffix}`;
  }
  return `${sign}${toPersianDigits(String(Math.round(abs)))}${suffix}`;
}

export function formatNum(
  val: number,
  style: DigitStyle = "persian",
  sep = true,
  autoPreferPersian = true
): string {
  if (!Number.isFinite(val)) return "۰";
  const rounded = Math.abs(val - Math.round(val)) < 1e-6 ? Math.round(val) : Number(val.toFixed(2));
  const ascii = sep
    ? rounded.toLocaleString("en-US", { maximumFractionDigits: 2 })
    : String(rounded);
  const useFa = style === "persian" || (style === "auto" && autoPreferPersian);
  return useFa ? toPersianDigits(ascii) : ascii;
}

export function applyFormulaPreview(original: number, cfg: FormulaConfig): number {
  const factor = cfg.multiply_mode === "percent" ? 1 + cfg.multiply_value / 100 : cfg.multiply_value;
  let res =
    cfg.order === "add_then_multiply"
      ? (original + cfg.fixed_amount) * factor
      : original * factor + cfg.fixed_amount;

  if (cfg.rounding.enabled && cfg.rounding.step > 0) {
    const s = cfg.rounding.step;
    if (cfg.rounding.mode === "up") res = Math.ceil(res / s) * s;
    else if (cfg.rounding.mode === "down") res = Math.floor(res / s) * s;
    else res = Math.round(res / s) * s;
  } else {
    const r2 = Math.round(res * 100) / 100;
    res = Math.abs(r2 - Math.round(r2)) < 1e-6 ? Math.round(r2) : r2;
  }
  if (cfg.clamp_non_negative && res < 0) res = 0;
  return res;
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
