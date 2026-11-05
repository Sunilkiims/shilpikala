import type { Identifier } from "@/lib/auth/validation";

/** The "code sent" answer shared by register, resend and login. */
export function otpAccepted(identifier: Identifier, expiresInSeconds: number, resendInSeconds: number) {
  return {
    status: "otp_sent" as const,
    channel: identifier.channel,
    ...(identifier.channel === "email" ? { email: identifier.value } : { mobile: identifier.value }),
    expiresInSeconds,
    resendInSeconds,
  };
}
