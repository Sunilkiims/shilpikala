"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { announceAuthChange } from "@/components/account/authEvents";
import { EmailCodeStep } from "@/components/account/AuthForms";
import { errorText } from "@/components/forms/fields";
import {
  CodeInput, Label, MobileInput, Notice, PasswordInput, PasswordStrength, SubmitButton, inputClass, postJson,
} from "@/components/auth/fields";

type Purpose = "REGISTRATION" | "PASSWORD_RESET";

const linkClass = "text-terracotta underline underline-offset-2 hover:text-terracotta-deep";

/** Only same-site paths are followed after sign-in. */
export const safeNext = (next: string | undefined) =>
  next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/account";

// ---- 1. Register: mobile number -------------------------------------------

export function RegisterMobileForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [taken, setTaken] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const mobile = String(new FormData(event.currentTarget).get("mobile") ?? "").replace(/\s/g, "");
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      setError(errorText("invalid_mobile"));
      return;
    }
    setBusy(true);
    setError(undefined);
    setTaken(false);
    const result = await postJson("/api/auth/send-otp", { mobile, purpose: "REGISTRATION" });
    if (result.ok) {
      router.push("/verify-otp");
      return; // keep the button busy while the next page loads
    }
    setBusy(false);
    setTaken(result.error === "mobile_taken");
    setError(errorText(result.error));
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-6" noValidate>
      <MobileInput autoFocus error={error && !taken ? error : undefined} />
      {taken && (
        <Notice tone="info">
          This number already has an account. <Link href="/login" className={linkClass}>Sign in</Link> or{" "}
          <Link href="/forgot-password" className={linkClass}>reset your password</Link>.
        </Notice>
      )}
      <SubmitButton busy={busy} busyText="Sending code…">Send verification code</SubmitButton>
      <p className="text-xs leading-relaxed text-earth-brown/65">
        Standard SMS rates may apply. By continuing you agree to our{" "}
        <Link href="/terms" className={linkClass}>terms</Link> and <Link href="/privacy" className={linkClass}>privacy policy</Link>.
      </p>
    </form>
  );
}

// ---- 2. Verify the SMS code -----------------------------------------------

const pad = (n: number) => String(n).padStart(2, "0");

export function VerifyOtpForm({
  purpose, maskedMobile, expiresAt, resendAt,
}: {
  purpose: Purpose;
  maskedMobile: string;
  expiresAt: number;
  resendAt: number;
}) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [timers, setTimers] = useState({ expiresAt, resendAt });
  const [now, setNow] = useState(() => Date.now());
  const inputRef = useRef<HTMLInputElement>(null);
  const hintId = useId();

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => inputRef.current?.focus(), []);

  // Android Chrome can read the code from the SMS and offer to fill it in.
  useEffect(() => {
    if (typeof window === "undefined" || !("OTPCredential" in window)) return;
    const abort = new AbortController();
    navigator.credentials
      .get({ otp: { transport: ["sms"] }, signal: abort.signal } as CredentialRequestOptions)
      .then((credential) => {
        const received = (credential as (Credential & { code?: string }) | null)?.code ?? "";
        if (/^\d{6}$/.test(received)) setCode(received);
      })
      .catch(() => { /* dismissed, unsupported or timed out */ });
    return () => abort.abort();
  }, [timers.expiresAt]);

  const left = Math.max(0, Math.ceil((timers.expiresAt - now) / 1000));
  const resendIn = Math.max(0, Math.ceil((timers.resendAt - now) / 1000));
  const expired = left === 0;

  async function verify(event: React.FormEvent) {
    event.preventDefault();
    if (code.length !== 6) {
      setError("Enter the 6-digit code from the SMS.");
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    const result = await postJson("/api/auth/verify-otp", { code, purpose });
    if (result.ok) {
      router.push(String(result.data.next ?? (purpose === "REGISTRATION" ? "/create-account" : "/reset-password")));
      return;
    }
    setBusy(false);
    setError(errorText(result.error));
    if (result.error === "invalid_code") setCode("");
    inputRef.current?.focus();
  }

  async function resend() {
    setResending(true);
    setError(undefined);
    setNotice(undefined);
    const result = await postJson("/api/auth/send-otp", { purpose });
    setResending(false);
    if (result.ok) {
      const t = Date.now();
      setTimers({
        expiresAt: t + (Number(result.data.expiresInSeconds) || 300) * 1000,
        resendAt: t + (Number(result.data.resendInSeconds) || 60) * 1000,
      });
      setCode("");
      setNotice("A new code is on its way. The previous one no longer works.");
      inputRef.current?.focus();
      return;
    }
    const wait = Number(result.data.retryAfterSeconds);
    if (result.error === "cooldown" && wait > 0) setTimers((v) => ({ ...v, resendAt: Date.now() + wait * 1000 }));
    setError(errorText(result.error));
  }

  return (
    <div>
      <p className="mb-6 text-sm leading-relaxed text-earth-brown/80">
        We sent a 6-digit code by SMS to <strong className="font-medium text-charcoal">{maskedMobile}</strong>.
        {purpose === "PASSWORD_RESET" && " If this number has an account, the code will arrive shortly."}
      </p>
      <form onSubmit={verify} className="grid gap-5" noValidate>
        <CodeInput value={code} onChange={setCode} inputRef={inputRef} describedBy={hintId} />
        <p id={hintId} className="-mt-2 text-xs text-earth-brown/70">
          {expired ? (
            <span className="text-terracotta-deep">This code has expired. Request a new one below.</span>
          ) : (
            <>Code expires in <span className="font-medium tabular-nums text-charcoal">{pad(Math.floor(left / 60))}:{pad(left % 60)}</span></>
          )}
        </p>
        <div aria-live="polite">
          {error && <Notice tone="error">{error}</Notice>}
          {notice && !error && <Notice tone="success">{notice}</Notice>}
        </div>
        <SubmitButton busy={busy} busyText="Verifying…" disabled={expired || code.length !== 6}>Verify code</SubmitButton>
      </form>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-sm">
        <button
          type="button"
          onClick={resend}
          disabled={resendIn > 0 || resending}
          className="text-terracotta hover:text-terracotta-deep disabled:cursor-not-allowed disabled:text-earth-brown/50"
        >
          {resending ? "Sending…" : resendIn > 0 ? <>Resend code in <span className="tabular-nums">{resendIn}s</span></> : "Resend code"}
        </button>
        <Link href={purpose === "REGISTRATION" ? "/register" : "/forgot-password"} className="text-earth-brown/80 underline underline-offset-2 hover:text-terracotta">
          Wrong number? Change it
        </Link>
      </div>
      <p className="mt-5 text-xs leading-relaxed text-earth-brown/65">
        An SMS can take a minute to arrive. {"ShilpiKala"} will never ask you for this code — never share it.
      </p>
    </div>
  );
}

// ---- 3. Create account: name + password ------------------------------------

export function CreateAccountForm() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; password?: string; confirm?: string }>({});
  const nameId = useId();
  const strengthId = useId();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    const confirmPassword = String(form.get("confirmPassword") ?? "");
    const errors: typeof fieldErrors = {};
    if (!name) errors.name = errorText("invalid_name");
    if (password.length < 8) errors.password = errorText("password_too_short");
    if (confirmPassword !== password) errors.confirm = errorText("passwords_do_not_match");
    setFieldErrors(errors);
    if (Object.keys(errors).length) return;

    setBusy(true);
    setError(undefined);
    const result = await postJson("/api/auth/register", { name, password, confirmPassword });
    if (result.ok) {
      announceAuthChange("login");
      router.replace("/account");
      router.refresh();
      return;
    }
    setBusy(false);
    if (result.error?.startsWith("password_")) setFieldErrors({ password: errorText(result.error) });
    else setError(errorText(result.error));
  }

  return (
    <form onSubmit={onSubmit} onChange={() => setFieldErrors({})} className="grid gap-5" noValidate>
      <div>
        <Label htmlFor={nameId}>Full name</Label>
        <input
          id={nameId}
          name="name"
          required
          maxLength={100}
          autoComplete="name"
          autoFocus
          aria-invalid={Boolean(fieldErrors.name)}
          aria-describedby={fieldErrors.name ? `${nameId}-error` : undefined}
          className={inputClass}
        />
        {fieldErrors.name && <p id={`${nameId}-error`} className="mt-1.5 text-xs text-terracotta-deep">{fieldErrors.name}</p>}
      </div>
      <div>
        <PasswordInput autoComplete="new-password" value={password} onChange={setPassword} error={fieldErrors.password} describedBy={strengthId} />
        <PasswordStrength password={password} id={strengthId} />
      </div>
      <PasswordInput label="Confirm password" name="confirmPassword" autoComplete="new-password" error={fieldErrors.confirm} />
      {error && (
        <Notice tone="error">
          {error}
          {error === errorText("verification_required") && <> <Link href="/register" className={linkClass}>Start again</Link></>}
        </Notice>
      )}
      <SubmitButton busy={busy} busyText="Creating your account…">Create account</SubmitButton>
    </form>
  );
}

// ---- Login -----------------------------------------------------------------

export function LoginForm({ next, notice }: { next?: string; notice?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [legacy, setLegacy] = useState<{ email: string; expiresInSeconds: number; resendInSeconds: number }>();
  const idId = useId();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const identifier = String(form.get("identifier") ?? "").trim();
    const password = String(form.get("password") ?? "");
    if (!identifier || !password) {
      setError(errorText("invalid_body"));
      return;
    }
    setBusy(true);
    setError(undefined);
    const result = await postJson("/api/auth/login", { identifier, password, remember: form.get("remember") === "on" });
    if (result.ok) {
      announceAuthChange("login");
      router.replace(safeNext(next));
      router.refresh();
      return;
    }
    setBusy(false);
    if (result.error === "email_not_verified") {
      setLegacy({
        email: String(result.data.email ?? identifier),
        expiresInSeconds: Number(result.data.expiresInSeconds) || 300,
        resendInSeconds: Number(result.data.resendInSeconds) || 60,
      });
      return;
    }
    setError(errorText(result.error));
  }

  if (legacy) {
    return (
      <EmailCodeStep
        {...legacy}
        onBack={() => setLegacy(undefined)}
        onDone={() => {
          announceAuthChange("login");
          router.replace(safeNext(next));
          router.refresh();
        }}
      />
    );
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-5" noValidate>
      {notice && <Notice tone="success">{notice}</Notice>}
      <div>
        <Label htmlFor={idId}>Mobile number or email</Label>
        <input
          id={idId}
          name="identifier"
          type="text"
          required
          maxLength={254}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
          autoFocus
          placeholder="98765 43210"
          className={inputClass}
        />
      </div>
      <PasswordInput
        autoComplete="current-password"
        extra={<Link href="/forgot-password" className="text-xs text-terracotta hover:text-terracotta-deep">Forgot password?</Link>}
      />
      <label className="flex cursor-pointer items-center gap-2.5 text-sm text-earth-brown">
        <input type="checkbox" name="remember" className="h-4 w-4 accent-terracotta" />
        Keep me signed in for 30 days
      </label>
      {error && <Notice tone="error">{error}</Notice>}
      <SubmitButton busy={busy} busyText="Signing in…">Sign in</SubmitButton>
    </form>
  );
}

// ---- Forgot password ---------------------------------------------------------

export function ForgotPasswordStart() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [emailSent, setEmailSent] = useState(false);
  const idId = useId();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const identifier = String(new FormData(event.currentTarget).get("identifier") ?? "").trim();
    if (!identifier) {
      setError(errorText("invalid_identifier"));
      return;
    }
    setBusy(true);
    setError(undefined);
    const result = await postJson("/api/auth/forgot-password", { identifier });
    if (result.ok && result.data.status === "otp_sent") {
      router.push("/verify-otp");
      return;
    }
    setBusy(false);
    if (result.ok) {
      setEmailSent(true);
      return;
    }
    setError(errorText(result.error));
  }

  if (emailSent) {
    return (
      <Notice tone="success">
        If an account uses that email, we&apos;ve sent it a link to choose a new password. The link works for one hour.
      </Notice>
    );
  }
  return (
    <form onSubmit={onSubmit} className="grid gap-5" noValidate>
      <div>
        <Label htmlFor={idId}>Registered mobile number or email</Label>
        <input
          id={idId}
          name="identifier"
          type="text"
          required
          maxLength={254}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          placeholder="98765 43210"
          aria-describedby={`${idId}-hint`}
          className={inputClass}
        />
        <p id={`${idId}-hint`} className="mt-1.5 text-xs text-earth-brown/65">A mobile number gets an SMS code; an email gets a reset link.</p>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <SubmitButton busy={busy} busyText="Sending…">Continue</SubmitButton>
    </form>
  );
}

// ---- Reset password (after the SMS code, or from an emailed link) -----------

export function NewPasswordForm({ token }: { token?: string } = {}) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; confirm?: string }>({});
  const strengthId = useId();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const confirmPassword = String(new FormData(event.currentTarget).get("confirmPassword") ?? "");
    const errors: typeof fieldErrors = {};
    if (password.length < 8) errors.password = errorText("password_too_short");
    if (confirmPassword !== password) errors.confirm = errorText("passwords_do_not_match");
    setFieldErrors(errors);
    if (Object.keys(errors).length) return;
    setBusy(true);
    setError(undefined);
    const result = await postJson("/api/auth/reset-password", { ...(token ? { token } : {}), password, confirmPassword });
    if (result.ok) {
      announceAuthChange("logout");
      router.replace(String(result.data.redirect ?? "/login?reset=1"));
      return;
    }
    setBusy(false);
    if (result.error?.startsWith("password_")) setFieldErrors({ password: errorText(result.error) });
    else setError(errorText(result.error));
  }

  return (
    <form onSubmit={onSubmit} onChange={() => setFieldErrors({})} className="grid gap-5" noValidate>
      <div>
        <PasswordInput label="New password" autoComplete="new-password" value={password} onChange={setPassword} error={fieldErrors.password} describedBy={strengthId} autoFocus />
        <PasswordStrength password={password} id={strengthId} />
      </div>
      <PasswordInput label="Confirm new password" name="confirmPassword" autoComplete="new-password" error={fieldErrors.confirm} />
      {error && (
        <Notice tone="error">
          {error}
          {(error === errorText("verification_required") || error === errorText("invalid_or_expired_token")) && (
            <> <Link href="/forgot-password" className={linkClass}>Start again</Link></>
          )}
        </Notice>
      )}
      <SubmitButton busy={busy} busyText="Saving…">Set new password</SubmitButton>
      <p className="text-xs text-earth-brown/65">You&apos;ll be signed out everywhere and can then sign in with the new password.</p>
    </form>
  );
}
