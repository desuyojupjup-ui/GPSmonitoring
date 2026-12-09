// ─────────────────────────────────────────────────────────────────────────────
// System-Wide Input Validation & Sanitization Helpers
//
// Requirement:
//   - Numbers (0-9) must NOT be allowed in person name fields.
//   - Letters (a-z, A-Z) must NOT be allowed in number / phone / coordinate fields.
// ─────────────────────────────────────────────────────────────────────────────

/** Strip all numeric digits from a person name input in real time. */
export function sanitizeNameInput(value) {
  return String(value ?? '').replace(/[0-9]/g, '');
}

/** Return true if a name string contains any digits. */
export function hasDigitsInName(value) {
  return /\d/.test(String(value ?? ''));
}

/** Strip all non-digit characters for integer fields (radius, minutes, seat limits, etc.). */
export function sanitizeIntegerInput(value) {
  return String(value ?? '').replace(/[^0-9]/g, '');
}

/** Strip all letters and invalid chars for decimal / GPS coordinate inputs. */
export function sanitizeDecimalInput(value, { allowNegative = true } = {}) {
  const str = String(value ?? '');
  let cleaned = str.replace(allowNegative ? /[^0-9.-]/g : /[^0-9.]/g, '');
  // Keep only a single leading minus sign
  if (allowNegative) {
    const isNeg = cleaned.startsWith('-');
    cleaned = cleaned.replace(/-/g, '');
    if (isNeg) cleaned = '-' + cleaned;
  }
  // Keep only the first decimal point
  const firstDot = cleaned.indexOf('.');
  if (firstDot !== -1) {
    cleaned = cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, '');
  }
  return cleaned;
}

/** Strip all letters from phone number inputs (allows digits, +, -, (), spaces). */
export function sanitizePhoneInput(value) {
  return String(value ?? '').replace(/[^0-9+\-()\s]/g, '');
}

/** Return true if a numeric/phone string contains any letters. */
export function hasLettersInNumber(value) {
  return /[a-zA-Z]/.test(String(value ?? ''));
}

/** Prevent typing numeric keys (0-9) inside name fields. */
export function blockDigitsKeyDown(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key && e.key.length === 1 && /[0-9]/.test(e.key)) {
    e.preventDefault();
  }
}

/** Prevent typing alphabetic keys (a-z, A-Z) inside numeric fields. */
export function blockLettersKeyDown(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key && e.key.length === 1 && /[a-zA-Z]/.test(e.key)) {
    e.preventDefault();
  }
}

