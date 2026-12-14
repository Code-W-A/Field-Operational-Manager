import type { NextRequest } from "next/server";
import { documentHandlers } from "@/lib/technician/document-http";
import { mobileIdentity, mobileAccess, options } from "@/lib/technician/http";
export const runtime = "nodejs";
export const OPTIONS = options;
// Personal HR documents (a request, the monthly receipts list) do not require attendance;
// work documents still do.
export const { GET } = documentHandlers(async (request: NextRequest) => {
  const a = await mobileIdentity(request);
  const q = request.nextUrl.searchParams;
  await mobileAccess.requireAccess(
    a.uid,
    !(q.get("requestId") || q.has("receiptMonth")),
  );
  return a;
});
