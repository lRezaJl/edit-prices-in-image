export interface BBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export type DigitStyle = "persian" | "english" | "auto";
export type MultiplyMode = "percent" | "multiplier";
export type FormulaOrder = "add_then_multiply" | "multiply_then_add";
export type RoundingMode = "nearest" | "up" | "down";
export type OutputImageFormat = "png" | "jpeg";
export type TextExportFormat = "chat_list" | "table" | "csv";

export interface RoundingConfig {
  enabled: boolean;
  step: number;
  mode: RoundingMode;
}

export interface FormulaConfig {
  fixed_amount: number;
  multiply_mode: MultiplyMode;
  multiply_value: number;
  order: FormulaOrder;
  rounding: RoundingConfig;
  clamp_non_negative: boolean;
}

export interface FormulaPreset {
  id: string;
  name: string;
  config: FormulaConfig;
}

export interface PreprocessOptions {
  upscale: number;
  contrast: number;
  sharpen: boolean;
  binarize: boolean;
}

export interface TableColumn {
  index: number;
  x1: number;
  x2: number;
  header_text: string;
  price_score: number;
  numeric_count: number;
  row_count: number;
  is_price_column: boolean;
}

export interface PriceItem {
  id: string;
  row_index: number;
  col_index: number;
  label: string;
  original_price: number;
  calculated_price: number;
  manual_override: number | null;
  active: boolean;
  bbox: BBox;
  bg_color: string;
  original_text: string;
  confidence: number;
  row_cells: string[];
  prefer_persian_digits: boolean;
}

export interface TableAnalysis {
  image_width: number;
  image_height: number;
  columns: TableColumn[];
  rows: unknown[];
  detected_price_col: number | null;
  items: PriceItem[];
  raw_words_count: number;
  has_persian_digits: boolean;
}

export interface OcrStatus {
  available: boolean;
  binary_path: string | null;
  version: string | null;
  languages: string[];
  has_persian: boolean;
  has_english: boolean;
  message: string;
}

export interface LoadedImageInfo {
  filename: string;
  width: number;
  height: number;
  data_url: string;
}

export interface RenderOptions {
  digit_style: DigitStyle;
  use_thousands_sep: boolean;
  auto_fit_font: boolean;
  font_size: number;
  bold: boolean;
  text_color: string;
  fallback_bg_color: string;
  auto_detect_bg: boolean;
  text_shadow: boolean;
  padding_px: number;
}

export interface TextExportOptions {
  format: TextExportFormat;
  digit_style: DigitStyle;
  use_thousands_sep: boolean;
  include_all_columns: boolean;
  include_original_price: boolean;
  currency_label: string;
  include_summary: boolean;
}

export interface ExcelExportOptions {
  include_all_columns: boolean;
  use_excel_formulas: boolean;
  include_diff_column: boolean;
  sheet_name: string;
  currency_label: string;
}

export interface SaveResult {
  path: string;
  bytes_written: number;
}

export interface AppVersionInfo {
  version: string;
  platform: "windows" | "android" | "macos" | "linux" | "web";
  arch: string;
  repo: string;
  install_mode: string;
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_notes: string;
  published_at: string | null;
  release_url: string;
  download_url: string | null;
  sha256: string | null;
  file_size: number | null;
  filename: string | null;
  package_kind: string | null;
}

export interface UpdateProgressEvent {
  stage:
    | "checking"
    | "downloading"
    | "verifying"
    | "installing"
    | "needs_permission"
    | "restarting"
    | "done"
    | "error"
    | "cancelled";
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
  message: string;
}

export interface UpdateInstallResult {
  status: string;
  message: string;
}
