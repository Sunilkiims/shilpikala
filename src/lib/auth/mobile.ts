/**
 * Indian mobile numbers, as used for sign-up and sign-in.
 *
 * Accepts what people actually type — "98765 43210", "098765-43210",
 * "+91 98765 43210", "919876543210" — and stores one canonical E.164 form,
 * "+919876543210", so the same number can never register twice.
 */

const INDIAN_MOBILE = /^[6-9]\d{9}$/;

export function cleanMobile(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  // Only digits, spaces, dashes, dots, brackets and at most one "+" (before the digits).
  if (!/^[\d\s\-().+]{10,24}$/.test(trimmed) || /\+.*\+|\d.*\+/.test(trimmed)) return null;
  const hasCountryCode = trimmed.includes("+");
  let digits = trimmed.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0") && !hasCountryCode) digits = digits.slice(1);
  else if (hasCountryCode) return null; // another country's code
  return INDIAN_MOBILE.test(digits) ? `+91${digits}` : null;
}

/** "+919876543210" → "+91 98765 43210" for display. */
export const formatMobile = (mobile: string): string =>
  /^\+91\d{10}$/.test(mobile) ? `+91 ${mobile.slice(3, 8)} ${mobile.slice(8)}` : mobile;

/** "+919876543210" → "+91 ••••• •3210", for places that only need to hint at the number. */
export const maskMobile = (mobile: string): string =>
  /^\+91\d{10}$/.test(mobile) ? `+91 ••••• •${mobile.slice(-4)}` : mobile;

/** How to show who is signed in: the email, or the mobile number for a mobile-only account. */
export const accountLabel = (c: { email: string | null; mobile?: string }): string =>
  c.email ?? (c.mobile ? formatMobile(c.mobile) : "");
