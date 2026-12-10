"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { SettingDef } from "@/lib/settings/registry";
import type { SettingView } from "@/lib/settings/store";

type Props = {
  groupId: string;
  defs: SettingDef[];
  views: SettingView[];
  /** False when no encryption key is configured, so secrets can't be saved. */
  encryptionReady: boolean;
};

const inputClass =
  "mt-1.5 w-full border border-earth-brown/25 bg-transparent px-3 py-2 text-sm text-charcoal outline-none focus-visible:border-terracotta";

const SOURCE_LABEL: Record<SettingView["source"], string> = {
  admin: "Saved here",
  env: "From .env file",
  unset: "Not set",
};

/** One group of settings (e.g. "Payments"). Only fields that were changed are sent. */
export function SettingsForm({ groupId, defs, views, encryptionReady }: Props) {
  const router = useRouter();
  const byKey = useMemo(() => new Map(views.map((v) => [v.key, v])), [views]);
  const initial = useMemo(
    () => Object.fromEntries(defs.map((d) => [d.key, d.secret ? "" : byKey.get(d.key)?.value ?? ""])),
    [defs, byKey]
  );
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [state, setState] = useState<"idle" | "busy" | "saved" | "error">("idle");
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const set = (key: string, value: string) => {
    setValues((v) => ({ ...v, [key]: value }));
    setState("idle");
  };

  const visible = (def: SettingDef) => {
    if (!def.showWhen) return true;
    const current = values[def.showWhen.key] ?? byKey.get(def.showWhen.key)?.value ?? "";
    return def.showWhen.values.includes(current);
  };

  async function send(changes: Record<string, string | null>) {
    if (Object.keys(changes).length === 0) {
      setState("saved");
      return;
    }
    setState("busy");
    setError(undefined);
    setFieldErrors({});
    const res = await fetch("/api/admin/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ changes }),
    }).catch(() => null);
    const data = res ? ((await res.json().catch(() => ({}))) as { error?: string; fields?: Record<string, string> }) : {};
    if (!res?.ok) {
      setState("error");
      setFieldErrors(data.fields ?? {});
      setError(
        data.error === "encryption_key_missing"
          ? "Secret values can't be saved until SETTINGS_ENCRYPTION_KEY (or RETURNS_ENCRYPTION_KEY) is set in the server's .env file."
          : data.error === "invalid_settings"
            ? "Please fix the highlighted fields."
            : "Couldn't save. Please try again."
      );
      return;
    }
    setState("saved");
    // Secrets are write-only: clear what was typed once it is stored.
    setValues((v) => Object.fromEntries(Object.entries(v).map(([k, val]) => [k, defs.find((d) => d.key === k)?.secret ? "" : val])));
    router.refresh();
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    const changes: Record<string, string | null> = {};
    for (const def of defs) {
      const value = values[def.key] ?? "";
      if (def.secret) {
        if (value.trim()) changes[def.key] = value;
      } else if (value !== initial[def.key]) {
        changes[def.key] = value;
      }
    }
    void send(changes);
  }

  return (
    <form onSubmit={save} className="grid gap-5" aria-labelledby={`group-${groupId}`}>
      {defs.filter(visible).map((def) => {
        const view = byKey.get(def.key);
        const id = `setting-${def.key}`;
        const value = values[def.key] ?? "";
        return (
          <div key={def.key}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <label htmlFor={id} className="text-sm text-charcoal">
                {def.label}
              </label>
              <span className="flex items-center gap-3 text-xs">
                <code className="text-earth-brown/60">{def.key}</code>
                <span className={view?.source === "admin" ? "text-olive" : view?.source === "env" ? "text-earth-brown/70" : "text-terracotta-deep"}>
                  {SOURCE_LABEL[view?.source ?? "unset"]}
                </span>
                {view?.source === "admin" && (
                  <button
                    type="button"
                    onClick={() => void send({ [def.key]: null })}
                    className="text-terracotta underline underline-offset-2 hover:text-terracotta-deep"
                  >
                    Use .env value
                  </button>
                )}
              </span>
            </div>

            {def.type === "boolean" ? (
              <label className="mt-2 flex min-h-10 items-center gap-2 text-sm">
                <input
                  id={id}
                  type="checkbox"
                  checked={value === "true"}
                  onChange={(e) => set(def.key, e.target.checked ? "true" : "false")}
                  className="h-4 w-4 accent-terracotta"
                />
                {value === "true" ? "On" : "Off"}
              </label>
            ) : def.type === "select" ? (
              <select id={id} value={value} onChange={(e) => set(def.key, e.target.value)} className={inputClass}>
                <option value="">— Not set —</option>
                {def.options?.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : def.type === "textarea" ? (
              <textarea
                id={id}
                rows={3}
                value={value}
                onChange={(e) => set(def.key, e.target.value)}
                placeholder={def.secret ? (view?.isSet ? `${view.value} — leave empty to keep` : def.placeholder) : def.placeholder}
                className={`${inputClass} font-mono text-xs`}
                autoComplete="off"
                spellCheck={false}
              />
            ) : (
              <input
                id={id}
                type={def.secret ? "password" : def.type === "number" ? "number" : "text"}
                inputMode={def.type === "number" ? "numeric" : def.type === "email" ? "email" : undefined}
                min={def.min}
                max={def.max}
                value={value}
                onChange={(e) => set(def.key, e.target.value)}
                placeholder={def.secret ? (view?.isSet ? `${view.value} — leave empty to keep` : def.placeholder ?? "Not set") : def.placeholder}
                className={inputClass}
                autoComplete={def.secret ? "new-password" : "off"}
                spellCheck={false}
              />
            )}
            {fieldErrors[def.key] && <p role="alert" className="mt-1 text-xs text-terracotta-deep">{fieldErrors[def.key]}</p>}
            {def.help && <p className="mt-1 text-xs text-earth-brown/70">{def.help}</p>}
            {def.secret && !encryptionReady && (
              <p className="mt-1 text-xs text-terracotta-deep">Needs SETTINGS_ENCRYPTION_KEY in the server&apos;s .env before it can be saved here.</p>
            )}
          </div>
        );
      })}

      <div className="flex flex-wrap items-center gap-4">
        <button
          type="submit"
          disabled={state === "busy"}
          className="min-h-10 rounded-sm bg-terracotta px-5 text-sm text-ivory hover:bg-terracotta-deep disabled:opacity-60"
        >
          {state === "busy" ? "Saving…" : "Save"}
        </button>
        <span aria-live="polite" className="text-sm">
          {state === "saved" && <span className="text-olive">Saved. Changes apply immediately.</span>}
          {state === "error" && <span className="text-terracotta-deep">{error}</span>}
        </span>
      </div>
    </form>
  );
}

/** Sends a sample code using the saved SMS settings. */
export function TestSmsForm() {
  const [phone, setPhone] = useState("");
  const [state, setState] = useState<{ kind: "idle" | "busy" | "ok" | "error"; message?: string }>({ kind: "idle" });

  async function send(event: React.FormEvent) {
    event.preventDefault();
    setState({ kind: "busy" });
    const res = await fetch("/api/admin/settings/test-sms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone }),
    }).catch(() => null);
    const data = res ? ((await res.json().catch(() => ({}))) as { detail?: string; phone?: string }) : {};
    if (res?.ok) setState({ kind: "ok", message: `Test code sent to ${data.phone}.` });
    else setState({ kind: "error", message: data.detail ?? "Couldn't send the test SMS." });
  }

  return (
    <form onSubmit={send} className="flex flex-wrap items-end gap-3 border-t border-earth-brown/15 pt-5">
      <label className="text-sm text-charcoal">
        Send a test SMS to
        <input
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="98765 43210"
          required
          className={`${inputClass} w-56`}
        />
      </label>
      <button
        type="submit"
        disabled={state.kind === "busy"}
        className="min-h-10 rounded-sm border border-earth-brown/30 px-4 text-sm hover:border-terracotta hover:text-terracotta disabled:opacity-60"
      >
        {state.kind === "busy" ? "Sending…" : "Send test"}
      </button>
      <p aria-live="polite" className="basis-full text-sm">
        {state.kind === "ok" && <span className="text-olive">{state.message}</span>}
        {state.kind === "error" && <span className="break-words text-terracotta-deep">{state.message}</span>}
      </p>
      <p className="basis-full text-xs text-earth-brown/70">Save your SMS settings first — the test uses what is saved.</p>
    </form>
  );
}
