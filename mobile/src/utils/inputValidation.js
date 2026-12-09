// ─────────────────────────────────────────────────────────────────────────────
// Mobile Input Validation & Sanitization Helpers
//
// Requirement:
//   - Numbers (0-9) must NOT be allowed in person name fields.
//   - Letters (a-z, A-Z) must NOT be allowed in number / phone fields.
// ─────────────────────────────────────────────────────────────────────────────

export function sanitizeNameInput(value) {
  return String(value ?? '').replace(/[0-9]/g, '');
}

export function hasDigitsInName(value) {
  return /\d/.test(String(value ?? ''));
}

export function sanitizeIntegerInput(value) {
  return String(value ?? '').replace(/[^0-9]/g, '');
}

export function sanitizeDecimalInput(value, { allowNegative = true } = {}) {
  const str = String(value ?? '');
  let cleaned = str.replace(allowNegative ? /[^0-9.-]/g : /[^0-9.]/g, '');
  if (allowNegative) {
    const isNeg = cleaned.startsWith('-');
    cleaned = cleaned.replace(/-/g, '');
    if (isNeg) cleaned = '-' + cleaned;
  }
  const firstDot = cleaned.indexOf('.');
  if (firstDot !== -1) {
    cleaned = cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, '');
  }
  return cleaned;
}

export function sanitizePhoneInput(value) {
  return String(value ?? '').replace(/[^0-9+\-()\s]/g, '');
}

export function hasLettersInNumber(value) {
  return /[a-zA-Z]/.test(String(value ?? ''));
}

