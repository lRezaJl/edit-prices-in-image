import type { DigitStyle, FormulaConfig } from "./types";

const PERSIAN_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];

export function normalizeDigits(input: string): string {
  return input
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u066C\u060C]/g, ",")
    .replace(/\u066B/g, ".");
}

export function parseLocalizedNumber(input: string, fallback = 0): number {
  const cleaned = normalizeDigits(input).replace(/,/g, "").trim();
  if (!cleaned) return fallback;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

export function toPersianDigits(input: string): string {
  return input
    .replace(/[0-9]/g, (d) => PERSIAN_DIGITS[Number(d)])
    .replace(/,/g, "٬");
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
