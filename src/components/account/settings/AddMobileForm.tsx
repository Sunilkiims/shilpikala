"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { CodeInput, MobileInput, Notice, SubmitButton, postJson } from "@/components/auth/fields";
import { errorText } from "@/components/forms/fields";

/**
 * For accounts created with an email: verify a mobile number by SMS code and
 * add it, so the person can also sign in with it (and reset by SMS).
 */
export function AddMobileForm() {
  const router = useRouter();
  const [stage, setStage] = useState<"number" | "code" | "done">("number");
  const [masked, setMasked] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (stage !== "code") return;
    codeRef.current?.focus();
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [stage]);

  async function send(mobile?: string) {
    setBusy(true);
    setError(undefined);
    const result = await postJson("/api/auth/send-otp", { ...(mobile ? { mobile } : {}), purpose: "ADD_MOBILE" });
    setBusy(false);
    if (!result.ok) {
      setError(errorText(result.error));
      return;
    }
    setMasked(String(result.data.mobile ?? ""));
    setResendAt(Date.now() + (Number(result.data.resendInSeconds) || 60) * 1000);
    setCode("");
    setStage("code");
  }

  async function verify(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    const result = await postJson("/api/auth/verify-otp", { code, purpose: "ADD_MOBILE" });
    setBusy(false);
    if (result.ok) {
      setStage("done");
      router.refresh();
      return;
    }
    setError(errorText(result.error));
    if (result.error === "invalid_code") setCode("");
  }

  if (stage === "done") return <Notice tone="success">Mobile number added. You can now sign in with it.</Notice>;

  if (stage === "code") {
    const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
    return (
      <form onSubmit={verify} className="grid max-w-sm gap-4" noValidate>
        <p className="text-sm text-earth-brown/80">Enter the code we texted to <strong className="font-medium text-charcoal">{masked}</strong>.</p>
        <CodeInput value={code} onChange={setCode} inputRef={codeRef} />
        {error && <Notice tone="error">{error}</Notice>}
        <SubmitButton busy={busy} busyText="Verifying…" disabled={code.length !== 6}>Verify and add</SubmitButton>
        <div className="flex justify-between text-sm">
          <button type="button" disabled={wait > 0 || busy} onClick={() => send()} className="text-terracotta disabled:text-earth-brown/50">
            {wait > 0 ? `Resend in ${wait}s` : "Resend code"}
          </button>
          <button type="button" onClick={() => { setStage("number"); setError(undefined); }} className="text-earth-brown/80 underline underline-offset-2">
            Change number
          </button>
        </div>
      </form>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const mobile = String(new FormData(e.currentTarget).get("mobile") ?? "").replace(/\s/g, "");
        if (!/^[6-9]\d{9}$/.test(mobile)) {
          setError(errorText("invalid_mobile"));
          return;
        }
        void send(mobile);
      }}
      className="grid max-w-sm gap-4"
      noValidate
    >
      <MobileInput error={error === errorText("invalid_mobile") ? error : undefined} />
      {error && error !== errorText("invalid_mobile") && <Notice tone="error">{error}</Notice>}
      <SubmitButton busy={busy} busyText="Sending code…">Send verification code</SubmitButton>
    </form>
  );
}
