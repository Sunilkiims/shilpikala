import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell, RESET_STEPS, SIGN_UP_STEPS } from "@/components/auth/AuthShell";
import { VerifyOtpForm } from "@/components/auth/AuthFlows";
import { maskMobile } from "@/lib/auth/mobile";
import { currentOtpFlow } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Verify your number", robots: { index: false, follow: false } };

/** Reached after a code was sent; the step cookie says which number and why. */
export default async function VerifyOtpPage() {
  const flow = await currentOtpFlow();
  if (!flow || flow.purpose === "ADD_MOBILE") redirect("/register");
  const reset = flow.purpose === "PASSWORD_RESET";
  return (
    <AuthShell
      title={reset ? "Enter your reset code" : "Verify your number"}
      steps={reset ? RESET_STEPS : SIGN_UP_STEPS}
      current={1}
    >
      <VerifyOtpForm purpose={flow.purpose} maskedMobile={maskMobile(flow.mobile)} expiresAt={flow.expiresAt} resendAt={flow.resendAt} />
    </AuthShell>
  );
}
