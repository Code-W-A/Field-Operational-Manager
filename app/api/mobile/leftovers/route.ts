import { NextRequest, NextResponse } from "next/server"
import { adminDb } from "@/lib/firebase/admin"
import { mobileActor, headers, failure, options } from "@/lib/technician/http"
import { parseLeftoverBody, storeLeftover } from "@/lib/mobile/leftovers"

export const runtime = "nodejs"
export const preferredRegion = "fra1"
export const OPTIONS = options

/** What a phone still holds for a ticket that no longer takes it: the office gets it apart from the report. */
export async function POST(request: NextRequest) {
  try {
    const actor = await mobileActor(request)
    const stored = await storeLeftover(adminDb, actor, parseLeftoverBody(await request.text()))
    return NextResponse.json({ ok: true, stored }, { headers: headers(request) })
  } catch (e) {
    return failure(request, e)
  }
}
