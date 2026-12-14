import type { NextRequest } from "next/server"
import { FieldValue } from "firebase-admin/firestore"
import { requireVerifiedRole, RequireRoleError } from "@/lib/auth/require-role"
import { adminDb } from "@/lib/firebase/admin"

const policy = () => adminDb.collection("mobileUpdatePolicies").doc("technicianWebAccess")
const reply = (data: object, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } })

function failure(error: unknown) {
  if (error instanceof RequireRoleError) return reply({ error: error.message }, error.status)
  return reply({ error: "Setarea de acces web este indisponibilă." }, 503)
}

export async function GET(request: NextRequest) {
  try {
    await requireVerifiedRole(["admin", "tehnician"], request)
    const snapshot = await policy().get()
    const mobileOnly = snapshot.exists ? snapshot.get("mobileOnly") : false
    if (typeof mobileOnly !== "boolean") return reply({ error: "Setare de acces invalidă." }, 503)
    return reply({ mobileOnly })
  } catch (error) {
    return failure(error)
  }
}

export async function PUT(request: NextRequest) {
  try {
    const { uid } = await requireVerifiedRole(["admin"], request)
    const body = await request.json().catch(() => null)
    if (typeof body?.mobileOnly !== "boolean") return reply({ error: "Valoare invalidă." }, 400)
    const { mobileOnly } = body
    await policy().set({ mobileOnly, updatedBy: uid, updatedAt: FieldValue.serverTimestamp() })
    return reply({ mobileOnly })
  } catch (error) {
    return failure(error)
  }
}
