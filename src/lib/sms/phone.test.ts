import { describe, it, expect } from "vitest";
import { maskPhone, normalizePhone, phoneParts } from "@/lib/sms/phone";

describe("normalizePhone", () => {
  it.each([
    ["9876543210", "+919876543210"],
    ["98765 43210", "+919876543210"],
    ["+91 98765-43210", "+919876543210"],
    ["919876543210", "+919876543210"],
    ["09876543210", "+919876543210"],
    ["0091 9876543210", "+919876543210"],
    ["(+91) 98765.43210", "+919876543210"],
  ])("India: %s → %s", (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each(["", "12345", "5876543210", "+91 12345 67890", "98765abc10", "+9198765432101", 42, null])(
    "rejects %s",
    (input) => {
      expect(normalizePhone(input as string)).toBeNull();
    }
  );

  it("uses another default country code", () => {
    expect(normalizePhone("2025550123", "1")).toBe("+12025550123");
    expect(normalizePhone("+44 7911 123456", "1")).toBe("+447911123456");
  });
});

describe("maskPhone / phoneParts", () => {
  it("hides all but the last four digits", () => {
    expect(maskPhone("+919876543210")).toBe("+91 ••••••3210");
  });
  it("splits a number for providers", () => {
    expect(phoneParts("+919876543210", "91")).toEqual({ e164: "+919876543210", digits: "919876543210", local: "9876543210" });
  });
});
