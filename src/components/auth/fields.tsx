"use client";

import { useId, useState } from "react";
import { cn } from "@/lib/utils/cn";

export const inputClass =
  "w-full border border-earth-brown/25 bg-white/60 px-3.5 py-3 text-base text-charcoal outline-none transition-colors placeholder:text-earth-brown/40 focus-visible:border-terracotta focus-visible:ring-2 focus-visible:ring-terracotta/20 aria-[invalid=true]:border-terracotta-deep sm:text-sm";

export async function postJson(url: string, body: unknown): Promise<{ ok: boolean; status: number; error?: string; data: Record<string, unknown> }> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: response.ok, status: response.status, error: typeof data.error === "string" ? data.error : undefined, data };
  } catch {
    return { ok: false, status: 0, error: "network", data: {} };
  }
}

/** Banner for errors (announced immediately) and confirmations. */
export function Notice({ tone, children, id }: { tone: "error" | "success" | "info"; children: React.ReactNode; id?: string }) {
  return (
    <div
      id={id}
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex gap-2.5 border-l-2 px-3.5 py-3 text-sm leading-relaxed",
        tone === "error" && "border-terracotta-deep bg-terracotta/8 text-terracotta-deep",
        tone === "success" && "border-olive bg-olive/8 text-olive",
        tone === "info" && "border-gold bg-gold/10 text-earth-brown"
      )}
    >
      <span aria-hidden="true" className="font-medium">{tone === "error" ? "!" : tone === "success" ? "✓" : "i"}</span>
      <span className="min-w-0">{children}</span>
    </div>
  );
}

export function Label({ htmlFor, children, extra }: { htmlFor: string; children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-3">
      <label htmlFor={htmlFor} className="text-sm text-earth-brown">{children}</label>
      {extra}
    </div>
  );
}

export function FieldError({ id, children }: { id: string; children?: React.ReactNode }) {
  if (!children) return null;
  return <p id={id} className="mt-1.5 text-xs text-terracotta-deep">{children}</p>;
}

/** "9876543210" → "98765 43210" while typing. */
const groupDigits = (digits: string) => (digits.length > 5 ? `${digits.slice(0, 5)} ${digits.slice(5)}` : digits);

/** Indian mobile number with a fixed +91 prefix. Submits the 10 digits. */
export function MobileInput({
  name = "mobile",
  defaultValue = "",
  error,
  autoFocus,
  inputRef,
}: {
  name?: string;
  defaultValue?: string;
  error?: string;
  autoFocus?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const id = useId();
  const [value, setValue] = useState(groupDigits(defaultValue.replace(/\D/g, "").slice(-10)));
  return (
    <div>
      <Label htmlFor={id}>Mobile number</Label>
      <div className="flex">
        <span className="flex items-center border border-r-0 border-earth-brown/25 bg-earth-brown/5 px-3 text-sm text-earth-brown" aria-hidden="true">
          +91
        </span>
        <input
          id={id}
          ref={inputRef}
          name={name}
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          required
          autoFocus={autoFocus}
          placeholder="98765 43210"
          maxLength={11}
          value={value}
          onChange={(e) => {
            let digits = e.target.value.replace(/\D/g, "");
            if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
            if (digits.length > 10 && digits.startsWith("0")) digits = digits.slice(1);
            setValue(groupDigits(digits.slice(0, 10)));
          }}
          aria-label="Mobile number, 10 digits after +91"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : `${id}-hint`}
          className={cn(inputClass, "tracking-wide")}
        />
      </div>
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : <p id={`${id}-hint`} className="mt-1.5 text-xs text-earth-brown/65">We&apos;ll text a 6-digit code to this number.</p>}
    </div>
  );
}

/** Password with a show/hide toggle. */
export function PasswordInput({
  label = "Password",
  name = "password",
  autoComplete,
  value,
  onChange,
  error,
  describedBy,
  extra,
  autoFocus,
}: {
  label?: string;
  name?: string;
  autoComplete: "current-password" | "new-password";
  value?: string;
  onChange?: (value: string) => void;
  error?: string;
  describedBy?: string;
  extra?: React.ReactNode;
  autoFocus?: boolean;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const described = [error ? `${id}-error` : null, describedBy].filter(Boolean).join(" ") || undefined;
  return (
    <div>
      <Label htmlFor={id} extra={extra}>{label}</Label>
      <div className="relative">
        <input
          id={id}
          name={name}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          required
          autoFocus={autoFocus}
          maxLength={200}
          {...(value !== undefined ? { value, onChange: (e: React.ChangeEvent<HTMLInputElement>) => onChange?.(e.target.value) } : {})}
          aria-invalid={Boolean(error)}
          aria-describedby={described}
          className={cn(inputClass, "pr-20")}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-pressed={visible}
          aria-controls={id}
          className="absolute inset-y-0 right-0 flex min-w-[4.5rem] items-center justify-center px-3 text-xs tracking-wide text-terracotta uppercase hover:text-terracotta-deep focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
        >
          {visible ? "Hide" : "Show"}
          <span className="sr-only"> password</span>
        </button>
      </div>
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}

const COMMON = ["password", "123456", "qwerty", "abc123", "111111", "iloveyou", "admin", "welcome", "shilpikala", "india"];

/** 0 (too weak) … 4 (strong). A guide only; the server's rules decide. */
export function passwordScore(password: string): number {
  if (password.length < 8) return 0;
  const lower = password.toLowerCase();
  if (COMMON.some((c) => lower.includes(c)) && password.length < 14) return 1;
  if (/^(.)\1+$/.test(password) || /^\d+$/.test(password)) return 1;
  let score = 1;
  if (password.length >= 12) score++;
  if (password.length >= 16) score++;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(password)).length;
  if (kinds >= 3) score++;
  if (kinds >= 2 && password.length >= 10) score++;
  return Math.min(4, score);
}

const LABELS = ["Too short", "Weak", "Fair", "Good", "Strong"];
const COLORS = ["bg-terracotta-deep", "bg-terracotta-deep", "bg-gold", "bg-olive", "bg-olive"];

export function PasswordStrength({ password, id }: { password: string; id: string }) {
  const score = passwordScore(password);
  return (
    <div id={id} className="mt-2" aria-live="polite">
      <div className="flex gap-1" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={cn("h-1 flex-1 rounded-full transition-colors", password && i < Math.max(1, score) ? COLORS[score] : "bg-earth-brown/15")} />
        ))}
      </div>
      <p className="mt-1.5 text-xs text-earth-brown/70">
        {password ? <>Strength: <span className="text-charcoal">{LABELS[score]}</span>. </> : null}
        At least 8 characters. A longer phrase is stronger than symbols.
      </p>
    </div>
  );
}

export function SubmitButton({ busy, children, busyText, disabled }: { busy: boolean; children: React.ReactNode; busyText: string; disabled?: boolean }) {
  return (
    <button
      type="submit"
      disabled={busy || disabled}
      aria-disabled={busy || disabled}
      className="inline-flex w-full items-center justify-center gap-2 rounded-sm border border-transparent bg-terracotta px-6 py-3.5 text-sm tracking-wide text-ivory transition-colors hover:bg-terracotta-deep focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
    >
      {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-ivory/40 border-t-ivory" aria-hidden="true" />}
      {busy ? busyText : children}
    </button>
  );
}

/** The 6-digit code field: one input, so paste and SMS autofill just work. */
export function CodeInput({
  value,
  onChange,
  error,
  inputRef,
  describedBy,
}: {
  value: string;
  onChange: (v: string) => void;
  error?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  describedBy?: string;
}) {
  const id = useId();
  return (
    <div>
      <Label htmlFor={id}>6-digit code</Label>
      <input
        id={id}
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={6}
        placeholder="••••••"
        aria-invalid={Boolean(error)}
        aria-describedby={[error ? `${id}-error` : null, describedBy].filter(Boolean).join(" ") || undefined}
        className={cn(inputClass, "py-4 text-center font-mono text-3xl tracking-[0.6em] sm:text-3xl")}
      />
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}
