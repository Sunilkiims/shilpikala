import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { LoginForm, safeNext } from "@/components/auth/AuthFlows";
import { getCurrentCustomer } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: false } };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; reset?: string }> }) {
  const { next, reset } = await searchParams;
  if (await getCurrentCustomer()) redirect(safeNext(next));
  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in with your mobile number and password."
      footer={<>New to ShilpiKala? <Link href="/register" className="text-terracotta underline underline-offset-2 hover:text-terracotta-deep">Create an account</Link></>}
    >
      <LoginForm next={next} notice={reset ? "Your password has been changed. Please sign in with the new one." : undefined} />
    </AuthShell>
  );
}
