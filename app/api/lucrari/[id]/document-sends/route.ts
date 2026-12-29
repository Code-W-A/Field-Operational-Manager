import { NextRequest, NextResponse } from "next/server"
import { requireVerifiedRole, RequireRoleError } from "@/lib/auth/require-role"
import { adminDb } from "@/lib/firebase/admin"
import { readSends, sendActorIds } from "@/lib/work-documents/document-sends"

/** When, by whom and to whom the offer or the deviz of a ticket was sent. */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    await requireVerifiedRole(["admin", "dispecer"], request)
    const { id } = await context.params
    const kind = request.nextUrl.searchParams.get("kind")
    if (kind !== "offer" && kind !== "deviz") return NextResponse.json({ error: "Document necunoscut." }, { status: 400 })

    const [ticket, recorded] = await Promise.all([
      adminDb.collection("lucrari").doc(id).get(),
      adminDb.collection("emailEvents").where("lucrareId", "==", id).get(),
    ])
    if (!ticket.exists) return NextResponse.json({ error: "Tichetul nu există." }, { status: 404 })

    const work = ticket.data()
    const events = recorded.docs.map((doc) => ({ ...doc.data(), recordedAt: doc.createTime }))
    const users = await Promise.all(sendActorIds(kind, work, events).map((uid) => adminDb.collection("users").doc(uid).get()))
    const names = Object.fromEntries(users.map((user) => [user.id, String(user.data()?.displayName || user.data()?.email || "")]))
    return NextResponse.json(readSends(kind, work, events, names), { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    if (error instanceof RequireRoleError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("Trimiterile documentului nu au putut fi citite:", error)
    return NextResponse.json({ error: "Trimiterile nu au putut fi citite." }, { status: 500 })
  }
}
