import "./styles.css";
import { api, encodeUtf8Base64 } from "./api";
import { ImageCanvasController, type CanvasMode } from "./canvas";
import { closeUpdateModal, initUpdaterUI, renderUpdateModalHtml } from "./updater-ui";
import {
  applyFormulaPreview,
  escapeHtml,
  formatEditableNumber,
  formatNum,
  formatPersianMagnitude,
  normalizeDigits,
  parseLocalizedNumber,
} from "./format";
import { icons } from "./icons";
import { bindFormattedNumberInput, setFormattedInputValue } from "./number-input";
import type {
  BBox,
  DigitStyle,
  ExcelExportOptions,
  FormulaConfig,
  FormulaOrder,
  FormulaPreset,
  LoadedImageInfo,
  MultiplyMode,
  OcrStatus,
  OutputImageFormat,
  PreprocessOptions,
  PriceItem,
  RenderOptions,
  RoundingMode,
  TableAnalysis,
  TextExportFormat,
  TextExportOptions,
} from "./types";

const PRESETS_STORAGE_KEY = "price_changer_presets_v2";
const THEME_STORAGE_KEY = "price_changer_theme_v2";

const DEFAULT_PRESET_IDS = new Set(["p10", "p15", "p20_round", "fixed_mul"]);

const DEFAULT_PRESETS: FormulaPreset[] = [
  {
    id: "p10",
    name: "+۱۰٪",
    config: {
      fixed_amount: 0,
      multiply_mode: "percent",
      multiply_value: 10,
      order: "add_then_multiply",
      rounding: { enabled: false, step: 1000, mode: "nearest" },
      clamp_non_negative: true,
    },
  },
  {
    id: "p15",
    name: "+۱۵٪",
    config: {
      fixed_amount: 0,
      multiply_mode: "percent",
      multiply_value: 15,
      order: "add_then_multiply",
      rounding: { enabled: false, step: 1000, mode: "nearest" },
      clamp_non_negative: true,
    },
  },
  {
    id: "p20_round",
    name: "+۲۰٪ (رُند ۱٬۰۰۰)",
    config: {
      fixed_amount: 0,
      multiply_mode: "percent",
      multiply_value: 20,
      order: "add_then_multiply",
      rounding: { enabled: true, step: 1000, mode: "nearest" },
      clamp_non_negative: true,
    },
  },
  {
    id: "fixed_mul",
    name: "+۵۰٬۰۰۰ و ×۱.۱",
    config: {
      fixed_amount: 50000,
      multiply_mode: "multiplier",
      multiply_value: 1.1,
      order: "add_then_multiply",
      rounding: { enabled: true, step: 5000, mode: "up" },
      clamp_non_negative: true,
    },
  },
];

type TableFilter = "all" | "active" | "manual";
type SheetSection = "formula" | "appearance";

interface AppStateModel {
  ocrStatus: OcrStatus | null;
  imageInfo: LoadedImageInfo | null;
  analysis: TableAnalysis | null;
  items: PriceItem[];
  selectedItemId: string | null;
  activeTab: "canvas" | "table" | "text" | "excel";
  canvasMode: CanvasMode;
  compareMode: boolean;
  compareRatio: number;
  showOverlays: boolean;
  busy: boolean;
  sheetOpen: boolean;
  sheetSection: SheetSection;
  tableSearch: string;
  tableFilter: TableFilter;
  formula: FormulaConfig;
  preprocess: PreprocessOptions;
  renderOpts: RenderOptions;
  textOpts: TextExportOptions;
  excelOpts: ExcelExportOptions;
  textPreview: string;
  presets: FormulaPreset[];
  history: PriceItem[][];
  historyIdx: number;
}

const state: AppStateModel = {
  ocrStatus: null,
  imageInfo: null,
  analysis: null,
  items: [],
  selectedItemId: null,
  activeTab: "canvas",
  canvasMode: "inspect",
  compareMode: false,
  compareRatio: 0.5,
  showOverlays: true,
  busy: false,
  sheetOpen: false,
  sheetSection: "formula",
  tableSearch: "",
  tableFilter: "all",
  formula: {
    fixed_amount: 0,
    multiply_mode: "percent",
    multiply_value: 10,
    order: "add_then_multiply",
    rounding: { enabled: false, step: 1000, mode: "nearest" },
    clamp_non_negative: true,
  },
  preprocess: {
    upscale: 2,
    contrast: 1.5,
    sharpen: true,
    binarize: false,
  },
  renderOpts: {
    digit_style: "auto",
    use_thousands_sep: true,
    auto_fit_font: true,
    font_size: 24,
    bold: true,
    text_color: "#111827",
    fallback_bg_color: "#ffffff",
    auto_detect_bg: true,
    text_shadow: false,
    padding_px: 3,
  },
  textOpts: {
    format: "chat_list",
    digit_style: "persian",
    use_thousands_sep: true,
    include_all_columns: true,
    include_original_price: true,
    currency_label: "تومان",
    include_summary: true,
  },
  excelOpts: {
    include_all_columns: true,
    use_excel_formulas: true,
    include_diff_column: true,
    sheet_name: "لیست قیمت",
    currency_label: "تومان",
  },
  textPreview: "",
  presets: loadPresets(),
  history: [],
  historyIdx: -1,
};

let canvasCtrl: ImageCanvasController | null = null;
let renderTimer: number | null = null;
let pendingManualBox: BBox | null = null;

function loadPresets(): FormulaPreset[] {
  try {
    const raw = localStorage.getItem(PRESETS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as FormulaPreset[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore
  }
  return DEFAULT_PRESETS;
}

function savePresets() {
  try {
    localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(state.presets));
  } catch {
    // ignore
  }
}

function applyTheme(theme: "dark" | "light") {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = theme === "dark" ? "#090e17" : "#f1f5f9";
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // ignore
  }
  const btn = document.getElementById("btn-theme");
  if (btn) {
    btn.innerHTML = theme === "dark" ? icons.sun(18) : icons.moon(18);
    btn.setAttribute(
      "aria-label",
      theme === "dark" ? "تغییر به تم روشن" : "تغییر به تم تاریک"
    );
    btn.title = theme === "dark" ? "تغییر به تم روشن" : "تغییر به تم تاریک";
  }
}

function initSavedTheme() {
  let theme: "dark" | "light" = "dark";
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") theme = saved;
  } catch {
    // ignore
  }
  applyTheme(theme);
}

function pushHistory() {
  const snapshot = JSON.parse(JSON.stringify(state.items)) as PriceItem[];
  state.history = state.history.slice(0, state.historyIdx + 1);
  state.history.push(snapshot);
  if (state.history.length > 40) state.history.shift();
  state.historyIdx = state.history.length - 1;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  const undoBtn = document.getElementById("btn-undo") as HTMLButtonElement | null;
  const redoBtn = document.getElementById("btn-redo") as HTMLButtonElement | null;
  if (undoBtn) undoBtn.disabled = state.historyIdx <= 0;
  if (redoBtn) redoBtn.disabled = state.historyIdx >= state.history.length - 1;
}

function showToast(msg: string) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  window.clearTimeout((el as unknown as { _t?: number })._t);
  (el as unknown as { _t?: number })._t = window.setTimeout(() => {
    el.classList.remove("show");
  }, 3000);
}

function setStatus(msg: string) {
  const el = document.getElementById("status-text");
  if (el) el.textContent = msg;
}

function setBusy(busy: boolean, label?: string) {
  state.busy = busy;
  if (label) setStatus(label);
  const disabled = busy || !state.imageInfo;

  const analyzeBtn = document.getElementById("btn-analyze") as HTMLButtonElement | null;
  if (analyzeBtn) {
    analyzeBtn.disabled = disabled;
    analyzeBtn.innerHTML = busy
      ? `${icons.loader(16)}<span>در حال تحلیل…</span>`
      : `${icons.sparkles(16)}<span>تحلیل هوشمند</span>`;
  }

  const mobAnalyzeBtn = document.getElementById("btn-mob-analyze") as HTMLButtonElement | null;
  if (mobAnalyzeBtn) {
    mobAnalyzeBtn.disabled = disabled;
    mobAnalyzeBtn.innerHTML = busy
      ? `${icons.loader(15)}<span>تحلیل…</span>`
      : `${icons.sparkles(15)}<span>تحلیل هوشمند</span>`;
  }
}

function setSheetOpen(open: boolean, section?: SheetSection) {
  state.sheetOpen = open;
  if (section) state.sheetSection = section;

  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sheet-backdrop");
  const trigger = document.getElementById("bnav-formula");

  if (sidebar) {
    sidebar.classList.toggle("sheet-open", open);
    sidebar.dataset.sheetSection = state.sheetSection;
  }
  if (backdrop) backdrop.classList.toggle("open", open);
  if (trigger) {
    trigger.classList.toggle("active", open);
    trigger.setAttribute("aria-expanded", String(open));
  }

  document.querySelectorAll<HTMLButtonElement>("[data-sheet-tab]").forEach((btn) => {
    const isAct = btn.dataset.sheetTab === state.sheetSection;
    btn.classList.toggle("active", isAct);
    btn.setAttribute("aria-selected", String(isAct));
  });
}

function switchTab(tab: AppStateModel["activeTab"]) {
  state.activeTab = tab;
  setSheetOpen(false);

  document.querySelectorAll<HTMLButtonElement>(".tab-btn[data-tab]").forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });

  document.querySelectorAll<HTMLButtonElement>(".bnav-btn[data-tab]").forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle("active", active);
    b.setAttribute("aria-current", active ? "page" : "false");
  });

  document.querySelectorAll<HTMLElement>(".tab-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${tab}`);
  });

  if (tab === "canvas") {
    window.requestAnimationFrame(() => canvasCtrl?.draw());
  } else if (tab === "text") {
    void refreshTextExport();
  }
}

function mountShell() {
  const app = document.getElementById("app")!;
  const android = api.isAndroid();

  app.innerHTML = `
  <div class="app-shell">
    <!-- Top Command Bar -->
    <header class="topbar">
      <div class="topbar-start">
        <div class="brand">
          <div class="brand-logo">${icons.brandLogo(20)}</div>
          <div class="brand-copy">
            <h1>ویرایشگر جدول قیمت</h1>
            <div class="brand-sub">
              <span id="app-version-label">نسخه ۲.۰.۰</span>
              <span aria-hidden="true">·</span>
              <span>خروجی تصویر، متن و اکسل</span>
            </div>
          </div>
        </div>
        <div id="ocr-pill" class="ocr-chip" title="وضعیت موتور OCR">
          <span id="ocr-dot" class="status-dot"></span>
          <span id="ocr-msg">در حال بررسی OCR…</span>
        </div>
      </div>

      <!-- Desktop Primary Actions -->
      <div class="topbar-center desktop-only">
        <button id="btn-open" type="button" class="btn btn-primary">
          ${icons.folderOpen(16)}
          <span>باز کردن تصویر</span>
        </button>
        <button id="btn-sample" type="button" class="btn">
          ${icons.flask(16)}
          <span>جدول نمونه</span>
        </button>
        <button id="btn-analyze" type="button" class="btn btn-accent-soft" disabled>
          ${icons.sparkles(16)}
          <span>تحلیل هوشمند</span>
        </button>

        <span class="toolbar-divider" aria-hidden="true"></span>

        <div class="mode-group" role="group" aria-label="حالت ابزار روی تصویر">
          <button id="btn-mode-inspect" type="button" class="mode-btn active" title="انتخاب و جابه‌جایی روی تصویر">
            ${icons.pointer(15)}
            <span>بازبینی</span>
          </button>
          <button id="btn-mode-ocr" type="button" class="mode-btn" title="کشیدن کادر برای اجرای OCR روی ناحیه دلخواه">
            ${icons.scanRegion(15)}
            <span>ناحیه OCR</span>
          </button>
          <button id="btn-mode-manual" type="button" class="mode-btn" title="افزودن دستی باکس قیمت روی تصویر">
            ${icons.plusSquare(15)}
            <span>باکس دستی</span>
          </button>
        </div>
      </div>

      <!-- End Utilities (Desktop & Mobile) -->
      <div class="topbar-end">
        <button id="btn-mobile-add-img" type="button" class="btn btn-primary btn-sm mobile-only" aria-label="انتخاب یا بارگذاری تصویر جدید">
          ${icons.image(16)}
          <span>تصویر</span>
        </button>
        <button id="btn-undo" type="button" class="btn btn-ghost btn-icon" disabled aria-label="بازگشت (Ctrl+Z)" title="بازگشت (Ctrl+Z)">
          ${icons.undo(18)}
        </button>
        <button id="btn-redo" type="button" class="btn btn-ghost btn-icon" disabled aria-label="جلو (Ctrl+Y)" title="جلو (Ctrl+Y)">
          ${icons.redo(18)}
        </button>
        <button id="btn-update" type="button" class="btn btn-ghost btn-icon btn-update" aria-label="بررسی بروزرسانی برنامه" title="بررسی بروزرسانی">
          ${icons.arrowUpCircle(18)}
          <span id="update-dot" class="update-dot" aria-hidden="true"></span>
        </button>
        <button id="btn-theme" type="button" class="btn btn-ghost btn-icon" aria-label="تغییر تم تاریک و روشن" title="تغییر تم">
          ${icons.sun(18)}
        </button>
      </div>
    </header>

    <div class="workspace">
      <!-- Backdrop for Mobile Slide-Up Sheet -->
      <div id="sheet-backdrop" class="sheet-backdrop" aria-hidden="true"></div>

      <!-- Sidebar (Desktop) / Bottom Sheet (Mobile) -->
      <aside id="sidebar" class="sidebar" data-sheet-section="formula" aria-label="پنل فرمول و تنظیمات">
        <div class="sheet-chrome">
          <div class="sheet-handle" aria-hidden="true"></div>
          <div class="sheet-header-row">
            <span class="sheet-title">فرمول و تنظیمات خروجی</span>
            <button id="btn-close-sheet" type="button" class="btn btn-ghost btn-icon" aria-label="بستن پنل">
              ${icons.close(18)}
            </button>
          </div>
          <div class="segmented" role="tablist" aria-label="بخش‌های پنل تنظیمات">
            <button type="button" class="seg-btn active" role="tab" aria-selected="true" data-sheet-tab="formula">فرمول قیمت</button>
            <button type="button" class="seg-btn" role="tab" aria-selected="false" data-sheet-tab="appearance">ستون و ظاهر تصویر</button>
          </div>
        </div>

        <div class="sidebar-scroll">
          <!-- Formula Card -->
          <section class="card" data-section="formula">
            <div class="card-title">
              <span class="card-title-main">
                ${icons.calculator(17)}
                <span>فرمول محاسبه قیمت</span>
              </span>
              <button id="btn-save-preset" type="button" class="btn btn-sm btn-ghost" title="ذخیره فرمول فعلی به‌عنوان الگو">
                ${icons.bookmarkPlus(15)}
                <span>ذخیره الگو</span>
              </button>
            </div>

            <div class="preset-chips" id="preset-chips" aria-label="الگوهای آماده فرمول"></div>

            <!-- Fixed Amount Input with Live Thousand Separators -->
            <div class="field">
              <label class="field-label" for="inp-fixed">
                <span>مبلغ ثابت (افزایش یا کاهش)</span>
                <span class="card-subtitle">با جداکننده خودکار</span>
              </label>
              <div class="num-input-group">
                <button id="btn-fixed-sign" type="button" class="num-addon-btn sign-pos" title="تغییر علامت افزایش/کاهش" aria-label="تغییر علامت مبلغ ثابت">+</button>
                <input
                  id="inp-fixed"
                  name="fixed_amount"
                  class="num-input-field"
                  type="text"
                  value="0"
                  placeholder="مثلاً 50,000…"
                />
                <span class="num-unit-badge" id="unit-fixed-badge">تومان</span>
              </div>
              <div class="field-hint">
                <span id="hint-fixed-words" class="field-hint-words"></span>
              </div>
              <div class="quick-amount-row" aria-label="مقادیر سریع مبلغ ثابت">
                <button type="button" class="quick-pill" data-quick-fixed="0">صفر</button>
                <button type="button" class="quick-pill" data-quick-fixed="10000">+۱۰٬۰۰۰</button>
                <button type="button" class="quick-pill" data-quick-fixed="50000">+۵۰٬۰۰۰</button>
                <button type="button" class="quick-pill" data-quick-fixed="100000">+۱۰۰٬۰۰۰</button>
                <button type="button" class="quick-pill" data-quick-fixed="-50000">−۵۰٬۰۰۰</button>
              </div>
            </div>

            <!-- Multiply Type -->
            <div class="field">
              <span class="field-label">نوع تغییر ضریبی</span>
              <div class="segmented" role="group" aria-label="نوع ضرب">
                <button type="button" class="seg-btn active" data-mul-mode="percent">درصد (٪)</button>
                <button type="button" class="seg-btn" data-mul-mode="multiplier">ضریب عددی (×)</button>
              </div>
            </div>

            <!-- Multiply Value Input with Steppers -->
            <div class="field">
              <label class="field-label" for="inp-mul-val">
                <span id="lbl-mul-value">درصد تغییر (مثلاً 15 برای +۱۵٪)</span>
              </label>
              <div class="num-input-group">
                <button id="btn-mul-dec" type="button" class="num-addon-btn" aria-label="کاهش مقدار" title="کاهش">
                  ${icons.minus(15)}
                </button>
                <input
                  id="inp-mul-val"
                  name="multiply_value"
                  class="num-input-field"
                  type="text"
                  value="10"
                  placeholder="10…"
                />
                <span id="unit-mul-badge" class="num-unit-badge">٪</span>
                <button id="btn-mul-inc" type="button" class="num-addon-btn" aria-label="افزایش مقدار" title="افزایش">
                  ${icons.plus(15)}
                </button>
              </div>
            </div>

            <!-- Order -->
            <div class="field">
              <span class="field-label">ترتیب اعمال محاسبه</span>
              <div class="segmented" role="group" aria-label="ترتیب محاسبه">
                <button type="button" class="seg-btn active" data-order="add_then_multiply">(قیمت + ثابت) ×</button>
                <button type="button" class="seg-btn" data-order="multiply_then_add">(قیمت ×) + ثابت</button>
              </div>
            </div>

            <!-- Rounding -->
            <label class="switch-row" for="chk-round-enabled">
              <span>رُند کردن خودکار قیمت نهایی</span>
              <input id="chk-round-enabled" class="switch-input" type="checkbox" />
            </label>

            <div id="round-controls" class="row-2" style="display:none;">
              <div class="field">
                <label class="field-label" for="sel-round-step">مضرب رُند</label>
                <select id="sel-round-step" class="select">
                  <option value="100">۱۰۰</option>
                  <option value="500">۵۰۰</option>
                  <option value="1000" selected>۱٬۰۰۰</option>
                  <option value="5000">۵٬۰۰۰</option>
                  <option value="10000">۱۰٬۰۰۰</option>
                  <option value="50000">۵۰٬۰۰۰</option>
                  <option value="100000">۱۰۰٬۰۰۰</option>
                </select>
              </div>
              <div class="field">
                <label class="field-label" for="sel-round-mode">جهت رُند</label>
                <select id="sel-round-mode" class="select">
                  <option value="nearest" selected>نزدیک‌ترین</option>
                  <option value="up">رو به بالا</option>
                  <option value="down">رو به پایین</option>
                </select>
              </div>
            </div>

            <div class="formula-preview" id="formula-preview" aria-live="polite"></div>
          </section>

          <!-- Columns Card -->
          <section class="card" id="columns-card" data-section="columns" style="display:none;">
            <div class="card-title">
              <span class="card-title-main">
                ${icons.columns(17)}
                <span>ستون‌های شناسایی‌شده</span>
              </span>
              <span class="card-subtitle">انتخاب ستون قیمت</span>
            </div>
            <div class="column-chips" id="column-chips"></div>
          </section>

          <!-- Image Appearance Card -->
          <section class="card" data-section="appearance">
            <div class="card-title">
              <span class="card-title-main">
                ${icons.palette(17)}
                <span>ظاهر اعداد روی تصویر خروجی</span>
              </span>
            </div>

            <div class="field">
              <span class="field-label">سبک ارقام روی تصویر</span>
              <div class="segmented tri" role="group" aria-label="سبک ارقام">
                <button type="button" class="seg-btn active" data-digit-style="auto">خودکار</button>
                <button type="button" class="seg-btn" data-digit-style="persian">فارسی</button>
                <button type="button" class="seg-btn" data-digit-style="english">انگلیسی</button>
              </div>
            </div>

            <label class="switch-row" for="chk-autofit">
              <span>تطبیق خودکار اندازه فونت با کادر سلول</span>
              <input id="chk-autofit" class="switch-input" type="checkbox" checked />
            </label>

            <div id="manual-font-wrap" class="field" style="display:none;">
              <label class="field-label" for="inp-font-size">
                <span>اندازه فونت دستی</span>
                <span id="lbl-font-size" class="num ltr">24px</span>
              </label>
              <input id="inp-font-size" class="range-slider" type="range" min="10" max="80" value="24" />
            </div>

            <div class="row-2">
              <label class="switch-row" for="chk-bold">
                <span>فونت ضخیم</span>
                <input id="chk-bold" class="switch-input" type="checkbox" checked />
              </label>
              <label class="switch-row" for="chk-shadow">
                <span>سایه متن</span>
                <input id="chk-shadow" class="switch-input" type="checkbox" />
              </label>
            </div>

            <label class="switch-row" for="chk-auto-bg">
              <span>تشخیص خودکار رنگ پس‌زمینه هر سلول</span>
              <input id="chk-auto-bg" class="switch-input" type="checkbox" checked />
            </label>

            <div class="row-2">
              <div class="field">
                <label class="field-label" for="inp-text-color">رنگ متن</label>
                <div class="color-row">
                  <input id="inp-text-color" type="color" value="#111827" />
                  <span id="txt-color-hex" class="color-hex">#111827</span>
                </div>
              </div>
              <div class="field">
                <label class="field-label" for="inp-bg-color">پس‌زمینه جایگزین</label>
                <div class="color-row">
                  <input id="inp-bg-color" type="color" value="#ffffff" />
                  <span id="bg-color-hex" class="color-hex">#ffffff</span>
                </div>
              </div>
            </div>
          </section>
        </div>

        <!-- Sticky Export Actions Footer -->
        <div class="sidebar-footer">
          <div class="row-2">
            <button id="btn-save-png" type="button" class="btn btn-primary" disabled>
              ${icons.download(16)}
              <span>ذخیره PNG</span>
            </button>
            <button id="btn-save-jpg" type="button" class="btn" disabled>
              ${icons.image(16)}
              <span>ذخیره JPG</span>
            </button>
          </div>
          ${
            android
              ? `<button id="btn-share-img" type="button" class="btn btn-accent-soft" disabled>
                  ${icons.share(16)}
                  <span>اشتراک‌گذاری تصویر</span>
                </button>`
              : ""
          }
          <button id="btn-sheet-done" type="button" class="btn btn-ghost mobile-only">
            ${icons.check(16)}
            <span>تایید و مشاهده نتیجه</span>
          </button>
        </div>
      </aside>

      <!-- Main Workspace Area -->
      <main class="main-area">
        <!-- Desktop Tabs Bar -->
        <div class="tabs-bar">
          <div class="tabs" role="tablist" aria-label="نمای اصلی">
            <button type="button" class="tab-btn active" role="tab" aria-selected="true" data-tab="canvas">
              ${icons.image(16)}
              <span>تصویر و مقایسه</span>
            </button>
            <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="table">
              ${icons.table(16)}
              <span>جدول قیمت‌ها</span>
              <span id="badge-count" class="tab-count-pill">۰</span>
            </button>
            <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="text">
              ${icons.fileText(16)}
              <span>خروجی متن</span>
            </button>
            <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="excel">
              ${icons.sheet(16)}
              <span>خروجی اکسل</span>
            </button>
          </div>
          <div class="toolbar-group">
            <button id="btn-quick-excel" type="button" class="btn btn-sm btn-primary" disabled>
              ${icons.download(15)}
              <span>ذخیره سریع اکسل</span>
            </button>
          </div>
        </div>

        <!-- TAB 1: CANVAS -->
        <div id="tab-canvas" class="tab-panel active">
          <div class="canvas-stage" id="canvas-stage">
            <canvas id="editor-canvas"></canvas>

            <!-- Top Floating Overlay: Mobile Actions + Active Mode Banner -->
            <div class="canvas-top-overlay">
              <div id="mobile-canvas-actions" class="mobile-canvas-actions hidden">
                <button id="btn-mob-analyze" type="button" class="btn btn-primary" disabled>
                  ${icons.sparkles(15)}
                  <span>تحلیل هوشمند</span>
                </button>
                <button id="btn-mob-ocr" type="button" class="btn btn-ghost" title="انتخاب ناحیه OCR">
                  ${icons.scanRegion(15)}
                  <span>ناحیه</span>
                </button>
                <button id="btn-mob-manual" type="button" class="btn btn-ghost" title="افزودن باکس دستی">
                  ${icons.plusSquare(15)}
                  <span>باکس دستی</span>
                </button>
              </div>

              <div id="mode-banner" class="mode-banner" role="status" aria-live="polite">
                <span class="mode-banner-dot" aria-hidden="true"></span>
                <span id="mode-banner-text">ناحیه دلخواه را روی تصویر بکشید</span>
                <button id="btn-cancel-mode" type="button" class="btn btn-sm btn-ghost">انصراف</button>
              </div>
            </div>

            <!-- Floating Before/After Compare Slider -->
            <div id="compare-wrap" class="compare-float-bar">
              <span>جدید</span>
              <input id="inp-compare" class="range-slider" type="range" min="0" max="100" value="50" aria-label="نسبت مقایسه تصویر جدید و اصلی" />
              <span>اصلی</span>
            </div>

            <!-- Floating Selected Item Quick Editor -->
            <div id="item-inspector" class="item-inspector" role="region" aria-label="ویرایش سریع قیمت انتخابی">
              <div class="inspector-head">
                <span id="inspector-title" class="inspector-title">شرح آیتم</span>
                <button id="btn-close-inspector" type="button" class="btn btn-sm btn-ghost btn-icon" aria-label="بستن ویرایش سریع">
                  ${icons.close(16)}
                </button>
              </div>
              <div class="inspector-meta">
                <span>قیمت قبلی: <strong id="inspector-old" class="num ltr">۰</strong></span>
                <span id="inspector-badge" class="manual-tag" style="display:none;">دستی</span>
              </div>
              <div class="field">
                <label class="sr-only" for="inspector-price">قیمت جدید</label>
                <div class="num-input-group">
                  <input id="inspector-price" class="num-input-field" type="text" placeholder="قیمت جدید…" />
                  <span class="num-unit-badge" id="inspector-unit">تومان</span>
                </div>
                <div class="field-hint">
                  <span id="inspector-words" class="field-hint-words"></span>
                </div>
              </div>
              <div class="inspector-actions">
                <label class="switch-row switch-row-compact" for="inspector-active">
                  <input id="inspector-active" class="switch-input" type="checkbox" checked />
                  <span>فعال</span>
                </label>
                <div class="row-actions">
                  <button id="btn-inspector-reset" type="button" class="btn btn-sm btn-ghost" style="display:none;" title="بازگشت به فرمول">
                    ${icons.rotateCcw(14)}
                    <span>فرمول</span>
                  </button>
                  <button id="btn-inspector-del" type="button" class="btn btn-sm btn-danger btn-icon" aria-label="حذف این مورد" title="حذف">
                    ${icons.trash(14)}
                  </button>
                </div>
              </div>
            </div>

            <!-- Floating Bottom Canvas HUD -->
            <div id="canvas-hud" class="canvas-hud hidden" role="toolbar" aria-label="کنترل‌های نمایش تصویر">
              <button id="btn-zoom-out" type="button" class="hud-btn" aria-label="کوچک‌نمایی" title="کوچک‌نمایی">
                ${icons.zoomOut(16)}
              </button>
              <span id="hud-zoom-val" class="hud-zoom-val">۱۰۰٪</span>
              <button id="btn-zoom-in" type="button" class="hud-btn" aria-label="بزرگ‌نمایی" title="بزرگ‌نمایی">
                ${icons.zoomIn(16)}
              </button>
              <button id="btn-zoom-fit" type="button" class="hud-btn" aria-label="تطبیق با صفحه" title="تطبیق با صفحه">
                ${icons.maximize(15)}
                <span class="hud-btn-label">متناسب</span>
              </button>

              <span class="hud-sep" aria-hidden="true"></span>

              <button id="btn-toggle-overlays" type="button" class="hud-btn active" aria-pressed="true" title="نمایش یا مخفی‌کردن کادر قیمت‌ها">
                ${icons.layers(16)}
                <span class="hud-btn-label">کادرها</span>
              </button>
              <button id="btn-toggle-compare" type="button" class="hud-btn" aria-pressed="false" title="مقایسه قبل و بعد">
                ${icons.splitCompare(16)}
                <span class="hud-btn-label">مقایسه</span>
              </button>
            </div>

            <!-- Empty State Dropzone -->
            <div class="empty-dropzone" id="dropzone">
              <div class="dropzone-icon-wrap">${icons.uploadCloud(28)}</div>
              <h2>تصویر جدول قیمت را بارگذاری کنید</h2>
              <p>
                ${
                  android
                    ? "از جدول قیمت عکس بگیرید، از گالری انتخاب کنید یا برای تست سریع «جدول نمونه» را اجرا کنید."
                    : `تصویر را اینجا بکشید و رها کنید، با <span class="kbd-hint">Ctrl+V</span> از کلیپ‌بورد بچسبانید یا فایل را انتخاب کنید.`
                }
              </p>
              <div class="dropzone-actions">
                ${
                  android
                    ? `<button id="btn-drop-camera" type="button" class="btn btn-primary btn-lg">
                        ${icons.camera(18)}
                        <span>عکس با دوربین</span>
                      </button>`
                    : ""
                }
                <button id="btn-drop-open" type="button" class="btn ${android ? "" : "btn-primary"} btn-lg">
                  ${android ? icons.image(18) : icons.folderOpen(18)}
                  <span>${android ? "انتخاب از گالری" : "انتخاب تصویر از سیستم"}</span>
                </button>
                <button id="btn-drop-sample" type="button" class="btn btn-lg">
                  ${icons.flask(18)}
                  <span>جدول نمونه برای تست</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- TAB 2: TABLE EDITOR -->
        <div id="tab-table" class="tab-panel">
          <div class="table-wrap">
            <div class="summary-strip" id="summary-strip"></div>

            <div class="table-toolbar">
              <div class="search-box">
                ${icons.search(16)}
                <label class="sr-only" for="inp-table-search">جست‌وجو در ردیف‌ها</label>
                <input id="inp-table-search" class="input" type="search" placeholder="جست‌وجوی کالا یا قیمت…" autocomplete="off" />
              </div>

              <div class="filter-pills" role="group" aria-label="فیلتر ردیف‌ها">
                <button type="button" class="chip selected" data-table-filter="all">همه</button>
                <button type="button" class="chip" data-table-filter="active">فعال</button>
                <button type="button" class="chip" data-table-filter="manual">ویرایش دستی</button>
              </div>

              <label class="switch-row switch-row-compact" for="chk-toggle-all">
                <input id="chk-toggle-all" class="switch-input" type="checkbox" checked />
                <span>انتخاب همه</span>
              </label>
            </div>

            <!-- Desktop Data Table -->
            <div class="table-card">
              <div class="table-scroll">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th style="width:62px">فعال</th>
                      <th style="width:52px">ردیف</th>
                      <th>شرح / سایر ستون‌ها</th>
                      <th style="text-align:center">قیمت قبلی</th>
                      <th style="text-align:center">قیمت جدید (قابل ویرایش)</th>
                      <th style="text-align:center">اختلاف</th>
                      <th style="width:88px">عملیات</th>
                    </tr>
                  </thead>
                  <tbody id="table-body"></tbody>
                </table>
              </div>
            </div>

            <!-- Mobile Native Price Cards -->
            <div id="mobile-price-list" class="mobile-price-list"></div>
          </div>
        </div>

        <!-- TAB 3: TEXT EXPORT -->
        <div id="tab-text" class="tab-panel">
          <div class="export-pane">
            <div class="export-options-card">
              <div class="export-options-row">
                <div class="segmented tri" style="width:270px;" role="group" aria-label="قالب خروجی متن">
                  <button type="button" class="seg-btn active" data-text-fmt="chat_list">لیست چت</button>
                  <button type="button" class="seg-btn" data-text-fmt="table">جدول متنی</button>
                  <button type="button" class="seg-btn" data-text-fmt="csv">CSV</button>
                </div>

                <label class="switch-row switch-row-compact" for="chk-txt-all-cols">
                  <input id="chk-txt-all-cols" class="switch-input" type="checkbox" checked />
                  <span>همه ستون‌ها</span>
                </label>

                <label class="switch-row switch-row-compact" for="chk-txt-orig">
                  <input id="chk-txt-orig" class="switch-input" type="checkbox" checked />
                  <span>نمایش قیمت قبلی</span>
                </label>

                <div class="field" style="width:125px;">
                  <label class="sr-only" for="inp-txt-currency">واحد پول خروجی متن</label>
                  <input id="inp-txt-currency" class="input" value="تومان" placeholder="واحد پول…" />
                </div>
              </div>

              <div class="export-cta-row">
                <button id="btn-copy-text" type="button" class="btn btn-primary">
                  ${icons.copy(16)}
                  <span>کپی متن</span>
                </button>
                ${
                  android
                    ? `<button id="btn-share-text" type="button" class="btn btn-accent-soft">
                        ${icons.share(16)}
                        <span>اشتراک متن</span>
                      </button>`
                    : ""
                }
                <button id="btn-save-text" type="button" class="btn">
                  ${icons.download(16)}
                  <span>ذخیره فایل</span>
                </button>
              </div>
            </div>

            <label class="sr-only" for="txt-preview">پیش‌نمایش خروجی متنی</label>
            <textarea id="txt-preview" class="text-preview-box" readonly></textarea>
          </div>
        </div>

        <!-- TAB 4: EXCEL EXPORT -->
        <div id="tab-excel" class="tab-panel">
          <div class="export-pane">
            <div class="export-options-card">
              <div class="export-options-row">
                <label class="switch-row switch-row-compact" for="chk-xl-all-cols">
                  <input id="chk-xl-all-cols" class="switch-input" type="checkbox" checked />
                  <span>همه ستون‌های جدول</span>
                </label>
                <label class="switch-row switch-row-compact" for="chk-xl-formulas">
                  <input id="chk-xl-formulas" class="switch-input" type="checkbox" checked />
                  <span>فرمول زنده اکسل</span>
                </label>
                <label class="switch-row switch-row-compact" for="chk-xl-diff">
                  <input id="chk-xl-diff" class="switch-input" type="checkbox" checked />
                  <span>ستون اختلاف قیمت</span>
                </label>
              </div>

              <div class="row-2">
                <div class="field">
                  <label class="field-label" for="inp-xl-sheet">نام شیت اکسل</label>
                  <input id="inp-xl-sheet" class="input" value="لیست قیمت" placeholder="نام شیت…" />
                </div>
                <div class="field">
                  <label class="field-label" for="inp-xl-currency">واحد پول</label>
                  <input id="inp-xl-currency" class="input" value="تومان" placeholder="واحد…" />
                </div>
              </div>

              <div class="export-cta-row">
                <button id="btn-save-excel" type="button" class="btn btn-primary" disabled>
                  ${icons.download(16)}
                  <span>ذخیره فایل اکسل (.xlsx)</span>
                </button>
                ${
                  android
                    ? `<button id="btn-share-excel" type="button" class="btn btn-accent-soft" disabled>
                        ${icons.share(16)}
                        <span>اشتراک اکسل</span>
                      </button>`
                    : ""
                }
              </div>
            </div>

            <div class="card" style="flex:1;min-height:200px;overflow:hidden;">
              <div class="card-title">
                <span class="card-title-main">
                  ${icons.sheet(16)}
                  <span>پیش‌نمایش ساختار شیت اکسل (راست‌به‌چپ RTL)</span>
                </span>
              </div>
              <div id="excel-preview-table" class="table-scroll" style="flex:1;"></div>
            </div>
          </div>
        </div>
      </main>
    </div>

    <!-- Desktop Footer Statusbar -->
    <footer class="statusbar">
      <span id="status-text" aria-live="polite">آماده — یک تصویر جدول باز کنید یا رها کنید</span>
      <span id="meta-text" class="num">Tauri v2 + Rust</span>
    </footer>

    <!-- Mobile Bottom Navigation Bar (5 Slots) -->
    <nav class="mobile-bottom-nav" aria-label="ناوبری اصلی موبایل">
      <button type="button" class="bnav-btn active" data-tab="canvas" aria-current="page">
        ${icons.image(20)}
        <span>تصویر</span>
      </button>
      <button type="button" class="bnav-btn" data-tab="table">
        ${icons.table(20)}
        <span>جدول</span>
        <span id="bnav-badge-count" class="bnav-badge empty">۰</span>
      </button>
      <button id="bnav-formula" type="button" class="bnav-btn formula-trigger" aria-expanded="false" aria-controls="sidebar">
        ${icons.sliders(20)}
        <span>فرمول</span>
      </button>
      <button type="button" class="bnav-btn" data-tab="text">
        ${icons.fileText(20)}
        <span>متن</span>
      </button>
      <button type="button" class="bnav-btn" data-tab="excel">
        ${icons.sheet(20)}
        <span>اکسل</span>
      </button>
    </nav>
  </div>

  <!-- Manual Price Modal / Mobile Bottom Sheet -->
  <div id="manual-modal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="manual-modal-title">
    <div class="modal-box">
      <div class="modal-header">
        <h3 id="manual-modal-title">افزودن قیمت دستی</h3>
        <button id="modal-close-x" type="button" class="btn btn-sm btn-ghost btn-icon" aria-label="بستن">
          ${icons.close(18)}
        </button>
      </div>

      <div class="field">
        <label class="field-label" for="modal-label">عنوان یا نام کالا (اختیاری)</label>
        <input id="modal-label" class="input" type="text" placeholder="مثلاً: کالای جدید…" autocomplete="off" />
      </div>

      <div class="field">
        <label class="field-label" for="modal-price">
          <span>قیمت اصلی</span>
          <span class="card-subtitle">با جداکننده خودکار</span>
        </label>
        <div class="num-input-group">
          <input id="modal-price" class="num-input-field" type="text" placeholder="مثلاً 250,000…" />
          <span class="num-unit-badge" id="modal-unit-badge">تومان</span>
        </div>
        <div class="field-hint">
          <span id="modal-price-words" class="field-hint-words"></span>
        </div>
      </div>

      <div id="modal-calc-preview" class="modal-preview-pill" style="display:none;">
        <span>قیمت پس از اعمال فرمول:</span>
        <strong id="modal-calc-value" class="num price-cell-new">۰</strong>
      </div>

      <div class="modal-footer">
        <button id="modal-cancel" type="button" class="btn">انصراف</button>
        <button id="modal-ok" type="button" class="btn btn-primary">افزودن به جدول</button>
      </div>
    </div>
  </div>

  <!-- Mobile Image Source Picker Modal -->
  <div id="source-modal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="source-modal-title">
    <div class="modal-box">
      <div class="modal-header">
        <h3 id="source-modal-title">بارگذاری تصویر جدول قیمت</h3>
        <button id="source-close-x" type="button" class="btn btn-sm btn-ghost btn-icon" aria-label="بستن">
          ${icons.close(18)}
        </button>
      </div>
      <div style="display:flex;flex-direction:column;gap:10px;">
        ${
          android
            ? `<button id="btn-src-camera" type="button" class="btn btn-primary btn-lg">
                ${icons.camera(18)}
                <span>گرفتن عکس با دوربین</span>
              </button>`
            : ""
        }
        <button id="btn-src-open" type="button" class="btn ${android ? "" : "btn-primary"} btn-lg">
          ${android ? icons.image(18) : icons.folderOpen(18)}
          <span>${android ? "انتخاب تصویر از گالری" : "انتخاب فایل تصویر"}</span>
        </button>
        <button id="btn-src-sample" type="button" class="btn btn-lg">
          ${icons.flask(18)}
          <span>ایجاد جدول نمونه برای تست</span>
        </button>
      </div>
    </div>
  </div>

  ${renderUpdateModalHtml()}

  <div id="toast" class="toast" role="status" aria-live="polite"></div>
  `;
}

function updateUnitBadges() {
  const unit = state.textOpts.currency_label.trim() || "تومان";
  const ids = ["unit-fixed-badge", "modal-unit-badge", "inspector-unit"];
  ids.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = unit;
  });
  updateFixedHelper();
}

function updateFixedHelper() {
  const unit = state.textOpts.currency_label.trim() || "تومان";
  const hint = document.getElementById("hint-fixed-words");
  if (hint) {
    hint.textContent = formatPersianMagnitude(state.formula.fixed_amount, unit);
  }
  const signBtn = document.getElementById("btn-fixed-sign");
  if (signBtn) {
    const isNeg = state.formula.fixed_amount < 0;
    signBtn.textContent = isNeg ? "−" : "+";
    signBtn.classList.toggle("sign-neg", isNeg);
    signBtn.classList.toggle("sign-pos", !isNeg);
  }
}

function renderPresets() {
  const wrap = document.getElementById("preset-chips")!;
  wrap.innerHTML = state.presets
    .map((p) => {
      const isCustom = !DEFAULT_PRESET_IDS.has(p.id);
      if (!isCustom) {
        return `<button type="button" class="chip" data-preset-id="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>`;
      }
      return `<div class="chip-group">
        <button type="button" class="chip chip-group-main" data-preset-id="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>
        <button type="button" class="chip-del" data-del-preset="${escapeHtml(p.id)}" aria-label="حذف الگوی ${escapeHtml(p.name)}" title="حذف الگو">×</button>
      </div>`;
    })
    .join("");

  wrap.querySelectorAll<HTMLButtonElement>(".chip[data-preset-id]").forEach((btn) => {
    btn.onclick = () => {
      const found = state.presets.find((p) => p.id === btn.dataset.presetId);
      if (!found) return;
      state.formula = JSON.parse(JSON.stringify(found.config));
      syncFormulaInputsFromState();
      void onFormulaChanged();
      showToast(`الگوی «${found.name}» اعمال شد`);
    };
  });

  wrap.querySelectorAll<HTMLButtonElement>(".chip-del[data-del-preset]").forEach((btn) => {
    btn.onclick = () => {
      const delId = btn.dataset.delPreset;
      state.presets = state.presets.filter((p) => p.id !== delId);
      savePresets();
      renderPresets();
      showToast("الگو حذف شد");
    };
  });
}

function syncFormulaInputsFromState() {
  const fixedInp = document.getElementById("inp-fixed") as HTMLInputElement;
  setFormattedInputValue(fixedInp, state.formula.fixed_amount, {
    allowDecimal: false,
    grouping: true,
  });

  const mulInp = document.getElementById("inp-mul-val") as HTMLInputElement;
  setFormattedInputValue(mulInp, state.formula.multiply_value, {
    allowDecimal: true,
    grouping: false,
  });

  document.querySelectorAll<HTMLButtonElement>("[data-mul-mode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.mulMode === state.formula.multiply_mode);
  });
  document.querySelectorAll<HTMLButtonElement>("[data-order]").forEach((b) => {
    b.classList.toggle("active", b.dataset.order === state.formula.order);
  });

  const chkRound = document.getElementById("chk-round-enabled") as HTMLInputElement;
  chkRound.checked = state.formula.rounding.enabled;
  (document.getElementById("round-controls") as HTMLElement).style.display =
    state.formula.rounding.enabled ? "grid" : "none";
  (document.getElementById("sel-round-step") as HTMLSelectElement).value = String(
    state.formula.rounding.step
  );
  (document.getElementById("sel-round-mode") as HTMLSelectElement).value =
    state.formula.rounding.mode;

  const lbl = document.getElementById("lbl-mul-value")!;
  const unitBadge = document.getElementById("unit-mul-badge")!;
  if (state.formula.multiply_mode === "percent") {
    lbl.textContent = "درصد تغییر (مثلاً 15 برای +۱۵٪)";
    unitBadge.textContent = "٪";
  } else {
    lbl.textContent = "ضریب عددی (مثلاً 1.2 برای ضرب در ۱.۲)";
    unitBadge.textContent = "×";
  }

  updateFixedHelper();
  updateFormulaPreviewBox();
}

function updateFormulaPreviewBox() {
  const sampleOrig = 100_000;
  const sampleNew = applyFormulaPreview(sampleOrig, state.formula);
  const box = document.getElementById("formula-preview")!;
  const mulDesc =
    state.formula.multiply_mode === "percent"
      ? `${state.formula.multiply_value >= 0 ? "+" : ""}${formatNum(state.formula.multiply_value, "persian", false)}٪`
      : `× ${formatNum(state.formula.multiply_value, "persian", false)}`;

  const fixedSign = state.formula.fixed_amount < 0 ? "−" : "+";
  const fixedAbs = formatNum(Math.abs(state.formula.fixed_amount));
  const fixedPart =
    state.formula.fixed_amount === 0 ? "" : ` ${fixedSign} ${fixedAbs}`;

  const orderText =
    state.formula.order === "add_then_multiply"
      ? `(قیمت${fixedPart}) با ${mulDesc}`
      : `(قیمت با ${mulDesc})${fixedPart}`;
  const roundText = state.formula.rounding.enabled
    ? ` · رُند ${formatNum(state.formula.rounding.step)}`
    : "";

  box.innerHTML = `
    <div class="formula-preview-rule"><strong>فرمول فعال:</strong> ${escapeHtml(orderText + roundText)}</div>
    <div class="formula-preview-sample">
      <span>نمونه:</span>
      <span class="formula-sample-arrow num">
        <span>${formatNum(sampleOrig)}</span>
        <span aria-hidden="true">←</span>
        <strong class="price-cell-new">${formatNum(sampleNew)}</strong>
      </span>
    </div>
  `;
}

function renderColumnsStrip() {
  const card = document.getElementById("columns-card")!;
  const wrap = document.getElementById("column-chips")!;
  const cols = state.analysis?.columns ?? [];
  if (cols.length === 0) {
    card.style.display = "none";
    return;
  }
  card.style.display = "flex";
  const ordered = [...cols].reverse();
  wrap.innerHTML = ordered
    .map(
      (c) => `
      <button type="button" class="chip ${c.is_price_column ? "selected" : ""}" data-col="${c.index}">
        <span>${escapeHtml(c.header_text)}</span>
        <small class="num">(${formatNum(c.numeric_count, "persian", false)})</small>
      </button>
    `
    )
    .join("");
  wrap.querySelectorAll<HTMLButtonElement>(".chip").forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.col);
      void switchPriceColumn(idx);
    };
  });
}

function getFilteredItems(): Array<{ item: PriceItem; originalIndex: number }> {
  const q = normalizeDigits(state.tableSearch).trim().toLowerCase();
  const out: Array<{ item: PriceItem; originalIndex: number }> = [];
  state.items.forEach((item, idx) => {
    if (state.tableFilter === "active" && !item.active) return;
    if (state.tableFilter === "manual" && item.manual_override === null) return;
    if (q) {
      const labelMatch = item.label.toLowerCase().includes(q);
      const eff = item.manual_override ?? item.calculated_price;
      const numMatch =
        String(Math.round(item.original_price)).includes(q.replace(/,/g, "")) ||
        String(Math.round(eff)).includes(q.replace(/,/g, ""));
      if (!labelMatch && !numMatch) return;
    }
    out.push({ item, originalIndex: idx });
  });
  return out;
}

function commitItemOverride(item: PriceItem, nextVal: number) {
  const currentEff = item.manual_override ?? item.calculated_price;
  if (!Number.isFinite(nextVal) || Math.abs(nextVal - currentEff) < 1e-6) {
    return;
  }
  item.manual_override = nextVal;
  pushHistory();
  refreshAllViews();
}

function renderItemInspector() {
  const panel = document.getElementById("item-inspector")!;
  const item = state.selectedItemId
    ? state.items.find((x) => x.id === state.selectedItemId) ?? null
    : null;

  if (!item || !state.imageInfo) {
    panel.classList.remove("visible");
    return;
  }

  const eff = item.manual_override ?? item.calculated_price;
  const isManual = item.manual_override !== null;
  const unit = state.textOpts.currency_label.trim() || "تومان";

  document.getElementById("inspector-title")!.textContent = item.label;
  document.getElementById("inspector-old")!.textContent = formatNum(
    item.original_price,
    state.renderOpts.digit_style,
    true,
    item.prefer_persian_digits
  );
  document.getElementById("inspector-badge")!.style.display = isManual ? "inline-flex" : "none";
  (document.getElementById("inspector-active") as HTMLInputElement).checked = item.active;
  document.getElementById("btn-inspector-reset")!.style.display = isManual ? "inline-flex" : "none";

  const inp = document.getElementById("inspector-price") as HTMLInputElement;
  if (document.activeElement !== inp) {
    setFormattedInputValue(inp, Math.round(eff), { allowDecimal: false, grouping: true });
  }
  document.getElementById("inspector-words")!.textContent = formatPersianMagnitude(eff, unit);
  panel.classList.add("visible");
}

function renderTableAndExports() {
  const activeItems = state.items.filter((i) => i.active);
  const countStr = formatNum(activeItems.length, "persian", false);

  const badge = document.getElementById("badge-count");
  if (badge) badge.textContent = countStr;

  const bnavBadge = document.getElementById("bnav-badge-count");
  if (bnavBadge) {
    bnavBadge.textContent = countStr;
    bnavBadge.classList.toggle("empty", activeItems.length === 0);
  }

  const toggleAll = document.getElementById("chk-toggle-all") as HTMLInputElement | null;
  if (toggleAll) {
    toggleAll.checked = state.items.length > 0 && activeItems.length === state.items.length;
    toggleAll.indeterminate =
      activeItems.length > 0 && activeItems.length < state.items.length;
  }

  const hasItems = state.items.length > 0;
  (
    [
      "btn-save-png",
      "btn-save-jpg",
      "btn-share-img",
      "btn-save-excel",
      "btn-share-excel",
      "btn-quick-excel",
    ] as const
  ).forEach((id) => {
    const b = document.getElementById(id) as HTMLButtonElement | null;
    if (b) b.disabled = !hasItems || !state.imageInfo;
  });

  // Summary strip
  const sumOld = activeItems.reduce((a, b) => a + b.original_price, 0);
  const sumNew = activeItems.reduce(
    (a, b) => a + (b.manual_override ?? b.calculated_price),
    0
  );
  const diff = sumNew - sumOld;
  const pct = sumOld > 0 ? (diff / sumOld) * 100 : 0;

  const strip = document.getElementById("summary-strip")!;
  strip.innerHTML = `
    <div class="stat-box">
      <small>ردیف‌های فعال</small>
      <strong class="num">${formatNum(activeItems.length, "persian", false)} از ${formatNum(state.items.length, "persian", false)}</strong>
    </div>
    <div class="stat-box">
      <small>جمع قیمت قبلی</small>
      <strong class="num">${formatNum(sumOld)}</strong>
    </div>
    <div class="stat-box">
      <small>جمع قیمت جدید</small>
      <strong class="num price-cell-new">${formatNum(sumNew)}</strong>
    </div>
    <div class="stat-box">
      <small>اختلاف کل</small>
      <strong class="num" style="color:${diff >= 0 ? "var(--accent)" : "var(--danger)"}">
        ${diff >= 0 ? "+" : ""}${formatNum(diff)}
        <span class="stat-delta-pct">(${formatNum(Number(pct.toFixed(1)), "persian", false)}٪)</span>
      </strong>
    </div>
  `;

  const filtered = getFilteredItems();

  // Desktop Table Body
  const tbody = document.getElementById("table-body")!;
  // Mobile Card List
  const mobileList = document.getElementById("mobile-price-list")!;

  if (state.items.length === 0) {
    const emptyMsg =
      "هنوز قیمتی شناسایی نشده است. روی «تحلیل هوشمند» بزنید یا باکس دستی بکشید.";
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:36px 16px;">${emptyMsg}</td></tr>`;
    mobileList.innerHTML = `<div class="empty-state-box">${icons.table(26)}<p>${emptyMsg}</p></div>`;
  } else if (filtered.length === 0) {
    const noMatch = "موردی مطابق فیلتر یا جست‌وجوی فعلی پیدا نشد.";
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:28px 16px;">${noMatch}</td></tr>`;
    mobileList.innerHTML = `<div class="empty-state-box">${icons.search(24)}<p>${noMatch}</p></div>`;
  } else {
    tbody.innerHTML = filtered
      .map(({ item, originalIndex }) => {
        const eff = item.manual_override ?? item.calculated_price;
        const delta = eff - item.original_price;
        const isManual = item.manual_override !== null;
        const deltaClass = delta > 0 ? "pos" : delta < 0 ? "neg" : "zero";
        const formattedEff = formatEditableNumber(Math.round(eff), {
          allowDecimal: false,
          grouping: true,
        });
        return `
        <tr class="${item.active ? "" : "inactive-row"} ${item.id === state.selectedItemId ? "selected-row" : ""}" data-id="${escapeHtml(item.id)}">
          <td>
            <input type="checkbox" class="switch-input row-toggle" ${item.active ? "checked" : ""} aria-label="فعال‌سازی ردیف ${originalIndex + 1}" />
          </td>
          <td class="num">${formatNum(originalIndex + 1, "persian", false)}</td>
          <td>
            <span>${escapeHtml(item.label)}</span>
            ${isManual ? ` <span class="manual-tag">دستی</span>` : ""}
          </td>
          <td class="num ltr" style="text-align:center">
            ${formatNum(item.original_price, state.renderOpts.digit_style, true, item.prefer_persian_digits)}
          </td>
          <td style="text-align:center">
            <div class="inline-price-wrap">
              <input
                class="inline-price-input ${isManual ? "is-manual" : "is-auto"}"
                type="text"
                value="${formattedEff}"
                aria-label="قیمت جدید برای ${escapeHtml(item.label)}"
                title="برای تغییر دستی عدد را ویرایش کنید"
              />
            </div>
          </td>
          <td style="text-align:center">
            <span class="delta-badge ${deltaClass}">${delta > 0 ? "+" : ""}${formatNum(delta)}</span>
          </td>
          <td>
            <div class="row-actions">
              ${
                isManual
                  ? `<button type="button" class="btn btn-sm btn-ghost btn-icon row-reset" aria-label="بازگشت به فرمول" title="بازگشت به فرمول">${icons.rotateCcw(14)}</button>`
                  : ""
              }
              <button type="button" class="btn btn-sm btn-danger btn-icon row-del" aria-label="حذف ردیف" title="حذف ردیف">${icons.trash(14)}</button>
            </div>
          </td>
        </tr>`;
      })
      .join("");

    mobileList.innerHTML = filtered
      .map(({ item, originalIndex }) => {
        const eff = item.manual_override ?? item.calculated_price;
        const delta = eff - item.original_price;
        const isManual = item.manual_override !== null;
        const deltaClass = delta > 0 ? "pos" : delta < 0 ? "neg" : "zero";
        const formattedEff = formatEditableNumber(Math.round(eff), {
          allowDecimal: false,
          grouping: true,
        });
        return `
        <article class="price-card ${item.active ? "" : "inactive-row"}" data-id="${escapeHtml(item.id)}">
          <div class="price-card-top">
            <div class="price-card-head">
              <input type="checkbox" class="switch-input row-toggle" ${item.active ? "checked" : ""} aria-label="فعال‌سازی ردیف ${originalIndex + 1}" />
              <span class="price-card-index num">${formatNum(originalIndex + 1, "persian", false)}</span>
              <span class="price-card-label">${escapeHtml(item.label)}</span>
              ${isManual ? `<span class="manual-tag">دستی</span>` : ""}
            </div>
            <button type="button" class="btn btn-sm btn-danger btn-icon row-del" aria-label="حذف ${escapeHtml(item.label)}">${icons.trash(15)}</button>
          </div>

          <div class="price-card-prices">
            <div class="price-card-old">
              <small>قیمت قبلی</small>
              <strong class="num">${formatNum(item.original_price, state.renderOpts.digit_style, true, item.prefer_persian_digits)}</strong>
            </div>
            <div class="price-card-new-wrap">
              <input
                class="inline-price-input ${isManual ? "is-manual" : "is-auto"}"
                type="text"
                value="${formattedEff}"
                aria-label="قیمت جدید برای ${escapeHtml(item.label)}"
              />
            </div>
          </div>

          <div class="price-card-foot">
            <span class="delta-badge ${deltaClass}">اختلاف: ${delta > 0 ? "+" : ""}${formatNum(delta)}</span>
            ${
              isManual
                ? `<button type="button" class="btn btn-sm btn-ghost row-reset">
                    ${icons.rotateCcw(14)}
                    <span>بازگشت به فرمول</span>
                  </button>`
                : `<span class="card-subtitle">محاسبه خودکار</span>`
            }
          </div>
        </article>`;
      })
      .join("");

    // Bind events identically for both desktop rows and mobile cards
    const bindRowContainer = (container: HTMLElement, selector: string) => {
      container.querySelectorAll<HTMLElement>(selector).forEach((rowEl) => {
        const id = rowEl.dataset.id!;
        const item = state.items.find((x) => x.id === id);
        if (!item) return;

        rowEl.querySelector<HTMLInputElement>(".row-toggle")!.onchange = (e) => {
          item.active = (e.target as HTMLInputElement).checked;
          pushHistory();
          refreshAllViews();
        };

        const inp = rowEl.querySelector<HTMLInputElement>(".inline-price-input")!;
        bindFormattedNumberInput(inp, {
          allowNegative: false,
          allowDecimal: false,
          grouping: true,
          fallback: item.manual_override ?? item.calculated_price,
          onCommit: (v) => commitItemOverride(item, v),
        });

        const resetBtn = rowEl.querySelector<HTMLButtonElement>(".row-reset");
        if (resetBtn) {
          resetBtn.onclick = () => {
            item.manual_override = null;
            pushHistory();
            refreshAllViews();
          };
        }

        rowEl.querySelector<HTMLButtonElement>(".row-del")!.onclick = () => {
          state.items = state.items.filter((x) => x.id !== id);
          if (state.selectedItemId === id) state.selectedItemId = null;
          pushHistory();
          refreshAllViews();
        };
      });
    };

    bindRowContainer(tbody, "tr[data-id]");
    bindRowContainer(mobileList, "article[data-id]");
  }

  renderItemInspector();
  renderExcelPreview();
  void refreshTextExport();
}

function renderExcelPreview() {
  const host = document.getElementById("excel-preview-table")!;
  const active = state.items.filter((i) => i.active);
  if (active.length === 0) {
    host.innerHTML = `<p style="color:var(--text-muted);padding:16px;">ابتدا جدول را تحلیل کنید تا پیش‌نمایش شیت اکسل نمایش داده شود.</p>`;
    return;
  }

  const cols = state.analysis?.columns ?? [];
  const priceCol = active[0]?.col_index;
  const extraCols =
    state.excelOpts.include_all_columns && cols.length > 0
      ? [...cols].reverse().filter((c) => c.index !== priceCol)
      : [];

  const ths: string[] = ["ردیف"];
  if (state.excelOpts.include_all_columns) {
    if (extraCols.length > 0) {
      extraCols.forEach((c) => ths.push(c.header_text));
    } else {
      ths.push("شرح / کالا");
    }
  }
  const unit = state.excelOpts.currency_label.trim()
    ? ` (${state.excelOpts.currency_label.trim()})`
    : "";
  ths.push(`قیمت قبلی${unit}`);
  ths.push(`قیمت جدید${unit}`);
  if (state.excelOpts.include_diff_column) ths.push("اختلاف");

  const rowsHtml = active
    .map((item, idx) => {
      const eff = item.manual_override ?? item.calculated_price;
      const tds: string[] = [`<td class="num">${formatNum(idx + 1, "persian", false)}</td>`];
      if (state.excelOpts.include_all_columns) {
        if (extraCols.length > 0) {
          extraCols.forEach((c) =>
            tds.push(`<td>${escapeHtml(item.row_cells[c.index] ?? "")}</td>`)
          );
        } else {
          tds.push(`<td>${escapeHtml(item.label)}</td>`);
        }
      }
      tds.push(`<td class="num ltr" style="text-align:center">${formatNum(item.original_price)}</td>`);
      tds.push(
        `<td class="price-cell-new num ltr" style="text-align:center">${formatNum(eff)}</td>`
      );
      if (state.excelOpts.include_diff_column) {
        tds.push(
          `<td class="num ltr" style="text-align:center">${formatNum(eff - item.original_price)}</td>`
        );
      }
      return `<tr>${tds.join("")}</tr>`;
    })
    .join("");

  host.innerHTML = `
    <table class="data-table">
      <thead><tr>${ths.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

async function refreshTextExport() {
  const box = document.getElementById("txt-preview") as HTMLTextAreaElement | null;
  if (!box) return;
  if (state.items.length === 0) {
    state.textPreview = "";
    box.value = "";
    box.placeholder = "پس از تحلیل جدول، خروجی متنی آماده کپی و ارسال اینجا نمایش داده می‌شود…";
    return;
  }
  try {
    const text = await api.generateTextOutput(
      state.analysis?.columns ?? [],
      state.items,
      state.formula,
      state.textOpts
    );
    state.textPreview = text;
    box.value = text;
  } catch (err) {
    box.value = String(err);
  }
}

function schedulePreviewRender() {
  if (!state.imageInfo) return;
  if (renderTimer) window.clearTimeout(renderTimer);
  renderTimer = window.setTimeout(async () => {
    try {
      const editedUrl = await api.renderPreview(state.items, state.renderOpts);
      await canvasCtrl?.setEditedImage(editedUrl);
      canvasCtrl?.setData(
        state.analysis?.columns ?? [],
        state.items,
        state.selectedItemId
      );
    } catch (err) {
      console.error(err);
    }
  }, 90);
}

function refreshAllViews() {
  renderColumnsStrip();
  renderTableAndExports();
  canvasCtrl?.setData(
    state.analysis?.columns ?? [],
    state.items,
    state.selectedItemId
  );
  schedulePreviewRender();
}

async function onFormulaChanged() {
  updateFormulaPreviewBox();
  updateFixedHelper();
  if (state.items.length === 0) return;
  try {
    state.items = await api.recalculatePrices(state.items, state.formula);
  } catch {
    state.items = state.items.map((it) => ({
      ...it,
      calculated_price: applyFormulaPreview(it.original_price, state.formula),
    }));
  }
  refreshAllViews();
}

async function handleImageLoaded(info: LoadedImageInfo) {
  state.imageInfo = info;
  state.analysis = null;
  state.items = [];
  state.selectedItemId = null;
  state.history = [];
  state.historyIdx = -1;
  updateHistoryButtons();

  document.getElementById("dropzone")!.style.display = "none";
  document.getElementById("canvas-hud")!.classList.remove("hidden");
  document.getElementById("mobile-canvas-actions")!.classList.remove("hidden");
  document.getElementById("source-modal")?.classList.remove("open");

  setBusy(false);
  document.getElementById("meta-text")!.textContent = `${info.filename} · ${info.width}×${info.height}px`;
  setStatus(
    `تصویر «${info.filename}» بارگذاری شد — برای تشخیص خودکار ستون قیمت روی «تحلیل هوشمند» بزنید`
  );

  switchTab("canvas");
  await canvasCtrl?.setOriginalImage(info.data_url);
  refreshAllViews();
}

async function runAnalysis(roi: BBox | null) {
  if (!state.imageInfo) {
    showToast("ابتدا یک تصویر بارگذاری کنید");
    return;
  }
  setBusy(
    true,
    roi
      ? "در حال اجرای OCR روی ناحیه انتخابی…"
      : "در حال تشخیص جدول و ستون قیمت با OCR فارسی و انگلیسی…"
  );
  try {
    const res = await api.analyzeImage(roi, state.formula, state.preprocess, null);
    state.analysis = res;
    state.items = res.items;
    state.selectedItemId = null;
    pushHistory();
    refreshAllViews();

    const colName =
      res.detected_price_col !== null
        ? res.columns[res.detected_price_col]?.header_text ?? ""
        : "";
    if (res.items.length > 0) {
      showToast(
        `${formatNum(res.items.length, "persian", false)} قیمت در ستون «${colName}» شناسایی شد`
      );
      setStatus(
        `تشخیص موفق: ${res.columns.length} ستون و ${res.items.length} قیمت شناسایی شد (ستون قیمت: ${colName})`
      );
    } else {
      showToast("قیمتی پیدا نشد — ناحیه ستون قیمت را دستی انتخاب کنید");
      setStatus(`OCR انجام شد (${res.raw_words_count} کلمه)، اما ستون قیمت مشخص نشد.`);
    }
  } catch (err) {
    showToast(`خطا در OCR: ${err}`);
    setStatus(`خطا: ${err}`);
  } finally {
    setBusy(false);
    setCanvasMode("inspect");
  }
}

async function switchPriceColumn(colIndex: number) {
  try {
    const res = await api.selectPriceCol(colIndex, state.formula);
    state.analysis = res;
    state.items = res.items;
    state.selectedItemId = null;
    pushHistory();
    refreshAllViews();
    const colName = res.columns[colIndex]?.header_text ?? `ستون ${colIndex + 1}`;
    showToast(`ستون قیمت به «${colName}» تغییر یافت (${formatNum(res.items.length, "persian", false)} مورد)`);
  } catch (err) {
    showToast(String(err));
  }
}

function setCanvasMode(mode: CanvasMode) {
  state.canvasMode = mode;
  canvasCtrl?.setMode(mode);

  document.getElementById("btn-mode-inspect")?.classList.toggle("active", mode === "inspect");
  document.getElementById("btn-mode-ocr")?.classList.toggle("active", mode === "ocr_region");
  document.getElementById("btn-mode-manual")?.classList.toggle("active", mode === "manual_box");
  document.getElementById("btn-mob-ocr")?.classList.toggle("active-mode", mode === "ocr_region");
  document.getElementById("btn-mob-manual")?.classList.toggle("active-mode", mode === "manual_box");

  const banner = document.getElementById("mode-banner");
  const bannerText = document.getElementById("mode-banner-text");
  if (banner && bannerText) {
    if (mode === "ocr_region") {
      banner.classList.add("visible");
      banner.classList.remove("manual");
      bannerText.textContent = "کادری دور ناحیه قیمت بکشید تا OCR اجرا شود";
      setStatus("ناحیه دلخواه را روی تصویر بکشید تا OCR اجرا شود…");
    } else if (mode === "manual_box") {
      banner.classList.add("visible", "manual");
      bannerText.textContent = "کادر قیمت دستی را روی تصویر بکشید";
      setStatus("باکس قیمت دستی را روی تصویر بکشید…");
    } else {
      banner.classList.remove("visible", "manual");
    }
  }
}

function updateManualModalPreview() {
  const raw = (document.getElementById("modal-price") as HTMLInputElement).value;
  const price = parseLocalizedNumber(raw, NaN);
  const unit = state.textOpts.currency_label.trim() || "تومان";
  const wordsEl = document.getElementById("modal-price-words")!;
  const previewWrap = document.getElementById("modal-calc-preview")!;
  const previewVal = document.getElementById("modal-calc-value")!;

  if (Number.isFinite(price) && price > 0) {
    wordsEl.textContent = formatPersianMagnitude(price, unit);
    const calc = applyFormulaPreview(price, state.formula);
    previewVal.textContent = `${formatNum(calc)} ${unit}`;
    previewWrap.style.display = "flex";
  } else {
    wordsEl.textContent = "";
    previewWrap.style.display = "none";
  }
}

function openManualModal(bbox: BBox) {
  pendingManualBox = bbox;
  (document.getElementById("modal-label") as HTMLInputElement).value = "";
  const pInp = document.getElementById("modal-price") as HTMLInputElement;
  pInp.value = "";
  updateManualModalPreview();
  document.getElementById("manual-modal")!.classList.add("open");
  // Focus immediately on desktop; let mobile users tap cleanly without jarring viewport jump
  if (window.matchMedia("(pointer: fine)").matches) {
    pInp.focus();
  }
}

function closeManualModal() {
  pendingManualBox = null;
  document.getElementById("manual-modal")?.classList.remove("open");
}

async function confirmManualBox() {
  if (!pendingManualBox) return;
  const label = (document.getElementById("modal-label") as HTMLInputElement).value.trim();
  const pInp = document.getElementById("modal-price") as HTMLInputElement;
  const rawPrice = pInp.value.trim();
  const price = parseLocalizedNumber(rawPrice, NaN);
  if (!Number.isFinite(price) || price <= 0) {
    showToast("لطفاً یک قیمت معتبر بزرگ‌تر از صفر وارد کنید");
    pInp.focus();
    return;
  }

  const bbox = pendingManualBox;
  closeManualModal();

  let bg = "#FFFFFF";
  try {
    bg = await api.detectBoxBg(bbox);
  } catch {
    // keep default
  }

  const calc = applyFormulaPreview(price, state.formula);
  const newItem: PriceItem = {
    id: `manual_${Date.now()}`,
    row_index: state.items.length,
    col_index: state.analysis?.detected_price_col ?? 0,
    label: label || `آیتم دستی ${formatNum(state.items.length + 1, "persian", false)}`,
    original_price: price,
    calculated_price: calc,
    manual_override: null,
    active: true,
    bbox,
    bg_color: bg,
    original_text: rawPrice,
    confidence: 100,
    row_cells: [rawPrice, label || `آیتم دستی ${state.items.length + 1}`],
    prefer_persian_digits: /[\u06F0-\u06F9]/.test(rawPrice),
  };

  state.items.push(newItem);
  state.selectedItemId = newItem.id;
  pushHistory();
  refreshAllViews();
  setCanvasMode("inspect");
  showToast("باکس قیمت دستی اضافه شد");
}

async function loadFileFromBlob(file: File) {
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const dataUrl = String(reader.result);
      const info = await api.loadImageFromBytes(dataUrl, file.name || "pasted.png");
      await handleImageLoaded(info);
    } catch (err) {
      showToast(`خطا در خواندن فایل: ${err}`);
    }
  };
  reader.readAsDataURL(file);
}

async function saveImageFlow(format: OutputImageFormat, shareNow = false) {
  const ext = format === "png" ? "png" : "jpg";
  const mime = format === "png" ? "image/png" : "image/jpeg";
  const base = (state.imageInfo?.filename ?? "prices").replace(/\.[^.]+$/, "");
  const fileName = `${base}_updated.${ext}`;

  if (api.isAndroid()) {
    try {
      const b64 = await api.exportImageBase64(state.items, state.renderOpts, format);
      const res = await api.saveOrShareAndroidFile(b64, fileName, mime, shareNow);
      showToast(shareNow ? "آماده اشتراک‌گذاری تصویر" : `ذخیره شد در ${res.path}`);
      setStatus(`ذخیره شد: ${res.path}`);
    } catch (err) {
      showToast(`خطا در ذخیره تصویر: ${err}`);
    }
    return;
  }

  const path = await api.pickSavePath(
    "ذخیره تصویر اصلاح‌شده",
    fileName,
    format === "png" ? "تصویر PNG" : "تصویر JPEG",
    [ext]
  );
  if (!path) return;
  try {
    const res = await api.saveEditedImage(path, state.items, state.renderOpts, format);
    showToast(`تصویر ذخیره شد (${Math.round(res.bytes_written / 1024)} KB)`);
    setStatus(`ذخیره شد: ${res.path}`);
  } catch (err) {
    showToast(`خطا در ذخیره تصویر: ${err}`);
  }
}

async function saveExcelFlow(shareNow = false) {
  const base = (state.imageInfo?.filename ?? "prices").replace(/\.[^.]+$/, "");
  const fileName = `${base}_prices.xlsx`;

  if (api.isAndroid()) {
    try {
      const b64 = await api.exportExcelBase64(
        state.analysis?.columns ?? [],
        state.items,
        state.formula,
        state.excelOpts
      );
      const res = await api.saveOrShareAndroidFile(
        b64,
        fileName,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        shareNow
      );
      showToast(shareNow ? "آماده اشتراک‌گذاری اکسل" : `فایل اکسل ذخیره شد در ${res.path}`);
      setStatus(`فایل اکسل ذخیره شد: ${res.path}`);
    } catch (err) {
      showToast(`خطا در ذخیره اکسل: ${err}`);
    }
    return;
  }

  const path = await api.pickSavePath("ذخیره خروجی اکسل", fileName, "فایل اکسل (XLSX)", [
    "xlsx",
  ]);
  if (!path) return;
  try {
    const res = await api.saveExcelFile(
      path,
      state.analysis?.columns ?? [],
      state.items,
      state.formula,
      state.excelOpts
    );
    showToast(`فایل اکسل ذخیره شد (${Math.round(res.bytes_written / 1024)} KB)`);
    setStatus(`فایل اکسل ذخیره شد: ${res.path}`);
  } catch (err) {
    showToast(`خطا در ذخیره اکسل: ${err}`);
  }
}

function setCompareActive(enabled: boolean) {
  state.compareMode = enabled;
  const btn = document.getElementById("btn-toggle-compare");
  if (btn) {
    btn.classList.toggle("active", enabled);
    btn.setAttribute("aria-pressed", String(enabled));
  }
  document.getElementById("compare-wrap")?.classList.toggle("visible", enabled);
  canvasCtrl?.setCompare(enabled, state.compareRatio);
}

function bindUIEvents() {
  const canvasEl = document.getElementById("editor-canvas") as HTMLCanvasElement;
  canvasCtrl = new ImageCanvasController(canvasEl, {
    onSelectItem: (item) => {
      state.selectedItemId = item.id;
      renderItemInspector();
    },
    onSelectColumn: (colIdx) => void switchPriceColumn(colIdx),
    onRegionSelected: (bbox) => void runAnalysis(bbox),
    onManualBoxDrawn: (bbox) => openManualModal(bbox),
    onZoomChange: (pct) => {
      const el = document.getElementById("hud-zoom-val");
      if (el) el.textContent = `${formatNum(pct, "persian", false)}٪`;
    },
    onCompareRatioChange: (ratio) => {
      state.compareRatio = ratio;
      const slider = document.getElementById("inp-compare") as HTMLInputElement | null;
      if (slider) slider.value = String(Math.round(ratio * 100));
    },
  });

  // Image Source Actions
  const cameraAction = async () => {
    document.getElementById("source-modal")?.classList.remove("open");
    try {
      const pic = await api.captureCameraAndroid();
      if (!pic) return;
      const info = await api.loadImageFromBytes(pic.base64, pic.filename);
      await handleImageLoaded(info);
    } catch (err) {
      showToast(String(err));
    }
  };

  const openAction = async () => {
    document.getElementById("source-modal")?.classList.remove("open");
    if (api.isAndroid()) {
      try {
        const pic = await api.pickGalleryAndroid();
        if (!pic) return;
        const info = await api.loadImageFromBytes(pic.base64, pic.filename);
        await handleImageLoaded(info);
      } catch (err) {
        showToast(String(err));
      }
      return;
    }
    const path = await api.pickImageFile();
    if (!path) return;
    try {
      const info = await api.loadImageFromPath(path);
      await handleImageLoaded(info);
    } catch (err) {
      showToast(String(err));
    }
  };

  const sampleAction = async () => {
    document.getElementById("source-modal")?.classList.remove("open");
    try {
      const info = await api.generateSampleTable();
      await handleImageLoaded(info);
      await runAnalysis(null);
    } catch (err) {
      showToast(String(err));
    }
  };

  document.getElementById("btn-drop-camera")?.addEventListener("click", cameraAction);
  document.getElementById("btn-src-camera")?.addEventListener("click", cameraAction);
  document.getElementById("btn-open")!.onclick = openAction;
  document.getElementById("btn-drop-open")!.onclick = openAction;
  document.getElementById("btn-src-open")!.onclick = openAction;
  document.getElementById("btn-sample")!.onclick = sampleAction;
  document.getElementById("btn-drop-sample")!.onclick = sampleAction;
  document.getElementById("btn-src-sample")!.onclick = sampleAction;

  // Mobile Add Image Source Sheet
  document.getElementById("btn-mobile-add-img")!.onclick = () => {
    document.getElementById("source-modal")!.classList.add("open");
  };
  document.getElementById("source-close-x")!.onclick = () => {
    document.getElementById("source-modal")!.classList.remove("open");
  };
  document.getElementById("source-modal")!.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      document.getElementById("source-modal")!.classList.remove("open");
    }
  });

  // Analyze & Canvas Modes
  document.getElementById("btn-analyze")!.onclick = () => void runAnalysis(null);
  document.getElementById("btn-mob-analyze")!.onclick = () => void runAnalysis(null);
  document.getElementById("btn-mode-inspect")!.onclick = () => setCanvasMode("inspect");
  document.getElementById("btn-mode-ocr")!.onclick = () =>
    setCanvasMode(state.canvasMode === "ocr_region" ? "inspect" : "ocr_region");
  document.getElementById("btn-mob-ocr")!.onclick = () =>
    setCanvasMode(state.canvasMode === "ocr_region" ? "inspect" : "ocr_region");
  document.getElementById("btn-mode-manual")!.onclick = () =>
    setCanvasMode(state.canvasMode === "manual_box" ? "inspect" : "manual_box");
  document.getElementById("btn-mob-manual")!.onclick = () =>
    setCanvasMode(state.canvasMode === "manual_box" ? "inspect" : "manual_box");
  document.getElementById("btn-cancel-mode")!.onclick = () => setCanvasMode("inspect");

  // Undo / Redo / Theme
  document.getElementById("btn-undo")!.onclick = () => {
    if (state.historyIdx > 0) {
      state.historyIdx--;
      state.items = JSON.parse(JSON.stringify(state.history[state.historyIdx]));
      updateHistoryButtons();
      refreshAllViews();
      showToast("بازگشت انجام شد");
    }
  };
  document.getElementById("btn-redo")!.onclick = () => {
    if (state.historyIdx < state.history.length - 1) {
      state.historyIdx++;
      state.items = JSON.parse(JSON.stringify(state.history[state.historyIdx]));
      updateHistoryButtons();
      refreshAllViews();
      showToast("جلو رفتن انجام شد");
    }
  };
  document.getElementById("btn-theme")!.onclick = () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
  };

  // Mobile Bottom Sheet Controls
  document.getElementById("bnav-formula")!.onclick = () => {
    setSheetOpen(!state.sheetOpen);
  };
  document.getElementById("sheet-backdrop")!.onclick = () => setSheetOpen(false);
  document.getElementById("btn-close-sheet")!.onclick = () => setSheetOpen(false);
  document.getElementById("btn-sheet-done")!.onclick = () => setSheetOpen(false);
  document.querySelectorAll<HTMLButtonElement>("[data-sheet-tab]").forEach((btn) => {
    btn.onclick = () => {
      setSheetOpen(true, btn.dataset.sheetTab as SheetSection);
    };
  });

  // Formatted Formula Inputs (with live thousand separators!)
  const fixedInput = document.getElementById("inp-fixed") as HTMLInputElement;
  bindFormattedNumberInput(fixedInput, {
    allowNegative: true,
    allowDecimal: false,
    grouping: true,
    fallback: 0,
    onValueChange: (val) => {
      state.formula.fixed_amount = val;
      void onFormulaChanged();
    },
  });

  document.getElementById("btn-fixed-sign")!.onclick = () => {
    if (state.formula.fixed_amount === 0) {
      fixedInput.value = "-";
      fixedInput.focus();
      return;
    }
    state.formula.fixed_amount = -state.formula.fixed_amount;
    setFormattedInputValue(fixedInput, state.formula.fixed_amount, {
      allowDecimal: false,
      grouping: true,
    });
    void onFormulaChanged();
  };

  document.querySelectorAll<HTMLButtonElement>("[data-quick-fixed]").forEach((btn) => {
    btn.onclick = () => {
      const delta = Number(btn.dataset.quickFixed);
      state.formula.fixed_amount = delta === 0 ? 0 : state.formula.fixed_amount + delta;
      setFormattedInputValue(fixedInput, state.formula.fixed_amount, {
        allowDecimal: false,
        grouping: true,
      });
      void onFormulaChanged();
    };
  });

  const mulInput = document.getElementById("inp-mul-val") as HTMLInputElement;
  bindFormattedNumberInput(mulInput, {
    allowNegative: true,
    allowDecimal: true,
    grouping: false,
    fallback: 0,
    onValueChange: (val) => {
      state.formula.multiply_value = val;
      void onFormulaChanged();
    },
  });

  const stepMultiply = (dir: 1 | -1) => {
    const step = state.formula.multiply_mode === "percent" ? 5 : 0.1;
    const next = Number((state.formula.multiply_value + dir * step).toFixed(2));
    state.formula.multiply_value = next;
    setFormattedInputValue(mulInput, next, { allowDecimal: true, grouping: false });
    void onFormulaChanged();
  };
  document.getElementById("btn-mul-inc")!.onclick = () => stepMultiply(1);
  document.getElementById("btn-mul-dec")!.onclick = () => stepMultiply(-1);

  document.querySelectorAll<HTMLButtonElement>("[data-mul-mode]").forEach((btn) => {
    btn.onclick = () => {
      const mode = btn.dataset.mulMode as MultiplyMode;
      if (state.formula.multiply_mode === mode) return;
      state.formula.multiply_mode = mode;
      state.formula.multiply_value = mode === "percent" ? 10 : 1.1;
      syncFormulaInputsFromState();
      void onFormulaChanged();
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-order]").forEach((btn) => {
    btn.onclick = () => {
      state.formula.order = btn.dataset.order as FormulaOrder;
      syncFormulaInputsFromState();
      void onFormulaChanged();
    };
  });

  document.getElementById("chk-round-enabled")!.addEventListener("change", (e) => {
    state.formula.rounding.enabled = (e.target as HTMLInputElement).checked;
    syncFormulaInputsFromState();
    void onFormulaChanged();
  });

  document.getElementById("sel-round-step")!.addEventListener("change", (e) => {
    state.formula.rounding.step = Number((e.target as HTMLSelectElement).value);
    void onFormulaChanged();
  });

  document.getElementById("sel-round-mode")!.addEventListener("change", (e) => {
    state.formula.rounding.mode = (e.target as HTMLSelectElement).value as RoundingMode;
    void onFormulaChanged();
  });

  document.getElementById("btn-save-preset")!.onclick = () => {
    const fixedStr = state.formula.fixed_amount
      ? `${state.formula.fixed_amount > 0 ? "+" : ""}${formatNum(state.formula.fixed_amount)} و `
      : "";
    const label =
      state.formula.multiply_mode === "percent"
        ? `${fixedStr}${state.formula.multiply_value >= 0 ? "+" : ""}${formatNum(state.formula.multiply_value, "persian", false)}٪`
        : `${fixedStr}×${formatNum(state.formula.multiply_value, "persian", false)}`;
    state.presets.push({
      id: `custom_${Date.now()}`,
      name: label,
      config: JSON.parse(JSON.stringify(state.formula)),
    });
    savePresets();
    renderPresets();
    showToast(`الگوی «${label}» ذخیره شد`);
  };

  // Appearance Controls
  document.querySelectorAll<HTMLButtonElement>("[data-digit-style]").forEach((btn) => {
    btn.onclick = () => {
      state.renderOpts.digit_style = btn.dataset.digitStyle as DigitStyle;
      document
        .querySelectorAll("[data-digit-style]")
        .forEach((b) => b.classList.toggle("active", b === btn));
      refreshAllViews();
    };
  });

  document.getElementById("chk-autofit")!.addEventListener("change", (e) => {
    state.renderOpts.auto_fit_font = (e.target as HTMLInputElement).checked;
    document.getElementById("manual-font-wrap")!.style.display = state.renderOpts.auto_fit_font
      ? "none"
      : "flex";
    schedulePreviewRender();
  });

  document.getElementById("inp-font-size")!.addEventListener("input", (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    state.renderOpts.font_size = v;
    document.getElementById("lbl-font-size")!.textContent = `${v}px`;
    schedulePreviewRender();
  });

  document.getElementById("chk-bold")!.addEventListener("change", (e) => {
    state.renderOpts.bold = (e.target as HTMLInputElement).checked;
    schedulePreviewRender();
  });

  document.getElementById("chk-shadow")!.addEventListener("change", (e) => {
    state.renderOpts.text_shadow = (e.target as HTMLInputElement).checked;
    schedulePreviewRender();
  });

  document.getElementById("chk-auto-bg")!.addEventListener("change", (e) => {
    state.renderOpts.auto_detect_bg = (e.target as HTMLInputElement).checked;
    schedulePreviewRender();
  });

  document.getElementById("inp-text-color")!.addEventListener("input", (e) => {
    const v = (e.target as HTMLInputElement).value;
    state.renderOpts.text_color = v;
    document.getElementById("txt-color-hex")!.textContent = v;
    schedulePreviewRender();
  });

  document.getElementById("inp-bg-color")!.addEventListener("input", (e) => {
    const v = (e.target as HTMLInputElement).value;
    state.renderOpts.fallback_bg_color = v;
    document.getElementById("bg-color-hex")!.textContent = v;
    schedulePreviewRender();
  });

  // Desktop Tabs & Mobile Bottom Nav Tabs
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab as AppStateModel["activeTab"]);
  });

  // Floating Canvas HUD
  document.getElementById("btn-zoom-in")!.onclick = () => canvasCtrl?.zoomBy(1.2);
  document.getElementById("btn-zoom-out")!.onclick = () => canvasCtrl?.zoomBy(0.83);
  document.getElementById("btn-zoom-fit")!.onclick = () => canvasCtrl?.fitToView();

  document.getElementById("btn-toggle-overlays")!.onclick = (e) => {
    state.showOverlays = !state.showOverlays;
    const btn = e.currentTarget as HTMLButtonElement;
    btn.classList.toggle("active", state.showOverlays);
    btn.setAttribute("aria-pressed", String(state.showOverlays));
    canvasCtrl?.setShowOverlays(state.showOverlays);
  };

  document.getElementById("btn-toggle-compare")!.onclick = () => {
    setCompareActive(!state.compareMode);
  };

  document.getElementById("inp-compare")!.addEventListener("input", (e) => {
    state.compareRatio = Number((e.target as HTMLInputElement).value) / 100;
    canvasCtrl?.setCompare(state.compareMode, state.compareRatio);
  });

  // Quick Canvas Item Inspector
  const inspectorPriceInp = document.getElementById("inspector-price") as HTMLInputElement;
  bindFormattedNumberInput(inspectorPriceInp, {
    allowNegative: false,
    allowDecimal: false,
    grouping: true,
    fallback: 0,
    onValueChange: (val) => {
      const unit = state.textOpts.currency_label.trim() || "تومان";
      document.getElementById("inspector-words")!.textContent = formatPersianMagnitude(val, unit);
    },
    onCommit: (val) => {
      const item = state.items.find((x) => x.id === state.selectedItemId);
      if (item) commitItemOverride(item, val);
    },
  });

  document.getElementById("inspector-active")!.addEventListener("change", (e) => {
    const item = state.items.find((x) => x.id === state.selectedItemId);
    if (!item) return;
    item.active = (e.target as HTMLInputElement).checked;
    pushHistory();
    refreshAllViews();
  });

  document.getElementById("btn-inspector-reset")!.onclick = () => {
    const item = state.items.find((x) => x.id === state.selectedItemId);
    if (!item) return;
    item.manual_override = null;
    pushHistory();
    refreshAllViews();
  };

  document.getElementById("btn-inspector-del")!.onclick = () => {
    if (!state.selectedItemId) return;
    state.items = state.items.filter((x) => x.id !== state.selectedItemId);
    state.selectedItemId = null;
    pushHistory();
    refreshAllViews();
  };

  document.getElementById("btn-close-inspector")!.onclick = () => {
    state.selectedItemId = null;
    renderItemInspector();
    canvasCtrl?.setData(state.analysis?.columns ?? [], state.items, null);
  };

  // Table Search, Filter & Toggle All
  document.getElementById("inp-table-search")!.addEventListener("input", (e) => {
    state.tableSearch = (e.target as HTMLInputElement).value;
    renderTableAndExports();
  });

  document.querySelectorAll<HTMLButtonElement>("[data-table-filter]").forEach((btn) => {
    btn.onclick = () => {
      state.tableFilter = btn.dataset.tableFilter as TableFilter;
      document
        .querySelectorAll("[data-table-filter]")
        .forEach((b) => b.classList.toggle("selected", b === btn));
      renderTableAndExports();
    };
  });

  document.getElementById("chk-toggle-all")!.addEventListener("change", (e) => {
    if (state.items.length === 0) return;
    const checked = (e.target as HTMLInputElement).checked;
    state.items.forEach((it) => {
      it.active = checked;
    });
    pushHistory();
    refreshAllViews();
  });

  // Save Image & Excel Buttons
  document.getElementById("btn-save-png")!.onclick = () => void saveImageFlow("png", false);
  document.getElementById("btn-save-jpg")!.onclick = () => void saveImageFlow("jpeg", false);
  document.getElementById("btn-share-img")?.addEventListener("click", () => {
    void saveImageFlow("png", true);
  });
  document.getElementById("btn-save-excel")!.onclick = () => void saveExcelFlow(false);
  document.getElementById("btn-share-excel")?.addEventListener("click", () => {
    void saveExcelFlow(true);
  });
  document.getElementById("btn-quick-excel")!.onclick = () => void saveExcelFlow(false);

  // Text Export Controls
  document.querySelectorAll<HTMLButtonElement>("[data-text-fmt]").forEach((btn) => {
    btn.onclick = () => {
      state.textOpts.format = btn.dataset.textFmt as TextExportFormat;
      document
        .querySelectorAll("[data-text-fmt]")
        .forEach((b) => b.classList.toggle("active", b === btn));
      void refreshTextExport();
    };
  });

  document.getElementById("chk-txt-all-cols")!.addEventListener("change", (e) => {
    state.textOpts.include_all_columns = (e.target as HTMLInputElement).checked;
    void refreshTextExport();
  });
  document.getElementById("chk-txt-orig")!.addEventListener("change", (e) => {
    state.textOpts.include_original_price = (e.target as HTMLInputElement).checked;
    void refreshTextExport();
  });
  document.getElementById("inp-txt-currency")!.addEventListener("input", (e) => {
    state.textOpts.currency_label = (e.target as HTMLInputElement).value;
    updateUnitBadges();
    void refreshTextExport();
  });

  document.getElementById("btn-copy-text")!.onclick = async () => {
    if (!state.textPreview.trim()) {
      showToast("متنی برای کپی وجود ندارد");
      return;
    }
    try {
      await navigator.clipboard.writeText(state.textPreview);
      showToast("متن در کلیپ‌بورد کپی شد");
    } catch {
      const box = document.getElementById("txt-preview") as HTMLTextAreaElement;
      box.select();
      document.execCommand("copy");
      showToast("متن کپی شد");
    }
  };

  document.getElementById("btn-share-text")?.addEventListener("click", () => {
    if (!state.textPreview.trim()) return;
    api.shareAndroidText(state.textPreview);
  });

  document.getElementById("btn-save-text")!.onclick = async () => {
    const ext = state.textOpts.format === "csv" ? "csv" : "txt";
    const fileName = `prices_list.${ext}`;
    if (api.isAndroid()) {
      try {
        const mime = ext === "csv" ? "text/csv" : "text/plain";
        const res = await api.saveOrShareAndroidFile(
          encodeUtf8Base64(state.textPreview),
          fileName,
          mime,
          false
        );
        showToast(`فایل متنی ذخیره شد در ${res.path}`);
      } catch (err) {
        showToast(String(err));
      }
      return;
    }
    const path = await api.pickSavePath(
      "ذخیره خروجی متنی",
      fileName,
      ext === "csv" ? "فایل CSV" : "فایل متنی",
      [ext]
    );
    if (!path) return;
    try {
      await api.saveTextFile(path, state.textPreview);
      showToast("فایل متنی ذخیره شد");
    } catch (err) {
      showToast(String(err));
    }
  };

  // Excel Export Controls
  document.getElementById("chk-xl-all-cols")!.addEventListener("change", (e) => {
    state.excelOpts.include_all_columns = (e.target as HTMLInputElement).checked;
    renderExcelPreview();
  });
  document.getElementById("chk-xl-formulas")!.addEventListener("change", (e) => {
    state.excelOpts.use_excel_formulas = (e.target as HTMLInputElement).checked;
  });
  document.getElementById("chk-xl-diff")!.addEventListener("change", (e) => {
    state.excelOpts.include_diff_column = (e.target as HTMLInputElement).checked;
    renderExcelPreview();
  });
  document.getElementById("inp-xl-sheet")!.addEventListener("input", (e) => {
    state.excelOpts.sheet_name = (e.target as HTMLInputElement).value || "لیست قیمت";
  });
  document.getElementById("inp-xl-currency")!.addEventListener("input", (e) => {
    state.excelOpts.currency_label = (e.target as HTMLInputElement).value;
    renderExcelPreview();
  });

  // Manual Box Modal (with formatted price input!)
  const modalPriceInp = document.getElementById("modal-price") as HTMLInputElement;
  bindFormattedNumberInput(modalPriceInp, {
    allowNegative: false,
    allowDecimal: false,
    grouping: true,
    fallback: NaN,
    onValueChange: () => updateManualModalPreview(),
    onCommit: () => updateManualModalPreview(),
  });

  document.getElementById("modal-cancel")!.onclick = closeManualModal;
  document.getElementById("modal-close-x")!.onclick = closeManualModal;
  document.getElementById("manual-modal")!.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeManualModal();
  });
  document.getElementById("modal-ok")!.onclick = () => void confirmManualBox();
  modalPriceInp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void confirmManualBox();
    }
  });

  // Drag & Drop anywhere on Canvas Stage
  const stage = document.getElementById("canvas-stage")!;
  const dz = document.getElementById("dropzone")!;
  stage.addEventListener("dragover", (e) => {
    e.preventDefault();
    dz.classList.add("drag-over");
  });
  stage.addEventListener("dragleave", () => dz.classList.remove("drag-over"));
  stage.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("drag-over");
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith("image/")) {
      void loadFileFromBlob(file);
    }
  });

  // Paste Image directly from Clipboard (Ctrl+V)
  window.addEventListener("paste", (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const it of items) {
      if (it.type.startsWith("image/")) {
        const file = it.getAsFile();
        if (file) {
          void loadFileFromBlob(file);
          break;
        }
      }
    }
  });

  // Keyboard Shortcuts (respecting active text inputs!)
  window.addEventListener("keydown", (e) => {
    const activeTag = document.activeElement?.tagName;
    const isTyping = activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT";

    if (!isTyping && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      document.getElementById("btn-undo")?.click();
    } else if (!isTyping && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      document.getElementById("btn-redo")?.click();
    } else if (e.key === "Escape") {
      setCanvasMode("inspect");
      closeManualModal();
      closeUpdateModal();
      document.getElementById("source-modal")?.classList.remove("open");
      if (state.sheetOpen) setSheetOpen(false);
      if (state.selectedItemId) {
        state.selectedItemId = null;
        renderItemInspector();
        canvasCtrl?.setData(state.analysis?.columns ?? [], state.items, null);
      }
    }
  });
}

async function bootstrap() {
  mountShell();
  initSavedTheme();
  renderPresets();
  syncFormulaInputsFromState();
  updateUnitBadges();
  renderTableAndExports();
  bindUIEvents();
  void initUpdaterUI({ showToast });

  try {
    const status = await api.checkOcrStatus();
    state.ocrStatus = status;
    const dot = document.getElementById("ocr-dot")!;
    const msg = document.getElementById("ocr-msg")!;
    dot.classList.toggle("ok", status.available);
    msg.textContent = status.available ? `OCR: ${status.message}` : "Tesseract یافت نشد";
  } catch (err) {
    const msg = document.getElementById("ocr-msg");
    if (msg) msg.textContent = "حالت پیش‌نمایش";
    console.error(err);
  }
}

void bootstrap();
