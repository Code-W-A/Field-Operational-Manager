import { requireRole, RequireRoleError } from "@/lib/auth/require-role"
import { resolveOfferAttachments } from "@/lib/offer/email-attachments.server"
import { OfferAttachmentError } from "@/lib/offer/email-attachments"
import { withDocumentClientSnapshot } from "@/lib/work-documents/document-client-snapshot"
import { savedVersionNumber, ticketNumber } from "@/lib/work-documents/document-number"
import { NextResponse, type NextRequest } from "next/server"
import { adminDb } from "@/lib/firebase/admin"
import { logOfferEvent } from "@/lib/offer/offer-events.server"
import { logOfferPortalEvent } from "@/lib/offer/portal-audit"
import { canResendReport } from "@/lib/work-documents/report-resend"
import { validateTicketOfferForSend } from "@/lib/work-documents/ticket-offer-validation"

function toDate(value: any): Date | null {
  if (!value) return null
  try {
    if (typeof value?.toDate === "function") {
      const d = value.toDate()
      return Number.isNaN(d.getTime()) ? null : d
    }
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  } catch {
    return null
  }
}

type OfferPageStatus = "ready" | "used" | "expired" | "invalid"

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const workId = String(searchParams.get("lucrareId") || "").trim()
    const providedToken = String(searchParams.get("token") || "").trim()

    if (!workId || !providedToken) {
      await logOfferPortalEvent({
        lucrareId: workId || undefined,
        action: "link-open",
        status: "invalid",
        token: providedToken,
        details: "Parametri lipsă sau nevalizi.",
        meta: { route: "/api/offer", reason: "missing_params" },
      })
      return NextResponse.json(
        { status: "invalid", message: "Parametri lipsă sau nevalizi." },
        { status: 400 },
      )
    }

    const workRef = adminDb.collection("lucrari").doc(workId)
    const workSnap = await workRef.get()
    if (!workSnap.exists) {
      await logOfferPortalEvent({
        lucrareId: workId,
        action: "link-open",
        status: "invalid",
        token: providedToken,
        details: "Tichetul nu a fost găsit.",
        meta: { route: "/api/offer", reason: "work_not_found" },
      })
      return NextResponse.json(
        { status: "invalid", message: "Tichetul nu a fost găsit." },
        { status: 404 },
      )
    }

    const storedData = workSnap.data() || {}
    const data: any = withDocumentClientSnapshot(storedData, storedData.offerActionSnapshot?.clientSnapshot)
    if (!data.offerActionToken || data.offerActionToken !== providedToken) {
      await logOfferPortalEvent({
        lucrareId: workId,
        action: "link-open",
        status: "invalid",
        token: providedToken,
        details: "Token invalid sau depășit.",
        meta: { route: "/api/offer", reason: "token_mismatch" },
      })
      return NextResponse.json(
        { status: "invalid", message: "Link invalid. Contactați operatorul." },
        { status: 400 },
      )
    }

    let status: OfferPageStatus = "ready"
    let message = ""
    if (data.offerActionUsedAt) {
      status = "used"
      message = "Oferta a fost deja acceptată sau refuzată. Contactați operatorul."
    } else {
      const exp = toDate(data.offerActionExpiresAt)
      if (exp && Date.now() > exp.getTime()) {
        status = "expired"
        message = "Link expirat. Contactați operatorul pentru o ofertă nouă."
      }
    }

    const payload = {
      status,
      message,
      offerUrl: typeof data?.ofertaDocument?.url === "string" ? data.ofertaDocument.url : "",
      work: {
        id: workId,
        numarRaport: ticketNumber(data),
        offerNumber: savedVersionNumber("offer", data, data.offerActionSnapshot?.savedAt || data.offerActionVersionSavedAt),
        client: String(data?.client || data?.clientInfo?.nume || ""),
        persoanaContact: String(data?.persoanaContact || ""),
        products: Array.isArray(data?.products) ? data.products : [],
        offerVAT: typeof data?.offerVAT === "number" ? data.offerVAT : 19,
        offerAdjustmentPercent: Number(data?.offerAdjustmentPercent || 0),
        constatareLaLocatie: String(
          data?.constatareLaLocatie || data?.raportSnapshot?.constatareLaLocatie || data?.comentariiOferta || "",
        ),
        conditiiOferta: Array.isArray(data?.conditiiOferta) ? data.conditiiOferta : [],
        echipament: String(data?.echipament || ""),
        locatie: String(data?.locatie || ""),
        comentariiOferta: String(data?.comentariiOferta || ""),
        clientInfo: {
          nume: String(data?.clientInfo?.nume || ""),
          cui: String(data?.clientInfo?.cui || ""),
          rc: String(data?.clientInfo?.rc || ""),
          adresa: String(data?.clientInfo?.adresa || ""),
        },
      },
    }

    await logOfferPortalEvent({
      lucrareId: workId,
      action: "link-open",
      status,
      token: providedToken,
      details: message || "Link valid.",
      meta: { route: "/api/offer" },
    })
    await logOfferEvent(
      {
        type: "OFFER_LINK_OPENED",
        source: "lucrari",
        status,
        lucrareId: workId,
        actorType: "portal_client",
        token: providedToken,
        payload: { pageStatus: status, message: message || null },
      },
      req,
    )

    return NextResponse.json(payload)
  } catch (e: any) {
    const msg = String(e?.message || e || "unknown")
    await logOfferPortalEvent({
      action: "link-open",
      status: "error",
      details: msg,
      meta: { route: "/api/offer", reason: "exception" },
    })
    return NextResponse.json(
      { status: "error", message: "Eroare server.", error: msg },
      { status: 500 },
    )
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireRole(["admin", "dispecer"], req)
    if (!actor.uid) return NextResponse.json({ error: "Autentificare necesară." }, { status: 401 })
    const { lucrareId, snapshot } = await req.json()
    if (!lucrareId) return NextResponse.json({ error: "lucrareId lipsă" }, { status: 400 })
    const fieldErrors = validateTicketOfferForSend(snapshot)
    if (Object.keys(fieldErrors).length) {
      return NextResponse.json({ error: "Completați toate câmpurile ofertei înainte de trimitere.", fieldErrors }, { status: 400 })
    }

    const workRef = adminDb.collection("lucrari").doc(String(lucrareId))
    const workSnap = await workRef.get()
    if (!workSnap.exists) return NextResponse.json({ error: "Tichetul nu există" }, { status: 404 })

    snapshot.emailAttachments = await resolveOfferAttachments({ kind: "ticket", id: String(lucrareId) }, snapshot.emailAttachments)

    const token = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 zile

    const updateData: Record<string, any> = {
      offerActionToken: token,
      offerActionExpiresAt: expiresAt,
      offerActionUsedAt: null,
      offerActionVerification: null,
      offerPipelineStage: "OFERTA_TRANSMISA",
    }
    // Persist optional snapshot of the offer being sent so we can later show exactly what was accepted
    if (snapshot && typeof snapshot === 'object') {
      updateData.offerActionSnapshot = snapshot
      updateData.offerActionVersionSavedAt = snapshot.savedAt || new Date().toISOString()
    }
    await workRef.update(updateData)

    await logOfferEvent({
      type: "OFFER_TOKEN_MINTED",
      source: "lucrari",
      status: "ok",
      lucrareId: String(lucrareId),
      actorType: "staff",
      token,
      snapshot: snapshot && typeof snapshot === "object" ? snapshot : null,
      payload: { expiresAt: expiresAt.toISOString() },
    })

    // Build absolute base URL for email links (works on server): prefer env, then headers
    const envBase = process.env.NEXT_PUBLIC_APP_URL
    const proto = req.headers.get("x-forwarded-proto") || "https"
    const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || ""
    const headerBase = host ? `${proto}://${host}` : ""
    const rawBase = envBase || headerBase
    const base = rawBase && !rawBase.startsWith("http://") && !rawBase.startsWith("https://")
      ? `https://${rawBase}`
      : rawBase
    const acceptUrl = `${base}/offer/${encodeURIComponent(lucrareId)}?t=${encodeURIComponent(token)}&action=accept`
    const rejectUrl = `${base}/offer/${encodeURIComponent(lucrareId)}?t=${encodeURIComponent(token)}&action=reject`

    // Only for a ticket whose report exists; otherwise the e-mail shows the number of the ticket without a link.
    const reportUrl = canResendReport(workSnap.data() || {})
      ? `${base}/api/offer/report?lucrareId=${encodeURIComponent(lucrareId)}&t=${encodeURIComponent(token)}`
      : null

    return NextResponse.json({ token, acceptUrl, rejectUrl, reportUrl, expiresAt })
  } catch (e) {
    if (e instanceof RequireRoleError || e instanceof OfferAttachmentError) return NextResponse.json({ error: e.message }, { status: e.status })
    console.error("Mint offer token failed:", e)
    return NextResponse.json({ error: "Eroare server" }, { status: 500 })
  }
}
