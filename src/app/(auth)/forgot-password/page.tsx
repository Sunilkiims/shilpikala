import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell, RESET_STEPS } from "@/components/auth/AuthShell";
import { ForgotPasswordStart } from "@/components/auth/AuthFlows";

export const metadata: Metadata = { title: "Forgot password", robots: { index: false, follow: false } };

export default function ForgotPasswordPage() {
  return (
    <AuthShell
      title="Forgot your password?"
      subtitle="Enter the mobile number on your account and we'll text you a code to set a new one."
      steps={RESET_STEPS}
      current={0}
      footer={<>Remembered it? <Link href="/login" className="text-terracotta underline underline-offset-2 hover:text-terracotta-deep">Back to sign in</Link></>}
    >
      <ForgotPasswordStart />
    </AuthShell>
  );
}
