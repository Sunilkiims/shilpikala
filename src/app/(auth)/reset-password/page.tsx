import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell, RESET_STEPS } from "@/components/auth/AuthShell";
import { NewPasswordForm } from "@/components/auth/AuthFlows";
import { peekTicket } from "@/lib/auth/otp";
import { currentOtpTicket } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Set a new password", robots: { index: false, follow: false } };

/** Only reachable with a fresh, unused password-reset ticket (after the SMS code). */
export default async function ResetPasswordPage() {
  const ticket = await peekTicket(await currentOtpTicket(), "PASSWORD_RESET");
  if (!ticket) redirect("/forgot-password");
  return (
    <AuthShell title="Choose a new password" steps={RESET_STEPS} current={2}>
      <NewPasswordForm />
    </AuthShell>
  );
}
