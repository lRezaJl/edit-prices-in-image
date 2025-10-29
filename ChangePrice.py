# ========================================
# Import کتابخانه‌های مورد نیاز
# ========================================

import tkinter as tk
from tkinter import ttk, filedialog, messagebox, colorchooser, simpledialog
from tkinterdnd2 import DND_FILES, TkinterDnD
from PIL import Image, ImageTk, ImageDraw, ImageFont
import pytesseract
from pathlib import Path
from dataclasses import dataclass
from typing import Optional, List
import copy
import json
import re

# ========================================
# تنظیمات pytesseract (مسیر Tesseract)
# ========================================

try:
    import platform
    if platform.system() == 'Windows':
        possible_paths = [
            r'C:\Program Files\Tesseract-OCR\tesseract.exe',
            r'C:\Program Files (x86)\Tesseract-OCR\tesseract.exe',
        ]
        for path in possible_paths:
            if Path(path).exists():
                pytesseract.pytesseract.tesseract_cmd = path
                break
except:
    pass

# ========================================
# کلاس‌های داده
# ========================================

@dataclass
class PriceBox:
    """کلاس برای ذخیره اطلاعات هر باکس قیمت"""
    x1: float
    y1: float
    x2: float
    y2: float
    original_price: float = 0
    new_price: Optional[float] = None
    text: str = ""
    confidence: int = 100

# ========================================
# توابع کمکی
# ========================================

def persian_to_english_digits(text):
    """تبدیل اعداد فارسی به انگلیسی"""
    persian_digits = '۰۱۲۳۴۵۶۷۸۹'
    english_digits = '0123456789'
    translation = str.maketrans(persian_digits, english_digits)
    return text.translate(translation)

def extract_number(text):
    """استخراج عدد از متن"""
    text = persian_to_english_digits(text)
    text = text.replace(',', '').replace('٬', '')
    numbers = re.findall(r'\d+\.?\d*', text)
    if numbers:
        try:
            return float(numbers[0])
        except:
            return None
    return None

# ========================================
# کلاس اصلی برنامه
# ========================================

class PriceEditorApp:
    def __init__(self, root):
        self.root = root
        self.root.title("ویرایشگر هوشمند قیمت تصویر - Smart Price Editor v2.0")
        self.root.geometry("1500x950")
        
        # متغیرهای اصلی
        self.original_image = None
        self.current_image = None
        self.photo_image = None
        self.image_path = None
        
        # متغیرهای انتخاب
        self.selection_boxes = []
        self.start_x = None
        self.start_y = None
        self.temp_rect = None
        self.is_selecting = False
        
        # Zoom
        self.zoom_factor = 1.0
        self.min_zoom = 0.1
        self.max_zoom = 5.0
        
        # تاریخچه
        self.history = []
        self.history_index = -1
        self.max_history = 30
        
        # OCR
        self.ocr_language = 'fas+eng'
        
        # تنظیمات
        self.settings_file = Path.home() / '.price_editor_settings.json'
        self.load_settings()
        
        # ساخت UI
        self.setup_ui()
        self.bind_shortcuts()
        self.update_status("آماده - تصویر خود را باز کنید")
        
    def load_settings(self):
        """بارگذاری تنظیمات"""
        default_settings = {
            'font_size': 20,
            'text_color': 'black',
            'bg_color': 'white',
            'percent_change': 0,
            'fixed_change': 0,
            'last_directory': str(Path.home())
        }
        
        try:
            if self.settings_file.exists():
                with open(self.settings_file, 'r', encoding='utf-8') as f:
                    self.settings = {**default_settings, **json.load(f)}
            else:
                self.settings = default_settings
        except:
            self.settings = default_settings
    
    def save_settings(self):
        """ذخیره تنظیمات"""
        try:
            self.settings.update({
                'font_size': int(self.font_size_var.get()),
                'text_color': self.text_color_var.get(),
                'bg_color': self.bg_color_var.get(),
                'percent_change': float(self.percent_var.get() or 0),
                'fixed_change': float(self.fixed_var.get() or 0),
            })
            
            with open(self.settings_file, 'w', encoding='utf-8') as f:
                json.dump(self.settings, f, indent=2, ensure_ascii=False)
        except:
            pass
    
    # ========================================
    # ساخت رابط کاربری
    # ========================================
    
    def setup_ui(self):
        """ایجاد رابط کاربری"""
        main_frame = tk.Frame(self.root)
        main_frame.pack(fill='both', expand=True)
        
        # Toolbar
        self.create_toolbar(main_frame)
        
        # Content area
        content = tk.Frame(main_frame)
        content.pack(fill='both', expand=True, padx=5, pady=5)
        
        # Panel چپ - کنترل‌ها
        self.create_control_panel(content)
        
        # Panel راست - تصویر
        self.create_image_panel(content)
        
        # Status bar
        self.create_status_bar(main_frame)
    
    def create_toolbar(self, parent):
        """ایجاد نوار ابزار"""
        toolbar = tk.Frame(parent, bg='#2c3e50', height=60)
        toolbar.pack(fill='x', padx=5, pady=5)
        toolbar.pack_propagate(False)
        
        # دکمه باز کردن
        tk.Button(toolbar, text="📁 باز کردن", 
                  command=self.open_image, 
                  bg='#3498db', fg='white',
                  font=('Arial', 10, 'bold'),
                  padx=10, pady=5).pack(side='left', padx=5)
        
        # دکمه OCR
        tk.Button(toolbar, text="🔍 شناسایی خودکار", 
                  command=self.auto_detect_prices,
                  bg='#9b59b6', fg='white',
                  font=('Arial', 10, 'bold'),
                  padx=10, pady=5).pack(side='left', padx=5)
        
        tk.Frame(toolbar, width=2, bg='#34495e').pack(side='left', fill='y', padx=10)
        
        # Undo/Redo
        self.undo_btn = tk.Button(toolbar, text="↶ برگشت",
                                  command=self.undo,
                                  bg='#95a5a6', fg='white',
                                  font=('Arial', 10),
                                  state='disabled',
                                  padx=10, pady=5)
        self.undo_btn.pack(side='left', padx=2)
        
        self.redo_btn = tk.Button(toolbar, text="↷ جلو",
                                  command=self.redo,
                                  bg='#95a5a6', fg='white',
                                  font=('Arial', 10),
                                  state='disabled',
                                  padx=10, pady=5)
        self.redo_btn.pack(side='left', padx=2)
        
        # پاک کردن
        tk.Button(toolbar, text="🗑️ پاک کردن همه",
                  command=self.clear_all_selections,
                  bg='#e74c3c', fg='white',
                  font=('Arial', 10),
                  padx=10, pady=5).pack(side='left', padx=5)
        
        tk.Frame(toolbar, width=2, bg='#34495e').pack(side='left', fill='y', padx=10)
        
        # Zoom
        tk.Label(toolbar, text="🔎 بزرگنمایی:", 
                 bg='#2c3e50', fg='white',
                 font=('Arial', 9)).pack(side='left', padx=5)
        
        tk.Button(toolbar, text="➕",
                  command=self.zoom_in,
                  bg='#16a085', fg='white',
                  font=('Arial', 10, 'bold'),
                  width=3, pady=5).pack(side='left', padx=2)
        
        self.zoom_label = tk.Label(toolbar, text="100%",
                                   bg='#2c3e50', fg='white',
                                   font=('Arial', 9, 'bold'),
                                   width=6)
        self.zoom_label.pack(side='left', padx=5)
        
        tk.Button(toolbar, text="➖",
                  command=self.zoom_out,
                  bg='#16a085', fg='white',
                  font=('Arial', 10, 'bold'),
                  width=3, pady=5).pack(side='left', padx=2)
        
        tk.Button(toolbar, text="🔄",
                  command=self.reset_zoom,
                  bg='#16a085', fg='white',
                  font=('Arial', 10, 'bold'),
                  width=3, pady=5).pack(side='left', padx=2)
    
    def create_control_panel(self, parent):
        """ایجاد پنل کنترل"""
        panel = tk.Frame(parent, bg='#ecf0f1', width=350)
        panel.pack(side='left', fill='y', padx=(0, 5))
        panel.pack_propagate(False)
        
        # عنوان
        tk.Label(panel, text="⚙️ تنظیمات و کنترل‌ها", 
                 bg='#34495e', fg='white',
                 font=('Arial', 12, 'bold'),
                 pady=10).pack(fill='x')
        
        # لیست انتخاب‌ها
        list_frame = tk.LabelFrame(panel, text="📋 نواحی انتخاب شده",
                                   font=('Arial', 10, 'bold'),
                                   bg='#ecf0f1')
        list_frame.pack(fill='both', expand=True, padx=10, pady=10)
        
        self.selection_listbox = tk.Listbox(list_frame, font=('Courier', 9))
        scrollbar = tk.Scrollbar(list_frame)
        scrollbar.pack(side='right', fill='y')
        self.selection_listbox.pack(fill='both', expand=True)
        self.selection_listbox.config(yscrollcommand=scrollbar.set)
        scrollbar.config(command=self.selection_listbox.yview)
        self.selection_listbox.bind('<Double-Button-1>', self.on_selection_double_click)
        
        # تنظیمات تغییر قیمت
        change_frame = tk.LabelFrame(panel, text="💰 تنظیمات تغییر قیمت",
                                     font=('Arial', 10, 'bold'),
                                     bg='#ecf0f1')
        change_frame.pack(fill='x', padx=10, pady=10)
        
        tk.Label(change_frame, text="درصد تغییر:", bg='#ecf0f1').grid(row=0, column=0, sticky='w', padx=5, pady=5)
        self.percent_var = tk.StringVar(value=str(self.settings['percent_change']))
        tk.Entry(change_frame, textvariable=self.percent_var, width=15).grid(row=0, column=1, padx=5, pady=5)
        
        tk.Label(change_frame, text="تغییر ثابت:", bg='#ecf0f1').grid(row=1, column=0, sticky='w', padx=5, pady=5)
        self.fixed_var = tk.StringVar(value=str(self.settings['fixed_change']))
        tk.Entry(change_frame, textvariable=self.fixed_var, width=15).grid(row=1, column=1, padx=5, pady=5)
        
        tk.Button(change_frame, text="اعمال تغییرات",
                  command=self.apply_changes_to_all,
                  bg='#27ae60', fg='white',
                  font=('Arial', 10, 'bold')).grid(row=2, column=0, columnspan=2, pady=10)
        
        # تنظیمات ظاهر
        appearance_frame = tk.LabelFrame(panel, text="🎨 تنظیمات ظاهر متن",
                                        font=('Arial', 10, 'bold'),
                                        bg='#ecf0f1')
        appearance_frame.pack(fill='x', padx=10, pady=10)
        
        tk.Label(appearance_frame, text="اندازه فونت:", bg='#ecf0f1').grid(row=0, column=0, sticky='w', padx=5, pady=5)
        self.font_size_var = tk.StringVar(value=str(self.settings['font_size']))
        tk.Spinbox(appearance_frame, from_=10, to=100, textvariable=self.font_size_var, width=13).grid(row=0, column=1, padx=5, pady=5)
        
        tk.Label(appearance_frame, text="رنگ متن:", bg='#ecf0f1').grid(row=1, column=0, sticky='w', padx=5, pady=5)
        self.text_color_var = tk.StringVar(value=self.settings['text_color'])
        color_frame = tk.Frame(appearance_frame, bg='#ecf0f1')
        color_frame.grid(row=1, column=1, padx=5, pady=5)
        tk.Entry(color_frame, textvariable=self.text_color_var, width=10).pack(side='left')
        tk.Button(color_frame, text="🎨", command=self.choose_text_color, width=2).pack(side='left', padx=2)
        
        tk.Label(appearance_frame, text="رنگ پس‌زمینه:", bg='#ecf0f1').grid(row=2, column=0, sticky='w', padx=5, pady=5)
        self.bg_color_var = tk.StringVar(value=self.settings['bg_color'])
        bg_frame = tk.Frame(appearance_frame, bg='#ecf0f1')
        bg_frame.grid(row=2, column=1, padx=5, pady=5)
        tk.Entry(bg_frame, textvariable=self.bg_color_var, width=10).pack(side='left')
        tk.Button(bg_frame, text="🎨", command=self.choose_bg_color, width=2).pack(side='left', padx=2)
        
        # دکمه‌های ذخیره/چاپ
        save_frame = tk.Frame(panel, bg='#ecf0f1')
        save_frame.pack(fill='x', padx=10, pady=10)
        
        tk.Button(save_frame, text="💾 ذخیره تصویر",
                  command=self.save_image,
                  bg='#2980b9', fg='white',
                  font=('Arial', 11, 'bold'),
                  height=2).pack(fill='x', pady=5)
        
        tk.Button(save_frame, text="🖨️ پیش‌نمایش چاپ",
                  command=self.print_preview,
                  bg='#8e44ad', fg='white',
                  font=('Arial', 11, 'bold'),
                  height=2).pack(fill='x', pady=5)
    
    def create_image_panel(self, parent):
        """ایجاد پنل تصویر"""
        panel = tk.Frame(parent, bg='#bdc3c7')
        panel.pack(side='right', fill='both', expand=True)
        
        # Canvas با scrollbar
        canvas_frame = tk.Frame(panel)
        canvas_frame.pack(fill='both', expand=True)
        
        self.canvas = tk.Canvas(canvas_frame, bg='#95a5a6', cursor='crosshair')
        
        h_scrollbar = tk.Scrollbar(canvas_frame, orient='horizontal', command=self.canvas.xview)
        v_scrollbar = tk.Scrollbar(canvas_frame, orient='vertical', command=self.canvas.yview)
        
        self.canvas.configure(xscrollcommand=h_scrollbar.set, yscrollcommand=v_scrollbar.set)
        
        h_scrollbar.pack(side='bottom', fill='x')
        v_scrollbar.pack(side='right', fill='y')
        self.canvas.pack(side='left', fill='both', expand=True)
        
        # رویدادها
        self.canvas.bind('<ButtonPress-1>', self.on_mouse_press)
        self.canvas.bind('<B1-Motion>', self.on_mouse_drag)
        self.canvas.bind('<ButtonRelease-1>', self.on_mouse_release)
        self.canvas.bind('<MouseWheel>', self.on_mousewheel)
        
        # Drag & Drop
        self.canvas.drop_target_register(DND_FILES)
        self.canvas.dnd_bind('<<Drop>>', self.on_drop)
    
    def create_status_bar(self, parent):
        """ایجاد نوار وضعیت"""
        self.status_bar = tk.Label(parent, text="آماده", 
                                   bd=1, relief='sunken', anchor='w',
                                   bg='#ecf0f1', font=('Arial', 9))
        self.status_bar.pack(side='bottom', fill='x')
    
    # ========================================
    # مدیریت تاریخچه
    # ========================================
    
    def save_to_history(self):
        """ذخیره در تاریخچه"""
        self.history = self.history[:self.history_index + 1]
        state = copy.deepcopy(self.selection_boxes)
        self.history.append(state)
        
        if len(self.history) > self.max_history:
            self.history.pop(0)
        else:
            self.history_index += 1
        
        self.update_undo_redo_buttons()
    
    def undo(self):
        """برگشت"""
        if self.history_index > 0:
            self.history_index -= 1
            self.selection_boxes = copy.deepcopy(self.history[self.history_index])
            self.display_image()
            self.update_selection_list()
            self.update_status("برگشت به مرحله قبل")
        
        self.update_undo_redo_buttons()
    
    def redo(self):
        """جلو"""
        if self.history_index < len(self.history) - 1:
            self.history_index += 1
            self.selection_boxes = copy.deepcopy(self.history[self.history_index])
            self.display_image()
            self.update_selection_list()
            self.update_status("رفتن به مرحله بعد")
        
        self.update_undo_redo_buttons()
    
    def update_undo_redo_buttons(self):
        """به‌روزرسانی دکمه‌ها"""
        try:
            if self.history_index > 0:
                self.undo_btn.config(state='normal')
            else:
                self.undo_btn.config(state='disabled')
            
            if self.history_index < len(self.history) - 1:
                self.redo_btn.config(state='normal')
            else:
                self.redo_btn.config(state='disabled')
        except:
            pass
    
    # ========================================
    # مدیریت تصویر
    # ========================================
    
    def open_image(self):
        """باز کردن تصویر"""
        file_path = filedialog.askopenfilename(
            title="انتخاب تصویر",
            initialdir=self.settings['last_directory'],
            filetypes=[
                ("تصاویر", "*.jpg *.jpeg *.png *.bmp *.gif"),
                ("همه فایل‌ها", "*.*")
            ]
        )
        
        if file_path:
            self.load_image(file_path)
    
    def on_drop(self, event):
        """هنگام drop فایل"""
        file_path = event.data
        if file_path.startswith('{'):
            file_path = file_path[1:-1]
        
        if Path(file_path).suffix.lower() in ['.jpg', '.jpeg', '.png', '.bmp', '.gif']:
            self.load_image(file_path)
    
    def load_image(self, path):
        """بارگذاری تصویر"""
        try:
            self.original_image = Image.open(path)
            self.image_path = path
            self.settings['last_directory'] = str(Path(path).parent)
            
            # ریست
            self.selection_boxes = []
            self.zoom_factor = 1.0
            self.clear_history()
            
            self.display_image()
            self.update_selection_list()
            self.update_status(f"تصویر بارگذاری شد: {Path(path).name}")
            
        except Exception as e:
            messagebox.showerror("خطا", f"خطا در بارگذاری تصویر:\n{str(e)}")
    
    def display_image(self):
        """نمایش تصویر"""
        if self.original_image is None:
            return
        
        # کپی تصویر
        img = self.original_image.copy()
        draw = ImageDraw.Draw(img)
        
        # رسم باکس‌ها
        for box in self.selection_boxes:
            color = 'green' if box.original_price else 'red'
            draw.rectangle(
                [(box.x1, box.y1), (box.x2, box.y2)],
                outline=color,
                width=3
            )
        
        # Zoom
        new_size = (int(img.width * self.zoom_factor), 
                   int(img.height * self.zoom_factor))
        img = img.resize(new_size, Image.Resampling.LANCZOS)
        
        self.current_image = img
        self.photo_image = ImageTk.PhotoImage(img)
        
        # نمایش در Canvas
        self.canvas.delete('all')
        self.canvas.create_image(0, 0, anchor='nw', image=self.photo_image)
        self.canvas.config(scrollregion=self.canvas.bbox('all'))
        
        self.zoom_label.config(text=f"{int(self.zoom_factor * 100)}%")
    
    # ========================================
    # Zoom
    # ========================================
    
    def zoom_in(self):
        """بزرگنمایی"""
        if self.zoom_factor < self.max_zoom:
            self.zoom_factor *= 1.2
            self.display_image()
    
    def zoom_out(self):
        """کوچک‌نمایی"""
        if self.zoom_factor > self.min_zoom:
            self.zoom_factor /= 1.2
            self.display_image()
    
    def reset_zoom(self):
        """ریست zoom"""
        self.zoom_factor = 1.0
        self.display_image()
    
    def on_mousewheel(self, event):
        """چرخ موس برای zoom"""
        if event.state & 0x0004:  # Ctrl
            if event.delta > 0:
                self.zoom_in()
            else:
                self.zoom_out()
    
    # ========================================
    # انتخاب دستی
    # ========================================
    
    def on_mouse_press(self, event):
        """شروع انتخاب"""
        if self.current_image is None:
            return
        
        canvas_x = self.canvas.canvasx(event.x)
        canvas_y = self.canvas.canvasy(event.y)
        
        self.start_x = canvas_x / self.zoom_factor
        self.start_y = canvas_y / self.zoom_factor
        self.is_selecting = True
    
    def on_mouse_drag(self, event):
        """کشیدن"""
        if not self.is_selecting or self.current_image is None:
            return
        
        canvas_x = self.canvas.canvasx(event.x)
        canvas_y = self.canvas.canvasy(event.y)
        
        current_x = canvas_x / self.zoom_factor
        current_y = canvas_y / self.zoom_factor
        
        if self.temp_rect:
            self.canvas.delete(self.temp_rect)
        
        x1 = min(self.start_x, current_x) * self.zoom_factor
        y1 = min(self.start_y, current_y) * self.zoom_factor
        x2 = max(self.start_x, current_x) * self.zoom_factor
        y2 = max(self.start_y, current_y) * self.zoom_factor
        
        self.temp_rect = self.canvas.create_rectangle(
            x1, y1, x2, y2,
            outline='yellow',
            width=2,
            dash=(5, 5)
        )
    
    def on_mouse_release(self, event):
        """پایان انتخاب"""
        if not self.is_selecting or self.current_image is None:
            return
        
        canvas_x = self.canvas.canvasx(event.x)
        canvas_y = self.canvas.canvasy(event.y)
        
        end_x = canvas_x / self.zoom_factor
        end_y = canvas_y / self.zoom_factor
        
        if self.temp_rect:
            self.canvas.delete(self.temp_rect)
            self.temp_rect = None
        
        self.is_selecting = False
        
        width = abs(end_x - self.start_x)
        height = abs(end_y - self.start_y)
        
        if width < 10 or height < 10:
            return
        
        # درخواست قیمت
        price_str = simpledialog.askstring(
            "ورود قیمت",
            "قیمت فعلی این ناحیه را وارد کنید:\n(فقط عدد - بدون ویرگول)",
            parent=self.root
        )
        
        if price_str:
            try:
                price_str = price_str.replace(',', '').replace('٬', '').strip()
                price = float(price_str)
                
                if price <= 0:
                    messagebox.showwarning("هشدار", "قیمت باید بزرگتر از صفر باشد")
                    return
                
                box = PriceBox(
                    min(self.start_x, end_x),
                    min(self.start_y, end_y),
                    max(self.start_x, end_x),
                    max(self.start_y, end_y),
                    original_price=price,
                    new_price=price,
                    text=self.format_price(price)
                )
                
                self.selection_boxes.append(box)
                self.save_to_history()
                self.display_image()
                self.update_selection_list()
                self.update_status(f"باکس جدید: {self.format_price(price)}")
                
            except ValueError:
                messagebox.showerror("خطا", "لطفا عدد معتبر وارد کنید")
    
    # ========================================
    # OCR
    # ========================================
    
    def auto_detect_prices(self):
        """شناسایی خودکار با OCR"""
        if self.original_image is None:
            messagebox.showwarning("هشدار", "ابتدا تصویری باز کنید")
            return
        
        try:
            self.update_status("در حال شناسایی قیمت‌ها...")
            self.root.update()
            
            # OCR
            data = pytesseract.image_to_data(
                self.original_image,
                lang=self.ocr_language,
                output_type=pytesseract.Output.DICT
            )
            
            detected_count = 0
            
            for i in range(len(data['text'])):
                text = data['text'][i].strip()
                conf = int(data['conf'][i])
                
                if conf < 50 or not text:
                    continue
                
                # استخراج عدد
                number = extract_number(text)
                
                if number and number > 0:
                    x, y, w, h = data['left'][i], data['top'][i], data['width'][i], data['height'][i]
                    
                    box = PriceBox(
                        x, y, x + w, y + h,
                        original_price=number,
                        new_price=number,
                        text=text,
                        confidence=conf
                    )
                    
                    self.selection_boxes.append(box)
                    detected_count += 1
            
            if detected_count > 0:
                self.save_to_history()
                self.display_image()
                self.update_selection_list()
                self.update_status(f"✅ {detected_count} قیمت شناسایی شد")
                messagebox.showinfo("موفق", f"{detected_count} قیمت با موفقیت شناسایی شد")
            else:
                self.update_status("هیچ قیمتی شناسایی نشد")
                messagebox.showinfo("اطلاعات", "متاسفانه هیچ قیمتی در تصویر شناسایی نشد")
                
        except Exception as e:
            messagebox.showerror("خطا", f"خطا در شناسایی خودکار:\n{str(e)}")
            self.update_status("خطا در OCR")
    
    # ========================================
    # اعمال تغییرات
    # ========================================
    
    def apply_changes_to_all(self):
        """اعمال تغییرات به همه"""
        if not self.selection_boxes:
            messagebox.showwarning("هشدار", "هیچ باکسی انتخاب نشده است")
            return
        
        try:
            percent = float(self.percent_var.get() or 0)
            fixed = float(self.fixed_var.get() or 0)
            
            if percent == 0 and fixed == 0:
                messagebox.showinfo("اطلاعات", "هیچ تغییری اعمال نشد (درصد و مقدار ثابت صفر است)")
                return
            
            for box in self.selection_boxes:
                # محاسبه قیمت جدید
                new_price = box.original_price
                new_price += (new_price * percent / 100)
                new_price += fixed
                
                box.new_price = max(0, new_price)
            
            self.save_to_history()
            self.display_image()
            self.update_selection_list()
            self.update_status(f"تغییرات اعمال شد: {percent}% + {fixed}")
            
        except ValueError:
            messagebox.showerror("خطا", "مقادیر وارد شده معتبر نیستند")
    
    # ========================================
    # مدیریت لیست
    # ========================================
    
    def update_selection_list(self):
        """به‌روزرسانی لیست انتخاب‌ها"""
        self.selection_listbox.delete(0, 'end')
        
        for i, box in enumerate(self.selection_boxes):
            original = self.format_price(box.original_price)
            new = self.format_price(box.new_price) if box.new_price else original
            
            if box.new_price and box.new_price != box.original_price:
                diff = box.new_price - box.original_price
                percent_change = (diff / box.original_price * 100) if box.original_price else 0
                
                item_text = f"#{i+1} | {original} ← {new} ({percent_change:+.1f}%)"
            else:
                item_text = f"#{i+1} | {original}"
            
            self.selection_listbox.insert('end', item_text)
    
    def on_selection_double_click(self, event):
        """دابل کلیک روی آیتم"""
        selection = self.selection_listbox.curselection()
        if not selection:
            return
        
        index = selection[0]
        if index >= len(self.selection_boxes):
            return
        
        box = self.selection_boxes[index]
        
        # پنجره ویرایش
        dialog = tk.Toplevel(self.root)
        dialog.title("ویرایش قیمت")
        dialog.geometry("350x220")
        dialog.transient(self.root)
        dialog.grab_set()
        
        # قیمت فعلی
        tk.Label(dialog, text="قیمت فعلی:", font=('Arial', 10, 'bold')).pack(pady=10)
        tk.Label(dialog, text=self.format_price(box.original_price), 
                font=('Arial', 12)).pack()
        
        # قیمت جدید
        tk.Label(dialog, text="قیمت جدید:", font=('Arial', 10, 'bold')).pack(pady=10)
        price_entry = tk.Entry(dialog, font=('Arial', 12), width=20, justify='center')
        price_entry.pack(pady=5)
        price_entry.insert(0, str(box.new_price) if box.new_price else str(box.original_price))
        price_entry.select_range(0, 'end')
        price_entry.focus()
        
        def save_change():
            try:
                new_value = price_entry.get().replace(',', '').replace('٬', '').strip()
                new_price = float(new_value)
                
                if new_price <= 0:
                    messagebox.showwarning("هشدار", "قیمت باید بزرگتر از صفر باشد", parent=dialog)
                    return
                
                box.new_price = new_price
                self.save_to_history()
                self.display_image()
                self.update_selection_list()
                dialog.destroy()
                
            except ValueError:
                messagebox.showerror("خطا", "لطفا عدد معتبر وارد کنید", parent=dialog)
        
        def delete_box():
            if messagebox.askyesno("تایید", "آیا مطمئن هستید؟", parent=dialog):
                self.selection_boxes.pop(index)
                self.save_to_history()
                self.display_image()
                self.update_selection_list()
                dialog.destroy()
        
        # دکمه‌ها
        btn_frame = tk.Frame(dialog)
        btn_frame.pack(pady=20)
        
        tk.Button(btn_frame, text="✅ ذخیره", command=save_change,
                 bg='#27ae60', fg='white', font=('Arial', 10, 'bold'),
                 width=10).pack(side='left', padx=5)
        
        tk.Button(btn_frame, text="🗑️ حذف", command=delete_box,
                 bg='#e74c3c', fg='white', font=('Arial', 10, 'bold'),
                 width=10).pack(side='left', padx=5)
        
        tk.Button(btn_frame, text="❌ انصراف", command=dialog.destroy,
                 bg='#95a5a6', fg='white', font=('Arial', 10, 'bold'),
                 width=10).pack(side='left', padx=5)
        
        price_entry.bind('<Return>', lambda e: save_change())
        dialog.bind('<Escape>', lambda e: dialog.destroy())
    
    def clear_all_selections(self):
        """پاک کردن همه انتخاب‌ها"""
        if not self.selection_boxes:
            return
        
        if messagebox.askyesno("تایید", "آیا از پاک کردن همه انتخاب‌ها مطمئن هستید؟"):
            self.selection_boxes.clear()
            self.save_to_history()
            self.display_image()
            self.update_selection_list()
            self.update_status("همه انتخاب‌ها پاک شدند")
    
    # ========================================
    # انتخاب رنگ
    # ========================================
    
    def choose_text_color(self):
        """انتخاب رنگ متن"""
        color = colorchooser.askcolor(
            color=self.text_color_var.get(),
            title="انتخاب رنگ متن"
        )
        if color[1]:
            self.text_color_var.set(color[1])
    
    def choose_bg_color(self):
        """انتخاب رنگ پس‌زمینه"""
        color = colorchooser.askcolor(
            color=self.bg_color_var.get(),
            title="انتخاب رنگ پس‌زمینه"
        )
        if color[1]:
            self.bg_color_var.set(color[1])
    
    # ========================================
    # ذخیره و چاپ
    # ========================================
    
    def save_image(self):
        """ذخیره تصویر"""
        if self.original_image is None:
            messagebox.showwarning("هشدار", "تصویری بارگذاری نشده است")
            return
        
        if not self.selection_boxes:
            messagebox.showwarning("هشدار", "هیچ تغییری برای ذخیره وجود ندارد")
            return
        
        # مسیر ذخیره
        file_path = filedialog.asksaveasfilename(
            title="ذخیره تصویر",
            defaultextension=".png",
            initialfile="edited_prices",
            filetypes=[
                ("PNG", "*.png"),
                ("JPEG", "*.jpg"),
                ("تمام فایل‌ها", "*.*")
            ]
        )
        
        if not file_path:
            return
        
        try:
            # ساخت تصویر نهایی
            final_image = self.create_final_image()
            final_image.save(file_path)
            
            self.update_status(f"تصویر ذخیره شد: {Path(file_path).name}")
            messagebox.showinfo("موفق", f"تصویر با موفقیت ذخیره شد:\n{file_path}")
            
        except Exception as e:
            messagebox.showerror("خطا", f"خطا در ذخیره تصویر:\n{str(e)}")
    
    def create_final_image(self):
        """ساخت تصویر نهایی با قیمت‌های جدید"""
        img = self.original_image.copy()
        draw = ImageDraw.Draw(img)
        
        # تلاش برای یافتن فونت فارسی
        font_size = int(self.font_size_var.get())
        font = None
        
        # لیست فونت‌های احتمالی
        font_paths = [
            "C:/Windows/Fonts/arial.ttf",
            "C:/Windows/Fonts/tahoma.ttf",
            "C:/Windows/Fonts/calibri.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/System/Library/Fonts/Helvetica.ttc"
        ]
        
        for font_path in font_paths:
            try:
                if Path(font_path).exists():
                    font = ImageFont.truetype(font_path, font_size)
                    break
            except:
                continue
        
        if font is None:
            font = ImageFont.load_default()
        
        text_color = self.text_color_var.get()
        bg_color = self.bg_color_var.get()
        
        for box in self.selection_boxes:
            if box.new_price:
                # پاک کردن ناحیه قدیمی
                draw.rectangle(
                    [(box.x1, box.y1), (box.x2, box.y2)],
                    fill=bg_color,
                    outline=bg_color
                )
                
                # نوشتن قیمت جدید
                price_text = self.format_price(box.new_price)
                
                # محاسبه مرکز
                bbox = draw.textbbox((0, 0), price_text, font=font)
                text_width = bbox[2] - bbox[0]
                text_height = bbox[3] - bbox[1]
                
                center_x = (box.x1 + box.x2) / 2 - text_width / 2
                center_y = (box.y1 + box.y2) / 2 - text_height / 2
                
                # رسم سایه (اختیاری)
                shadow_offset = 2
                draw.text(
                    (center_x + shadow_offset, center_y + shadow_offset),
                    price_text,
                    fill='gray',
                    font=font
                )
                
                # رسم متن اصلی
                draw.text(
                    (center_x, center_y),
                    price_text,
                    fill=text_color,
                    font=font
                )
        
        return img
    
    def print_preview(self):
        """پیش‌نمایش چاپ"""
        if self.original_image is None:
            messagebox.showwarning("هشدار", "تصویری بارگذاری نشده است")
            return
        
        if not self.selection_boxes:
            messagebox.showwarning("هشدار", "هیچ تغییری برای نمایش وجود ندارد")
            return
        
        try:
            # ساخت پنجره پیش‌نمایش
            preview_window = tk.Toplevel(self.root)
            preview_window.title("پیش‌نمایش چاپ")
            preview_window.geometry("900x700")
            
            # ساخت تصویر نهایی
            final_image = self.create_final_image()
            
            # تنظیم اندازه برای نمایش
            max_width = 850
            max_height = 600
            ratio = min(max_width / final_image.width, max_height / final_image.height)
            new_size = (int(final_image.width * ratio), int(final_image.height * ratio))
            preview_img = final_image.resize(new_size, Image.Resampling.LANCZOS)
            
            # نمایش
            photo = ImageTk.PhotoImage(preview_img)
            label = tk.Label(preview_window, image=photo)
            label.image = photo  # keep reference
            label.pack(pady=10)
            
            # دکمه‌ها
            btn_frame = tk.Frame(preview_window)
            btn_frame.pack(pady=10)
            
            tk.Button(btn_frame, text="💾 ذخیره این تصویر",
                     command=self.save_image,
                     bg='#27ae60', fg='white',
                     font=('Arial', 11, 'bold'),
                     padx=20, pady=10).pack(side='left', padx=10)
            
            tk.Button(btn_frame, text="❌ بستن",
                     command=preview_window.destroy,
                     bg='#e74c3c', fg='white',
                     font=('Arial', 11, 'bold'),
                     padx=20, pady=10).pack(side='left', padx=10)
            
            # آمار
            stats_frame = tk.LabelFrame(preview_window, text="📊 آمار تغییرات",
                                       font=('Arial', 11, 'bold'))
            stats_frame.pack(fill='x', padx=20, pady=10)
            
            total_original = sum(box.original_price for box in self.selection_boxes)
            total_new = sum(box.new_price if box.new_price else box.original_price 
                           for box in self.selection_boxes)
            difference = total_new - total_original
            
            tk.Label(stats_frame, 
                    text=f"تعداد قیمت‌ها: {len(self.selection_boxes)}",
                    font=('Arial', 10)).pack(anchor='w', padx=10, pady=5)
            
            tk.Label(stats_frame,
                    text=f"مجموع قیمت‌های اصلی: {self.format_price(total_original)}",
                    font=('Arial', 10)).pack(anchor='w', padx=10, pady=5)
            
            tk.Label(stats_frame,
                    text=f"مجموع قیمت‌های جدید: {self.format_price(total_new)}",
                    font=('Arial', 10)).pack(anchor='w', padx=10, pady=5)
            
            diff_color = 'green' if difference >= 0 else 'red'
            tk.Label(stats_frame,
                    text=f"تفاوت: {self.format_price(abs(difference))} ({'افزایش' if difference >= 0 else 'کاهش'})",
                    font=('Arial', 10, 'bold'),
                    fg=diff_color).pack(anchor='w', padx=10, pady=5)
            
        except Exception as e:
            messagebox.showerror("خطا", f"خطا در ایجاد پیش‌نمایش:\n{str(e)}")
    
    # ========================================
    # توابع کمکی
    # ========================================
    
    def format_price(self, price):
        """فرمت‌بندی قیمت با جداکننده فارسی"""
        if price is None:
            return "0"
        
        # حذف اعشار اگر صفر است
        if price == int(price):
            price = int(price)
        
        price_str = f"{price:,}"
        # تبدیل جداکننده به فارسی
        price_str = price_str.replace(',', '٬')
        
        return price_str
    
    def update_status(self, message):
        """به‌روزرسانی نوار وضعیت"""
        self.status_bar.config(text=message)
        self.root.update_idletasks()
    
    def clear_history(self):
        """پاک کردن تاریخچه"""
        self.history = [copy.deepcopy(self.selection_boxes)]
        self.history_index = 0
        self.update_undo_redo_buttons()
    
    # ========================================
    # کلیدهای میانبر
    # ========================================
    
    def bind_shortcuts(self):
        """تعریف کلیدهای میانبر"""
        self.root.bind('<Control-o>', lambda e: self.open_image())
        self.root.bind('<Control-s>', lambda e: self.save_image())
        self.root.bind('<Control-z>', lambda e: self.undo())
        self.root.bind('<Control-y>', lambda e: self.redo())
        self.root.bind('<Control-Shift-Z>', lambda e: self.redo())
        self.root.bind('<Delete>', lambda e: self.clear_all_selections())
        self.root.bind('<Control-plus>', lambda e: self.zoom_in())
        self.root.bind('<Control-minus>', lambda e: self.zoom_out())
        self.root.bind('<Control-0>', lambda e: self.reset_zoom())
        self.root.bind('<F5>', lambda e: self.auto_detect_prices())
    
    def on_closing(self):
        """هنگام بستن برنامه"""
        self.save_settings()
        self.root.destroy()

# ========================================
# اجرای برنامه
# ========================================

def main():
    """تابع اصلی"""
    try:
        root = TkinterDnD.Tk()
        app = PriceEditorApp(root)
        root.protocol("WM_DELETE_WINDOW", app.on_closing)
        root.mainloop()
    except Exception as e:
        print(f"خطای کلی در اجرای برنامه: {str(e)}")
        import traceback
        traceback.print_exc()

if __name__ == "__main__":
    main()
