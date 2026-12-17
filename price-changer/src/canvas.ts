import type { BBox, PriceItem, TableColumn } from "./types";

export type CanvasMode = "inspect" | "ocr_region" | "manual_box";

export interface CanvasCallbacks {
  onSelectItem: (item: PriceItem) => void;
  onSelectColumn: (colIndex: number) => void;
  onRegionSelected: (bbox: BBox) => void;
  onManualBoxDrawn: (bbox: BBox) => void;
  onZoomChange?: (zoomPercent: number) => void;
  onCompareRatioChange?: (ratio: number) => void;
}

export class ImageCanvasController {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private origImg: HTMLImageElement | null = null;
  private editedImg: HTMLImageElement | null = null;
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private mode: CanvasMode = "inspect";
  private compareEnabled = false;
  private compareRatio = 0.5;
  private showOverlays = true;

  private columns: TableColumn[] = [];
  private items: PriceItem[] = [];
  private selectedItemId: string | null = null;

  private dragging = false;
  private panning = false;
  private draggingCompare = false;
  private dragStartImg: { x: number; y: number } | null = null;
  private dragCurrImg: { x: number; y: number } | null = null;
  private panStartScreen = { x: 0, y: 0 };
  private panOrigin = { x: 0, y: 0 };
  private touchMoved = false;
  private touchStartPos = { x: 0, y: 0 };
  private lastTapTime = 0;
  private lastTapPos = { x: 0, y: 0 };

  private pinchStartDist = 0;
  private pinchStartZoom = 1;
  private pinchStartMid = { x: 0, y: 0 };
  private pinchStartPan = { x: 0, y: 0 };
  private resizeObserver: ResizeObserver | null = null;
  private callbacks: CanvasCallbacks;

  constructor(canvas: HTMLCanvasElement, callbacks: CanvasCallbacks) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    this.ctx = ctx;
    this.callbacks = callbacks;
    this.bindEvents();
  }

  public setMode(mode: CanvasMode) {
    this.mode = mode;
    this.canvas.style.cursor = mode === "inspect" ? "grab" : "crosshair";
  }

  public setCompare(enabled: boolean, ratio?: number) {
    this.compareEnabled = enabled;
    if (ratio !== undefined) this.compareRatio = Math.max(0, Math.min(1, ratio));
    this.draw();
  }

  public setShowOverlays(show: boolean) {
    this.showOverlays = show;
    this.draw();
  }

  public setData(columns: TableColumn[], items: PriceItem[], selectedItemId: string | null) {
    this.columns = columns;
    this.items = items;
    this.selectedItemId = selectedItemId;
    this.draw();
  }

  public async setOriginalImage(dataUrl: string): Promise<void> {
    this.origImg = await this.loadImg(dataUrl);
    this.editedImg = null;
    this.fitToView();
  }

  public async setEditedImage(dataUrl: string | null): Promise<void> {
    this.editedImg = dataUrl ? await this.loadImg(dataUrl) : null;
    this.draw();
  }

  public getZoomPercent(): number {
    return Math.round(this.zoom * 100);
  }

  public zoomBy(factor: number, centerClient?: { x: number; y: number }) {
    if (!this.origImg) return;
    const rect = this.canvas.getBoundingClientRect();
    const cx = centerClient ? centerClient.x - rect.left : rect.width / 2;
    const cy = centerClient ? centerClient.y - rect.top : rect.height / 2;
    const nextZoom = Math.max(0.15, Math.min(6, this.zoom * factor));
    const scaleChange = nextZoom / this.zoom;
    this.panX = cx - (cx - this.panX) * scaleChange;
    this.panY = cy - (cy - this.panY) * scaleChange;
    this.zoom = nextZoom;
    this.notifyZoom();
    this.draw();
  }

  public fitToView() {
    this.resizeCanvas();
    if (!this.origImg) {
      this.draw();
      return;
    }
    const cw = this.canvas.clientWidth || 800;
    const ch = this.canvas.clientHeight || 540;
    const pad = cw < 560 ? 14 : 28;
    const scaleX = (cw - pad * 2) / this.origImg.naturalWidth;
    const scaleY = (ch - pad * 2) / this.origImg.naturalHeight;
    this.zoom = Math.max(0.15, Math.min(2.2, Math.min(scaleX, scaleY)));
    this.panX = (cw - this.origImg.naturalWidth * this.zoom) / 2;
    this.panY = (ch - this.origImg.naturalHeight * this.zoom) / 2;
    this.notifyZoom();
    this.draw();
  }

  public resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w <= 0 || h <= 0) return;
    if (
      this.canvas.width !== Math.round(w * dpr) ||
      this.canvas.height !== Math.round(h * dpr)
    ) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  private notifyZoom() {
    this.callbacks.onZoomChange?.(Math.round(this.zoom * 100));
  }

  private loadImg(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = (e) => reject(e);
      img.src = src;
    });
  }

  private screenToImg(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - this.panX) / this.zoom,
      y: (sy - this.panY) / this.zoom,
    };
  }

  private isNearCompareDivider(clientX: number, tolerancePx = 22): boolean {
    if (!this.compareEnabled || !this.origImg || !this.editedImg) return false;
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const dividerScreenX = this.panX + this.origImg.naturalWidth * this.compareRatio * this.zoom;
    return Math.abs(sx - dividerScreenX) <= tolerancePx;
  }

  private updateCompareFromClientX(clientX: number) {
    if (!this.origImg) return;
    const pt = this.screenToImg(clientX, 0);
    const ratio = Math.max(0, Math.min(1, pt.x / this.origImg.naturalWidth));
    this.compareRatio = ratio;
    this.callbacks.onCompareRatioChange?.(ratio);
    this.draw();
  }

  private hitTestItem(pt: { x: number; y: number }, extraScreenPx: number): PriceItem | undefined {
    const pad = extraScreenPx / Math.max(this.zoom, 0.25);
    // Prefer exact hit first
    const exact = this.items.find(
      (it) =>
        pt.x >= it.bbox.x1 &&
        pt.x <= it.bbox.x2 &&
        pt.y >= it.bbox.y1 &&
        pt.y <= it.bbox.y2
    );
    if (exact || extraScreenPx <= 0) return exact;

    return this.items.find(
      (it) =>
        pt.x >= it.bbox.x1 - pad &&
        pt.x <= it.bbox.x2 + pad &&
        pt.y >= it.bbox.y1 - pad &&
        pt.y <= it.bbox.y2 + pad
    );
  }

  private bindEvents() {
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.resizeCanvas();
        this.draw();
      });
      this.resizeObserver.observe(this.canvas);
    }

    window.addEventListener("resize", () => {
      this.resizeCanvas();
      this.draw();
    });

    this.canvas.addEventListener(
      "wheel",
      (e) => {
        if (!this.origImg) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        this.zoomBy(factor, { x: e.clientX, y: e.clientY });
      },
      { passive: false }
    );

    this.canvas.addEventListener("dblclick", (e) => {
      if (!this.origImg || this.mode !== "inspect") return;
      const pt = this.screenToImg(e.clientX, e.clientY);
      if (this.hitTestItem(pt, 0)) return;
      if (this.zoom > 1.25) {
        this.fitToView();
      } else {
        this.zoomBy(1.75, { x: e.clientX, y: e.clientY });
      }
    });

    this.canvas.addEventListener("mousedown", (e) => {
      if (!this.origImg) return;

      if (e.button === 0 && this.isNearCompareDivider(e.clientX, 16)) {
        this.draggingCompare = true;
        this.canvas.style.cursor = "ew-resize";
        this.updateCompareFromClientX(e.clientX);
        return;
      }

      const pt = this.screenToImg(e.clientX, e.clientY);

      if (e.button === 1 || (e.button === 0 && this.mode === "inspect" && e.altKey)) {
        this.panning = true;
        this.panStartScreen = { x: e.clientX, y: e.clientY };
        this.panOrigin = { x: this.panX, y: this.panY };
        this.canvas.style.cursor = "grabbing";
        return;
      }

      if (this.mode === "ocr_region" || this.mode === "manual_box") {
        this.dragging = true;
        this.dragStartImg = pt;
        this.dragCurrImg = pt;
        this.draw();
        return;
      }

      // Inspect mode: check if clicking a price box first
      const hitItem = this.hitTestItem(pt, 3);
      if (hitItem) {
        this.selectedItemId = hitItem.id;
        this.callbacks.onSelectItem(hitItem);
        this.draw();
        return;
      }

      // Check if clicking top column header strip
      if (pt.y >= -32 / this.zoom && pt.y <= 32 / this.zoom) {
        const hitCol = this.columns.find((c) => pt.x >= c.x1 && pt.x <= c.x2);
        if (hitCol) {
          this.callbacks.onSelectColumn(hitCol.index);
          return;
        }
      }

      // Otherwise pan the canvas smoothly
      this.panning = true;
      this.panStartScreen = { x: e.clientX, y: e.clientY };
      this.panOrigin = { x: this.panX, y: this.panY };
      this.canvas.style.cursor = "grabbing";
    });

    window.addEventListener("mousemove", (e) => {
      if (this.draggingCompare) {
        this.updateCompareFromClientX(e.clientX);
        return;
      }
      if (this.panning) {
        this.panX = this.panOrigin.x + (e.clientX - this.panStartScreen.x);
        this.panY = this.panOrigin.y + (e.clientY - this.panStartScreen.y);
        this.draw();
        return;
      }
      if (this.dragging) {
        this.dragCurrImg = this.screenToImg(e.clientX, e.clientY);
        this.draw();
        return;
      }
      if (this.mode === "inspect" && this.origImg) {
        if (this.isNearCompareDivider(e.clientX, 16)) {
          this.canvas.style.cursor = "ew-resize";
        } else {
          const pt = this.screenToImg(e.clientX, e.clientY);
          this.canvas.style.cursor = this.hitTestItem(pt, 3) ? "pointer" : "grab";
        }
      }
    });

    window.addEventListener("mouseup", () => {
      if (this.draggingCompare) {
        this.draggingCompare = false;
        this.canvas.style.cursor = this.mode === "inspect" ? "grab" : "crosshair";
      }
      if (this.panning) {
        this.panning = false;
        this.canvas.style.cursor = this.mode === "inspect" ? "grab" : "crosshair";
      }
      if (this.dragging && this.dragStartImg && this.dragCurrImg && this.origImg) {
        this.dragging = false;
        const x1 = Math.max(0, Math.min(this.dragStartImg.x, this.dragCurrImg.x));
        const y1 = Math.max(0, Math.min(this.dragStartImg.y, this.dragCurrImg.y));
        const x2 = Math.min(
          this.origImg.naturalWidth,
          Math.max(this.dragStartImg.x, this.dragCurrImg.x)
        );
        const y2 = Math.min(
          this.origImg.naturalHeight,
          Math.max(this.dragStartImg.y, this.dragCurrImg.y)
        );
        this.dragStartImg = null;
        this.dragCurrImg = null;
        this.draw();

        if (x2 - x1 >= 10 && y2 - y1 >= 10) {
          const bbox: BBox = { x1, y1, x2, y2 };
          if (this.mode === "ocr_region") {
            this.callbacks.onRegionSelected(bbox);
          } else if (this.mode === "manual_box") {
            this.callbacks.onManualBoxDrawn(bbox);
          }
        }
      }
    });

    // Touch support (Android / tablets): 2-finger pinch zoom & pan, 1-finger tap/pan/draw/compare
    this.canvas.addEventListener(
      "touchstart",
      (e) => {
        if (!this.origImg) return;
        e.preventDefault();
        if (e.touches.length === 2) {
          this.dragging = false;
          this.panning = false;
          this.draggingCompare = false;
          this.touchMoved = true;
          const [t1, t2] = [e.touches[0], e.touches[1]];
          const rect = this.canvas.getBoundingClientRect();
          this.pinchStartDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY) || 1;
          this.pinchStartZoom = this.zoom;
          this.pinchStartMid = {
            x: (t1.clientX + t2.clientX) / 2 - rect.left,
            y: (t1.clientY + t2.clientY) / 2 - rect.top,
          };
          this.pinchStartPan = { x: this.panX, y: this.panY };
          return;
        }
        if (e.touches.length === 1) {
          const t = e.touches[0];
          this.touchMoved = false;
          this.touchStartPos = { x: t.clientX, y: t.clientY };

          if (this.isNearCompareDivider(t.clientX, 28)) {
            this.draggingCompare = true;
            this.updateCompareFromClientX(t.clientX);
            return;
          }

          const pt = this.screenToImg(t.clientX, t.clientY);
          if (this.mode === "ocr_region" || this.mode === "manual_box") {
            this.dragging = true;
            this.dragStartImg = pt;
            this.dragCurrImg = pt;
            this.draw();
            return;
          }

          // Start panning smoothly; if finger lifts without moving, treat as tap in touchend
          this.panning = true;
          this.panStartScreen = { x: t.clientX, y: t.clientY };
          this.panOrigin = { x: this.panX, y: this.panY };
        }
      },
      { passive: false }
    );

    this.canvas.addEventListener(
      "touchmove",
      (e) => {
        if (!this.origImg) return;
        e.preventDefault();
        if (e.touches.length === 2 && this.pinchStartDist > 0) {
          const [t1, t2] = [e.touches[0], e.touches[1]];
          const rect = this.canvas.getBoundingClientRect();
          const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
          const midX = (t1.clientX + t2.clientX) / 2 - rect.left;
          const midY = (t1.clientY + t2.clientY) / 2 - rect.top;
          const nextZoom = Math.max(
            0.15,
            Math.min(6, this.pinchStartZoom * (dist / this.pinchStartDist))
          );
          const scaleRatio = nextZoom / this.pinchStartZoom;
          this.zoom = nextZoom;
          this.panX = midX - (this.pinchStartMid.x - this.pinchStartPan.x) * scaleRatio;
          this.panY = midY - (this.pinchStartMid.y - this.pinchStartPan.y) * scaleRatio;
          this.notifyZoom();
          this.draw();
          return;
        }
        if (e.touches.length === 1) {
          const t = e.touches[0];
          const movedDist = Math.hypot(
            t.clientX - this.touchStartPos.x,
            t.clientY - this.touchStartPos.y
          );
          if (movedDist > 8) this.touchMoved = true;

          if (this.draggingCompare) {
            this.updateCompareFromClientX(t.clientX);
          } else if (this.panning && this.touchMoved) {
            this.panX = this.panOrigin.x + (t.clientX - this.panStartScreen.x);
            this.panY = this.panOrigin.y + (t.clientY - this.panStartScreen.y);
            this.draw();
          } else if (this.dragging) {
            this.dragCurrImg = this.screenToImg(t.clientX, t.clientY);
            this.draw();
          }
        }
      },
      { passive: false }
    );

    const endTouch = (e: TouchEvent) => {
      const wasCompare = this.draggingCompare;
      const wasPanning = this.panning;
      this.pinchStartDist = 0;
      this.draggingCompare = false;
      this.panning = false;

      // Tap handling in inspect mode (no drag occurred)
      if (
        !wasCompare &&
        wasPanning &&
        !this.touchMoved &&
        this.mode === "inspect" &&
        e.changedTouches.length === 1
      ) {
        const t = e.changedTouches[0];
        const pt = this.screenToImg(t.clientX, t.clientY);
        const hitItem = this.hitTestItem(pt, 10);
        if (hitItem) {
          this.selectedItemId = hitItem.id;
          this.callbacks.onSelectItem(hitItem);
          this.draw();
        } else if (pt.y >= -40 / this.zoom && pt.y <= 40 / this.zoom) {
          const hitCol = this.columns.find((c) => pt.x >= c.x1 && pt.x <= c.x2);
          if (hitCol) {
            this.callbacks.onSelectColumn(hitCol.index);
          }
        } else {
          // Double-tap to zoom in / reset
          const now = Date.now();
          const tapDist = Math.hypot(
            t.clientX - this.lastTapPos.x,
            t.clientY - this.lastTapPos.y
          );
          if (now - this.lastTapTime < 300 && tapDist < 36) {
            if (this.zoom > 1.25) this.fitToView();
            else this.zoomBy(1.75, { x: t.clientX, y: t.clientY });
            this.lastTapTime = 0;
          } else {
            this.lastTapTime = now;
            this.lastTapPos = { x: t.clientX, y: t.clientY };
          }
        }
      }

      if (this.dragging && this.dragStartImg && this.dragCurrImg && this.origImg) {
        this.dragging = false;
        const x1 = Math.max(0, Math.min(this.dragStartImg.x, this.dragCurrImg.x));
        const y1 = Math.max(0, Math.min(this.dragStartImg.y, this.dragCurrImg.y));
        const x2 = Math.min(
          this.origImg.naturalWidth,
          Math.max(this.dragStartImg.x, this.dragCurrImg.x)
        );
        const y2 = Math.min(
          this.origImg.naturalHeight,
          Math.max(this.dragStartImg.y, this.dragCurrImg.y)
        );
        this.dragStartImg = null;
        this.dragCurrImg = null;
        this.draw();
        if (x2 - x1 >= 10 && y2 - y1 >= 10) {
          const bbox: BBox = { x1, y1, x2, y2 };
          if (this.mode === "ocr_region") this.callbacks.onRegionSelected(bbox);
          else if (this.mode === "manual_box") this.callbacks.onManualBoxDrawn(bbox);
        }
      }
    };
    this.canvas.addEventListener("touchend", endTouch);
    this.canvas.addEventListener("touchcancel", endTouch);
  }

  public draw() {
    this.resizeCanvas();
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, cw, ch);

    if (!this.origImg) return;

    const iw = this.origImg.naturalWidth;
    const ih = this.origImg.naturalHeight;

    ctx.save();
    ctx.translate(this.panX, this.panY);
    ctx.scale(this.zoom, this.zoom);

    // Subtle elevation around table image
    ctx.shadowColor = "rgba(0,0,0,0.32)";
    ctx.shadowBlur = 22 / this.zoom;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, iw, ih);
    ctx.shadowColor = "transparent";

    if (this.compareEnabled && this.editedImg) {
      // Split comparison: Left side = Edited, Right side = Original
      const splitX = iw * this.compareRatio;
      ctx.drawImage(this.origImg, 0, 0);

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, ih);
      ctx.clip();
      ctx.drawImage(this.editedImg, 0, 0);
      ctx.restore();

      // Divider line + draggable circular handle
      ctx.strokeStyle = "#14b8a6";
      ctx.lineWidth = 2.5 / this.zoom;
      ctx.beginPath();
      ctx.moveTo(splitX, 0);
      ctx.lineTo(splitX, ih);
      ctx.stroke();

      const handleR = 16 / this.zoom;
      const handleY = ih / 2;
      ctx.fillStyle = "#0f172a";
      ctx.strokeStyle = "#14b8a6";
      ctx.lineWidth = 2.5 / this.zoom;
      ctx.beginPath();
      ctx.arc(splitX, handleY, handleR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Left / right arrows inside handle
      const arrowOff = 5 / this.zoom;
      const arrowSize = 4 / this.zoom;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.8 / this.zoom;
      ctx.beginPath();
      ctx.moveTo(splitX - arrowOff + arrowSize * 0.5, handleY - arrowSize);
      ctx.lineTo(splitX - arrowOff - arrowSize * 0.6, handleY);
      ctx.lineTo(splitX - arrowOff + arrowSize * 0.5, handleY + arrowSize);
      ctx.moveTo(splitX + arrowOff - arrowSize * 0.5, handleY - arrowSize);
      ctx.lineTo(splitX + arrowOff + arrowSize * 0.6, handleY);
      ctx.lineTo(splitX + arrowOff - arrowSize * 0.5, handleY + arrowSize);
      ctx.stroke();
    } else if (this.editedImg && !this.showOverlays) {
      ctx.drawImage(this.editedImg, 0, 0);
    } else {
      ctx.drawImage(this.editedImg || this.origImg, 0, 0);
    }

    if (this.showOverlays && !this.compareEnabled) {
      // Draw subtle column bands
      for (const col of this.columns) {
        if (col.is_price_column) {
          ctx.fillStyle = "rgba(20, 184, 166, 0.08)";
          ctx.fillRect(col.x1, 0, col.x2 - col.x1, ih);
          ctx.strokeStyle = "rgba(20, 184, 166, 0.55)";
          ctx.lineWidth = 1.5 / this.zoom;
          ctx.setLineDash([6 / this.zoom, 4 / this.zoom]);
          ctx.strokeRect(col.x1, 0, col.x2 - col.x1, ih);
          ctx.setLineDash([]);
        }
      }

      // Draw price cell boxes
      for (const item of this.items) {
        const isSel = item.id === this.selectedItemId;
        const bw = item.bbox.x2 - item.bbox.x1;
        const bh = item.bbox.y2 - item.bbox.y1;

        let stroke = "#10b981";
        let fill = "rgba(16, 185, 129, 0.11)";
        if (!item.active) {
          stroke = "#64748b";
          fill = "rgba(100, 116, 139, 0.14)";
        } else if (item.manual_override !== null) {
          stroke = "#f59e0b";
          fill = "rgba(245, 158, 11, 0.14)";
        }
        if (isSel) {
          stroke = "#38bdf8";
          fill = "rgba(56, 189, 248, 0.22)";
        }

        ctx.fillStyle = fill;
        ctx.fillRect(item.bbox.x1, item.bbox.y1, bw, bh);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = (isSel ? 2.5 : 1.5) / this.zoom;
        ctx.strokeRect(item.bbox.x1, item.bbox.y1, bw, bh);
      }
    }

    // Active drag selection rectangle
    if (this.dragging && this.dragStartImg && this.dragCurrImg) {
      const rx = Math.min(this.dragStartImg.x, this.dragCurrImg.x);
      const ry = Math.min(this.dragStartImg.y, this.dragCurrImg.y);
      const rw = Math.abs(this.dragCurrImg.x - this.dragStartImg.x);
      const rh = Math.abs(this.dragCurrImg.y - this.dragStartImg.y);

      ctx.fillStyle =
        this.mode === "ocr_region" ? "rgba(56, 189, 248, 0.18)" : "rgba(245, 158, 11, 0.18)";
      ctx.strokeStyle = this.mode === "ocr_region" ? "#38bdf8" : "#f59e0b";
      ctx.lineWidth = 2 / this.zoom;
      ctx.setLineDash([6 / this.zoom, 4 / this.zoom]);
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);
    }

    ctx.restore();
  }
}
