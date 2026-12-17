# Price Changer v2.0 (Tauri v2 + Rust Core)

نسخه جدید و سبک ویرایشگر هوشمند جدول قیمت با هسته مشترک **Rust** (ویندوز و آماده فاز ۲ اندروید) و رابط کاربری فارسی RTL.

> برای راهنمای کامل و کاربردی کاربران نهایی (نصب Tesseract، مثال‌های فرمول، میانبرها و عیب‌یابی)، فایل اصلی [`../README.md`](../README.md) را مطالعه کنید.

## ساختار پکیج
- [`crates/price-core/`](./crates/price-core/): هسته ۱۰۰٪ مستقل از سیستم‌عامل به زبان Rust (تشخیص جدول و ستون قیمت، پارسر ارقام فارسی/عربی/انگلیسی، محاسبات دو مرحله‌ای و رُند اختیاری، رندر تصویر با فونت توکار `Vazirmatn`، خروجی متن/CSV و اکسل RTL واقعی `.xlsx` با فرمول زنده).
- [`src-tauri/`](./src-tauri/): لایه میزبان Tauri v2 (متصل به Tesseract محلی در ویندوز؛ آماده اتصال به اندروید از طریق `#[cfg_attr(mobile, tauri::mobile_entry_point)]`).
- [`src/`](./src/): رابط کاربری فوق‌سبک TypeScript + Vite (باندل نهایی زیر ۲۰ کیلوبایت gzip، بدون فریم‌ورک سنگین).

## دستورات سریع (ویندوز)

```powershell
# ۱) بیلد فرانت‌اند (TypeScript + Vite)
npm run build

# ۲) اجرای تست‌های واحد + تست E2E واقعی با Tesseract
cargo test -p price-core

# ۳) اجرا در حالت توسعه
.\run-dev.ps1

# ۴) بیلد نهایی Release و ساخت پوشه پورتابل dist-windows\PriceChanger.exe
.\build-windows.ps1
```

پس از اجرای [`build-windows.ps1`](./build-windows.ps1)، فایل اجرایی نهایی در پوشه `dist-windows/` ساخته می‌شود (`PriceChanger.exe` در کنار `WebView2Loader.dll`). هر دو فایل باید هنگام جابه‌جایی کنار هم باقی بمانند.

## مسیر فاز ۲ (اندروید با همین کدبیس)
پس از نصب `JDK 17+`، `Android SDK` و `Android NDK`:
1. نصب تارگت‌های Rust اندروید:
   ```powershell
   rustup target add aarch64-linux-android armv7-linux-androideabi
   ```
2. راه‌اندازی پروژه اندروید Tauri v2:
   ```powershell
   npm run tauri android init
   ```
3. افزودن پلاگین دوربین/گالری و موتور OCR آفلاین فارسی (`tesseract4android` با `fas.traineddata` + `eng.traineddata`) به پیاده‌سازی trait `OcrEngine` در `price-core`.
4. ساخت APK:
   ```powershell
   npm run tauri android build -- --apk
   ```
