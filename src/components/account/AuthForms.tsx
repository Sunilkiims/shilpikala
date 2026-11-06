"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { FormMessage, errorText } from "@/components/forms/fields";
import { announceAuthChange } from "@/components/account/authEvents";

type PostResult = { ok: boolean; status?: number; error?: string; data?: Record<string, unknown> };

async function post(url: string, body: unknown): Promise<PostResult> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) return { ok: true, status: response.status, data };
    return { ok: false, status: response.status, error: typeof data.error === "string" ? data.error : undefined, data };
  } catch {
    return { ok: false };
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

type Pending = { email: string; expiresAt: number; resendAt: number };

/**
 * Older email accounts that never confirmed their address: signing in emails
 * a 6-digit code, entered here. Shows the expiry countdown and a 60-second
 * resend cooldown.
 */
export function EmailCodeStep({
  email, expiresInSeconds, resendInSeconds, onBack, onDone,
}: {
  email: string;
  expiresInSeconds: number;
  resendInSeconds: number;
  onBack: () => void;
  onDone: () => void;
}) {
  const [pending, setPending] = useState<Pending>(() => ({
    email,
    expiresAt: Date.now() + expiresInSeconds * 1000,
    resendAt: Date.now() + resendInSeconds * 1000,
  }));
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [now, setNow] = useState(() => Date.now());
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => inputRef.current?.focus(), []);

  const left = Math.max(0, Math.ceil((pending.expiresAt - now) / 1000));
  const resendIn = Math.max(0, Math.ceil((pending.resendAt - now) / 1000));
  const expired = left === 0;

  async function verify(event: React.FormEvent) {
    event.preventDefault();
    if (code.length !== 6) {
      setError("Enter the 6-digit code from your email.");
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    const result = await post("/api/auth/register/verify", { email: pending.email, code });
    setBusy(false);
    if (result.ok) {
      onDone();
      return;
    }
    setError(errorText(result.error));
    if (result.error === "invalid_code") setCode("");
    inputRef.current?.focus();
  }

  async function resend() {
    setResending(true);
    setError(undefined);
    setNotice(undefined);
    const result = await post("/api/auth/register/resend", { email: pending.email });
    setResending(false);
    if (result.ok) {
      setPending({
        email: pending.email,
        expiresAt: Date.now() + (Number(result.data?.expiresInSeconds) || 300) * 1000,
        resendAt: Date.now() + (Number(result.data?.resendInSeconds) || 60) * 1000,
      });
      setCode("");
      setNotice("A new code is on its way. The previous one no longer works.");
      inputRef.current?.focus();
      return;
    }
    const wait = Number(result.data?.retryAfterSeconds);
    if (result.error === "cooldown" && wait > 0) setPending({ ...pending, resendAt: Date.now() + wait * 1000 });
    setError(errorText(result.error));
  }

  return (
    <div className="max-w-sm">
      <h2 className="text-2xl text-charcoal">Check your email</h2>
      <p className="mt-2 text-sm leading-relaxed text-earth-brown/80">
        Please confirm your email address first. We sent a 6-digit code to{" "}
        <strong className="font-medium text-charcoal [overflow-wrap:anywhere]">{pending.email}</strong>.
      </p>

      <form onSubmit={verify} className="mt-6 grid gap-4" noValidate>
        <div>
          <label htmlFor="otp-code" className="text-sm text-earth-brown/80">Verification code</label>
          <input
            id="otp-code"
            ref={inputRef}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={6}
            aria-describedby="otp-hint"
            aria-invalid={Boolean(error)}
            placeholder="······"
            className="mt-1.5 w-full border border-earth-brown/25 bg-transparent px-3 py-3 text-center font-mono text-2xl tracking-[0.5em] text-charcoal outline-none placeholder:text-earth-brown/30 focus-visible:border-terracotta"
          />
          <p id="otp-hint" className="mt-1.5 text-xs text-earth-brown/70">
            {expired ? (
              <span className="text-terracotta-deep">This code has expired. Request a new one below.</span>
            ) : (
              <>Code expires in <span className="font-medium text-charcoal">{pad(Math.floor(left / 60))}:{pad(left % 60)}</span></>
            )}
          </p>
        </div>

        <div aria-live="polite">
          {error && <FormMessage tone="error">{error}</FormMessage>}
          {notice && !error && <FormMessage tone="success">{notice}</FormMessage>}
        </div>

        <Button type="submit" disabled={busy || expired || code.length !== 6} className="w-full">
          {busy ? "Verifying…" : "Verify email"}
        </Button>
      </form>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-sm">
        <button
          type="button"
          onClick={resend}
          disabled={resendIn > 0 || resending}
          className="text-terracotta hover:text-terracotta-deep disabled:cursor-not-allowed disabled:text-earth-brown/50"
        >
          {resending ? "Sending…" : resendIn > 0 ? `Resend code in ${resendIn}s` : "Resend code"}
        </button>
        <button type="button" onClick={onBack} className="text-earth-brown/80 underline underline-offset-2 hover:text-terracotta">
          Back to sign in
        </button>
      </div>
      <p className="mt-4 text-xs leading-relaxed text-earth-brown/70">
        Can&apos;t see it? Check your spam folder. Never share this code with anyone.
      </p>
    </div>
  );
}

/** Runs the verification on the user's click (not on page load), so email-security link scanners can't consume the token. */
export function VerifyEmailAction({ token }: { token: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [error, setError] = useState<string>();

  async function confirm() {
    setState("busy");
    const result = await post("/api/auth/verify-email", { token });
    if (!result.ok) {
      setError(errorText(result.error));
      setState("error");
      return;
    }
    setState("done");
  }

  if (state === "done") {
    return (
      <div role="status">
        <p className="text-sm text-earth-brown/80">Your email is confirmed. Thank you!</p>
        <div className="mt-5"><Button href="/account">Go to your account</Button></div>
      </div>
    );
  }
  return (
    <div>
      {state === "error" && error && <FormMessage tone="error">{error}</FormMessage>}
      <div className="mt-4">
        <Button type="button" onClick={confirm} disabled={state === "busy"}>
          {state === "busy" ? "Confirming…" : "Confirm my email"}
        </Button>
      </div>
    </div>
  );
}

export function LogoutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="secondary"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await post("/api/auth/logout", {});
        announceAuthChange("logout");
        router.refresh();
      }}
    >
      Sign out
    </Button>
  );
}
