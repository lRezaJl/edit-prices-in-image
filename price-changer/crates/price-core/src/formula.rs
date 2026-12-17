use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MultiplyMode {
    /// Multiply by `(1 + value / 100.0)`
    Percent,
    /// Multiply directly by `value` (e.g. `1.15` or `1.2`)
    Multiplier,
}

impl Default for MultiplyMode {
    fn default() -> Self {
        Self::Percent
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FormulaOrder {
    /// `(price + fixed) * factor`
    AddThenMultiply,
    /// `(price * factor) + fixed`
    MultiplyThenAdd,
}

impl Default for FormulaOrder {
    fn default() -> Self {
        Self::AddThenMultiply
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RoundingMode {
    Nearest,
    Up,
    Down,
}

impl Default for RoundingMode {
    fn default() -> Self {
        Self::Nearest
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct RoundingConfig {
    /// Optional rounding toggle (disabled by default unless user turns it on)
    pub enabled: bool,
    /// Rounding increment, e.g. 100, 500, 1000, 5000, 10000, 50000
    pub step: f64,
    pub mode: RoundingMode,
}

impl Default for RoundingConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            step: 1000.0,
            mode: RoundingMode::Nearest,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FormulaConfig {
    /// Fixed amount added (or subtracted if negative)
    pub fixed_amount: f64,
    pub multiply_mode: MultiplyMode,
    /// Either percentage (e.g. `15` for +15%) or multiplier (e.g. `1.15`)
    pub multiply_value: f64,
    pub order: FormulaOrder,
    #[serde(default)]
    pub rounding: RoundingConfig,
    #[serde(default = "default_true")]
    pub clamp_non_negative: bool,
}

fn default_true() -> bool {
    true
}

impl Default for FormulaConfig {
    fn default() -> Self {
        Self {
            fixed_amount: 0.0,
            multiply_mode: MultiplyMode::Percent,
            multiply_value: 0.0,
            order: FormulaOrder::AddThenMultiply,
            rounding: RoundingConfig::default(),
            clamp_non_negative: true,
        }
    }
}

impl FormulaConfig {
    pub fn effective_factor(&self) -> f64 {
        match self.multiply_mode {
            MultiplyMode::Percent => 1.0 + (self.multiply_value / 100.0),
            MultiplyMode::Multiplier => self.multiply_value,
        }
    }

    pub fn apply(&self, original: f64) -> f64 {
        let factor = self.effective_factor();
        let mut result = match self.order {
            FormulaOrder::AddThenMultiply => (original + self.fixed_amount) * factor,
            FormulaOrder::MultiplyThenAdd => (original * factor) + self.fixed_amount,
        };

        if self.rounding.enabled && self.rounding.step > 0.0 {
            let step = self.rounding.step;
            let ratio = result / step;
            let snapped = if (ratio - ratio.round()).abs() < 1e-9 {
                ratio.round()
            } else {
                match self.rounding.mode {
                    RoundingMode::Nearest => ratio.round(),
                    RoundingMode::Up => ratio.ceil(),
                    RoundingMode::Down => ratio.floor(),
                }
            };
            result = snapped * step;
        } else {
            // Avoid tiny IEEE-754 noise like 115000.00000000001
            let rounded_2 = (result * 100.0).round() / 100.0;
            if (rounded_2 - rounded_2.round()).abs() < 1e-6 {
                result = rounded_2.round();
            } else {
                result = rounded_2;
            }
        }

        if self.clamp_non_negative && result < 0.0 {
            result = 0.0;
        }
        result
    }

    /// Generate a live Excel formula string referencing `cell_ref` (e.g. "B2").
    pub fn to_excel_formula(&self, cell_ref: &str) -> String {
        let factor_expr = match self.multiply_mode {
            MultiplyMode::Percent => format!("(1+{}/100)", trim_num(self.multiply_value)),
            MultiplyMode::Multiplier => trim_num(self.multiply_value),
        };
        let fixed_str = trim_num(self.fixed_amount);

        let core = match self.order {
            FormulaOrder::AddThenMultiply => {
                if self.fixed_amount.abs() < 1e-9 {
                    format!("{}*{}", cell_ref, factor_expr)
                } else {
                    format!("({}+{})*{}", cell_ref, fixed_str, factor_expr)
                }
            }
            FormulaOrder::MultiplyThenAdd => {
                if self.fixed_amount.abs() < 1e-9 {
                    format!("{}*{}", cell_ref, factor_expr)
                } else {
                    format!("({}*{})+{}", cell_ref, factor_expr, fixed_str)
                }
            }
        };

        let with_round = if self.rounding.enabled && self.rounding.step > 0.0 {
            let step_str = trim_num(self.rounding.step);
            match self.rounding.mode {
                RoundingMode::Nearest => format!("ROUND(({})/{},0)*{}", core, step_str, step_str),
                RoundingMode::Up => format!("ROUNDUP(({})/{},0)*{}", core, step_str, step_str),
                RoundingMode::Down => format!("ROUNDDOWN(({})/{},0)*{}", core, step_str, step_str),
            }
        } else {
            format!("ROUND({},2)", core)
        };

        if self.clamp_non_negative {
            format!("=MAX(0,{})", with_round)
        } else {
            format!("={}", with_round)
        }
    }

    /// Human-readable Persian summary of the formula.
    pub fn describe_fa(&self) -> String {
        let factor_label = match self.multiply_mode {
            MultiplyMode::Percent => format!("{}٪", trim_num(self.multiply_value)),
            MultiplyMode::Multiplier => format!("× {}", trim_num(self.multiply_value)),
        };
        let fixed_label = trim_num(self.fixed_amount);
        let base = match self.order {
            FormulaOrder::AddThenMultiply => {
                format!("(قیمت + {}) و سپس {}", fixed_label, factor_label)
            }
            FormulaOrder::MultiplyThenAdd => {
                format!("(قیمت با {}) + {}", factor_label, fixed_label)
            }
        };
        if self.rounding.enabled && self.rounding.step > 0.0 {
            format!("{} | رُند به {}", base, trim_num(self.rounding.step))
        } else {
            base
        }
    }
}

fn trim_num(v: f64) -> String {
    if (v - v.round()).abs() < 1e-9 {
        format!("{}", v.round() as i64)
    } else {
        let s = format!("{:.6}", v);
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn add_then_multiply_percent() {
        let cfg = FormulaConfig {
            fixed_amount: 50_000.0,
            multiply_mode: MultiplyMode::Percent,
            multiply_value: 20.0,
            order: FormulaOrder::AddThenMultiply,
            rounding: RoundingConfig::default(),
            clamp_non_negative: true,
        };
        // (100_000 + 50_000) * 1.2 = 180_000
        assert_eq!(cfg.apply(100_000.0), 180_000.0);
    }

    #[test]
    fn multiply_then_add_multiplier_with_optional_rounding() {
        let cfg = FormulaConfig {
            fixed_amount: 12_300.0,
            multiply_mode: MultiplyMode::Multiplier,
            multiply_value: 1.15,
            order: FormulaOrder::MultiplyThenAdd,
            rounding: RoundingConfig {
                enabled: true,
                step: 5000.0,
                mode: RoundingMode::Up,
            },
            clamp_non_negative: true,
        };
        // 100_000 * 1.15 + 12_300 = 127_300 -> ceil to 5000 = 130_000
        assert_eq!(cfg.apply(100_000.0), 130_000.0);
    }

    #[test]
    fn generates_valid_excel_formula() {
        let cfg = FormulaConfig {
            fixed_amount: 50_000.0,
            multiply_mode: MultiplyMode::Multiplier,
            multiply_value: 1.1,
            order: FormulaOrder::AddThenMultiply,
            rounding: RoundingConfig {
                enabled: true,
                step: 1000.0,
                mode: RoundingMode::Nearest,
            },
            clamp_non_negative: true,
        };
        assert_eq!(
            cfg.to_excel_formula("B2"),
            "=MAX(0,ROUND(((B2+50000)*1.1)/1000,0)*1000)"
        );
    }
}
