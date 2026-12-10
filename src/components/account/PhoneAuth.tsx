"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Field, FormMessage, errorText, fieldClass } from "@/components/forms/fields";

type PostResult = { ok: boolean; status?: number; error?: string; data: Record<string, unknown> };

async function call(url: string, body: unknown, method = "POST"): Promise<PostResult> {
  try {
    const response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: response.ok, status: response.status, error: typeof data.error === "string" ? data.error : undefined, data };
  } catch {
    return { ok: false, data: {} };
  }
}

const smsError = (code: string | undefined) =>
  code === "invalid_code" ? "That code isn't right. Check the SMS and try again." : errorText(code);

type Pending = { phone: string; masked: string; expiresAt: number; resendAt: number };

const pendingFrom = (data: Record<string, unknown>, fallbackPhone: string): Pending => ({
  phone: String(data.phone ?? fallbackPhone),
  masked: String(data.maskedPhone ?? data.phone ?? fallbackPhone),
  expiresAt: Date.now() + (Number(data.expiresInSeconds) || 300) * 1000,
  resendAt: Date.now() + (Number(data.resendInSeconds) || 60) * 1000,
});

const pad = (n: number) => String(n).padStart(2, "0");

/** Six-digit SMS code entry with expiry countdown and resend cooldown. */
function CodeEntry({
  pending, onResend, onSubmit, onBack, submitLabel, backLabel,
}: {
  pending: Pending;
  onResend: () => Promise<string | undefined>;
  onSubmit: (code: string) => Promise<string | undefined>;
  onBack: () => void;
  submitLabel: string;
  backLabel: string;
}) {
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

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (code.length !== 6) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    const problem = await onSubmit(code);
    setBusy(false);
    if (problem) {
      setError(problem);
      setCode("");
      inputRef.current?.focus();
    }
  }

  async function resend() {
    setResending(true);
    setError(undefined);
    const problem = await onResend();
    setResending(false);
    if (problem) setError(problem);
    else {
      setCode("");
      setNotice("A new code is on its way. The previous one no longer works.");
      inputRef.current?.focus();
    }
  }

  return (
    <div>
      <p className="text-sm leading-relaxed text-earth-brown/80">
        We sent a 6-digit code by SMS to <strong className="font-medium text-charcoal">{pending.masked}</strong>.
      </p>
      <form onSubmit={submit} className="mt-5 grid gap-4" noValidate>
        <div>
          <label htmlFor="sms-code" className="text-sm text-earth-brown/80">Code</label>
          <input
            id="sms-code"
            ref={inputRef}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={6}
            aria-invalid={Boolean(error)}
            placeholder="······"
            className="mt-1.5 w-full border border-earth-brown/25 bg-transparent px-3 py-3 text-center font-mono text-2xl tracking-[0.5em] text-charcoal outline-none placeholder:text-earth-brown/30 focus-visible:border-terracotta"
          />
          <p className="mt-1.5 text-xs text-earth-brown/70">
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
          {busy ? "Checking…" : submitLabel}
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
          {backLabel}
        </button>
      </div>
    </div>
  );
}

/**
 * Sign in or sign up with a mobile number: number → SMS code → (new numbers
 * only) name and email → signed in.
 */
export function PhoneSignIn({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const [step, setStep] = useState<"phone" | "code" | "details">("phone");
  const [phoneInput, setPhoneInput] = useState("");
  const [pending, setPending] = useState<Pending>();
  const [signupToken, setSignupToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function sendCode(event?: React.FormEvent): Promise<string | undefined> {
    event?.preventDefault();
    setBusy(true);
    setError(undefined);
    const result = await call("/api/auth/phone/send", { phone: pending?.phone ?? phoneInput });
    setBusy(false);
    if (!result.ok) {
      const message = smsError(result.error);
      const wait = Number(result.data.retryAfterSeconds);
      if (result.error === "cooldown" && pending && wait > 0) setPending({ ...pending, resendAt: Date.now() + wait * 1000 });
      if (step === "phone") setError(message);
      return message;
    }
    setPending(pendingFrom(result.data, phoneInput));
    setStep("code");
    return undefined;
  }

  async function verify(code: string): Promise<string | undefined> {
    const result = await call("/api/auth/phone/verify", { phone: pending!.phone, code });
    if (!result.ok) return smsError(result.error);
    if (result.data.status === "signup_required") {
      setSignupToken(String(result.data.signupToken));
      setStep("details");
      return undefined;
    }
    onDone();
    return undefined;
  }

  async function complete(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(undefined);
    const result = await call("/api/auth/phone/complete", {
      signupToken,
      name: String(form.get("name") ?? ""),
      email: String(form.get("email") ?? ""),
    });
    setBusy(false);
    if (!result.ok) {
      if (result.error === "invalid_or_expired_token") {
        setStep("phone");
        setPending(undefined);
        setError("That took too long. Please verify your number again.");
        return;
      }
      setError(errorText(result.error));
      return;
    }
    onDone();
  }

  return (
    <div className="max-w-sm">
      <h2 className="text-2xl text-charcoal">
        {step === "details" ? "Almost done" : "Continue with mobile number"}
      </h2>

      {step === "phone" && (
        <form onSubmit={sendCode} className="mt-5 grid gap-5">
          <Field label="Mobile number" hint="We'll text you a 6-digit code.">
            <input
              name="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              required
              maxLength={20}
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              placeholder="98765 43210"
              className={fieldClass}
            />
          </Field>
          {error && <FormMessage tone="error">{error}</FormMessage>}
          <Button type="submit" disabled={busy || phoneInput.trim().length < 6}>
            {busy ? "Sending…" : "Send code"}
          </Button>
          <button type="button" onClick={onBack} className="text-left text-sm text-earth-brown/80 underline underline-offset-2 hover:text-terracotta">
            Use email and password instead
          </button>
        </form>
      )}

      {step === "code" && pending && (
        <div className="mt-4">
          <CodeEntry
            pending={pending}
            onResend={() => sendCode()}
            onSubmit={verify}
            onBack={() => { setStep("phone"); setPending(undefined); }}
            submitLabel="Continue"
            backLabel="Change number"
          />
        </div>
      )}

      {step === "details" && (
        <form onSubmit={complete} className="mt-4 grid gap-5">
          <p className="text-sm text-earth-brown/80">
            Your number is verified. Tell us your name and email so we can send order updates.
          </p>
          <Field label="Your name">
            <input name="name" required maxLength={100} autoComplete="name" className={fieldClass} />
          </Field>
          <Field label="Email">
            <input name="email" type="email" required autoComplete="email" className={fieldClass} />
          </Field>
          {error && <FormMessage tone="error">{error}</FormMessage>}
          <Button type="submit" disabled={busy}>{busy ? "Creating account…" : "Create account"}</Button>
        </form>
      )}
    </div>
  );
}

/** Account settings: add, verify or remove the mobile number used for sign-in. */
export function PhoneNumberPanel({ phone, verified, emailVerified }: { phone?: string; verified: boolean; emailVerified: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(!verified);
  const [phoneInput, setPhoneInput] = useState(verified ? "" : phone ?? "");
  const [pending, setPending] = useState<Pending>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  async function sendCode(event?: React.FormEvent): Promise<string | undefined> {
    event?.preventDefault();
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    const result = await call("/api/account/phone/send", { phone: pending?.phone ?? phoneInput });
    setBusy(false);
    if (!result.ok) {
      const message = smsError(result.error);
      if (!pending) setError(message);
      return message;
    }
    setPending(pendingFrom(result.data, phoneInput));
    return undefined;
  }

  async function verify(code: string): Promise<string | undefined> {
    const result = await call("/api/account/phone/verify", { phone: pending!.phone, code });
    if (!result.ok) return smsError(result.error);
    setPending(undefined);
    setEditing(false);
    setNotice("Your mobile number is verified. You can now sign in with it.");
    router.refresh();
    return undefined;
  }

  async function remove() {
    setBusy(true);
    setError(undefined);
    const result = await call("/api/account/phone", undefined, "DELETE");
    setBusy(false);
    if (!result.ok) {
      setError(errorText(result.error));
      return;
    }
    setEditing(true);
    setNotice("This number can no longer be used to sign in.");
    router.refresh();
  }

  if (pending) {
    return (
      <div className="max-w-sm">
        <CodeEntry
          pending={pending}
          onResend={() => sendCode()}
          onSubmit={verify}
          onBack={() => setPending(undefined)}
          submitLabel="Verify number"
          backLabel="Change number"
        />
      </div>
    );
  }

  return (
    <div className="grid max-w-xl gap-4">
      {verified && phone && !editing ? (
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <span className="text-charcoal">{phone}</span>
          <span className="text-olive">Verified — used for sign-in</span>
          <button type="button" onClick={() => setEditing(true)} className="text-terracotta underline underline-offset-2 hover:text-terracotta-deep">
            Change
          </button>
          {emailVerified && (
            <button type="button" onClick={remove} disabled={busy} className="text-earth-brown/80 underline underline-offset-2 hover:text-terracotta">
              Remove
            </button>
          )}
        </div>
      ) : (
        <form onSubmit={sendCode} className="flex flex-wrap items-end gap-3">
          <Field label="Mobile number" hint="We'll text a code to confirm it's yours." className="min-w-56 flex-1">
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              required
              maxLength={20}
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              placeholder="98765 43210"
              className={fieldClass}
            />
          </Field>
          <Button type="submit" disabled={busy || phoneInput.trim().length < 6}>{busy ? "Sending…" : "Send code"}</Button>
          {verified && (
            <button type="button" onClick={() => setEditing(false)} className="min-h-10 text-sm text-earth-brown/80 underline underline-offset-2">
              Cancel
            </button>
          )}
        </form>
      )}
      <div aria-live="polite">
        {error && <FormMessage tone="error">{error}</FormMessage>}
        {notice && !error && <FormMessage tone="success">{notice}</FormMessage>}
      </div>
    </div>
  );
}
