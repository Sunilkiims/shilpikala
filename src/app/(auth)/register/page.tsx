import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell, SIGN_UP_STEPS } from "@/components/auth/AuthShell";
import { RegisterMobileForm } from "@/components/auth/AuthFlows";
import { getCurrentCustomer } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Create account", robots: { index: false, follow: false } };

export default async function RegisterPage() {
  if (await getCurrentCustomer()) redirect("/account");
  return (
    <AuthShell
      title="Create your account"
      subtitle="Start with your mobile number. We'll verify it with a one-time code before anything is created."
      steps={SIGN_UP_STEPS}
      current={0}
      footer={<>Already have an account? <Link href="/login" className="text-terracotta underline underline-offset-2 hover:text-terracotta-deep">Sign in</Link></>}
    >
      <RegisterMobileForm />
    </AuthShell>
  );
}
