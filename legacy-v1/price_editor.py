#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ویرایشگر قیمت تصویر با OCR فارسی
نسخه اصلاح شده با رفع مشکلات موقعیت و anti-aliasing
"""

import tkinter as tk
from tkinter import ttk, filedialog, messagebox, colorchooser
from tkinterdnd2 import DND_FILES, TkinterDnD
from PIL import Image, ImageDraw, ImageFont, ImageTk, ImageEnhance, ImageFilter
import pytesseract
from pathlib import Path
import json
import copy
from dataclasses import dataclass, field
from typing import List, Optional, Tuple
import re
import numpy as np
from collections import Counter

# ========================================
# تنظیمات Tesseract
# ========================================
# در صورت نیاز مسیر را تنظیم کنید
pytesseract.pytesseract.tesseract_cmd = r'C:\Program Files\Tesseract-OCR\tesseract.exe'

# ========================================
# کلاس‌های داده
# ========================================

@dataclass
class PriceBox:
    """کلاس نگهدارنده اطلاعات هر باکس قیمت"""
    x1: float
    y1: float
    x2: float
    y2: float
    original_price: float = 0.0
    new_price: Optional[float] = None
    text: str = ""
    confidence: float = 100.0
    bg_color: str = "#FFFFFF"  # رنگ پس‌زمینه تشخیص داده شده
    
    def get_rect(self):
        """بازگشت مستطیل به صورت tuple"""
        return (int(self.x1), int(self.y1), int(self.x2), int(self.y2))

# ========================================
# کلاس اصلی برنامه
# ========================================

class PriceEditorApp:
    def __init__(self, root):
        self.root = root
        self.root.title("ویرایشگر قیمت تصویر - نسخه پیشرفته")
        self.root.geometry("1400x900")
        
        # متغیرهای اصلی
        self.original_image: Optional[Image.Image] = None
        self.display_image_obj: Optional[Image.Image] = None
        self.photo_image: Optional[ImageTk.PhotoImage] = None
        self.current_image_path: Optional[str] = None
        
        # باکس‌های انتخاب شده
        self.selection_boxes: List[PriceBox] = []
        
        # حالت انتخاب
        self.selection_mode = "manual"  # "manual" or "ocr_region"
        self.temp_rect = None
        self.start_x = None
        self.start_y = None
        
        # زوم
        self.zoom_level = 1.0
        self.pan_start_x = 0
        self.pan_start_y = 0
        
        # تاریخچه (Undo/Redo)
        self.history: List[List[PriceBox]] = []
        self.history_index = -1
        self.max_history = 50
        
        # تنظیمات
        self.settings_file = Path.home() / ".price_editor_settings.json"
        self.load_settings()
        
        # ساخت رابط کاربری
        self.create_ui()
        self.bind_shortcuts()
        
        # بارگذاری فونت‌های فارسی
        self.load_persian_fonts()
        
    def load_settings(self):
        """بارگذاری تنظیمات از فایل"""
        default_settings = {
            "font_size": 24,
            "text_color": "#000000",
            "bg_color": "#FFFFFF",
            "last_directory": str(Path.home()),
            "auto_detect_bg": True,
            "text_shadow": True,
            "smooth_text": True
        }
        
        try:
            if self.settings_file.exists():
                with open(self.settings_file, 'r', encoding='utf-8') as f:
                    settings = json.load(f)
                    default_settings.update(settings)
        except Exception as e:
            print(f"خطا در بارگذاری تنظیمات: {e}")
        
        self.settings = default_settings
    
    def save_settings(self):
        """ذخیره تنظیمات"""
        try:
            settings = {
                "font_size": int(self.font_size_var.get()),
                "text_color": self.text_color_var.get(),
                "bg_color": self.bg_color_var.get(),
                "last_directory": self.settings.get("last_directory", str(Path.home())),
                "auto_detect_bg": self.auto_detect_bg_var.get(),
                "text_shadow": self.text_shadow_var.get(),
                "smooth_text": self.smooth_text_var.get()
            }
            
            with open(self.settings_file, 'w', encoding='utf-8') as f:
                json.dump(settings, f, ensure_ascii=False, indent=2)
        except Exception as e:
            print(f"خطا در ذخیره تنظیمات: {e}")
    
    def load_persian_fonts(self):
        """بارگذاری فونت‌های فارسی موجود"""
        self.available_fonts = []
        
        # لیست فونت‌های فارسی محبوب
        persian_fonts = [
            # ویندوز
            "C:/Windows/Fonts/B Nazanin.ttf",
            "C:/Windows/Fonts/BNazanin.ttf",
            "C:/Windows/Fonts/Tahoma.ttf",
            "C:/Windows/Fonts/Arial.ttf",
            "C:/Windows/Fonts/Times.ttf",
            # لینوکس
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
            # macOS
            "/System/Library/Fonts/Helvetica.ttc",
            "/Library/Fonts/Arial.ttf"
        ]
        
        for font_path in persian_fonts:
            if Path(font_path).exists():
                self.available_fonts.append(font_path)
        
        # اگر فونتی پیدا نشد، از فونت پیش‌فرض استفاده می‌کنیم
        if not self.available_fonts:
            self.available_fonts.append(None)  # فونت پیش‌فرض PIL
    
    def get_best_font(self, size):
        """انتخاب بهترین فونت با اندازه مشخص"""
        for font_path in self.available_fonts:
            try:
                if font_path:
                    return ImageFont.truetype(font_path, size)
            except Exception:
                continue
        
        # بازگشت به فونت پیش‌فرض
        return ImageFont.load_default()
    
    # ========================================
    # ساخت رابط کاربری
    # ========================================
    
    def create_ui(self):
        """ساخت رابط کاربری کامل"""
        # فریم اصلی
        main_frame = ttk.Frame(self.root)
        main_frame.pack(fill='both', expand=True)
        
        # نوار ابزار بالا
        self.create_toolbar(main_frame)
        
        # فریم محتوا (تصویر + پنل کنترل)
        content_frame = ttk.Frame(main_frame)
        content_frame.pack(fill='both', expand=True, padx=5, pady=5)
        
        # پنل کنترل (سمت راست)
        self.create_control_panel(content_frame)
        
        # Canvas برای نمایش تصویر (سمت چپ)
        self.create_canvas(content_frame)
        
        # نوار وضعیت
        self.create_status_bar(main_frame)
    
    def create_toolbar(self, parent):
        """نوار ابزار"""
        toolbar = ttk.Frame(parent, relief='raised', borderwidth=2)
        toolbar.pack(side='top', fill='x', padx=5, pady=5)
        
        # دکمه‌های اصلی
        ttk.Button(toolbar, text="📁 باز کردن", 
                  command=self.open_image, width=15).pack(side='left', padx=2)
        
        ttk.Button(toolbar, text="💾 ذخیره", 
                  command=self.save_image, width=15).pack(side='left', padx=2)
        
        ttk.Separator(toolbar, orient='vertical').pack(side='left', fill='y', padx=5)
        
        # Undo/Redo
        self.undo_btn = ttk.Button(toolbar, text="↶ بازگشت", 
                                   command=self.undo, width=12)
        self.undo_btn.pack(side='left', padx=2)
        
        self.redo_btn = ttk.Button(toolbar, text="↷ جلو", 
                                   command=self.redo, width=12)
        self.redo_btn.pack(side='left', padx=2)
        
        ttk.Separator(toolbar, orient='vertical').pack(side='left', fill='y', padx=5)
        
        # زوم
        ttk.Button(toolbar, text="🔍 ➕", 
                  command=self.zoom_in, width=8).pack(side='left', padx=2)
        
        ttk.Button(toolbar, text="🔍 ➖", 
                  command=self.zoom_out, width=8).pack(side='left', padx=2)
        
        ttk.Button(toolbar, text="🔍 ↺", 
                  command=self.reset_zoom, width=8).pack(side='left', padx=2)
        
        ttk.Separator(toolbar, orient='vertical').pack(side='left', fill='y', padx=5)
        
        # OCR با انتخاب ناحیه
        ttk.Button(toolbar, text="🔍 شناسایی با انتخاب ناحیه", 
                  command=self.start_ocr_region_selection,
                  width=25).pack(side='left', padx=2)
        
        ttk.Separator(toolbar, orient='vertical').pack(side='left', fill='y', padx=5)
        
        # پیش‌نمایش و پاکسازی
        ttk.Button(toolbar, text="🖨️ پیش‌نمایش", 
                  command=self.print_preview, width=15).pack(side='left', padx=2)
        
        ttk.Button(toolbar, text="🗑️ پاک کردن همه", 
                  command=self.clear_all_selections, width=15).pack(side='left', padx=2)
        
    def create_control_panel(self, parent):
        """پنل کنترل سمت راست"""
        control_frame = ttk.Frame(parent, width=350)
        control_frame.pack(side='right', fill='y', padx=5)
        control_frame.pack_propagate(False)
        
        # عنوان
        title_label = ttk.Label(control_frame, text="⚙️ پنل کنترل", 
                               font=('Arial', 14, 'bold'))
        title_label.pack(pady=10)
        
        # بخش تغییرات
        changes_frame = ttk.LabelFrame(control_frame, text="📊 اعمال تغییرات", 
                                       padding=10)
        changes_frame.pack(fill='x', padx=5, pady=5)
        
        # درصد تغییر
        ttk.Label(changes_frame, text="درصد تغییر:").grid(row=0, column=0, sticky='w', pady=5)
        self.percent_var = tk.StringVar(value="0")
        ttk.Entry(changes_frame, textvariable=self.percent_var, 
                 width=15, justify='center').grid(row=0, column=1, pady=5, padx=5)
        ttk.Label(changes_frame, text="%").grid(row=0, column=2, sticky='w')
        
        # مقدار ثابت
        ttk.Label(changes_frame, text="تغییر ثابت:").grid(row=1, column=0, sticky='w', pady=5)
        self.fixed_var = tk.StringVar(value="0")
        ttk.Entry(changes_frame, textvariable=self.fixed_var, 
                 width=15, justify='center').grid(row=1, column=1, pady=5, padx=5)
        ttk.Label(changes_frame, text="تومان").grid(row=1, column=2, sticky='w')
        
        # دکمه اعمال
        ttk.Button(changes_frame, text="✅ اعمال به همه", 
                  command=self.apply_changes_to_all).grid(row=2, column=0, 
                                                          columnspan=3, pady=10)
        
        # بخش ظاهر متن
        appearance_frame = ttk.LabelFrame(control_frame, text="🎨 تنظیمات ظاهری", 
                                         padding=10)
        appearance_frame.pack(fill='x', padx=5, pady=5)
        
        # اندازه فونت
        ttk.Label(appearance_frame, text="اندازه فونت:").grid(row=0, column=0, sticky='w', pady=5)
        self.font_size_var = tk.StringVar(value=str(self.settings.get("font_size", 24)))
        font_spinbox = ttk.Spinbox(appearance_frame, from_=10, to=100, 
                                   textvariable=self.font_size_var, 
                                   width=10, justify='center')
        font_spinbox.grid(row=0, column=1, pady=5, padx=5)
        
        # رنگ متن
        ttk.Label(appearance_frame, text="رنگ متن:").grid(row=1, column=0, sticky='w', pady=5)
        self.text_color_var = tk.StringVar(value=self.settings.get("text_color", "#000000"))
        text_color_btn = ttk.Button(appearance_frame, text="انتخاب رنگ", 
                                    command=self.choose_text_color, width=12)
        text_color_btn.grid(row=1, column=1, pady=5, padx=5)
        
        # رنگ پس‌زمینه (پیش‌فرض)
        ttk.Label(appearance_frame, text="رنگ پس‌زمینه:").grid(row=2, column=0, sticky='w', pady=5)
        self.bg_color_var = tk.StringVar(value=self.settings.get("bg_color", "#FFFFFF"))
        bg_color_btn = ttk.Button(appearance_frame, text="انتخاب رنگ", 
                                 command=self.choose_bg_color, width=12)
        bg_color_btn.grid(row=2, column=1, pady=5, padx=5)
        
        # تشخیص خودکار رنگ پس‌زمینه
        self.auto_detect_bg_var = tk.BooleanVar(value=self.settings.get("auto_detect_bg", True))
        ttk.Checkbutton(appearance_frame, text="تشخیص خودکار رنگ پس‌زمینه",
                       variable=self.auto_detect_bg_var).grid(row=3, column=0, 
                                                             columnspan=2, pady=5, sticky='w')
        
        # سایه متن
        self.text_shadow_var = tk.BooleanVar(value=self.settings.get("text_shadow", True))
        ttk.Checkbutton(appearance_frame, text="اضافه کردن سایه به متن",
                       variable=self.text_shadow_var).grid(row=4, column=0, 
                                                          columnspan=2, pady=5, sticky='w')
        
        # متن نرم
        self.smooth_text_var = tk.BooleanVar(value=self.settings.get("smooth_text", True))
        ttk.Checkbutton(appearance_frame, text="نرم‌سازی متن (Anti-aliasing)",
                       variable=self.smooth_text_var).grid(row=5, column=0, 
                                                          columnspan=2, pady=5, sticky='w')
        
        # لیست انتخاب‌ها
        list_frame = ttk.LabelFrame(control_frame, text="📋 لیست قیمت‌ها", 
                                   padding=10)
        list_frame.pack(fill='both', expand=True, padx=5, pady=5)
        
        # فریم برای Listbox و دکمه حذف
        list_container = ttk.Frame(list_frame)
        list_container.pack(fill='both', expand=True)
        
        # Scrollbar
        scrollbar = ttk.Scrollbar(list_container)
        scrollbar.pack(side='right', fill='y')
        
        self.selection_listbox = tk.Listbox(list_container, 
                                            yscrollcommand=scrollbar.set,
                                            font=('Arial', 10),
                                            selectmode='single')
        self.selection_listbox.pack(side='left', fill='both', expand=True)
        scrollbar.config(command=self.selection_listbox.yview)
        
        # اتصال double-click
        self.selection_listbox.bind('<Double-Button-1>', self.on_selection_double_click)
        
        # دکمه حذف تکی
        delete_btn_frame = ttk.Frame(list_frame)
        delete_btn_frame.pack(fill='x', pady=5)
        
        ttk.Button(delete_btn_frame, text="🗑️ حذف آیتم انتخابی", 
                  command=self.delete_selected_item,
                  width=25).pack()
        
    def create_canvas(self, parent):
        """Canvas برای نمایش تصویر"""
        canvas_frame = ttk.Frame(parent)
        canvas_frame.pack(side='left', fill='both', expand=True, padx=5)
        
        # Scrollbars
        v_scroll = ttk.Scrollbar(canvas_frame, orient='vertical')
        h_scroll = ttk.Scrollbar(canvas_frame, orient='horizontal')
        
        self.canvas = tk.Canvas(canvas_frame, bg='#2c3e50',
                               yscrollcommand=v_scroll.set,
                               xscrollcommand=h_scroll.set)
        
        v_scroll.config(command=self.canvas.yview)
        h_scroll.config(command=self.canvas.xview)
        
        v_scroll.pack(side='right', fill='y')
        h_scroll.pack(side='bottom', fill='x')
        self.canvas.pack(side='left', fill='both', expand=True)
        
        # اتصال رویدادها
        self.canvas.bind('<ButtonPress-1>', self.on_canvas_press)
        self.canvas.bind('<B1-Motion>', self.on_canvas_drag)
        self.canvas.bind('<ButtonRelease-1>', self.on_canvas_release)
        self.canvas.bind('<MouseWheel>', self.on_mouse_wheel)
        
        # Drag and Drop
        self.canvas.drop_target_register(DND_FILES)
        self.canvas.dnd_bind('<<Drop>>', self.on_drop)
    
    def create_status_bar(self, parent):
        """نوار وضعیت"""
        status_frame = ttk.Frame(parent, relief='sunken', borderwidth=1)
        status_frame.pack(side='bottom', fill='x')
        
        self.status_bar = ttk.Label(status_frame, text="آماده", 
                                    font=('Arial', 10))
        self.status_bar.pack(side='left', padx=10, pady=5)
        
        # نمایش زوم
        self.zoom_label = ttk.Label(status_frame, text="زوم: 100%", 
                                    font=('Arial', 10))
        self.zoom_label.pack(side='right', padx=10, pady=5)
    
    # ========================================
    # مدیریت تصویر
    # ========================================
    
    def open_image(self):
        """باز کردن تصویر"""
        file_path = filedialog.askopenfilename(
            title="انتخاب تصویر",
            initialdir=self.settings.get("last_directory", str(Path.home())),
            filetypes=[
                ("تصاویر", "*.png *.jpg *.jpeg *.bmp *.gif"),
                ("PNG", "*.png"),
                ("JPEG", "*.jpg *.jpeg"),
                ("تمام فایل‌ها", "*.*")
            ]
        )
        
        if file_path:
            self.load_image(file_path)
    
    def load_image(self, file_path):
        """بارگذاری تصویر"""
        try:
            self.original_image = Image.open(file_path).convert('RGB')
            self.current_image_path = file_path
            
            # ذخیره دایرکتوری
            self.settings["last_directory"] = str(Path(file_path).parent)
            
            # پاک کردن انتخاب‌ها
            self.selection_boxes.clear()
            self.clear_history()
            
            # نمایش تصویر
            self.reset_zoom()
            self.display_image()
            
            self.update_status(f"تصویر بارگذاری شد: {Path(file_path).name}")
            
        except Exception as e:
            messagebox.showerror("خطا", f"خطا در بارگذاری تصویر:\n{str(e)}")
    
    def on_drop(self, event):
        """Drag & Drop"""
        file_path = event.data.strip('{}')
        if Path(file_path).is_file():
            self.load_image(file_path)
    
    def display_image(self):
        """نمایش تصویر با باکس‌های انتخاب شده"""
        if self.original_image is None:
            return
        
        # محاسبه اندازه با زوم
        width = int(self.original_image.width * self.zoom_level)
        height = int(self.original_image.height * self.zoom_level)
        
        # تغییر اندازه
        self.display_image_obj = self.original_image.resize(
            (width, height), 
            Image.Resampling.LANCZOS
        )
        
        # رسم باکس‌ها
        draw = ImageDraw.Draw(self.display_image_obj)
        
        for i, box in enumerate(self.selection_boxes):
            # مقیاس‌بندی مختصات
            x1 = int(box.x1 * self.zoom_level)
            y1 = int(box.y1 * self.zoom_level)
            x2 = int(box.x2 * self.zoom_level)
            y2 = int(box.y2 * self.zoom_level)
            
            # رنگ باکس
            if box.new_price and box.new_price != box.original_price:
                box_color = '#3498db'  # آبی برای تغییر یافته
            elif box.original_price > 0:
                box_color = '#2ecc71'  # سبز برای شناسایی شده
            else:
                box_color = '#e74c3c'  # قرمز برای دستی
            
            # رسم مستطیل
            draw.rectangle([(x1, y1), (x2, y2)], 
                          outline=box_color, 
                          width=3)
            
            # شماره باکس
            draw.text((x1 + 5, y1 + 5), 
                     f"#{i+1}", 
                     fill=box_color,
                     font=ImageFont.load_default())
        
        # رسم مستطیل موقت (هنگام انتخاب)
        if self.temp_rect:
            draw.rectangle(self.temp_rect, 
                          outline='#f39c12', 
                          width=2)
        
        # تبدیل به PhotoImage
        self.photo_image = ImageTk.PhotoImage(self.display_image_obj)
        
        # نمایش در Canvas
        self.canvas.delete('all')
        self.canvas.create_image(0, 0, anchor='nw', image=self.photo_image)
        self.canvas.config(scrollregion=self.canvas.bbox('all'))
        
        # به‌روزرسانی zoom label
        self.zoom_label.config(text=f"زوم: {int(self.zoom_level * 100)}%")
    
    # ========================================
    # رویدادهای Canvas
    # ========================================
    
    def on_canvas_press(self, event):
        """کلیک موس"""
        if self.original_image is None:
            return
        
        # تبدیل مختصات Canvas به مختصات تصویر
        canvas_x = self.canvas.canvasx(event.x)
        canvas_y = self.canvas.canvasy(event.y)
        
        self.start_x = canvas_x / self.zoom_level
        self.start_y = canvas_y / self.zoom_level
    
    def on_canvas_drag(self, event):
        """کشیدن موس"""
        if self.original_image is None or self.start_x is None:
            return
        
        # تبدیل مختصات
        canvas_x = self.canvas.canvasx(event.x)
        canvas_y = self.canvas.canvasy(event.y)
        
        end_x = canvas_x / self.zoom_level
        end_y = canvas_y / self.zoom_level
        
        # محاسبه مستطیل
        x1 = min(self.start_x, end_x)
        y1 = min(self.start_y, end_y)
        x2 = max(self.start_x, end_x)
        y2 = max(self.start_y, end_y)
        
        # ذخیره مستطیل موقت (با مقیاس zoom)
        self.temp_rect = (
            int(x1 * self.zoom_level),
            int(y1 * self.zoom_level),
            int(x2 * self.zoom_level),
            int(y2 * self.zoom_level)
        )
        
        self.display_image()
    
    def on_canvas_release(self, event):
        """رها کردن موس"""
        if self.original_image is None or self.start_x is None or self.temp_rect is None:
            self.temp_rect = None
            self.start_x = None
            self.start_y = None
            return
        
        # محاسبه مختصات نهایی در مقیاس اصلی
        x1 = self.temp_rect[0] / self.zoom_level
        y1 = self.temp_rect[1] / self.zoom_level
        x2 = self.temp_rect[2] / self.zoom_level
        y2 = self.temp_rect[3] / self.zoom_level
        
        # بررسی حداقل اندازه
        if abs(x2 - x1) < 10 or abs(y2 - y1) < 10:
            self.temp_rect = None
            self.start_x = None
            self.start_y = None
            self.display_image()
            return
        
        # بسته به حالت
        if self.selection_mode == "ocr_region":
            # اجرای OCR در این ناحیه
            self.perform_ocr_on_region(x1, y1, x2, y2)
            self.selection_mode = "manual"  # بازگشت به حالت عادی
            self.update_status("OCR در ناحیه انتخاب شده انجام شد")
        else:
            # حالت انتخاب دستی
            self.prompt_for_price(x1, y1, x2, y2)
        
        # پاک کردن موقت
        self.temp_rect = None
        self.start_x = None
        self.start_y = None
        self.display_image()
    
    def on_mouse_wheel(self, event):
        """چرخ موس برای زوم"""
        if event.state & 0x0004:  # Ctrl فشرده شده
            if event.delta > 0:
                self.zoom_in()
            else:
                self.zoom_out()
        else:
            # اسکرول عمودی
            self.canvas.yview_scroll(int(-1 * (event.delta / 120)), "units")
    
    # ========================================
    # مدیریت انتخاب و OCR
    # ========================================
    
    def prompt_for_price(self, x1, y1, x2, y2):
        """درخواست قیمت از کاربر"""
        from tkinter import simpledialog
        
        price_str = simpledialog.askstring(
            "ورود قیمت",
            "قیمت را وارد کنید:",
            parent=self.root
        )
        
        if price_str:
            try:
                price = float(price_str.replace(',', ''))
                
                # ایجاد باکس جدید
                box = PriceBox(
                    x1=x1, y1=y1, x2=x2, y2=y2,
                    original_price=price,
                    text=price_str
                )
                
                # تشخیص رنگ پس‌زمینه
                if self.auto_detect_bg_var.get():
                    detected_color = self.detect_background_color(int(x1), int(y1), 
                                                                  int(x2), int(y2))
                    if detected_color:
                        box.bg_color = detected_color
                
                self.selection_boxes.append(box)
                self.save_to_history()
                self.update_selection_list()
                self.display_image()
                
            except ValueError:
                messagebox.showerror("خطا", "لطفاً یک عدد معتبر وارد کنید")
    
    def start_ocr_region_selection(self):
        """شروع حالت انتخاب ناحیه برای OCR"""
        if self.original_image is None:
            messagebox.showwarning("هشدار", "ابتدا یک تصویر باز کنید")
            return
        
        self.selection_mode = "ocr_region"
        self.update_status("ناحیه مورد نظر برای OCR را انتخاب کنید...")
        messagebox.showinfo("راهنما", 
                          "ناحیه‌ای که می‌خواهید قیمت‌ها در آن شناسایی شوند را با موس انتخاب کنید")
    
    def perform_ocr_on_region(self, x1, y1, x2, y2):
        """اجرای OCR در ناحیه مشخص شده - نسخه اصلاح شده"""
        try:
            # برش ناحیه از تصویر اصلی
            region = self.original_image.crop((int(x1), int(y1), int(x2), int(y2)))
            
            # پیش‌پردازش برای OCR بهتر
            processed_region, scale_factor = self.preprocess_for_ocr(region)
            
            # تنظیمات OCR فارسی
            custom_config = r'--oem 3 --psm 6 -l fas+eng'
            
            # OCR با جزئیات
            ocr_data = pytesseract.image_to_data(
                processed_region, 
                config=custom_config,
                output_type=pytesseract.Output.DICT
            )
            
            # پردازش نتایج
            found_prices = []
            n_boxes = len(ocr_data['text'])
            
            for i in range(n_boxes):
                confidence = int(ocr_data['conf'][i])
                if confidence > 30:  # حد آستانه اطمینان
                    text = ocr_data['text'][i].strip()
                    
                    # تشخیص قیمت
                    price = self.extract_price_from_text(text)
                    
                    if price and price > 0:
                        # محاسبه مختصات نسبت به تصویر اصلی
                        # تقسیم بر scale_factor برای تبدیل به مختصات اصلی
                        box_x = int(x1) + (ocr_data['left'][i] / scale_factor)
                        box_y = int(y1) + (ocr_data['top'][i] / scale_factor)
                        box_w = ocr_data['width'][i] / scale_factor
                        box_h = ocr_data['height'][i] / scale_factor
                        
                        box = PriceBox(
                            x1=box_x,
                            y1=box_y,
                            x2=box_x + box_w,
                            y2=box_y + box_h,
                            original_price=price,
                            text=text,
                            confidence=confidence
                        )
                        
                        # تشخیص رنگ پس‌زمینه
                        if self.auto_detect_bg_var.get():
                            detected_color = self.detect_background_color(
                                box.x1, box.y1, box.x2, box.y2
                            )
                            if detected_color:
                                box.bg_color = detected_color
                        
                        found_prices.append(box)
            
            if found_prices:
                self.selection_boxes.extend(found_prices)
                self.save_to_history()
                self.update_selection_list()
                self.display_image()
                
                messagebox.showinfo("موفق", 
                                  f"{len(found_prices)} قیمت شناسایی شد")
            else:
                messagebox.showwarning("هشدار", 
                                    "هیچ قیمتی در ناحیه انتخاب شده یافت نشد")
            
        except Exception as e:
            messagebox.showerror("خطا", f"خطا در OCR:\n{str(e)}")
            import traceback
            print(traceback.format_exc())

    
    def preprocess_for_ocr(self, image):
        """پیش‌پردازش تصویر برای OCR بهتر"""
        # تبدیل به Grayscale
        image = image.convert('L')
        
        # افزایش کنتراست
        enhancer = ImageEnhance.Contrast(image)
        image = enhancer.enhance(2.0)
        
        # افزایش وضوح
        enhancer = ImageEnhance.Sharpness(image)
        image = enhancer.enhance(1.5)
        
        # بزرگ‌نمایی برای OCR بهتر
        width, height = image.size
        scale_factor = 2  # ذخیره ضریب مقیاس
        image = image.resize((width * scale_factor, height * scale_factor), 
                            Image.Resampling.LANCZOS)
        
        # بازگشت تصویر و ضریب مقیاس
        return image, scale_factor

    
    def extract_price_from_text(self, text):
        """استخراج قیمت از متن"""
        # حذف کاراکترهای غیرعددی به جز ممیز و نقطه
        text = re.sub(r'[^\d,.]', '', text)
        
        # حذف ممیز و نقطه
        text = text.replace(',', '').replace('.', '')
        
        try:
            price = float(text)
            if price > 0:
                return price
        except (ValueError, TypeError):
            pass
        
        return None
    
    def detect_background_color(self, x1, y1, x2, y2):
        """تشخیص رنگ غالب پس‌زمینه در لبه‌های ناحیه"""
        try:
            # برش ناحیه
            x1, y1, x2, y2 = int(x1), int(y1), int(x2), int(y2)
            
            # اطمینان از محدوده معتبر
            x1 = max(0, x1)
            y1 = max(0, y1)
            x2 = min(self.original_image.width, x2)
            y2 = min(self.original_image.height, y2)
            
            if x2 <= x1 or y2 <= y1:
                return None
            
            region = self.original_image.crop((x1, y1, x2, y2))
            
            # تبدیل به آرایه NumPy
            img_array = np.array(region)
            
            # گرفتن پیکسل‌های لبه (فریم 5 پیکسلی)
            border_width = 5
            h, w = img_array.shape[:2]
            
            if h < border_width * 2 or w < border_width * 2:
                border_width = min(h, w) // 4
            
            top = img_array[:border_width, :]
            bottom = img_array[-border_width:, :]
            left = img_array[:, :border_width]
            right = img_array[:, -border_width:]
            
            # ترکیب همه پیکسل‌های لبه
            border_pixels = np.concatenate([
                top.reshape(-1, 3),
                bottom.reshape(-1, 3),
                left.reshape(-1, 3),
                right.reshape(-1, 3)
            ])
            
            # یافتن رنگ غالب
            colors = [tuple(pixel) for pixel in border_pixels]
            color_counter = Counter(colors)
            most_common = color_counter.most_common(1)[0][0]
            
            # تبدیل به Hex
            return '#{:02x}{:02x}{:02x}'.format(*most_common)
            
        except Exception as e:
            print(f"خطا در تشخیص رنگ: {e}")
            return None
    
    # ========================================
    # مدیریت لیست انتخاب‌ها
    # ========================================
    
    def update_selection_list(self):
        """به‌روزرسانی لیست انتخاب‌ها"""
        self.selection_listbox.delete(0, tk.END)
        
        for i, box in enumerate(self.selection_boxes):
            # متن نمایش
            if box.new_price and box.new_price != box.original_price:
                display_text = f"#{i+1} | {self.format_price(box.original_price)} ← {self.format_price(box.new_price)}"
            else:
                display_text = f"#{i+1} | {self.format_price(box.original_price)}"
            
            # افزودن اطمینان OCR
            if box.confidence < 100:
                display_text += f" (اطمینان: {int(box.confidence)}%)"
            
            self.selection_listbox.insert(tk.END, display_text)
    
    def on_selection_double_click(self, event):
        """ویرایش قیمت با double-click"""
        from tkinter import simpledialog
        
        selection = self.selection_listbox.curselection()
        if not selection:
            return
        
        index = selection[0]
        box = self.selection_boxes[index]
        
        # درخواست قیمت جدید
        current_price = box.new_price if box.new_price else box.original_price
        new_price_str = simpledialog.askstring(
            "ویرایش قیمت",
            f"قیمت فعلی: {self.format_price(current_price)}\nقیمت جدید:",
            initialvalue=str(int(current_price)),
            parent=self.root
        )
        
        if new_price_str:
            try:
                new_price = float(new_price_str.replace(',', ''))
                box.new_price = new_price
                self.save_to_history()
                self.update_selection_list()
                self.display_image()
                
            except ValueError:
                messagebox.showerror("خطا", "لطفاً یک عدد معتبر وارد کنید")
    
    def delete_selected_item(self):
        """حذف آیتم انتخاب شده از لیست"""
        selection = self.selection_listbox.curselection()
        if not selection:
            messagebox.showwarning("هشدار", "لطفاً یک آیتم را از لیست انتخاب کنید")
            return
        
        index = selection[0]
        
        # تأیید حذف
        result = messagebox.askyesno(
            "تأیید حذف",
            f"آیا از حذف آیتم #{index+1} اطمینان دارید؟"
        )
        
        if result:
            del self.selection_boxes[index]
            self.save_to_history()
            self.update_selection_list()
            self.display_image()
            self.update_status(f"آیتم #{index+1} حذف شد")
    
    # ========================================
    # اعمال تغییرات
    # ========================================
    
    def apply_changes_to_all(self):
        """اعمال تغییرات به همه باکس‌ها"""
        if not self.selection_boxes:
            messagebox.showwarning("هشدار", "هیچ باکسی انتخاب نشده است")
            return
        
        try:
            # دریافت مقادیر
            percent = float(self.percent_var.get())
            fixed = float(self.fixed_var.get())
            
            if percent == 0 and fixed == 0:
                messagebox.showwarning("هشدار", "لطفاً مقدار تغییر را وارد کنید")
                return
            
            # اعمال به همه
            for box in self.selection_boxes:
                current = box.new_price if box.new_price else box.original_price
                
                # محاسبه قیمت جدید
                new_price = current * (1 + percent / 100) + fixed
                box.new_price = round(new_price)
            
            self.save_to_history()
            self.update_selection_list()
            self.display_image()
            
            messagebox.showinfo("موفق", 
                              f"تغییرات به {len(self.selection_boxes)} مورد اعمال شد")
            
        except ValueError:
            messagebox.showerror("خطا", "لطفاً مقادیر معتبر وارد کنید")
    
    # ========================================
    # زوم و نمایش
    # ========================================
    
    def zoom_in(self):
        """بزرگنمایی"""
        if self.original_image is None:
            return
        
        self.zoom_level = min(self.zoom_level * 1.2, 5.0)
        self.display_image()
    
    def zoom_out(self):
        """کوچک‌نمایی"""
        if self.original_image is None:
            return
        
        self.zoom_level = max(self.zoom_level / 1.2, 0.1)
        self.display_image()
    
    def reset_zoom(self):
        """بازنشانی زوم"""
        if self.original_image is None:
            return
        
        # محاسبه زوم برای فیت شدن در Canvas
        canvas_width = self.canvas.winfo_width()
        canvas_height = self.canvas.winfo_height()
        
        if canvas_width > 10 and canvas_height > 10:
            zoom_w = canvas_width / self.original_image.width
            zoom_h = canvas_height / self.original_image.height
            self.zoom_level = min(zoom_w, zoom_h, 1.0)
        else:
            self.zoom_level = 1.0
        
        self.display_image()
    
    # ========================================
    # تاریخچه (Undo/Redo)
    # ========================================
    
    def save_to_history(self):
        """ذخیره وضعیت فعلی در تاریخچه"""
        # حذف تاریخچه‌های بعد از index فعلی
        self.history = self.history[:self.history_index + 1]
        
        # ذخیره کپی عمیق
        self.history.append(copy.deepcopy(self.selection_boxes))
        
        # محدود کردن تعداد
        if len(self.history) > self.max_history:
            self.history.pop(0)
        else:
            self.history_index += 1
        
        self.update_undo_redo_buttons()
    
    def undo(self):
        """بازگشت به وضعیت قبلی"""
        if self.history_index > 0:
            self.history_index -= 1
            self.selection_boxes = copy.deepcopy(self.history[self.history_index])
            self.update_selection_list()
            self.display_image()
            self.update_undo_redo_buttons()
    
    def redo(self):
        """رفتن به وضعیت بعدی"""
        if self.history_index < len(self.history) - 1:
            self.history_index += 1
            self.selection_boxes = copy.deepcopy(self.history[self.history_index])
            self.update_selection_list()
            self.display_image()
            self.update_undo_redo_buttons()
    
    def clear_history(self):
        """پاک کردن تاریخچه"""
        self.history = []
        self.history_index = -1
        self.save_to_history()
    
    def update_undo_redo_buttons(self):
        """به‌روزرسانی وضعیت دکمه‌های Undo/Redo"""
        if self.history_index > 0:
            self.undo_btn.config(state='normal')
        else:
            self.undo_btn.config(state='disabled')
        
        if self.history_index < len(self.history) - 1:
            self.redo_btn.config(state='normal')
        else:
            self.redo_btn.config(state='disabled')
    
    # ========================================
    # ذخیره تصویر نهایی
    # ========================================
    
    def save_image(self):
        """ذخیره تصویر نهایی"""
        if self.original_image is None:
            messagebox.showwarning("هشدار", "ابتدا یک تصویر باز کنید")
            return
        
        if not self.selection_boxes:
            messagebox.showwarning("هشدار", "هیچ تغییری اعمال نشده است")
            return
        
        # انتخاب مسیر ذخیره
        file_path = filedialog.asksaveasfilename(
            title="ذخیره تصویر",
            initialdir=self.settings.get("last_directory", str(Path.home())),
            defaultextension=".png",
            filetypes=[
                ("PNG", "*.png"),
                ("JPEG", "*.jpg"),
                ("تمام فایل‌ها", "*.*")
            ]
        )
        
        if file_path:
            try:
                # ایجاد تصویر نهایی
                final_image = self.create_final_image()
                
                # ذخیره
                final_image.save(file_path, quality=95)
                
                messagebox.showinfo("موفق", f"تصویر با موفقیت ذخیره شد:\n{file_path}")
                self.update_status(f"ذخیره شد: {Path(file_path).name}")
                
            except Exception as e:
                messagebox.showerror("خطا", f"خطا در ذخیره تصویر:\n{str(e)}")
    
    def create_final_image(self):
        """ایجاد تصویر نهایی با اعمال تغییرات - نسخه اصلاح شده"""
        try:
            # کپی از تصویر اصلی
            final_img = self.original_image.copy()
            
            # برای smooth text از لایه RGBA استفاده می‌کنیم
            if self.smooth_text_var.get():
                # تبدیل به RGBA
                final_img = final_img.convert('RGBA')
                # ایجاد لایه شفاف
                overlay = Image.new('RGBA', final_img.size, (0, 0, 0, 0))
                draw = ImageDraw.Draw(overlay)
            else:
                draw = ImageDraw.Draw(final_img)
            
            # دریافت تنظیمات
            font_size = int(self.font_size_var.get())
            text_color = self.text_color_var.get()
            default_bg = self.bg_color_var.get()
            
            # فونت
            font = self.get_best_font(font_size)
            
            # اعمال تغییرات به هر باکس
            for box in self.selection_boxes:
                # استفاده از قیمت جدید یا قدیمی
                price = box.new_price if box.new_price else box.original_price
                price_text = self.format_price(price)
                
                # رنگ پس‌زمینه
                bg_color = box.bg_color if self.auto_detect_bg_var.get() and box.bg_color else default_bg
                
                # مختصات باکس در تصویر اصلی
                x1, y1, x2, y2 = int(box.x1), int(box.y1), int(box.x2), int(box.y2)
                
                # اطمینان از محدوده معتبر
                x1 = max(0, min(x1, final_img.width))
                y1 = max(0, min(y1, final_img.height))
                x2 = max(0, min(x2, final_img.width))
                y2 = max(0, min(y2, final_img.height))
                
                if x2 <= x1 or y2 <= y1:
                    continue  # رد کردن باکس‌های نامعتبر
                
                # پر کردن پس‌زمینه
                if self.smooth_text_var.get():
                    # تبدیل رنگ hex به RGBA
                    bg_rgb = self.hex_to_rgb(bg_color)
                    draw.rectangle([(x1, y1), (x2, y2)], 
                                fill=bg_rgb + (255,))  # RGBA
                else:
                    draw.rectangle([(x1, y1), (x2, y2)], 
                                fill=bg_color)
                
                # محاسبه موقعیت مرکزی متن
                try:
                    # روش جدید (PIL >= 8.0.0)
                    bbox = draw.textbbox((0, 0), price_text, font=font)
                    text_width = bbox[2] - bbox[0]
                    text_height = bbox[3] - bbox[1]
                except AttributeError:
                    # روش قدیمی
                    text_width, text_height = draw.textsize(price_text, font=font)
                
                text_x = x1 + (x2 - x1 - text_width) // 2
                text_y = y1 + (y2 - y1 - text_height) // 2
                
                # سایه متن
                if self.text_shadow_var.get():
                    shadow_offset = max(1, font_size // 20)
                    shadow_color = '#888888'
                    
                    if self.smooth_text_var.get():
                        shadow_rgb = self.hex_to_rgb(shadow_color)
                        draw.text((text_x + shadow_offset, text_y + shadow_offset),
                                price_text,
                                font=font,
                                fill=shadow_rgb + (128,))  # نیمه شفاف
                    else:
                        draw.text((text_x + shadow_offset, text_y + shadow_offset),
                                price_text,
                                font=font,
                                fill=shadow_color)
                
                # متن اصلی
                if self.smooth_text_var.get():
                    text_rgb = self.hex_to_rgb(text_color)
                    draw.text((text_x, text_y),
                            price_text,
                            font=font,
                            fill=text_rgb + (255,))
                else:
                    draw.text((text_x, text_y),
                            price_text,
                            font=font,
                            fill=text_color)
            
            # ترکیب لایه‌ها
            if self.smooth_text_var.get():
                # ترکیب overlay با final_img
                final_img = Image.alpha_composite(final_img, overlay)
                # بازگشت به RGB
                final_img = final_img.convert('RGB')
            
            return final_img
            
        except Exception as e:
            print(f"خطا در ایجاد تصویر نهایی: {e}")
            import traceback
            print(traceback.format_exc())
            # بازگشت تصویر اصلی در صورت خطا
            return self.original_image.copy()

    
    def hex_to_rgb(self, hex_color):
        """تبدیل رنگ hex به RGB tuple - نسخه امن"""
        try:
            hex_color = hex_color.lstrip('#')
            if len(hex_color) == 6:
                return tuple(int(hex_color[i:i+2], 16) for i in (0, 2, 4))
            elif len(hex_color) == 3:
                return tuple(int(hex_color[i]*2, 16) for i in range(3))
            else:
                # پیش‌فرض: سفید
                return (255, 255, 255)
        except (ValueError, TypeError):
            return (255, 255, 255)

    # ========================================
    # توابع کمکی
    # ========================================
    
    def format_price(self, price):
        """فرمت قیمت با جداکننده هزارگان"""
        return f"{int(price):,}".replace(',', '٬')
    
    def choose_text_color(self):
        """انتخاب رنگ متن"""
        color = colorchooser.askcolor(
            initialcolor=self.text_color_var.get(),
            title="انتخاب رنگ متن"
        )
        if color[1]:
            self.text_color_var.set(color[1])
    
    def choose_bg_color(self):
        """انتخاب رنگ پس‌زمینه"""
        color = colorchooser.askcolor(
            initialcolor=self.bg_color_var.get(),
            title="انتخاب رنگ پس‌زمینه"
        )
        if color[1]:
            self.bg_color_var.set(color[1])
    
    def clear_all_selections(self):
        """پاک کردن همه انتخاب‌ها"""
        if not self.selection_boxes:
            return
        
        result = messagebox.askyesno(
            "تأیید",
            f"آیا از پاک کردن {len(self.selection_boxes)} مورد اطمینان دارید؟"
        )
        
        if result:
            self.selection_boxes.clear()
            self.save_to_history()
            self.update_selection_list()
            self.display_image()
    
    def print_preview(self):
        """پیش‌نمایش تصویر نهایی - نسخه اصلاح شده"""
        if self.original_image is None:
            messagebox.showwarning("هشدار", "ابتدا یک تصویر باز کنید")
            return
        
        if not self.selection_boxes:
            messagebox.showwarning("هشدار", "هیچ تغییری اعمال نشده است")
            return
        
        try:
            # ایجاد تصویر نهایی
            preview_img = self.create_final_image()
            
            if preview_img is None:
                messagebox.showerror("خطا", "خطا در ایجاد پیش‌نمایش")
                return
            
            # نمایش در پنجره جدید
            preview_window = tk.Toplevel(self.root)
            preview_window.title("پیش‌نمایش")
            preview_window.geometry("800x600")
            
            # تغییر اندازه برای نمایش
            display_width = 800
            display_height = 600
            
            img_ratio = preview_img.width / preview_img.height
            canvas_ratio = display_width / display_height
            
            if img_ratio > canvas_ratio:
                new_width = display_width
                new_height = int(display_width / img_ratio)
            else:
                new_height = display_height
                new_width = int(display_height * img_ratio)
            
            preview_resized = preview_img.resize((new_width, new_height), 
                                                Image.Resampling.LANCZOS)
            
            photo = ImageTk.PhotoImage(preview_resized)
            
            canvas = tk.Canvas(preview_window, width=display_width, height=display_height,
                              bg='#2c3e50')
            canvas.pack()
            canvas.create_image(display_width//2, display_height//2, 
                              image=photo, anchor='center')
            
            # نگه داشتن reference
            canvas.image = photo
            
            # دکمه بستن
            close_btn = ttk.Button(preview_window, text="بستن", 
                                  command=preview_window.destroy)
            close_btn.pack(pady=10)
            
        except Exception as e:
            messagebox.showerror("خطا", f"خطا در پیش‌نمایش:\n{str(e)}")
            import traceback
            print(traceback.format_exc())
    
    def update_status(self, message):
        """به‌روزرسانی نوار وضعیت"""
        self.status_bar.config(text=message)
        self.root.update_idletasks()
    
    # ========================================
    # کلیدهای میانبر
    # ========================================
    
    def bind_shortcuts(self):
        """اتصال کلیدهای میانبر"""
        self.root.bind('<Control-o>', lambda e: self.open_image())
        self.root.bind('<Control-s>', lambda e: self.save_image())
        self.root.bind('<Control-z>', lambda e: self.undo())
        self.root.bind('<Control-y>', lambda e: self.redo())
        self.root.bind('<Control-plus>', lambda e: self.zoom_in())
        self.root.bind('<Control-minus>', lambda e: self.zoom_out())
        self.root.bind('<Control-0>', lambda e: self.reset_zoom())
        self.root.bind('<Delete>', lambda e: self.delete_selected_item())
    
    def on_closing(self):
        """هنگام بستن برنامه"""
        self.save_settings()
        self.root.destroy()

# ========================================
# اجرای برنامه
# ========================================

def main():
    root = TkinterDnD.Tk()
    app = PriceEditorApp(root)
    root.protocol("WM_DELETE_WINDOW", app.on_closing)
    root.mainloop()

if __name__ == "__main__":
    main()
