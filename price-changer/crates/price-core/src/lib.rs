pub mod export_excel;
pub mod export_text;
pub mod formula;
pub mod number;
pub mod ocr;
pub mod renderer;
pub mod table;

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("Image error: {0}")]
    Image(#[from] image::ImageError),
    #[error("OCR error: {0}")]
    Ocr(String),
    #[error("Font error: {0}")]
    Font(String),
    #[error("Excel export error: {0}")]
    Excel(String),
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Invalid input: {0}")]
    InvalidInput(String),
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct BBox {
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
}

impl BBox {
    pub fn new(x1: f32, y1: f32, x2: f32, y2: f32) -> Self {
        Self {
            x1: x1.min(x2),
            y1: y1.min(y2),
            x2: x1.max(x2),
            y2: y1.max(y2),
        }
    }

    pub fn width(&self) -> f32 {
        (self.x2 - self.x1).max(0.0)
    }

    pub fn height(&self) -> f32 {
        (self.y2 - self.y1).max(0.0)
    }

    pub fn center_x(&self) -> f32 {
        (self.x1 + self.x2) * 0.5
    }

    pub fn center_y(&self) -> f32 {
        (self.y1 + self.y2) * 0.5
    }

    pub fn union(&self, other: &BBox) -> BBox {
        BBox {
            x1: self.x1.min(other.x1),
            y1: self.y1.min(other.y1),
            x2: self.x2.max(other.x2),
            y2: self.y2.max(other.y2),
        }
    }

    pub fn clamp(&self, max_w: u32, max_h: u32) -> (u32, u32, u32, u32) {
        let x1 = self.x1.floor().clamp(0.0, max_w as f32) as u32;
        let y1 = self.y1.floor().clamp(0.0, max_h as f32) as u32;
        let x2 = self.x2.ceil().clamp(0.0, max_w as f32) as u32;
        let y2 = self.y2.ceil().clamp(0.0, max_h as f32) as u32;
        (x1, y1, x2, y2)
    }
}
