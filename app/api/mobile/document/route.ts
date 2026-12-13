import type { NextRequest } from "next/server";
import { documentHandlers } from "@/lib/technician/document-http";
import { mobileIdentity, mobileAccess, options } from "@/lib/technician/http";
export const runtime = "nodejs";
export const OPTIONS = options;
// A personal HR request document does not require attendance; work documents still do.
export const { GET } = documentHandlers(async (request: NextRequest) => {
  const a = await mobileIdentity(request);
  await mobileAccess.requireAccess(
    a.uid,
    !request.nextUrl.searchParams.get("requestId"),
  );
  return a;
});
