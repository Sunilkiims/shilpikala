import { NextResponse } from "next/server";
import { getCustomerById } from "@/lib/auth/customers";
import { getCustomerFromRequest } from "@/lib/auth/session";
import { unlinkPhone } from "@/lib/auth/phoneOtp";

/**
 * Stop using the mobile number for sign-in. Refused while the email is not yet
 * confirmed: the number is then the only way into the account.
 */
export async function DELETE(request: Request) {
  const customer = await getCustomerFromRequest(request);
  if (!customer) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!customer.emailVerified) return NextResponse.json({ error: "confirm_email_first" }, { status: 409 });
  await unlinkPhone(customer.id);
  return NextResponse.json({ customer: await getCustomerById(customer.id) });
}
