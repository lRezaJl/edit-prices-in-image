import { formatEditableNumber, normalizeDigits, parseLocalizedNumber } from "./format";

export interface FormattedInputOptions {
  allowNegative?: boolean;
  allowDecimal?: boolean;
  grouping?: boolean;
  fallback?: number;
  onValueChange?: (value: number, rawFormatted: string) => void;
  onCommit?: (value: number, rawFormatted: string) => void;
}

/**
 * Formats a user-typed draft string cleanly with live thousand separators while
 * preserving in-progress states like "-", "12.", or "1,000.0".
 */
export function formatNumericDraft(
  raw: string,
  options: { allowNegative?: boolean; allowDecimal?: boolean; grouping?: boolean } = {}
): string {
  const { allowNegative = false, allowDecimal = false, grouping = true } = options;
  const norm = normalizeDigits(raw).replace(/,/g, "").replace(/\s+/g, "");
  if (!norm) return "";

  let isNeg = false;
  let body = norm;
  if (body.startsWith("-")) {
    if (allowNegative) isNeg = true;
    body = body.slice(1);
  } else if (body.startsWith("+")) {
    body = body.slice(1);
  }

  let intDigits = "";
  let decDigits = "";
  let hasDot = false;

  for (const ch of body) {
    if (ch >= "0" && ch <= "9") {
      if (hasDot) decDigits += ch;
      else intDigits += ch;
    } else if (ch === "." && allowDecimal && !hasDot) {
      hasDot = true;
    }
  }

  if (!intDigits && !hasDot) {
    return isNeg ? "-" : "";
  }

  // Strip unnecessary leading zeros unless keeping single "0"
  if (intDigits.length > 1) {
    intDigits = intDigits.replace(/^0+(?=\d)/, "");
  }
  if (!intDigits && hasDot) {
    intDigits = "0";
  }

  const groupedInt = grouping
    ? intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
    : intDigits;

  let out = isNeg ? `-${groupedInt}` : groupedInt;
  if (hasDot) out += `.${decDigits}`;
  return out;
}

/**
 * Counts significant numeric characters (digits, leading minus, decimal point) before caretIndex.
 */
function countSignificantBefore(str: string, caretIndex: number): number {
  let count = 0;
  const norm = normalizeDigits(str.slice(0, caretIndex));
  for (const ch of norm) {
    if ((ch >= "0" && ch <= "9") || ch === "." || ch === "-") {
      count++;
    }
  }
  return count;
}

/**
 * Finds the caret index in `formatted` corresponding to `targetSigCount` significant characters.
 */
function findCaretForSignificantCount(formatted: string, targetSigCount: number): number {
  if (targetSigCount <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < formatted.length; i++) {
    const ch = formatted[i];
    if ((ch >= "0" && ch <= "9") || ch === "." || ch === "-") {
      seen++;
      if (seen >= targetSigCount) {
        return i + 1;
      }
    }
  }
  return formatted.length;
}

/**
 * Sets an input's value cleanly formatted with thousand separators.
 */
export function setFormattedInputValue(
  input: HTMLInputElement,
  val: number,
  options: { allowDecimal?: boolean; grouping?: boolean } = {}
): void {
  input.value = formatEditableNumber(val, options);
}

/**
 * Attaches live thousand-separator formatting with smart cursor preservation,
 * backspace-over-comma handling, Persian/English digit support, and paste support.
 */
export function bindFormattedNumberInput(
  input: HTMLInputElement,
  opts: FormattedInputOptions = {}
): () => void {
  const {
    allowNegative = false,
    allowDecimal = false,
    grouping = true,
    fallback = 0,
    onValueChange,
    onCommit,
  } = opts;

  input.setAttribute("inputmode", allowDecimal ? "decimal" : "numeric");
  input.setAttribute("autocomplete", "off");
  input.setAttribute("spellcheck", "false");
  input.dir = "ltr";

  const handleKeyDown = (e: KeyboardEvent) => {
    // Smoothly step past a comma when pressing Backspace right after one
    if (
      grouping &&
      e.key === "Backspace" &&
      input.selectionStart !== null &&
      input.selectionStart === input.selectionEnd &&
      input.selectionStart > 1 &&
      input.value[input.selectionStart - 1] === ","
    ) {
      e.preventDefault();
      const pos = input.selectionStart;
      // Delete the digit immediately before the comma
      const nextRaw = input.value.slice(0, pos - 2) + input.value.slice(pos);
      const sigBefore = countSignificantBefore(input.value, pos - 2);
      const formatted = formatNumericDraft(nextRaw, { allowNegative, allowDecimal, grouping });
      input.value = formatted;
      const nextCaret = findCaretForSignificantCount(formatted, sigBefore);
      input.setSelectionRange(nextCaret, nextCaret);
      const num = parseLocalizedNumber(formatted, fallback);
      onValueChange?.(num, formatted);
      return;
    }

    if (e.key === "Enter") {
      const num = parseLocalizedNumber(input.value, fallback);
      const formatted = formatEditableNumber(num, { allowDecimal, grouping });
      input.value = formatted;
      onCommit?.(num, formatted);
    }
  };

  const handleInput = (e: Event) => {
    if ((e as InputEvent).isComposing) return;
    const raw = input.value;
    const selEnd = input.selectionStart ?? raw.length;
    const sigBefore = countSignificantBefore(raw, selEnd);

    const formatted = formatNumericDraft(raw, { allowNegative, allowDecimal, grouping });
    if (formatted !== raw) {
      input.value = formatted;
      const nextCaret = findCaretForSignificantCount(formatted, sigBefore);
      try {
        input.setSelectionRange(nextCaret, nextCaret);
      } catch {
        // Ignore on unsupported input types
      }
    }

    const num = parseLocalizedNumber(formatted, fallback);
    onValueChange?.(num, formatted);
  };

  const handleBlur = () => {
    const raw = input.value.trim();
    if (!raw || raw === "-" || raw === ".") {
      if (Number.isFinite(fallback)) {
        const formatted = formatEditableNumber(fallback, { allowDecimal, grouping });
        input.value = formatted;
        onCommit?.(fallback, formatted);
      } else {
        input.value = "";
      }
      return;
    }
    const num = parseLocalizedNumber(raw, fallback);
    if (Number.isFinite(num)) {
      const formatted = formatEditableNumber(num, { allowDecimal, grouping });
      input.value = formatted;
      onCommit?.(num, formatted);
    }
  };

  const handleFocus = () => {
    // Select whole value on desktop click/focus if it's "0" so user can immediately type
    if (input.value === "0") {
      window.requestAnimationFrame(() => {
        try {
          input.select();
        } catch {
          // ignore
        }
      });
    }
  };

  input.addEventListener("keydown", handleKeyDown);
  input.addEventListener("input", handleInput);
  input.addEventListener("blur", handleBlur);
  input.addEventListener("focus", handleFocus);

  return () => {
    input.removeEventListener("keydown", handleKeyDown);
    input.removeEventListener("input", handleInput);
    input.removeEventListener("blur", handleBlur);
    input.removeEventListener("focus", handleFocus);
  };
}
