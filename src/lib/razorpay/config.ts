import { readEnv } from "@/lib/settings/env";

// Getters (and readEnv, which Next.js can't inline at build time) so keys saved
// in Admin → Settings take effect without a rebuild.
export const razorpayConfig = {
  get keyId(): string {
    return readEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID");
  },
  get keySecret(): string {
    return readEnv("RAZORPAY_KEY_SECRET");
  },
};

export function isRazorpayConfigured(): boolean {
  return Boolean(razorpayConfig.keyId && razorpayConfig.keySecret);
}
