import { NextResponse } from "next/server";
import { readJson } from "@/lib/auth/guard";
import { settingDef, validateSetting } from "@/lib/settings/registry";
import { listSettingsForAdmin, saveSettings, type SettingChange } from "@/lib/settings/store";

// Every /api/admin/* request is gated by proxy.ts (HTTP Basic auth, fails closed, rate limited).

export async function GET() {
  return NextResponse.json({ settings: await listSettingsForAdmin() });
}

/**
 * Body: { changes: { KEY: "value" | null } }
 *  - a string saves an override (validated per setting);
 *  - null removes the override, so the server's .env value applies again.
 * Secrets are write-only: the browser never receives their values.
 */
export async function PUT(request: Request) {
  const body = await readJson(request);
  const raw = body?.changes;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  const changes: SettingChange[] = [];
  const errors: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const def = settingDef(key);
    if (!def) {
      errors[key] = "This setting can't be changed here.";
      continue;
    }
    if (value === null) {
      changes.push({ key, value: null });
      continue;
    }
    if (typeof value !== "string") {
      errors[key] = "Invalid value.";
      continue;
    }
    const checked = validateSetting(def, value);
    if (!checked.ok) errors[key] = checked.error;
    else changes.push({ key, value: checked.value });
  }
  if (Object.keys(errors).length > 0) return NextResponse.json({ error: "invalid_settings", fields: errors }, { status: 400 });
  if (changes.length === 0) return NextResponse.json({ settings: await listSettingsForAdmin() });

  try {
    await saveSettings(changes);
  } catch (error) {
    if ((error as { code?: string }).code === "encryption_key_missing") {
      return NextResponse.json({ error: "encryption_key_missing" }, { status: 409 });
    }
    throw error;
  }
  return NextResponse.json({ settings: await listSettingsForAdmin() });
}
