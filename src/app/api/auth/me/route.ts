import { NextResponse } from "next/server";
import { getCustomerFromRequest } from "@/lib/auth/session";
import { formatMobile } from "@/lib/auth/mobile";

/**
 * The menu asks who is signed in. Returns only what it displays (the
 * person's own name, email and sign-in mobile, from their own session cookie) — never
 * the address, phone or anything cacheable.
 */
export async function GET(request: Request) {
  const customer = await getCustomerFromRequest(request);
  return NextResponse.json(
    {
      customer: customer
        ? { name: customer.name, email: customer.email, ...(customer.mobile ? { mobile: formatMobile(customer.mobile) } : {}) }
        : null,
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
