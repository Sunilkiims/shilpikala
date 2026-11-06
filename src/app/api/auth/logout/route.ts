import { NextResponse } from "next/server";
import { audit } from "@/lib/auth/audit";
import { deleteSession, getCustomerBySession } from "@/lib/auth/customers";
import { rejectCrossSite } from "@/lib/auth/guard";
import { clearSessionCookieHeader, sessionTokenFromRequest } from "@/lib/auth/session";

/** Ends this session server-side and clears the cookie. Other sites can't trigger it. */
export async function POST(request: Request) {
  const blocked = await rejectCrossSite(request, { requireJson: false });
  if (blocked) return blocked;
  const token = sessionTokenFromRequest(request);
  if (token) {
    const customer = await getCustomerBySession(token);
    await deleteSession(token);
    if (customer) await audit(request, "logout", "success", { customerId: customer.id });
  }
  const response = NextResponse.json({ ok: true });
  response.headers.append("Set-Cookie", clearSessionCookieHeader());
  return response;
}
