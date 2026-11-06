import { redirect } from "next/navigation";

/** Moved: password reset now starts at /forgot-password (mobile or email). */
export default function AccountForgotPasswordPage() {
  redirect("/forgot-password");
}
