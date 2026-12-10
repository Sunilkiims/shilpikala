import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { isolateStorageDir } from "@/test-support/tempStorageDir";
import { jsonRequest } from "@/test-support/request";

let store: typeof import("@/lib/settings/store");
let api: typeof import("@/app/api/admin/settings/route");
let cleanup: () => void;
let envBefore: NodeJS.ProcessEnv;

const db = async () => (await import("@/lib/db")).getDb();
const put = (changes: Record<string, unknown>) => api.PUT(jsonRequest("http://x/api/admin/settings", { method: "PUT", body: { changes } }));

beforeEach(async () => {
  envBefore = { ...process.env };
  cleanup = isolateStorageDir();
  process.env.SETTINGS_ENCRYPTION_KEY = "test-settings-key";
  process.env.RESEND_API_KEY = "re_from_env_file";
  delete process.env.BUSINESS_GSTIN;
  store = await import("@/lib/settings/store");
  store.resetSettingsStateForTests();
  api = await import("@/app/api/admin/settings/route");
});

afterEach(() => {
  store.resetSettingsStateForTests();
  for (const key of Object.keys(process.env)) if (!(key in envBefore)) delete process.env[key];
  Object.assign(process.env, envBefore);
  cleanup();
});

describe("admin settings override the .env file", () => {
  it("applies a saved value to process.env immediately, and restores the .env value when removed", async () => {
    const res = await put({ RESEND_API_KEY: "re_from_admin", ADMIN_EMAIL: "owner@example.com" });
    expect(res.status).toBe(200);
    expect(process.env.RESEND_API_KEY).toBe("re_from_admin");
    expect(process.env.ADMIN_EMAIL).toBe("owner@example.com");

    // Code that reads config through getters sees the new value without a restart.
    const { emailConfig } = await import("@/lib/email/config");
    expect(emailConfig.apiKey).toBe("re_from_admin");

    await put({ RESEND_API_KEY: null });
    expect(process.env.RESEND_API_KEY).toBe("re_from_env_file");
    expect(emailConfig.apiKey).toBe("re_from_env_file");
  });

  it("stores secrets encrypted and never returns them to the browser", async () => {
    await put({ RAZORPAY_KEY_SECRET: "super-secret-value-1234" });
    const rows = (await (await db()).query<{ value: string; encrypted: boolean }>("SELECT value, encrypted FROM app_settings WHERE key = 'RAZORPAY_KEY_SECRET'")).rows;
    expect(rows[0].encrypted).toBe(true);
    expect(rows[0].value).not.toContain("super-secret");

    const body = (await (await api.GET()).json()) as { settings: { key: string; value: string; source: string }[] };
    const view = body.settings.find((s) => s.key === "RAZORPAY_KEY_SECRET")!;
    expect(view).toMatchObject({ source: "admin", value: "••••1234" });
    expect(JSON.stringify(body)).not.toContain("super-secret");
  });

  it("reloads saved values into a fresh process (start-up)", async () => {
    await put({ BUSINESS_GSTIN: "22AAAAA0000A1Z5", RAZORPAY_KEY_SECRET: "abc-secret" });
    // Simulate a restart: the .env file doesn't have these.
    store.resetSettingsStateForTests();
    delete process.env.BUSINESS_GSTIN;
    delete process.env.RAZORPAY_KEY_SECRET;
    await store.loadSettingsIntoEnv();
    expect(process.env.BUSINESS_GSTIN).toBe("22AAAAA0000A1Z5");
    expect(process.env.RAZORPAY_KEY_SECRET).toBe("abc-secret");
  });

  it("refuses the database connection, admin login and encryption keys", async () => {
    const res = await put({ DATABASE_URL: "postgres://evil", ADMIN_PASSWORD: "x", RETURNS_ENCRYPTION_KEY: "y" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { fields: Record<string, string> };
    expect(Object.keys(body.fields).sort()).toEqual(["ADMIN_PASSWORD", "DATABASE_URL", "RETURNS_ENCRYPTION_KEY"]);
    expect((await (await db()).query("SELECT * FROM app_settings")).rows).toHaveLength(0);
  });

  it("validates values per setting and saves nothing when one is wrong", async () => {
    const res = await put({ ADMIN_EMAIL: "not-an-email", RETURN_WINDOW_DAYS: "500", SMS_PROVIDER: "carrier-pigeon", SITE_URL: "https://ok.example.com" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { fields: Record<string, string> };
    expect(Object.keys(body.fields).sort()).toEqual(["ADMIN_EMAIL", "RETURN_WINDOW_DAYS", "SMS_PROVIDER"]);
    expect(process.env.SITE_URL).not.toBe("https://ok.example.com");
  });

  it("won't save a secret without an encryption key", async () => {
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    delete process.env.RETURNS_ENCRYPTION_KEY;
    const res = await put({ RESEND_API_KEY: "re_new" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("encryption_key_missing");
    // Non-secret values still save.
    expect((await put({ ADMIN_EMAIL: "a@b.co" })).status).toBe(200);
  });

  it("makes Razorpay keys editable at runtime (not baked in at build time)", async () => {
    await put({ NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_admin", RAZORPAY_KEY_SECRET: "sec" });
    const { razorpayConfig, isRazorpayConfigured } = await import("@/lib/razorpay/config");
    expect(razorpayConfig.keyId).toBe("rzp_test_admin");
    expect(isRazorpayConfigured()).toBe(true);
  });
});
