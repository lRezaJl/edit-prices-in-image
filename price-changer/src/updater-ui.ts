import { api } from "./api";
import { toPersianDigits } from "./format";
import { icons } from "./icons";
import type { AppVersionInfo, UpdateCheckResult, UpdateProgressEvent } from "./types";

const AUTO_CHECK_KEY = "price_changer_auto_update_v1";
const SKIPPED_VERSION_KEY = "price_changer_skipped_update_v1";

type UpdaterPhase =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "verifying"
  | "installing"
  | "needs_permission"
  | "restarting"
  | "error";

interface UpdaterUIHooks {
  showToast: (msg: string) => void;
}

let versionInfo: AppVersionInfo = {
  version: "2.0.0",
  platform: api.isAndroid() ? "android" : "windows",
  arch: "",
  repo: "lRezaJl/edit-prices-in-image",
  install_mode: api.isAndroid() ? "android" : "portable",
};

let phase: UpdaterPhase = "idle";
let latestCheck: UpdateCheckResult | null = null;
let lastError = "";
let progress: UpdateProgressEvent | null = null;
let hasPendingApk = false;
let hooksRef: UpdaterUIHooks = { showToast: () => {} };

function readAutoCheckPref(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_CHECK_KEY);
    return raw === null ? true : raw === "1";
  } catch {
    return true;
  }
}

function writeAutoCheckPref(enabled: boolean) {
  try {
    localStorage.setItem(AUTO_CHECK_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage quota issues
  }
}

function readSkippedVersion(): string {
  try {
    return localStorage.getItem(SKIPPED_VERSION_KEY) || "";
  } catch {
    return "";
  }
}

function writeSkippedVersion(ver: string) {
  try {
    if (!ver) localStorage.removeItem(SKIPPED_VERSION_KEY);
    else localStorage.setItem(SKIPPED_VERSION_KEY, ver);
  } catch {
    // Ignore
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBytesPersian(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "۰ بایت";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) {
    return `${toPersianDigits(mb.toFixed(1))} مگابایت`;
  }
  const kb = bytes / 1024;
  return `${toPersianDigits(Math.round(kb).toString())} کیلوبایت`;
}

function formatPublishedDate(iso: string | null): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("fa-IR", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

function formatReleaseNotesHtml(notes: string): string {
  const trimmed = notes.trim();
  if (!trimmed) {
    return `<p class="update-notes-empty">توضیحات تغییرات برای این نسخه ثبت نشده است.</p>`;
  }
  const lines = trimmed.split(/\r?\n/);
  const out: string[] = [];
  let inList = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      continue;
    }
    const cleanBullet = line.replace(/^[-*•]\s+/, "");
    if (cleanBullet !== line) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${escapeHtml(cleanBullet)}</li>`);
    } else {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      const cleanHeading = line.replace(/^#{1,4}\s+/, "");
      if (cleanHeading !== line) {
        out.push(`<h4>${escapeHtml(cleanHeading)}</h4>`);
      } else {
        out.push(`<p>${escapeHtml(line)}</p>`);
      }
    }
  }
  if (inList) out.push("</ul>");
  return out.join("");
}

function platformDisplayName(): string {
  switch (versionInfo.platform) {
    case "android":
      return "اندروید (APK)";
    case "windows":
      return versionInfo.install_mode === "installed" ? "ویندوز (نصب‌کننده)" : "ویندوز (خودکار)";
    default:
      return "دسکتاپ";
  }
}

export function renderUpdateModalHtml(): string {
  return `
  <!-- Floating Update Available Banner -->
  <div id="update-banner" class="update-banner" role="region" aria-label="اعلان بروزرسانی جدید">
    <div class="update-banner-inner">
      <div class="update-banner-info">
        <span class="update-banner-icon">${icons.arrowUpCircle(18)}</span>
        <div class="update-banner-text">
          <strong id="update-banner-title">نسخه جدید آماده است</strong>
          <span id="update-banner-sub">برای دانلود و نصب خودکار کلیک کنید</span>
        </div>
      </div>
      <div class="update-banner-actions">
        <button id="btn-banner-open-update" type="button" class="btn btn-primary btn-sm">بروزرسانی</button>
        <button id="btn-banner-dismiss" type="button" class="btn btn-ghost btn-sm btn-icon" aria-label="بستن اعلان">${icons.close(16)}</button>
      </div>
    </div>
  </div>

  <!-- Auto-Update Center Modal -->
  <div id="update-modal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="update-modal-title">
    <div class="modal-box update-modal-box">
      <div class="modal-header">
        <div class="update-modal-title-wrap">
          <span class="update-modal-badge-icon">${icons.arrowUpCircle(20)}</span>
          <div>
            <h3 id="update-modal-title">بروزرسانی خودکار برنامه</h3>
            <span id="update-platform-label" class="card-subtitle">اتصال مستقیم به GitHub Releases</span>
          </div>
        </div>
        <button id="update-close-x" type="button" class="btn btn-sm btn-ghost btn-icon" aria-label="بستن">
          ${icons.close(18)}
        </button>
      </div>

      <div class="update-version-card">
        <div class="update-ver-col">
          <span class="update-ver-label">نسخه فعلی</span>
          <strong id="upd-cur-ver" class="num update-ver-val">v2.0.0</strong>
        </div>
        <div class="update-ver-sep" aria-hidden="true">←</div>
        <div class="update-ver-col">
          <span class="update-ver-label">آخرین نسخه GitHub</span>
          <strong id="upd-latest-ver" class="num update-ver-val is-latest">—</strong>
        </div>
      </div>

      <div id="upd-status-box" class="update-status-box">
        <span id="upd-status-icon">${icons.refreshCw(17)}</span>
        <span id="upd-status-text">برای بررسی جدیدترین نسخه روی دکمه زیر کلیک کنید.</span>
      </div>

      <div id="upd-meta-row" class="update-meta-row" style="display:none;"></div>

      <div id="upd-notes-wrap" class="update-notes-wrap" style="display:none;">
        <div class="update-notes-header">
          <span>تغییرات این نسخه</span>
          <span id="upd-date" class="card-subtitle"></span>
        </div>
        <div id="upd-notes-body" class="update-notes-body"></div>
      </div>

      <div id="upd-progress-wrap" class="update-progress-wrap" style="display:none;">
        <div class="update-progress-head">
          <span id="upd-progress-stage">در حال دانلود...</span>
          <strong id="upd-progress-pct" class="num">۰٪</strong>
        </div>
        <div class="update-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="upd-progress-bar-role">
          <div id="upd-progress-fill" class="update-progress-fill" style="width:0%"></div>
        </div>
        <div class="update-progress-sub">
          <span id="upd-progress-bytes">در حال آماده‌سازی...</span>
          <button id="btn-upd-cancel" type="button" class="btn btn-sm btn-danger-ghost">لغو دانلود</button>
        </div>
      </div>

      <div class="update-pref-row">
        <label class="switch-row" for="chk-auto-update">
          <input id="chk-auto-update" class="switch-input" type="checkbox" checked />
          <span class="switch-label">بررسی خودکار بروزرسانی هنگام اجرای برنامه</span>
        </label>
      </div>

      <div class="modal-footer update-modal-footer">
        <button id="btn-upd-skip" type="button" class="btn btn-ghost" style="display:none;">فعلاً نه</button>
        <button id="btn-upd-check" type="button" class="btn">
          ${icons.refreshCw(16)}
          <span>بررسی بروزرسانی</span>
        </button>
        <button id="btn-upd-reinstall-apk" type="button" class="btn btn-primary" style="display:none;">
          ${icons.download(16)}
          <span>نصب فایل دانلودشده</span>
        </button>
        <button id="btn-upd-install" type="button" class="btn btn-primary" style="display:none;">
          ${icons.download(16)}
          <span>دانلود و نصب خودکار</span>
        </button>
      </div>
    </div>
  </div>
  `;
}

export function openUpdateModal(triggerCheckIfIdle = true) {
  const modal = document.getElementById("update-modal");
  if (!modal) return;
  modal.classList.add("open");
  hideUpdateBanner();
  renderUpdaterUI();
  if (triggerCheckIfIdle && (phase === "idle" || phase === "error")) {
    void runUpdateCheck(false);
  }
}

export function closeUpdateModal() {
  if (phase === "downloading" || phase === "verifying" || phase === "restarting") {
    return;
  }
  document.getElementById("update-modal")?.classList.remove("open");
}

function showUpdateBanner(info: UpdateCheckResult) {
  const banner = document.getElementById("update-banner");
  const title = document.getElementById("update-banner-title");
  const sub = document.getElementById("update-banner-sub");
  if (!banner || !title || !sub) return;
  title.textContent = `نسخه جدید ${toPersianDigits(info.latest_version)} منتشر شد`;
  sub.textContent = info.file_size
    ? `حجم ${formatBytesPersian(info.file_size)} · دانلود و نصب خودکار`
    : "برای دانلود و نصب خودکار کلیک کنید";
  banner.classList.add("show");
}

function hideUpdateBanner() {
  document.getElementById("update-banner")?.classList.remove("show");
}

function renderVersionBadges() {
  const topLabel = document.getElementById("app-version-label");
  if (topLabel) {
    topLabel.textContent = `نسخه ${toPersianDigits(versionInfo.version)}`;
  }
  const curEl = document.getElementById("upd-cur-ver");
  if (curEl) curEl.textContent = `v${versionInfo.version}`;
  const platEl = document.getElementById("update-platform-label");
  if (platEl) {
    platEl.textContent = `${platformDisplayName()} · مخزن ${versionInfo.repo}`;
  }
}

function renderUpdaterUI() {
  renderVersionBadges();

  const topBtn = document.getElementById("btn-update");
  const topDot = document.getElementById("update-dot");
  const isAvailable = Boolean(latestCheck?.update_available);
  topBtn?.classList.toggle("has-update", isAvailable);
  topDot?.classList.toggle("show", isAvailable);

  const latestEl = document.getElementById("upd-latest-ver");
  if (latestEl) {
    latestEl.textContent = latestCheck ? `v${latestCheck.latest_version}` : "—";
    latestEl.classList.toggle("has-new", isAvailable);
  }

  const statusBox = document.getElementById("upd-status-box");
  const statusIcon = document.getElementById("upd-status-icon");
  const statusText = document.getElementById("upd-status-text");
  if (statusBox && statusIcon && statusText) {
    statusBox.className = "update-status-box";
    if (phase === "checking") {
      statusBox.classList.add("is-info");
      statusIcon.innerHTML = icons.loader(17);
      statusText.textContent = "در حال بررسی جدیدترین نسخه از GitHub...";
    } else if (phase === "up_to_date") {
      statusBox.classList.add("is-ok");
      statusIcon.innerHTML = icons.check(17);
      statusText.textContent = "برنامه شما به آخرین نسخه موجود بروز است.";
    } else if (phase === "available") {
      statusBox.classList.add("is-update");
      statusIcon.innerHTML = icons.arrowUpCircle(17);
      statusText.textContent = `نسخه جدید ${toPersianDigits(latestCheck?.latest_version ?? "")} آماده دانلود و نصب خودکار است.`;
    } else if (phase === "downloading") {
      statusBox.classList.add("is-info");
      statusIcon.innerHTML = icons.loader(17);
      statusText.textContent = progress?.message || "در حال دانلود بسته بروزرسانی...";
    } else if (phase === "verifying") {
      statusBox.classList.add("is-info");
      statusIcon.innerHTML = icons.shieldCheck(17);
      statusText.textContent = "در حال بررسی اصالت فایل دانلودشده (SHA-256)...";
    } else if (phase === "needs_permission") {
      statusBox.classList.add("is-warn");
      statusIcon.innerHTML = icons.alertCircle(17);
      statusText.textContent =
        "فایل بروزرسانی دانلود شد. در صفحه تنظیمات گوشی مجوز «نصب از این منبع» را فعال کنید و برگردید، یا روی دکمه نصب بزنید.";
    } else if (phase === "installing") {
      statusBox.classList.add("is-ok");
      statusIcon.innerHTML = icons.check(17);
      statusText.textContent = api.isAndroid()
        ? "صفحه نصب اندروید باز شد. گزینه بروزرسانی (Update) را تایید کنید."
        : "در حال جایگزینی فایل و آماده‌سازی نصب...";
    } else if (phase === "restarting") {
      statusBox.classList.add("is-ok");
      statusIcon.innerHTML = icons.loader(17);
      statusText.textContent = "بروزرسانی آماده است! برنامه بسته می‌شود و چند ثانیه بعد با نسخه جدید باز می‌شود...";
    } else if (phase === "error") {
      statusBox.classList.add("is-error");
      statusIcon.innerHTML = icons.alertCircle(17);
      statusText.textContent = lastError || "خطا در بررسی یا دریافت بروزرسانی.";
    } else {
      statusIcon.innerHTML = icons.refreshCw(17);
      statusText.textContent = "برای بررسی جدیدترین نسخه روی دکمه «بررسی بروزرسانی» بزنید.";
    }
  }

  // Meta badges (file size, SHA-256 verified, package filename)
  const metaRow = document.getElementById("upd-meta-row");
  if (metaRow) {
    if (latestCheck?.update_available) {
      const pills: string[] = [];
      if (latestCheck.file_size) {
        pills.push(`<span class="update-meta-pill">${icons.download(14)} ${formatBytesPersian(latestCheck.file_size)}</span>`);
      }
      if (latestCheck.sha256) {
        pills.push(`<span class="update-meta-pill is-verified">${icons.shieldCheck(14)} تایید امنیتی SHA-256</span>`);
      }
      pills.push(`<span class="update-meta-pill">${platformDisplayName()}</span>`);
      metaRow.innerHTML = pills.join("");
      metaRow.style.display = "flex";
    } else {
      metaRow.style.display = "none";
    }
  }

  // Release notes
  const notesWrap = document.getElementById("upd-notes-wrap");
  const notesBody = document.getElementById("upd-notes-body");
  const dateEl = document.getElementById("upd-date");
  if (notesWrap && notesBody) {
    if (latestCheck && (latestCheck.update_available || latestCheck.release_notes.trim())) {
      notesBody.innerHTML = formatReleaseNotesHtml(latestCheck.release_notes);
      if (dateEl) dateEl.textContent = formatPublishedDate(latestCheck.published_at);
      notesWrap.style.display = "block";
    } else {
      notesWrap.style.display = "none";
    }
  }

  // Progress bar
  const progWrap = document.getElementById("upd-progress-wrap");
  const progStage = document.getElementById("upd-progress-stage");
  const progPct = document.getElementById("upd-progress-pct");
  const progFill = document.getElementById("upd-progress-fill");
  const progRole = document.getElementById("upd-progress-bar-role");
  const progBytes = document.getElementById("upd-progress-bytes");
  const btnCancel = document.getElementById("btn-upd-cancel") as HTMLButtonElement | null;

  const showProgress =
    phase === "downloading" ||
    phase === "verifying" ||
    phase === "installing" ||
    phase === "restarting";
  if (progWrap) progWrap.style.display = showProgress ? "flex" : "none";
  if (showProgress && progress) {
    const pct = Math.max(0, Math.min(100, progress.percent));
    if (progStage) progStage.textContent = progress.message || "در حال دانلود...";
    if (progPct) progPct.textContent = `${toPersianDigits(String(pct))}٪`;
    if (progFill) progFill.style.width = `${pct}%`;
    if (progRole) progRole.setAttribute("aria-valuenow", String(pct));
    if (progBytes) {
      if (progress.total_bytes > 0) {
        progBytes.textContent = `${formatBytesPersian(progress.downloaded_bytes)} از ${formatBytesPersian(progress.total_bytes)}`;
      } else if (progress.downloaded_bytes > 0) {
        progBytes.textContent = `دریافت‌شده: ${formatBytesPersian(progress.downloaded_bytes)}`;
      } else {
        progBytes.textContent = "در حال اتصال به GitHub...";
      }
    }
    if (btnCancel) {
      btnCancel.style.display = phase === "downloading" ? "inline-flex" : "none";
    }
  }

  // Action buttons visibility & disabled state
  const btnCheck = document.getElementById("btn-upd-check") as HTMLButtonElement | null;
  const btnInstall = document.getElementById("btn-upd-install") as HTMLButtonElement | null;
  const btnReinstall = document.getElementById("btn-upd-reinstall-apk") as HTMLButtonElement | null;
  const btnSkip = document.getElementById("btn-upd-skip") as HTMLButtonElement | null;
  const btnClose = document.getElementById("update-close-x") as HTMLButtonElement | null;

  const busy =
    phase === "checking" ||
    phase === "downloading" ||
    phase === "verifying" ||
    phase === "restarting";

  if (btnClose) btnClose.disabled = phase === "downloading" || phase === "verifying" || phase === "restarting";
  if (btnCheck) {
    btnCheck.disabled = busy;
    btnCheck.style.display = phase === "available" || phase === "needs_permission" ? "none" : "inline-flex";
  }
  if (btnInstall) {
    btnInstall.disabled = busy;
    btnInstall.style.display =
      (phase === "available" || (phase === "error" && isAvailable)) && !hasPendingApk
        ? "inline-flex"
        : "none";
  }
  if (btnReinstall) {
    btnReinstall.disabled = busy;
    btnReinstall.style.display =
      api.isAndroid() && hasPendingApk && (phase === "needs_permission" || phase === "installing" || phase === "error")
        ? "inline-flex"
        : "none";
  }
  if (btnSkip) {
    btnSkip.style.display = phase === "available" ? "inline-flex" : "none";
  }
}

export async function runUpdateCheck(silent: boolean) {
  if (phase === "downloading" || phase === "verifying" || phase === "restarting") {
    return;
  }
  phase = "checking";
  lastError = "";
  renderUpdaterUI();

  try {
    const res = await api.checkForUpdate();
    latestCheck = res;
    if (res.current_version) {
      versionInfo = { ...versionInfo, version: res.current_version };
    }
    if (res.update_available) {
      phase = "available";
      const skipped = readSkippedVersion();
      if (silent) {
        if (skipped !== res.latest_version) {
          showUpdateBanner(res);
        }
      } else {
        writeSkippedVersion("");
      }
    } else {
      phase = "up_to_date";
      hideUpdateBanner();
      if (!silent) {
        hooksRef.showToast("برنامه به آخرین نسخه بروز است.");
      }
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    phase = silent ? "idle" : "error";
    if (!silent) {
      hooksRef.showToast("بررسی بروزرسانی ناموفق بود");
    }
  }
  renderUpdaterUI();
}

async function startDownloadAndInstall() {
  if (!latestCheck?.update_available || !latestCheck.download_url) return;
  phase = "downloading";
  lastError = "";
  hasPendingApk = false;
  progress = {
    stage: "downloading",
    downloaded_bytes: 0,
    total_bytes: latestCheck.file_size ?? 0,
    percent: 0,
    message: "در حال شروع دانلود از GitHub...",
  };
  renderUpdaterUI();

  try {
    const result = await api.downloadAndInstallUpdate(latestCheck);
    if (result.status === "needs_permission") {
      hasPendingApk = true;
      phase = "needs_permission";
      hooksRef.showToast("مجوز نصب برنامه را در تنظیمات گوشی فعال کنید");
    } else if (result.status === "installing") {
      hasPendingApk = api.isAndroid();
      phase = "installing";
      hooksRef.showToast(result.message);
    } else if (result.status === "restarting") {
      phase = "restarting";
      hooksRef.showToast("در حال نصب و راه‌اندازی مجدد برنامه...");
    } else {
      phase = "up_to_date";
      hooksRef.showToast(result.message || "بروزرسانی با موفقیت انجام شد");
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("لغو")) {
      phase = latestCheck?.update_available ? "available" : "idle";
      hooksRef.showToast("دانلود بروزرسانی لغو شد");
    } else {
      lastError = msg;
      phase = "error";
      hooksRef.showToast("خطا در بروزرسانی برنامه");
    }
  }
  renderUpdaterUI();
}

export async function initUpdaterUI(hooks: UpdaterUIHooks) {
  hooksRef = hooks;

  try {
    versionInfo = await api.getAppVersion();
  } catch {
    // Keep default version info
  }
  renderVersionBadges();

  const autoChk = document.getElementById("chk-auto-update") as HTMLInputElement | null;
  if (autoChk) {
    autoChk.checked = readAutoCheckPref();
    autoChk.addEventListener("change", () => {
      writeAutoCheckPref(autoChk.checked);
    });
  }

  document.getElementById("btn-update")?.addEventListener("click", () => {
    openUpdateModal(true);
  });
  document.getElementById("update-close-x")?.addEventListener("click", closeUpdateModal);
  document.getElementById("update-modal")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeUpdateModal();
  });

  document.getElementById("btn-banner-open-update")?.addEventListener("click", () => {
    openUpdateModal(false);
  });
  document.getElementById("btn-banner-dismiss")?.addEventListener("click", () => {
    hideUpdateBanner();
  });

  document.getElementById("btn-upd-check")?.addEventListener("click", () => {
    void runUpdateCheck(false);
  });
  document.getElementById("btn-upd-install")?.addEventListener("click", () => {
    void startDownloadAndInstall();
  });
  document.getElementById("btn-upd-cancel")?.addEventListener("click", () => {
    void api.cancelUpdateDownload();
  });
  document.getElementById("btn-upd-skip")?.addEventListener("click", () => {
    if (latestCheck?.latest_version) {
      writeSkippedVersion(latestCheck.latest_version);
    }
    hideUpdateBanner();
    closeUpdateModal();
    hooksRef.showToast("یادآوری برای این نسخه غیرفعال شد");
  });
  document.getElementById("btn-upd-reinstall-apk")?.addEventListener("click", async () => {
    try {
      const res = await api.installPendingAndroidApk();
      if (res.status === "needs_permission") {
        phase = "needs_permission";
      } else {
        phase = "installing";
      }
      renderUpdaterUI();
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      hasPendingApk = false;
      phase = "error";
      renderUpdaterUI();
    }
  });

  await api.onUpdateProgress((ev) => {
    progress = ev;
    if (ev.stage === "downloading") phase = "downloading";
    else if (ev.stage === "verifying") phase = "verifying";
    else if (ev.stage === "installing") {
      phase = "installing";
      if (api.isAndroid()) hasPendingApk = true;
    } else if (ev.stage === "needs_permission") {
      phase = "needs_permission";
      if (api.isAndroid()) hasPendingApk = true;
    } else if (ev.stage === "restarting") phase = "restarting";
    else if (ev.stage === "cancelled") {
      phase = latestCheck?.update_available ? "available" : "idle";
    }
    renderUpdaterUI();
  });

  // Silent automatic update check shortly after launch (never blocks offline work)
  if (readAutoCheckPref() && versionInfo.platform !== "web") {
    window.setTimeout(() => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      void runUpdateCheck(true);
    }, 2200);
  }
}
