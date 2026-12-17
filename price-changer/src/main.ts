import "./styles.css";
import { api, encodeUtf8Base64 } from "./api";
import { ImageCanvasController, type CanvasMode } from "./canvas";
import {
  applyFormulaPreview,
  escapeHtml,
  formatNum,
  parseLocalizedNumber,
} from "./format";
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
    name: "+۲۰٪ (رُند ۱۰۰۰)",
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
  const analyzeBtn = document.getElementById("btn-analyze") as HTMLButtonElement | null;
  if (analyzeBtn) {
    analyzeBtn.disabled = busy || !state.imageInfo;
    analyzeBtn.textContent = busy ? "⏳ در حال تحلیل..." : "✨ تحلیل هوشمند جدول";
  }
}

function mountShell() {
  const app = document.getElementById("app")!;
  app.innerHTML = `
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <div class="brand-logo">٪</div>
        <div>
          <h1>ویرایشگر هوشمند جدول قیمت</h1>
          <small>هسته Rust + Tauri v2 · خروجی تصویر، متن و اکسل</small>
        </div>
      </div>

      <div class="toolbar-group">
        ${api.isAndroid() ? `<button id="btn-camera" class="btn btn-primary">📷 دوربین</button>` : ""}
        <button id="btn-open" class="btn ${api.isAndroid() ? "" : "btn-primary"}">${api.isAndroid() ? "🖼️ گالری" : "📂 باز کردن تصویر"}</button>
        <button id="btn-sample" class="btn">🧪 جدول نمونه</button>
        <button id="btn-analyze" class="btn btn-accent-soft" disabled>✨ تحلیل هوشمند جدول</button>
        <button id="btn-toggle-sidebar" class="btn mobile-only">⚙️ تنظیمات</button>
        <button id="btn-mode-ocr" class="btn" title="انتخاب ناحیه دلخواه برای OCR">🔍 ناحیه OCR</button>
        <button id="btn-mode-manual" class="btn" title="افزودن باکس قیمت دستی">➕ باکس دستی</button>
        <button id="btn-undo" class="btn btn-sm" disabled title="بازگشت (Ctrl+Z)">↶</button>
        <button id="btn-redo" class="btn btn-sm" disabled title="جلو (Ctrl+Y)">↷</button>
        <button id="btn-theme" class="btn btn-sm" title="تغییر تم تاریک/روشن">🌗</button>
        <div id="ocr-pill" class="status-pill">
          <span id="ocr-dot" class="status-dot"></span>
          <span id="ocr-msg">در حال بررسی OCR...</span>
        </div>
      </div>
    </header>

    <div class="workspace">
      <aside class="sidebar">
        <!-- Formula Card -->
        <section class="card">
          <div class="card-title">
            <span>🧮 فرمول محاسبه قیمت</span>
            <button id="btn-save-preset" class="btn btn-sm">💾 ذخیره الگو</button>
          </div>

          <div class="preset-chips" id="preset-chips"></div>

          <div class="field">
            <label><span>مبلغ ثابت (مثبت یا منفی)</span><span>+ / -</span></label>
            <input id="inp-fixed" class="input ltr-input" type="text" value="0" placeholder="مثلاً 50000" />
          </div>

          <div class="field">
            <label><span>نوع ضرب دوم</span></label>
            <div class="segmented">
              <button class="seg-btn active" data-mul-mode="percent">درصد (٪)</button>
              <button class="seg-btn" data-mul-mode="multiplier">ضریب عددی (×)</button>
            </div>
          </div>

          <div class="field">
            <label><span id="lbl-mul-value">درصد تغییر (مثلاً 15 برای +۱۵٪)</span></label>
            <input id="inp-mul-val" class="input ltr-input" type="text" value="10" />
          </div>

          <div class="field">
            <label><span>ترتیب اعمال محاسبه</span></label>
            <div class="segmented">
              <button class="seg-btn active" data-order="add_then_multiply">(قیمت + ثابت) ×</button>
              <button class="seg-btn" data-order="multiply_then_add">(قیمت ×) + ثابت</button>
            </div>
          </div>

          <label class="toggle-row">
            <span>رُند کردن خودکار قیمت نهایی (اختیاری)</span>
            <input id="chk-round-enabled" type="checkbox" />
          </label>

          <div id="round-controls" class="row-2" style="display:none;">
            <div class="field">
              <label><span>مضرب رُند</span></label>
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
              <label><span>جهت رُند</span></label>
              <select id="sel-round-mode" class="select">
                <option value="nearest" selected>نزدیک‌ترین</option>
                <option value="up">رو به بالا</option>
                <option value="down">رو به پایین</option>
              </select>
            </div>
          </div>

          <div class="formula-preview" id="formula-preview"></div>
        </section>

        <!-- Columns Card -->
        <section class="card" id="columns-card" style="display:none;">
          <div class="card-title">
            <span>📊 ستون‌های تشخیص‌داده‌شده</span>
            <small style="color:var(--text-muted)">کلیک برای تغییر ستون قیمت</small>
          </div>
          <div class="column-chips" id="column-chips"></div>
        </section>

        <!-- Image Appearance Card -->
        <section class="card">
          <div class="card-title"><span>🎨 تنظیمات تصویر خروجی</span></div>

          <div class="field">
            <label><span>سبک ارقام روی تصویر</span></label>
            <div class="segmented tri">
              <button class="seg-btn active" data-digit-style="auto">خودکار</button>
              <button class="seg-btn" data-digit-style="persian">فارسی (۱۲۳)</button>
              <button class="seg-btn" data-digit-style="english">انگلیسی (123)</button>
            </div>
          </div>

          <label class="toggle-row">
            <span>تطبیق خودکار اندازه فونت با کادر سلول</span>
            <input id="chk-autofit" type="checkbox" checked />
          </label>

          <div id="manual-font-wrap" class="field" style="display:none;">
            <label><span>اندازه فونت دستی</span><span id="lbl-font-size">24px</span></label>
            <input id="inp-font-size" type="range" min="10" max="80" value="24" />
          </div>

          <div class="row-2">
            <label class="toggle-row">
              <span>فونت ضخیم (Bold)</span>
              <input id="chk-bold" type="checkbox" checked />
            </label>
            <label class="toggle-row">
              <span>سایه متن</span>
              <input id="chk-shadow" type="checkbox" />
            </label>
          </div>

          <label class="toggle-row">
            <span>تشخیص خودکار رنگ پس‌زمینه هر سلول</span>
            <input id="chk-auto-bg" type="checkbox" checked />
          </label>

          <div class="row-2">
            <div class="field">
              <label><span>رنگ متن</span></label>
              <div class="color-row">
                <input id="inp-text-color" type="color" value="#111827" />
                <span id="txt-color-hex">#111827</span>
              </div>
            </div>
            <div class="field">
              <label><span>پس‌زمینه جایگزین</span></label>
              <div class="color-row">
                <input id="inp-bg-color" type="color" value="#ffffff" />
                <span id="bg-color-hex">#ffffff</span>
              </div>
            </div>
          </div>

          <div class="row-2">
            <button id="btn-save-png" class="btn btn-primary" disabled>💾 ذخیره PNG</button>
            <button id="btn-save-jpg" class="btn" disabled>🖼️ ذخیره JPG</button>
          </div>
          ${api.isAndroid() ? `<button id="btn-share-img" class="btn btn-accent-soft" disabled>📤 اشتراک‌گذاری تصویر</button>` : ""}
        </section>
      </aside>

      <main class="main-area">
        <div class="tabs-bar">
          <div class="tabs">
            <button class="tab-btn active" data-tab="canvas">🖼️ تصویر و مقایسه</button>
            <button class="tab-btn" data-tab="table">📋 جدول قیمت‌ها (<span id="badge-count">۰</span>)</button>
            <button class="tab-btn" data-tab="text">📝 خروجی متن</button>
            <button class="tab-btn" data-tab="excel">📊 خروجی اکسل (.xlsx)</button>
          </div>
          <div class="toolbar-group" style="padding-bottom:6px;">
            <button id="btn-quick-excel" class="btn btn-sm btn-primary" disabled>⬇️ ذخیره سریع اکسل</button>
          </div>
        </div>

        <!-- TAB 1: CANVAS -->
        <div id="tab-canvas" class="tab-panel active">
          <div class="canvas-controls">
            <div class="toolbar-group">
              <button id="btn-zoom-in" class="btn btn-sm">🔍 +</button>
              <button id="btn-zoom-out" class="btn btn-sm">🔍 -</button>
              <button id="btn-zoom-fit" class="btn btn-sm">⤢ متناسب</button>
              <label class="toggle-row" style="margin-right:6px;">
                <input id="chk-overlays" type="checkbox" checked />
                <span>نمایش کادرها</span>
              </label>
            </div>
            <div class="toolbar-group">
              <label class="toggle-row">
                <input id="chk-compare" type="checkbox" />
                <span>مقایسه قبل / بعد</span>
              </label>
              <div id="compare-wrap" class="compare-slider-wrap" style="display:none;">
                <span>جدید</span>
                <input id="inp-compare" type="range" min="0" max="100" value="50" />
                <span>اصلی</span>
              </div>
            </div>
          </div>

          <div class="canvas-stage" id="canvas-stage">
            <canvas id="editor-canvas"></canvas>
            <div class="empty-dropzone" id="dropzone">
              <h2>تصویر جدول قیمت را اینجا رها کنید</h2>
              <p>
                می‌توانید فایل تصویر را بکشید و رها کنید، با <strong>Ctrl+V</strong> از کلیپ‌بورد بچسبانید،
                از سیستم باز کنید یا برای آزمایش فوری روی «جدول نمونه» کلیک کنید.
              </p>
              <div class="toolbar-group">
                ${api.isAndroid() ? `<button id="btn-drop-camera" class="btn btn-primary">📷 عکس با دوربین</button>` : ""}
                <button id="btn-drop-open" class="btn ${api.isAndroid() ? "" : "btn-primary"}">${api.isAndroid() ? "🖼️ انتخاب از گالری" : "📂 انتخاب تصویر از سیستم"}</button>
                <button id="btn-drop-sample" class="btn">🧪 ساخت جدول نمونه برای تست</button>
              </div>
            </div>
          </div>
        </div>

        <!-- TAB 2: TABLE EDITOR -->
        <div id="tab-table" class="tab-panel">
          <div class="table-wrap">
            <div class="summary-strip" id="summary-strip"></div>
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:44px">فعال</th>
                  <th style="width:52px">ردیف</th>
                  <th>شرح / سایر ستون‌ها</th>
                  <th>قیمت قبلی</th>
                  <th>قیمت جدید (قابل ویرایش)</th>
                  <th>اختلاف</th>
                  <th style="width:76px">عملیات</th>
                </tr>
              </thead>
              <tbody id="table-body">
                <tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:32px;">هنوز قیمتی شناسایی نشده است.</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <!-- TAB 3: TEXT EXPORT -->
        <div id="tab-text" class="tab-panel">
          <div class="export-pane">
            <div class="export-options-bar">
              <div class="segmented tri" style="width:280px;">
                <button class="seg-btn active" data-text-fmt="chat_list">لیست چت</button>
                <button class="seg-btn" data-text-fmt="table">جدول متنی</button>
                <button class="seg-btn" data-text-fmt="csv">CSV</button>
              </div>
              <label class="toggle-row">
                <input id="chk-txt-all-cols" type="checkbox" checked />
                <span>شامل همه ستون‌ها</span>
              </label>
              <label class="toggle-row">
                <input id="chk-txt-orig" type="checkbox" checked />
                <span>نمایش قیمت قبلی</span>
              </label>
              <input id="inp-txt-currency" class="input" style="width:110px" value="تومان" placeholder="واحد پول" />
              <div class="toolbar-group" style="margin-right:auto;">
                <button id="btn-copy-text" class="btn btn-primary">📋 کپی متن</button>
                ${api.isAndroid() ? `<button id="btn-share-text" class="btn btn-accent-soft">📤 اشتراک متن</button>` : ""}
                <button id="btn-save-text" class="btn">💾 ذخیره فایل</button>
              </div>
            </div>
            <textarea id="txt-preview" class="text-preview-box" readonly></textarea>
          </div>
        </div>

        <!-- TAB 4: EXCEL EXPORT -->
        <div id="tab-excel" class="tab-panel">
          <div class="export-pane">
            <div class="export-options-bar">
              <label class="toggle-row">
                <input id="chk-xl-all-cols" type="checkbox" checked />
                <span>آوردن همه ستون‌های جدول در اکسل (اختیاری)</span>
              </label>
              <label class="toggle-row">
                <input id="chk-xl-formulas" type="checkbox" checked />
                <span>فرمول زنده اکسل (محاسبه خودکار داخل Excel)</span>
              </label>
              <label class="toggle-row">
                <input id="chk-xl-diff" type="checkbox" checked />
                <span>ستون اختلاف قیمت</span>
              </label>
              <input id="inp-xl-sheet" class="input" style="width:140px" value="لیست قیمت" placeholder="نام شیت" />
              <input id="inp-xl-currency" class="input" style="width:105px" value="تومان" placeholder="واحد" />
              <div class="toolbar-group" style="margin-right:auto;">
                <button id="btn-save-excel" class="btn btn-primary" disabled>📊 ذخیره فایل اکسل (.xlsx)</button>
                ${api.isAndroid() ? `<button id="btn-share-excel" class="btn btn-accent-soft" disabled>📤 اشتراک اکسل</button>` : ""}
              </div>
            </div>
            <div class="card" style="flex:1;overflow:auto;">
              <div class="card-title"><span>پیش‌نمایش ساختار شیت اکسل (راست‌به‌چپ RTL)</span></div>
              <div id="excel-preview-table"></div>
            </div>
          </div>
        </div>
      </main>
    </div>

    <footer class="statusbar">
      <span id="status-text">آماده — یک تصویر جدول باز کنید یا رها کنید</span>
      <span id="meta-text">Tauri v2 + Rust</span>
    </footer>
  </div>

  <!-- Manual Price Modal -->
  <div id="manual-modal" class="modal-backdrop">
    <div class="modal-box">
      <h3>افزودن قیمت دستی در باکس انتخابی</h3>
      <div class="field">
        <label><span>عنوان / نام کالا (اختیاری)</span></label>
        <input id="modal-label" class="input" type="text" placeholder="مثلاً: کالای جدید" />
      </div>
      <div class="field">
        <label><span>قیمت اصلی (فارسی یا انگلیسی)</span></label>
        <input id="modal-price" class="input ltr-input" type="text" placeholder="مثلاً 250000" />
      </div>
      <div class="toolbar-group" style="justify-content:flex-end;">
        <button id="modal-cancel" class="btn">انصراف</button>
        <button id="modal-ok" class="btn btn-primary">افزودن</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast"></div>
  `;
}

function renderPresets() {
  const wrap = document.getElementById("preset-chips")!;
  wrap.innerHTML = state.presets
    .map(
      (p) =>
        `<button class="chip" data-preset-id="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>`
    )
    .join("");
  wrap.querySelectorAll<HTMLButtonElement>(".chip").forEach((btn) => {
    btn.onclick = () => {
      const found = state.presets.find((p) => p.id === btn.dataset.presetId);
      if (!found) return;
      state.formula = JSON.parse(JSON.stringify(found.config));
      syncFormulaInputsFromState();
      void onFormulaChanged();
      showToast(`الگوی «${found.name}» اعمال شد`);
    };
  });
}

function syncFormulaInputsFromState() {
  (document.getElementById("inp-fixed") as HTMLInputElement).value = String(
    state.formula.fixed_amount
  );
  (document.getElementById("inp-mul-val") as HTMLInputElement).value = String(
    state.formula.multiply_value
  );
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
  lbl.textContent =
    state.formula.multiply_mode === "percent"
      ? "درصد تغییر (مثلاً 15 برای +۱۵٪)"
      : "ضریب عددی (مثلاً 1.2 برای ضرب در ۱.۲)";
  updateFormulaPreviewBox();
}

function updateFormulaPreviewBox() {
  const sampleOrig = 100_000;
  const sampleNew = applyFormulaPreview(sampleOrig, state.formula);
  const box = document.getElementById("formula-preview")!;
  const mulDesc =
    state.formula.multiply_mode === "percent"
      ? `${formatNum(state.formula.multiply_value, "persian", false)}٪`
      : `× ${state.formula.multiply_value}`;
  const orderText =
    state.formula.order === "add_then_multiply"
      ? `(قیمت + ${formatNum(state.formula.fixed_amount)}) با ${mulDesc}`
      : `(قیمت با ${mulDesc}) + ${formatNum(state.formula.fixed_amount)}`;
  const roundText = state.formula.rounding.enabled
    ? ` | رُند به ${formatNum(state.formula.rounding.step)}`
    : "";
  box.innerHTML = `
    <div><strong>فرمول فعال:</strong> ${escapeHtml(orderText + roundText)}</div>
    <div>مثال: <strong>${formatNum(sampleOrig)}</strong> ← <strong style="color:var(--success)">${formatNum(sampleNew)}</strong></div>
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
  // Display columns right-to-left matching Persian tables
  const ordered = [...cols].reverse();
  wrap.innerHTML = ordered
    .map(
      (c) => `
      <button class="chip ${c.is_price_column ? "selected" : ""}" data-col="${c.index}">
        <span>${escapeHtml(c.header_text)}</span>
        <small>(${formatNum(c.numeric_count, "persian", false)} عدد)</small>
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

function renderTableAndExports() {
  const activeItems = state.items.filter((i) => i.active);
  const badge = document.getElementById("badge-count");
  if (badge) badge.textContent = formatNum(activeItems.length, "persian", false);

  const hasItems = state.items.length > 0;
  (["btn-save-png", "btn-save-jpg", "btn-share-img", "btn-save-excel", "btn-share-excel", "btn-quick-excel"] as const).forEach(
    (id) => {
      const b = document.getElementById(id) as HTMLButtonElement | null;
      if (b) b.disabled = !hasItems || !state.imageInfo;
    }
  );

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
    <div class="stat-box"><small>تعداد ردیف فعال</small><strong>${formatNum(activeItems.length, "persian", false)} از ${formatNum(state.items.length, "persian", false)}</strong></div>
    <div class="stat-box"><small>جمع قیمت قبلی</small><strong>${formatNum(sumOld)}</strong></div>
    <div class="stat-box"><small>جمع قیمت جدید</small><strong style="color:var(--success)">${formatNum(sumNew)}</strong></div>
    <div class="stat-box"><small>اختلاف کل</small><strong style="color:${diff >= 0 ? "var(--accent)" : "var(--danger)"}">${diff >= 0 ? "+" : ""}${formatNum(diff)} (${pct.toFixed(1)}٪)</strong></div>
  `;

  // Table rows
  const tbody = document.getElementById("table-body")!;
  if (state.items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:32px;">هنوز قیمتی شناسایی نشده است. روی «تحلیل هوشمند جدول» کلیک کنید یا باکس دستی بکشید.</td></tr>`;
  } else {
    tbody.innerHTML = state.items
      .map((item, i) => {
        const eff = item.manual_override ?? item.calculated_price;
        const delta = eff - item.original_price;
        const isManual = item.manual_override !== null;
        return `
        <tr class="${item.active ? "" : "inactive-row"}" data-id="${escapeHtml(item.id)}">
          <td><input type="checkbox" class="row-toggle" ${item.active ? "checked" : ""} /></td>
          <td>${formatNum(i + 1, "persian", false)}</td>
          <td>${escapeHtml(item.label)}</td>
          <td style="direction:ltr;text-align:center">${formatNum(item.original_price, state.renderOpts.digit_style, true, item.prefer_persian_digits)}</td>
          <td style="text-align:center">
            <input class="inline-price-input ${isManual ? "price-cell-override" : "price-cell-new"}"
              type="text" value="${Math.round(eff)}" title="برای تغییر دستی این ردیف عدد را ویرایش کنید" />
          </td>
          <td style="direction:ltr;text-align:center;color:${delta >= 0 ? "var(--accent)" : "var(--danger)"}">
            ${delta >= 0 ? "+" : ""}${formatNum(delta)}
          </td>
          <td>
            ${isManual ? `<button class="btn btn-sm row-reset" title="بازگشت به فرمول">↺</button>` : ""}
            <button class="btn btn-sm btn-danger row-del" title="حذف ردیف">🗑️</button>
          </td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll<HTMLTableRowElement>("tr[data-id]").forEach((tr) => {
      const id = tr.dataset.id!;
      const item = state.items.find((x) => x.id === id);
      if (!item) return;

      tr.querySelector<HTMLInputElement>(".row-toggle")!.onchange = (e) => {
        item.active = (e.target as HTMLInputElement).checked;
        pushHistory();
        refreshAllViews();
      };

      const inp = tr.querySelector<HTMLInputElement>(".inline-price-input")!;
      inp.onchange = () => {
        const v = parseLocalizedNumber(inp.value, item.calculated_price);
        item.manual_override = v;
        pushHistory();
        refreshAllViews();
      };

      const resetBtn = tr.querySelector<HTMLButtonElement>(".row-reset");
      if (resetBtn) {
        resetBtn.onclick = () => {
          item.manual_override = null;
          pushHistory();
          refreshAllViews();
        };
      }

      tr.querySelector<HTMLButtonElement>(".row-del")!.onclick = () => {
        state.items = state.items.filter((x) => x.id !== id);
        pushHistory();
        refreshAllViews();
      };
    });
  }

  // Excel preview table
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
      const tds: string[] = [`<td>${formatNum(idx + 1, "persian", false)}</td>`];
      if (state.excelOpts.include_all_columns) {
        if (extraCols.length > 0) {
          extraCols.forEach((c) =>
            tds.push(`<td>${escapeHtml(item.row_cells[c.index] ?? "")}</td>`)
          );
        } else {
          tds.push(`<td>${escapeHtml(item.label)}</td>`);
        }
      }
      tds.push(`<td style="direction:ltr;text-align:center">${formatNum(item.original_price)}</td>`);
      tds.push(`<td class="price-cell-new" style="direction:ltr;text-align:center">${formatNum(eff)}</td>`);
      if (state.excelOpts.include_diff_column) {
        tds.push(`<td style="direction:ltr;text-align:center">${formatNum(eff - item.original_price)}</td>`);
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
  if (state.items.length === 0) return;
  state.items = await api.recalculatePrices(state.items, state.formula);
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
  (document.getElementById("btn-analyze") as HTMLButtonElement).disabled = false;
  document.getElementById("meta-text")!.textContent = `${info.filename} · ${info.width}×${info.height}px`;
  setStatus(`تصویر «${info.filename}» بارگذاری شد — برای تشخیص خودکار ستون قیمت روی «تحلیل هوشمند جدول» کلیک کنید`);

  await canvasCtrl?.setOriginalImage(info.data_url);
  refreshAllViews();
}

async function runAnalysis(roi: BBox | null) {
  if (!state.imageInfo) {
    showToast("ابتدا یک تصویر بارگذاری کنید");
    return;
  }
  setBusy(true, roi ? "در حال اجرای OCR روی ناحیه انتخابی..." : "در حال تشخیص جدول و ستون قیمت با OCR فارسی/انگلیسی...");
  try {
    const res = await api.analyzeImage(roi, state.formula, state.preprocess, null);
    state.analysis = res;
    state.items = res.items;
    pushHistory();
    refreshAllViews();

    const colName =
      res.detected_price_col !== null
        ? res.columns[res.detected_price_col]?.header_text ?? ""
        : "";
    if (res.items.length > 0) {
      showToast(`${formatNum(res.items.length, "persian", false)} قیمت در ستون «${colName}» شناسایی شد`);
      setStatus(`تشخیص موفق: ${res.columns.length} ستون و ${res.items.length} قیمت شناسایی شد (ستون قیمت: ${colName})`);
    } else {
      showToast("قیمتی در تصویر پیدا نشد — ناحیه ستون قیمت را دستی انتخاب کنید");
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
    pushHistory();
    refreshAllViews();
    const colName = res.columns[colIndex]?.header_text ?? `ستون ${colIndex + 1}`;
    showToast(`ستون قیمت به «${colName}» تغییر یافت (${res.items.length} مورد)`);
  } catch (err) {
    showToast(String(err));
  }
}

function setCanvasMode(mode: CanvasMode) {
  state.canvasMode = mode;
  canvasCtrl?.setMode(mode);
  document.getElementById("btn-mode-ocr")?.classList.toggle("active-mode", mode === "ocr_region");
  document.getElementById("btn-mode-manual")?.classList.toggle("active-mode", mode === "manual_box");
  if (mode === "ocr_region") {
    setStatus("ناحیه دلخواه را با ماوس روی تصویر بکشید تا OCR اجرا شود...");
  } else if (mode === "manual_box") {
    setStatus("باکس قیمت دستی را با ماوس روی تصویر بکشید...");
  }
}

function openManualModal(bbox: BBox) {
  pendingManualBox = bbox;
  (document.getElementById("modal-label") as HTMLInputElement).value = "";
  const pInp = document.getElementById("modal-price") as HTMLInputElement;
  pInp.value = "";
  document.getElementById("manual-modal")!.classList.add("open");
  pInp.focus();
}

async function confirmManualBox() {
  if (!pendingManualBox) return;
  const label = (document.getElementById("modal-label") as HTMLInputElement).value.trim();
  const rawPrice = (document.getElementById("modal-price") as HTMLInputElement).value.trim();
  const price = parseLocalizedNumber(rawPrice, NaN);
  if (!Number.isFinite(price) || price <= 0) {
    showToast("لطفاً یک عدد معتبر وارد کنید");
    return;
  }

  const bbox = pendingManualBox;
  pendingManualBox = null;
  document.getElementById("manual-modal")!.classList.remove("open");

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
    label: label || `آیتم دستی ${state.items.length + 1}`,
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
    showToast(`تصویر با موفقیت ذخیره شد (${Math.round(res.bytes_written / 1024)} KB)`);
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

  const path = await api.pickSavePath(
    "ذخیره خروجی اکسل",
    fileName,
    "فایل اکسل (XLSX)",
    ["xlsx"]
  );
  if (!path) return;
  try {
    const res = await api.saveExcelFile(
      path,
      state.analysis?.columns ?? [],
      state.items,
      state.formula,
      state.excelOpts
    );
    showToast(`فایل اکسل با موفقیت ذخیره شد (${Math.round(res.bytes_written / 1024)} KB)`);
    setStatus(`فایل اکسل ذخیره شد: ${res.path}`);
  } catch (err) {
    showToast(`خطا در ذخیره اکسل: ${err}`);
  }
}

function bindUIEvents() {
  const canvasEl = document.getElementById("editor-canvas") as HTMLCanvasElement;
  canvasCtrl = new ImageCanvasController(canvasEl, {
    onSelectItem: (item) => {
      state.selectedItemId = item.id;
      showToast(`${item.label} | ${formatNum(item.original_price)} ← ${formatNum(item.manual_override ?? item.calculated_price)}`);
    },
    onSelectColumn: (colIdx) => void switchPriceColumn(colIdx),
    onRegionSelected: (bbox) => void runAnalysis(bbox),
    onManualBoxDrawn: (bbox) => openManualModal(bbox),
  });

  // Topbar actions
  const cameraAction = async () => {
    try {
      const pic = await api.captureCameraAndroid();
      if (!pic) return;
      const info = await api.loadImageFromBytes(pic.base64, pic.filename);
      await handleImageLoaded(info);
    } catch (err) {
      showToast(String(err));
    }
  };
  const camBtn = document.getElementById("btn-camera");
  if (camBtn) camBtn.onclick = cameraAction;
  const dropCamBtn = document.getElementById("btn-drop-camera");
  if (dropCamBtn) dropCamBtn.onclick = cameraAction;

  const openAction = async () => {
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
  document.getElementById("btn-open")!.onclick = openAction;
  document.getElementById("btn-drop-open")!.onclick = openAction;

  const sidebarToggle = document.getElementById("btn-toggle-sidebar");
  if (sidebarToggle) {
    sidebarToggle.onclick = () => {
      document.querySelector(".sidebar")?.classList.toggle("collapsed");
      window.setTimeout(() => canvasCtrl?.fitToView(), 60);
    };
  }

  const sampleAction = async () => {
    try {
      const info = await api.generateSampleTable();
      await handleImageLoaded(info);
      await runAnalysis(null);
    } catch (err) {
      showToast(String(err));
    }
  };
  document.getElementById("btn-sample")!.onclick = sampleAction;
  document.getElementById("btn-drop-sample")!.onclick = sampleAction;

  document.getElementById("btn-analyze")!.onclick = () => void runAnalysis(null);
  document.getElementById("btn-mode-ocr")!.onclick = () =>
    setCanvasMode(state.canvasMode === "ocr_region" ? "inspect" : "ocr_region");
  document.getElementById("btn-mode-manual")!.onclick = () =>
    setCanvasMode(state.canvasMode === "manual_box" ? "inspect" : "manual_box");

  document.getElementById("btn-undo")!.onclick = () => {
    if (state.historyIdx > 0) {
      state.historyIdx--;
      state.items = JSON.parse(JSON.stringify(state.history[state.historyIdx]));
      updateHistoryButtons();
      refreshAllViews();
    }
  };
  document.getElementById("btn-redo")!.onclick = () => {
    if (state.historyIdx < state.history.length - 1) {
      state.historyIdx++;
      state.items = JSON.parse(JSON.stringify(state.history[state.historyIdx]));
      updateHistoryButtons();
      refreshAllViews();
    }
  };

  document.getElementById("btn-theme")!.onclick = () => {
    const html = document.documentElement;
    html.dataset.theme = html.dataset.theme === "dark" ? "light" : "dark";
  };

  // Formula controls
  document.getElementById("inp-fixed")!.addEventListener("input", (e) => {
    state.formula.fixed_amount = parseLocalizedNumber((e.target as HTMLInputElement).value, 0);
    void onFormulaChanged();
  });

  document.getElementById("inp-mul-val")!.addEventListener("input", (e) => {
    state.formula.multiply_value = parseLocalizedNumber(
      (e.target as HTMLInputElement).value,
      state.formula.multiply_mode === "percent" ? 0 : 1
    );
    void onFormulaChanged();
  });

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
    const label =
      state.formula.multiply_mode === "percent"
        ? `${state.formula.fixed_amount ? `+${formatNum(state.formula.fixed_amount)} و ` : ""}${state.formula.multiply_value}٪`
        : `${state.formula.fixed_amount ? `+${formatNum(state.formula.fixed_amount)} و ` : ""}×${state.formula.multiply_value}`;
    state.presets.push({
      id: `custom_${Date.now()}`,
      name: label,
      config: JSON.parse(JSON.stringify(state.formula)),
    });
    savePresets();
    renderPresets();
    showToast(`الگوی «${label}» ذخیره شد`);
  };

  // Appearance controls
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

  // Tabs
  document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((btn) => {
    btn.onclick = () => {
      const tab = btn.dataset.tab as AppStateModel["activeTab"];
      state.activeTab = tab;
      document
        .querySelectorAll(".tab-btn")
        .forEach((b) => b.classList.toggle("active", b === btn));
      document
        .querySelectorAll(".tab-panel")
        .forEach((p) => p.classList.toggle("active", p.id === `tab-${tab}`));
      if (tab === "canvas") {
        window.requestAnimationFrame(() => canvasCtrl?.draw());
      } else if (tab === "text") {
        void refreshTextExport();
      }
    };
  });

  // Canvas toolbar
  document.getElementById("btn-zoom-in")!.onclick = () => canvasCtrl?.zoomBy(1.2);
  document.getElementById("btn-zoom-out")!.onclick = () => canvasCtrl?.zoomBy(0.83);
  document.getElementById("btn-zoom-fit")!.onclick = () => canvasCtrl?.fitToView();

  document.getElementById("chk-overlays")!.addEventListener("change", (e) => {
    state.showOverlays = (e.target as HTMLInputElement).checked;
    canvasCtrl?.setShowOverlays(state.showOverlays);
  });

  document.getElementById("chk-compare")!.addEventListener("change", (e) => {
    state.compareMode = (e.target as HTMLInputElement).checked;
    document.getElementById("compare-wrap")!.style.display = state.compareMode ? "flex" : "none";
    canvasCtrl?.setCompare(state.compareMode, state.compareRatio);
  });

  document.getElementById("inp-compare")!.addEventListener("input", (e) => {
    state.compareRatio = Number((e.target as HTMLInputElement).value) / 100;
    canvasCtrl?.setCompare(state.compareMode, state.compareRatio);
  });

  // Save image & Excel buttons
  document.getElementById("btn-save-png")!.onclick = () => void saveImageFlow("png", false);
  document.getElementById("btn-save-jpg")!.onclick = () => void saveImageFlow("jpeg", false);
  const shareImgBtn = document.getElementById("btn-share-img");
  if (shareImgBtn) shareImgBtn.onclick = () => void saveImageFlow("png", true);
  document.getElementById("btn-save-excel")!.onclick = () => void saveExcelFlow(false);
  const shareExcelBtn = document.getElementById("btn-share-excel");
  if (shareExcelBtn) shareExcelBtn.onclick = () => void saveExcelFlow(true);
  document.getElementById("btn-quick-excel")!.onclick = () => void saveExcelFlow(false);

  // Text export controls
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
    void refreshTextExport();
  });

  document.getElementById("btn-copy-text")!.onclick = async () => {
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

  const shareTxtBtn = document.getElementById("btn-share-text");
  if (shareTxtBtn) {
    shareTxtBtn.onclick = () => {
      if (!state.textPreview.trim()) return;
      api.shareAndroidText(state.textPreview);
    };
  }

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

  // Excel export toggles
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

  // Manual box modal
  document.getElementById("modal-cancel")!.onclick = () => {
    pendingManualBox = null;
    document.getElementById("manual-modal")!.classList.remove("open");
  };
  document.getElementById("modal-ok")!.onclick = () => void confirmManualBox();
  document.getElementById("modal-price")!.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void confirmManualBox();
  });

  // Drag & Drop anywhere on canvas stage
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

  // Paste image directly from Clipboard (Ctrl+V)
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

  // Keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      document.getElementById("btn-undo")?.click();
    } else if (e.ctrlKey && e.key.toLowerCase() === "y") {
      e.preventDefault();
      document.getElementById("btn-redo")?.click();
    } else if (e.key === "Escape") {
      setCanvasMode("inspect");
      document.getElementById("manual-modal")?.classList.remove("open");
    }
  });
}

async function bootstrap() {
  mountShell();
  renderPresets();
  syncFormulaInputsFromState();
  bindUIEvents();

  try {
    const status = await api.checkOcrStatus();
    state.ocrStatus = status;
    const dot = document.getElementById("ocr-dot")!;
    const msg = document.getElementById("ocr-msg")!;
    dot.classList.toggle("ok", status.available);
    msg.textContent = status.available
      ? `OCR: ${status.message}`
      : "Tesseract یافت نشد";
  } catch (err) {
    document.getElementById("ocr-msg")!.textContent = "خطا در بررسی OCR";
    console.error(err);
  }
}

void bootstrap();
