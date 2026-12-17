import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AppVersionInfo,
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
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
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
  getAppVersion?(): string;
  checkForUpdate?(reqId: string): void;
  downloadAndInstallUpdate?(
    reqId: string,
    downloadUrl: string,
    expectedSha256: string,
    filename: string
  ): void;
  cancelUpdateDownload?(): void;
  installPendingApk?(reqId: string): void;
}

declare global {
  interface Window {
    AndroidBridge?: AndroidNativeBridge;
    __androidBridgeResolve?: (reqId: string, payloadB64: string) => void;
    __androidBridgeReject?: (reqId: string, errorB64: string) => void;
    __androidUpdateProgress?: (payloadB64: string) => void;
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
const androidUpdateProgressListeners = new Set<(ev: UpdateProgressEvent) => void>();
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
  window.__androidUpdateProgress = (payloadB64: string) => {
    try {
      const ev = JSON.parse(decodeBase64Utf8(payloadB64)) as UpdateProgressEvent;
      androidUpdateProgressListeners.forEach((cb) => {
        try {
          cb(ev);
        } catch (err) {
          console.error(err);
        }
      });
    } catch (err) {
      console.error(err);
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

  getAppVersion: async (): Promise<AppVersionInfo> => {
    if (window.AndroidBridge?.getAppVersion) {
      return JSON.parse(window.AndroidBridge.getAppVersion()) as AppVersionInfo;
    }
    try {
      return await invoke<AppVersionInfo>("get_app_version");
    } catch {
      return {
        version: "2.0.0",
        platform: "web",
        arch: "web",
        repo: "lRezaJl/edit-prices-in-image",
        install_mode: "web",
      };
    }
  },

  checkForUpdate: async (): Promise<UpdateCheckResult> => {
    if (window.AndroidBridge?.checkForUpdate) {
      const raw = await callAndroidAsync((id) => window.AndroidBridge!.checkForUpdate!(id));
      return JSON.parse(raw) as UpdateCheckResult;
    }
    return invoke<UpdateCheckResult>("check_for_update");
  },

  downloadAndInstallUpdate: async (info: UpdateCheckResult): Promise<UpdateInstallResult> => {
    if (!info.download_url) {
      throw new Error("لینک دانلود برای این سیستم‌عامل در نسخه جدید یافت نشد.");
    }
    if (window.AndroidBridge?.downloadAndInstallUpdate) {
      const raw = await callAndroidAsync((id) =>
        window.AndroidBridge!.downloadAndInstallUpdate!(
          id,
          info.download_url!,
          info.sha256 ?? "",
          info.filename ?? ""
        )
      );
      return JSON.parse(raw) as UpdateInstallResult;
    }
    return invoke<UpdateInstallResult>("download_and_install_update", {
      downloadUrl: info.download_url,
      sha256: info.sha256,
      filename: info.filename,
      packageKind: info.package_kind,
    });
  },

  cancelUpdateDownload: async (): Promise<void> => {
    if (window.AndroidBridge?.cancelUpdateDownload) {
      window.AndroidBridge.cancelUpdateDownload();
      return;
    }
    try {
      await invoke("cancel_update_download");
    } catch {
      // Ignore if running outside Tauri
    }
  },

  installPendingAndroidApk: async (): Promise<UpdateInstallResult> => {
    if (!window.AndroidBridge?.installPendingApk) {
      throw new Error("این عملیات فقط در نسخه اندروید پشتیبانی می‌شود.");
    }
    const raw = await callAndroidAsync((id) => window.AndroidBridge!.installPendingApk!(id));
    return JSON.parse(raw) as UpdateInstallResult;
  },

  onUpdateProgress: async (cb: (ev: UpdateProgressEvent) => void): Promise<() => void> => {
    if (window.AndroidBridge) {
      androidUpdateProgressListeners.add(cb);
      return () => {
        androidUpdateProgressListeners.delete(cb);
      };
    }
    try {
      const unlisten = await listen<UpdateProgressEvent>("update-progress", (event) => {
        if (event.payload) cb(event.payload);
      });
      return unlisten;
    } catch {
      return () => {};
    }
  },
};
