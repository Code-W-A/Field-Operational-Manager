import { NextRequest, NextResponse } from "next/server"
import { requireVerifiedRole, RequireRoleError } from "@/lib/auth/require-role"
import { adminDb } from "@/lib/firebase/admin"

/** When the e-mail records whose `createdAt` was saved empty, `{}`, were made. Pages cannot read it from the database. */
export async function GET(request: NextRequest) {
  try {
    await requireVerifiedRole(["admin", "dispecer"], request)
    const records = await adminDb.collection("emailEvents").where("createdAt", "==", {}).select().get()
    const times = Object.fromEntries(records.docs.map((doc) => [doc.id, doc.createTime.toDate().toISOString()]))
    return NextResponse.json({ times }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    if (error instanceof RequireRoleError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("Datele e-mailurilor nu au putut fi citite:", error)
    return NextResponse.json({ error: "Datele e-mailurilor nu au putut fi citite." }, { status: 500 })
  }
}
