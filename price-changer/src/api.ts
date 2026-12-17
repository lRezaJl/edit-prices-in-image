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

interface PreparedOcrImage {
  png_base64: string;
  scale: number;
  offset_x: number;
  offset_y: number;
  width: number;
  height: number;
}

interface AndroidNativeBridge {
  getOcrStatus(): string;
  captureCamera(reqId: string): void;
  pickGallery(reqId: string): void;
  runOcrTsv(reqId: string, base64Png: string, lang: string, psm: number): void;
  saveOrShareFile(
    reqId: string,
    base64Data: string,
    fileName: string,
    mimeType: string,
    shareNow: boolean
  ): void;
  shareText(text: string): void;
}

declare global {
  interface Window {
    AndroidBridge?: AndroidNativeBridge;
    __androidBridgeResolve?: (reqId: string, payloadB64: string) => void;
    __androidBridgeReject?: (reqId: string, errorB64: string) => void;
  }
}

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

export function encodeUtf8Base64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

const pendingNativeCalls = new Map<
  string,
  { resolve: (val: string) => void; reject: (err: Error) => void }
>();
let nativeReqSeq = 1;

if (typeof window !== "undefined") {
  window.__androidBridgeResolve = (reqId: string, payloadB64: string) => {
    const entry = pendingNativeCalls.get(reqId);
    if (!entry) return;
    pendingNativeCalls.delete(reqId);
    try {
      entry.resolve(decodeBase64Utf8(payloadB64));
    } catch (e) {
      entry.reject(e instanceof Error ? e : new Error(String(e)));
    }
  };
  window.__androidBridgeReject = (reqId: string, errorB64: string) => {
    const entry = pendingNativeCalls.get(reqId);
    if (!entry) return;
    pendingNativeCalls.delete(reqId);
    try {
      entry.reject(new Error(decodeBase64Utf8(errorB64)));
    } catch {
      entry.reject(new Error("خطای داخلی اندروید"));
    }
  };
}

function callAndroidAsync(invokeFn: (reqId: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const reqId = `req_${Date.now()}_${nativeReqSeq++}`;
    pendingNativeCalls.set(reqId, { resolve, reject });
    try {
      invokeFn(reqId);
    } catch (e) {
      pendingNativeCalls.delete(reqId);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

export const api = {
  isAndroid: (): boolean =>
    typeof window !== "undefined" && Boolean(window.AndroidBridge),

  checkOcrStatus: async (): Promise<OcrStatus> => {
    if (window.AndroidBridge) {
      return JSON.parse(window.AndroidBridge.getOcrStatus()) as OcrStatus;
    }
    return invoke<OcrStatus>("check_ocr_status");
  },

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

  captureCameraAndroid: async (): Promise<{ base64: string; filename: string } | null> => {
    if (!window.AndroidBridge) return null;
    const raw = await callAndroidAsync((id) => window.AndroidBridge!.captureCamera(id));
    if (!raw) return null;
    return JSON.parse(raw) as { base64: string; filename: string };
  },

  pickGalleryAndroid: async (): Promise<{ base64: string; filename: string } | null> => {
    if (!window.AndroidBridge) return null;
    const raw = await callAndroidAsync((id) => window.AndroidBridge!.pickGallery(id));
    if (!raw) return null;
    return JSON.parse(raw) as { base64: string; filename: string };
  },

  saveOrShareAndroidFile: async (
    base64Data: string,
    fileName: string,
    mimeType: string,
    shareNow: boolean
  ): Promise<SaveResult> => {
    const raw = await callAndroidAsync((id) =>
      window.AndroidBridge!.saveOrShareFile(id, base64Data, fileName, mimeType, shareNow)
    );
    return JSON.parse(raw) as SaveResult;
  },

  shareAndroidText: (text: string) => {
    window.AndroidBridge?.shareText(text);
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

  analyzeImage: async (
    roi: BBox | null,
    formula: FormulaConfig,
    preprocess: PreprocessOptions,
    lang: string | null = null
  ): Promise<TableAnalysis> => {
    if (window.AndroidBridge) {
      const prepared = await invoke<PreparedOcrImage>("prepare_ocr_image", {
        roi,
        preprocess,
      });
      const tsv = await callAndroidAsync((id) =>
        window.AndroidBridge!.runOcrTsv(id, prepared.png_base64, lang || "fas+eng", 6)
      );
      return invoke<TableAnalysis>("analyze_from_tsv", {
        tsv,
        scale: prepared.scale,
        offsetX: prepared.offset_x,
        offsetY: prepared.offset_y,
        formula,
      });
    }
    return invoke<TableAnalysis>("analyze_image", { roi, formula, preprocess, lang });
  },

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

  exportImageBase64: (
    items: PriceItem[],
    opts: RenderOptions,
    format: OutputImageFormat
  ) => invoke<string>("export_image_base64", { items, opts, format }),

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

  exportExcelBase64: (
    columns: TableColumn[],
    items: PriceItem[],
    formula: FormulaConfig,
    opts: ExcelExportOptions
  ) => invoke<string>("export_excel_base64", { columns, items, formula, opts }),
};
