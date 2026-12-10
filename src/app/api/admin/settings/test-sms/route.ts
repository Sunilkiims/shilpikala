import { NextResponse } from "next/server";
import { generateCode } from "@/lib/auth/otp";
import { readJson } from "@/lib/auth/guard";
import { parsePhone } from "@/lib/auth/phoneHttp";
import { sendOtpSms } from "@/lib/sms/send";

/** Admin → Settings → "Send test SMS": sends a sample code with the saved provider settings. */
export async function POST(request: Request) {
  const body = await readJson(request);
  const phone = parsePhone(body?.phone);
  if (!phone) return NextResponse.json({ error: "invalid_phone", detail: "Enter a valid mobile number." }, { status: 400 });
  const result = await sendOtpSms(phone, generateCode(), "test");
  if (!result.ok) {
    const detail =
      result.error === "daily_limit" ? "The daily SMS limit has been reached." : result.detail ?? "The SMS could not be sent.";
    return NextResponse.json({ error: result.error, detail }, { status: 502 });
  }
  return NextResponse.json({ ok: true, phone });
}
