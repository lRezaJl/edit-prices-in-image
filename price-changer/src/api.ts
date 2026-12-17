import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  BBox,
  ExcelExportOptions,
  FormulaConfig,
  LoadedImageInfo,
  OcrStatus,
  OutputImageFormat,
  PreprocessOptions,
  PriceItem,
  RenderOptions,
  SaveResult,
  TableAnalysis,
  TableColumn,
  TextExportOptions,
} from "./types";

export const api = {
  checkOcrStatus: () => invoke<OcrStatus>("check_ocr_status"),
  setTesseractPath: (path: string) => invoke<OcrStatus>("set_tesseract_path", { path }),

  pickImageFile: async (): Promise<string | null> => {
    const selected = await open({
      multiple: false,
      title: "انتخاب تصویر جدول قیمت",
      filters: [
        {
          name: "تصاویر",
          extensions: ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"],
        },
      ],
    });
    return typeof selected === "string" ? selected : null;
  },

  pickSavePath: async (
    title: string,
    defaultName: string,
    filterName: string,
    extensions: string[]
  ): Promise<string | null> => {
    const selected = await save({
      title,
      defaultPath: defaultName,
      filters: [{ name: filterName, extensions }],
    });
    return typeof selected === "string" ? selected : null;
  },

  loadImageFromPath: (path: string) =>
    invoke<LoadedImageInfo>("load_image_from_path", { path }),

  loadImageFromBytes: (base64Data: string, filename: string) =>
    invoke<LoadedImageInfo>("load_image_from_bytes", { base64Data, filename }),

  generateSampleTable: () => invoke<LoadedImageInfo>("generate_sample_table_image"),

  analyzeImage: (
    roi: BBox | null,
    formula: FormulaConfig,
    preprocess: PreprocessOptions,
    lang: string | null = null
  ) => invoke<TableAnalysis>("analyze_image", { roi, formula, preprocess, lang }),

  selectPriceCol: (colIndex: number, formula: FormulaConfig) =>
    invoke<TableAnalysis>("select_price_col", { colIndex, formula }),

  detectBoxBg: (bbox: BBox) => invoke<string>("detect_box_bg", { bbox }),

  recalculatePrices: (items: PriceItem[], formula: FormulaConfig) =>
    invoke<PriceItem[]>("recalculate_prices", { items, formula }),

  renderPreview: (items: PriceItem[], opts: RenderOptions) =>
    invoke<string>("render_preview", { items, opts }),

  saveEditedImage: (
    path: string,
    items: PriceItem[],
    opts: RenderOptions,
    format: OutputImageFormat
  ) => invoke<SaveResult>("save_edited_image", { path, items, opts, format }),

  generateTextOutput: (
    columns: TableColumn[],
    items: PriceItem[],
    formula: FormulaConfig,
    opts: TextExportOptions
  ) => invoke<string>("generate_text_output", { columns, items, formula, opts }),

  saveTextFile: (path: string, content: string) =>
    invoke<SaveResult>("save_text_file", { path, content }),

  saveExcelFile: (
    path: string,
    columns: TableColumn[],
    items: PriceItem[],
    formula: FormulaConfig,
    opts: ExcelExportOptions
  ) => invoke<SaveResult>("save_excel_file", { path, columns, items, formula, opts }),
};
