import type { Metadata } from "next";
import { Container } from "@/components/ui/Container";
import { SettingsForm, TestSmsForm } from "@/components/admin/settings/SettingsForm";
import { ENV_ONLY_KEYS, SETTING_GROUPS, SETTINGS } from "@/lib/settings/registry";
import { isSettingsEncryptionConfigured, listSettingsForAdmin } from "@/lib/settings/store";
import { isSmsConfigured, isSmsOtpEnabled, missingProviderSettings, smsProvider } from "@/lib/sms/config";
import { listSmsLog } from "@/lib/sms/send";

export const metadata: Metadata = { title: "Settings — Admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function AdminSettingsPage() {
  const views = await listSettingsForAdmin();
  const encryptionReady = isSettingsEncryptionConfigured();
  const smsLog = await listSmsLog(20);
  const provider = smsProvider();
  const smsMissing = provider ? missingProviderSettings(provider) : [];

  return (
    <Container className="py-12 sm:py-16">
      <h1 className="text-3xl text-charcoal">Settings</h1>
      <p className="mt-2 max-w-2xl text-sm text-earth-brown/70">
        API keys and store settings. A value saved here overrides the server&apos;s <code>.env</code> file and
        applies immediately — no redeploy needed. &ldquo;Use .env value&rdquo; removes the override. Secret keys
        are stored encrypted and are never shown again after saving.
      </p>

      {!encryptionReady && (
        <p role="note" className="mt-6 max-w-2xl border border-gold/40 bg-gold/10 p-4 text-sm text-earth-brown">
          To save secret keys here, add <code>SETTINGS_ENCRYPTION_KEY</code> (any long random string, e.g. from{" "}
          <code>openssl rand -hex 32</code>) to the server&apos;s <code>.env</code> file and restart. Until then
          only non-secret settings can be saved.
        </p>
      )}

      <nav aria-label="Setting groups" className="mt-8 flex flex-wrap gap-x-5 gap-y-2 text-sm">
        {SETTING_GROUPS.map((g) => (
          <a key={g.id} href={`#group-${g.id}`} className="text-terracotta hover:text-terracotta-deep">
            {g.title}
          </a>
        ))}
      </nav>

      <div className="mt-8 grid gap-10">
        {SETTING_GROUPS.map((group) => {
          const defs = SETTINGS.filter((s) => s.group === group.id);
          return (
            <section key={group.id} className="max-w-3xl scroll-mt-28 border border-earth-brown/15 p-5 sm:p-6" id={`group-${group.id}`}>
              <h2 className="text-xl text-charcoal">{group.title}</h2>
              <p className="mt-1 text-sm text-earth-brown/70">{group.description}</p>

              {group.id === "sms" && (
                <p className="mt-3 text-sm">
                  Status:{" "}
                  {isSmsOtpEnabled() ? (
                    <span className="text-olive">mobile sign-in is live ({provider})</span>
                  ) : !provider ? (
                    <span className="text-terracotta-deep">no provider chosen</span>
                  ) : smsMissing.length > 0 ? (
                    <span className="text-terracotta-deep">{provider} needs {smsMissing.join(", ")}</span>
                  ) : !isSmsConfigured() ? (
                    <span className="text-terracotta-deep">test mode can&apos;t be used on a live server</span>
                  ) : (
                    <span className="text-earth-brown/80">{provider} is ready — switch on &ldquo;Enable mobile number sign-in&rdquo; to go live</span>
                  )}
                </p>
              )}

              <div className="mt-6">
                <SettingsForm groupId={group.id} defs={defs} views={views} encryptionReady={encryptionReady} />
              </div>

              {group.id === "sms" && (
                <div className="mt-6 grid gap-6">
                  <TestSmsForm />
                  <div>
                    <h3 className="text-sm text-charcoal">Recent SMS</h3>
                    {smsLog.length === 0 ? (
                      <p className="mt-2 text-xs text-earth-brown/70">None sent yet.</p>
                    ) : (
                      <ul className="mt-2 divide-y divide-earth-brown/10 border-y border-earth-brown/10 text-xs">
                        {smsLog.map((s) => (
                          <li key={s.id} className="flex flex-wrap justify-between gap-2 py-2">
                            <span className="text-charcoal">{s.to} · {s.purpose} · {s.provider}</span>
                            <span className={s.status === "sent" ? "text-olive" : "text-terracotta-deep"}>
                              {s.status}
                              {s.error ? ` — ${s.error}` : ""} ·{" "}
                              {new Date(s.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </section>
          );
        })}

        <section className="max-w-3xl border border-earth-brown/15 p-5 sm:p-6">
          <h2 className="text-xl text-charcoal">Server-only settings</h2>
          <p className="mt-1 text-sm text-earth-brown/70">
            These stay in the server&apos;s <code>.env</code> file and can&apos;t be changed here: the database
            connection (settings are stored in it), the admin login (a typo would lock you out), encryption keys
            (changing them makes saved data unreadable) and the build-time site URL.
          </p>
          <ul className="mt-3 flex flex-wrap gap-2 text-xs">
            {ENV_ONLY_KEYS.map((k) => (
              <li key={k}>
                <code className="rounded-sm bg-earth-brown/5 px-2 py-1 text-earth-brown/80">{k}</code>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Container>
  );
}
