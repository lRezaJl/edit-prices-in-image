#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
اسکریپت ساخت خودکار فایل اجرایی
این فایل را در کنار price_editor.py قرار دهید و اجرا کنید
"""

import os
import sys
import subprocess
import shutil
from pathlib import Path

class Colors:
    GREEN = '\033[92m'
    RED = '\033[91m'
    YELLOW = '\033[93m'
    BLUE = '\033[94m'
    END = '\033[0m'

def print_step(message):
    print(f"\n{Colors.BLUE}{'='*60}{Colors.END}")
    print(f"{Colors.BLUE}>>> {message}{Colors.END}")
    print(f"{Colors.BLUE}{'='*60}{Colors.END}\n")

def print_success(message):
    print(f"{Colors.GREEN}✓ {message}{Colors.END}")

def print_error(message):
    print(f"{Colors.RED}✗ {message}{Colors.END}")

def print_warning(message):
    print(f"{Colors.YELLOW}⚠ {message}{Colors.END}")

def check_requirements():
    """بررسی نصب پکیج‌های لازم"""
    print_step("بررسی وابستگی‌ها")
    
    required_packages = {
        'PyInstaller': 'pyinstaller',
        'Pillow': 'PIL',
        'pytesseract': 'pytesseract',
        'tkinterdnd2': 'tkinterdnd2',
        'numpy': 'numpy'
    }
    
    missing = []
    for name, import_name in required_packages.items():
        try:
            __import__(import_name)
            print_success(f"{name} نصب شده است")
        except ImportError:
            print_error(f"{name} نصب نشده است")
            missing.append(name)
    
    if missing:
        print_warning(f"\nپکیج‌های زیر باید نصب شوند: {', '.join(missing)}")
        response = input("آیا می‌خواهید الان نصب شوند؟ (y/n): ")
        if response.lower() == 'y':
            for pkg in missing:
                print(f"در حال نصب {pkg}...")
                subprocess.run([sys.executable, '-m', 'pip', 'install', pkg])
        else:
            print_error("لطفاً ابتدا پکیج‌های لازم را نصب کنید")
            sys.exit(1)
    
    return True

def create_spec_file():
    """ایجاد فایل spec سفارشی"""
    print_step("ایجاد فایل پیکربندی")
    
    spec_content = '''# -*- mode: python ; coding: utf-8 -*-

block_cipher = None

a = Analysis(
    ['price_editor.py'],
    pathex=[],
    binaries=[],
    datas=[],
    hiddenimports=[
        'PIL._tkinter_finder',
        'tkinterdnd2',
        'pytesseract',
        'numpy',
        'PIL.Image',
        'PIL.ImageDraw',
        'PIL.ImageFont',
        'PIL.ImageTk',
        'PIL.ImageEnhance',
        'PIL.ImageFilter',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=['matplotlib', 'scipy', 'pandas'],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.zipfiles,
    a.datas,
    [],
    name='PriceEditor',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
'''
    
    with open('price_editor.spec', 'w', encoding='utf-8') as f:
        f.write(spec_content)
    
    print_success("فایل price_editor.spec ایجاد شد")

def build_executable():
    """ساخت فایل اجرایی"""
    print_step("ساخت فایل اجرایی (این مرحله ممکن است چند دقیقه طول بکشد)")
    
    try:
        result = subprocess.run(
            ['pyinstaller', '--clean', 'price_editor.spec'],
            capture_output=True,
            text=True,
            encoding='utf-8'
        )
        
        if result.returncode == 0:
            print_success("فایل اجرایی با موفقیت ساخته شد")
            return True
        else:
            print_error("خطا در ساخت فایل اجرایی:")
            print(result.stderr)
            return False
    except Exception as e:
        print_error(f"خطا: {e}")
        return False

def create_portable_package():
    """ایجاد پکیج Portable"""
    print_step("ایجاد پکیج Portable")
    
    # ایجاد پوشه
    portable_dir = Path("PriceEditor_Portable")
    if portable_dir.exists():
        shutil.rmtree(portable_dir)
    portable_dir.mkdir()
    
    # کپی فایل EXE
    exe_path = Path("dist/PriceEditor.exe")
    if exe_path.exists():
        shutil.copy2(exe_path, portable_dir / "PriceEditor.exe")
        print_success("فایل اجرایی کپی شد")
    else:
        print_error("فایل اجرایی یافت نشد")
        return False
    
    # ایجاد فایل راهنما
    readme_content = """=================================
ویرایشگر قیمت تصویر - نسخه 1.0
=================================

📖 نحوه استفاده:
1. روی PriceEditor.exe دابل کلیک کنید
2. تصویر مورد نظر را باز کنید (یا Drag & Drop کنید)
3. با کلیک و کشیدن، قیمت‌ها را انتخاب کنید
4. یا از دکمه "شناسایی با انتخاب ناحیه" استفاده کنید
5. تغییرات را اعمال کنید
6. تصویر نهایی را ذخیره کنید

⌨️ میانبرهای کیبورد:
- Ctrl+O: باز کردن تصویر
- Ctrl+S: ذخیره تصویر
- Ctrl+Z: بازگشت
- Ctrl+Y: جلو رفتن
- Ctrl+ +: بزرگنمایی
- Ctrl+ -: کوچک‌نمایی
- Ctrl+0: بازنشانی زوم
- Delete: حذف آیتم انتخابی

⚙️ نیازمندی‌ها:
این برنامه به Tesseract OCR نیاز دارد.
اگر نصب نیست، از لینک زیر دانلود کنید:
https://github.com/UB-Mannheim/tesseract/wiki

هنگام نصب، حتماً زبان فارسی (Persian) را انتخاب کنید.

🐛 گزارش مشکل:
در صورت بروز مشکل، با ما تماس بگیرید.

📧 تماس با ما:
ایمیل: storereza95@gmail.com
تلگرام: @lRezaJl

نسخه: 1.0
تاریخ: 2024
"""
    
    with open(portable_dir / "راهنما.txt", 'w', encoding='utf-8') as f:
        f.write(readme_content)
    print_success("فایل راهنما ایجاد شد")
    
    # ایجاد فایل BAT برای اجرا
    bat_content = """@echo off
chcp 65001 > nul
echo ========================================
echo    ویرایشگر قیمت تصویر
echo ========================================
echo.
echo در حال اجرای برنامه...
start "" "%~dp0PriceEditor.exe"
"""
    
    with open(portable_dir / "اجرا.bat", 'w', encoding='utf-8') as f:
        f.write(bat_content)
    print_success("فایل اجرای سریع ایجاد شد")
    
    # فشرده‌سازی
    print("\nآیا می‌خواهید پکیج را فشرده کنید؟ (y/n): ", end='')
    if input().lower() == 'y':
        try:
            shutil.make_archive(
                'PriceEditor_v1.0',
                'zip',
                portable_dir
            )
            print_success("فایل PriceEditor_v1.0.zip ایجاد شد")
        except Exception as e:
            print_error(f"خطا در فشرده‌سازی: {e}")
    
    print_success(f"\nپکیج Portable در پوشه {portable_dir} آماده است")
    return True

def cleanup():
    """پاک‌سازی فایل‌های موقت"""
    print_step("پاک‌سازی فایل‌های موقت")
    
    dirs_to_remove = ['build', '__pycache__']
    
    for dir_name in dirs_to_remove:
        if Path(dir_name).exists():
            shutil.rmtree(dir_name)
            print_success(f"پوشه {dir_name} پاک شد")
    
    # حذف فایل spec
    if Path('price_editor.spec').exists():
        print("\nآیا می‌خواهید فایل price_editor.spec را نگه دارید؟ (y/n): ", end='')
        if input().lower() != 'y':
            Path('price_editor.spec').unlink()
            print_success("فایل price_editor.spec پاک شد")

def main():
    print(f"""
{Colors.GREEN}
╔═══════════════════════════════════════════════════════════╗
║                                                           ║
║       🚀 اسکریپت ساخت خودکار ویرایشگر قیمت تصویر        ║
║                                                           ║
╚═══════════════════════════════════════════════════════════╝
{Colors.END}
    """)
    
    # بررسی وجود فایل اصلی
    if not Path('price_editor.py').exists():
        print_error("فایل price_editor.py یافت نشد!")
        print("لطفاً این اسکریپت را در کنار فایل اصلی برنامه قرار دهید.")
        sys.exit(1)
    
    try:
        # مراحل ساخت
        if not check_requirements():
            return
        
        create_spec_file()
        
        if not build_executable():
            print_error("\nساخت فایل اجرایی با شکست مواجه شد")
            return
        
        if not create_portable_package():
            print_error("\nایجاد پکیج Portable با شکست مواجه شد")
            return
        
        cleanup()
        
        # پیام نهایی
        print(f"""
{Colors.GREEN}
╔═══════════════════════════════════════════════════════════╗
║                                                           ║
║              ✓ ساخت با موفقیت انجام شد!                  ║
║                                                           ║
║  فایل‌های ایجاد شده:                                     ║
║  • PriceEditor_Portable/PriceEditor.exe                  ║
║  • PriceEditor_v1.0.zip (اگر انتخاب کردید)              ║
║                                                           ║
║  برای توزیع برنامه:                                      ║
║  1. فایل ZIP را به کاربران بدهید                        ║
║  2. آن‌ها باید Tesseract OCR را نصب کنند               ║
║  3. فایل EXE را اجرا کنند                               ║
║                                                           ║
╚═══════════════════════════════════════════════════════════╝
{Colors.END}
        """)
        
        print("\nآیا می‌خواهید فایل اجرایی را تست کنید؟ (y/n): ", end='')
        if input().lower() == 'y':
            exe_path = Path("PriceEditor_Portable/PriceEditor.exe")
            if exe_path.exists():
                os.startfile(exe_path)
        
    except KeyboardInterrupt:
        print_warning("\n\nعملیات توسط کاربر لغو شد")
    except Exception as e:
        print_error(f"\n\nخطای غیرمنتظره: {e}")
        import traceback
        traceback.print_exc()

if __name__ == "__main__":
    main()