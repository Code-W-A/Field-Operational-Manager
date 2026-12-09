import { NextRequest, NextResponse } from "next/server"
import { FieldValue } from "firebase-admin/firestore"
import { adminDb } from "@/lib/firebase/admin"
import { mobileIdentity, headers, failure, options } from "@/lib/technician/http"
import { parseSupportReportBody, storeSupportReport } from "@/lib/mobile/support-report"

export const runtime = "nodejs"
export const preferredRegion = "fra1"
export const OPTIONS = options

/** Error reports from the mobile app. Identity only: errors often happen before attendance is confirmed. */
export async function POST(request: NextRequest) {
  try {
    const a = await mobileIdentity(request)
    const report = parseSupportReportBody(await request.text())
    await storeSupportReport(adminDb, a.uid, report, FieldValue.serverTimestamp())
    return NextResponse.json({ ok: true }, { headers: headers(request) })
  } catch (e) {
    return failure(request, e)
  }
}
