import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { getDb } from "@/lib/db";
import { iso } from "@/lib/db/rows";
import { SETTINGS, settingDef, type SettingDef } from "@/lib/settings/registry";

/**
 * Settings saved in Admin → Settings live in the `app_settings` table and are
 * laid over process.env, so every existing `process.env.X` read in the app
 * picks them up with no other change.
 *
 * - Loaded once when the server starts (src/instrumentation.ts), re-applied
 *   straight after every save, and refreshed every minute so several server
 *   processes stay in step.
 * - The value from the .env file is remembered, so removing an override
 *   restores it.
 * - Secret values are encrypted with AES-256-GCM using a key that is NOT in
 *   the database (SETTINGS_ENCRYPTION_KEY, or RETURNS_ENCRYPTION_KEY).
 */

type Row = { key: string; value: string; encrypted: boolean; updated_at: Date | string };

const g = globalThis as unknown as {
  __skSettingsBaseline?: Map<string, string | undefined>;
  __skSettingsTimer?: ReturnType<typeof setInterval>;
  __skSettingsLoadedAt?: number;
};
const baseline = (g.__skSettingsBaseline ??= new Map());

// ---- encryption ---------------------------------------------------------

function encryptionSecret(): string {
  return process.env.SETTINGS_ENCRYPTION_KEY?.trim() || process.env.RETURNS_ENCRYPTION_KEY?.trim() || "";
}

export const isSettingsEncryptionConfigured = () => Boolean(encryptionSecret());

function key(): Buffer {
  const secret = encryptionSecret();
  if (!secret) throw new Error("SETTINGS_ENCRYPTION_KEY is not set");
  return createHash("sha256").update(`settings:${secret}`).digest();
}

export function encryptValue(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(".");
}

export function decryptValue(stored: string): string | null {
  try {
    const [version, iv, tag, body] = stored.split(".");
    if (version !== "v1") return null;
    const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ---- applying to process.env ---------------------------------------------

function rememberBaseline(name: string): void {
  if (!baseline.has(name)) baseline.set(name, process.env[name]);
}

function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** Overrides from the database win; every other editable key goes back to its .env value. */
function apply(overrides: Map<string, string>): void {
  for (const def of SETTINGS) {
    rememberBaseline(def.key);
    setEnv(def.key, overrides.has(def.key) ? overrides.get(def.key) : baseline.get(def.key));
  }
}

async function readOverrides(): Promise<{ values: Map<string, string>; rows: Row[] }> {
  const db = await getDb();
  const res = await db.query<Row>("SELECT key, value, encrypted, updated_at FROM app_settings");
  const values = new Map<string, string>();
  for (const row of res.rows) {
    if (!settingDef(row.key)) continue; // a key that is no longer editable is ignored
    const value = row.encrypted ? decryptValue(row.value) : row.value;
    if (value === null) {
      console.warn(`[settings] Could not decrypt ${row.key} — check SETTINGS_ENCRYPTION_KEY. Using the .env value.`);
      continue;
    }
    values.set(row.key, value);
  }
  return { values, rows: res.rows };
}

/** Loads saved settings into process.env. Safe to call repeatedly. */
export async function loadSettingsIntoEnv(): Promise<void> {
  const { values } = await readOverrides();
  apply(values);
  g.__skSettingsLoadedAt = Date.now();
}

/** Keeps several server processes in step. Started once from instrumentation. */
export function startSettingsRefresh(intervalMs = 60_000): void {
  if (g.__skSettingsTimer) return;
  g.__skSettingsTimer = setInterval(() => {
    loadSettingsIntoEnv().catch((error) => console.warn("[settings] refresh failed:", (error as Error).message));
  }, intervalMs);
  g.__skSettingsTimer.unref?.();
}

// ---- admin ------------------------------------------------------------------

export type SettingSource = "admin" | "env" | "unset";

export type SettingView = {
  key: string;
  source: SettingSource;
  /** Plain value for normal settings; for secrets only a hint like "••••a1b2". */
  value: string;
  isSet: boolean;
  updatedAt?: string;
};

const mask = (value: string) => (value.length <= 4 ? "••••" : `••••${value.slice(-4)}`);

export async function listSettingsForAdmin(): Promise<SettingView[]> {
  const { values, rows } = await readOverrides();
  apply(values); // also makes sure baseline is recorded
  const updated = new Map(rows.map((r) => [r.key, iso(r.updated_at)]));
  return SETTINGS.map((def) => {
    const fromAdmin = values.get(def.key);
    const fromEnv = baseline.get(def.key)?.trim();
    const effective = fromAdmin ?? fromEnv ?? "";
    const source: SettingSource = fromAdmin !== undefined ? "admin" : fromEnv ? "env" : "unset";
    return {
      key: def.key,
      source,
      value: def.secret ? (effective ? mask(effective) : "") : effective,
      isSet: effective !== "",
      ...(updated.has(def.key) && fromAdmin !== undefined ? { updatedAt: updated.get(def.key) } : {}),
    };
  });
}

export type SettingChange = { key: string; value: string | null };

/**
 * Saves overrides. `value: null` removes the override (back to the .env value).
 * An empty string is stored as an override too — it switches a value off even
 * when the .env file sets one. Callers validate values first.
 */
export async function saveSettings(changes: SettingChange[]): Promise<void> {
  const defs = changes.map((c) => [c, settingDef(c.key)] as [SettingChange, SettingDef | undefined]);
  for (const [change, def] of defs) {
    if (!def) throw new Error(`Not an editable setting: ${change.key}`);
    if (def.secret && change.value && !isSettingsEncryptionConfigured()) {
      throw Object.assign(new Error("encryption_key_missing"), { code: "encryption_key_missing" });
    }
  }
  const db = await getDb();
  await db.transaction(async (tx) => {
    for (const [change, def] of defs) {
      if (change.value === null) {
        await tx.query("DELETE FROM app_settings WHERE key = $1", [change.key]);
        continue;
      }
      const encrypted = Boolean(def!.secret && change.value);
      await tx.query(
        `INSERT INTO app_settings (key, value, encrypted, updated_at) VALUES ($1,$2,$3,now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, encrypted = EXCLUDED.encrypted, updated_at = now()`,
        [change.key, encrypted ? encryptValue(change.value) : change.value, encrypted]
      );
    }
  });
  await loadSettingsIntoEnv();
}

/** Test helper: forget remembered .env values and stop the refresh timer. */
export function resetSettingsStateForTests(): void {
  baseline.clear();
  if (g.__skSettingsTimer) clearInterval(g.__skSettingsTimer);
  g.__skSettingsTimer = undefined;
  g.__skSettingsLoadedAt = undefined;
}
