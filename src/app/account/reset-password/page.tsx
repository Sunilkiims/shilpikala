import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { NewPasswordForm } from "@/components/auth/AuthFlows";
import { Button } from "@/components/ui/Button";

export const metadata: Metadata = {
  title: "Reset password",
  robots: { index: false, follow: false },
};

/** The page an emailed reset link opens (accounts that use an email address). */
export default async function EmailResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <AuthShell title="Choose a new password">
      {token ? (
        <NewPasswordForm token={token} />
      ) : (
        <div>
          <p className="text-sm text-earth-brown/75">This reset link is incomplete. Please request a new one.</p>
          <div className="mt-5"><Button href="/forgot-password">Request a new link</Button></div>
        </div>
      )}
    </AuthShell>
  );
}
