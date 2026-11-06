import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell, SIGN_UP_STEPS } from "@/components/auth/AuthShell";
import { CreateAccountForm } from "@/components/auth/AuthFlows";
import { formatMobile } from "@/lib/auth/mobile";
import { peekTicket } from "@/lib/auth/otp";
import { currentOtpTicket } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Your details", robots: { index: false, follow: false } };

/** Only reachable with a fresh, unused verification ticket for sign-up. */
export default async function CreateAccountPage() {
  const ticket = await peekTicket(await currentOtpTicket(), "REGISTRATION");
  if (!ticket) redirect("/register");
  return (
    <AuthShell
      title="Almost there"
      subtitle={<><span className="text-olive">✓ {formatMobile(ticket.mobile)} verified.</span> Add your name and choose a password.</>}
      steps={SIGN_UP_STEPS}
      current={2}
    >
      <CreateAccountForm />
    </AuthShell>
  );
}
