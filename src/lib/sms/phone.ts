/**
 * Mobile numbers are stored in E.164 form ("+919876543210") so the same
 * number typed as "98765 43210", "+91-98765-43210" or "09876543210" is one number.
 */
export function normalizePhone(input: unknown, defaultCountryCode = "91"): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 30) return null;
  if (/[^\d\s()+.\-]/.test(trimmed)) return null;
  let digits = trimmed.replace(/\D/g, "");
  const cc = defaultCountryCode.replace(/\D/g, "") || "91";

  if (trimmed.startsWith("+")) {
    // already international
  } else if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else {
    // National format: drop a single trunk "0", then add the default country code
    // unless the number already starts with it and is long enough to include it.
    if (digits.startsWith("0")) digits = digits.slice(1);
    const looksInternational = digits.startsWith(cc) && digits.length > (cc === "91" ? 10 : 9) + cc.length - 1;
    if (!looksInternational) digits = cc + digits;
  }

  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  // India: 10-digit mobiles starting 6–9.
  if (digits.startsWith("91") && !/^91[6-9]\d{9}$/.test(digits)) return null;
  return `+${digits}`;
}

/** "+919876543210" → "+91 ••••••3210" for messages and logs. */
export function maskPhone(e164: string): string {
  const digits = e164.replace(/\D/g, "");
  if (digits.length < 6) return "••••";
  const ccLen = digits.startsWith("91") || digits.length > 11 ? 2 : 1;
  return `+${digits.slice(0, ccLen)} ${"•".repeat(Math.max(2, digits.length - ccLen - 4))}${digits.slice(-4)}`;
}

/** Parts used by SMS providers. */
export function phoneParts(e164: string, countryCode: string) {
  const digits = e164.replace(/\D/g, "");
  const cc = countryCode.replace(/\D/g, "");
  return {
    e164,
    digits,
    local: cc && digits.startsWith(cc) ? digits.slice(cc.length) : digits,
  };
}
