import { resolveOfferAttachments } from "@/lib/offer/email-attachments.server"
import { OfferAttachmentError } from "@/lib/offer/email-attachments"
import { NextResponse, type NextRequest } from "next/server"
import { FieldValue } from "firebase-admin/firestore"
import { requireRole, RequireRoleError } from "@/lib/auth/require-role"
import { adminDb } from "@/lib/firebase/admin"
import { logFirestoreIndexHintIfPresent } from "@/lib/firebase/firestore-index-hint.server"
import { CRM_COLLECTIONS } from "@/lib/crm/constants"
import { hasOpportunityEditAccess, hasOpportunityViewAccess } from "@/lib/crm/access"
import { logOfferEvent } from "@/lib/offer/offer-events.server"
import { normalizeOfferProducts } from "@/lib/crm/offer-products"
import type { CrmOfferSnapshot } from "@/lib/crm/types"

function normalizeString(value: unknown) {
  return typeof value === "string" ? value.trim() : ""
}

function normalizeNumber(value: unknown, fallback = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

function parseSnapshot(value: unknown): CrmOfferSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const data = value as Record<string, unknown>

  return {
    validityText: normalizeString(data.validityText),
    products: normalizeOfferProducts(data.products, { preserveIncompleteFields: true }),
    optionalProducts: normalizeOfferProducts(data.optionalProducts, { preserveIncompleteFields: true }),
    vatPercent: normalizeNumber(data.vatPercent, 0),
    adjustmentPercent: data.adjustmentPercent == null || data.adjustmentPercent === "" ? Number.NaN : normalizeNumber(data.adjustmentPercent, Number.NaN),
    conditions: Array.isArray(data.conditions) ? data.conditions.map((item) => String(item || "").trim()).filter(Boolean) : [],
    comments: normalizeString(data.comments),
    subtotal: normalizeNumber(data.subtotal, 0),
    total: normalizeNumber(data.total, 0),
  }
}

function serializeDateValue(value: unknown): string | null {
  if (!value) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  const maybeToDate = value as { toDate?: () => Date }
  if (typeof maybeToDate.toDate === "function") {
    const date = maybeToDate.toDate()
    return Number.isNaN(date.getTime()) ? null : date.toISOString()
  }
  try {
    const date = new Date(value as string | number)
    return Number.isNaN(date.getTime()) ? null : date.toISOString()
  } catch {
    return null
  }
}

function serializeVerification(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const item = value as Record<string, unknown>
  return {
    email: normalizeString(item.email) || undefined,
    version: normalizeNumber(item.version, 0) || undefined,
    codeHash: normalizeString(item.codeHash) || undefined,
    codeSentAt: serializeDateValue(item.codeSentAt),
    codeExpiresAt: serializeDateValue(item.codeExpiresAt),
    resendAvailableAt: serializeDateValue(item.resendAvailableAt),
    verifiedAt: serializeDateValue(item.verifiedAt),
    attemptCount: normalizeNumber(item.attemptCount, 0),
    maxAttempts: normalizeNumber(item.maxAttempts, 0),
    lockUntil: serializeDateValue(item.lockUntil),
    lockDurationMs: normalizeNumber(item.lockDurationMs, 0),
    responseProofHash: normalizeString(item.responseProofHash) || null,
    responseProofIssuedAt: serializeDateValue(item.responseProofIssuedAt),
    responseProofExpiresAt: serializeDateValue(item.responseProofExpiresAt),
    responseProofUsedAt: serializeDateValue(item.responseProofUsedAt),
  }
}

function serializeResponse(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const item = value as Record<string, unknown>
  const status = item.status === "accept" || item.status === "reject" ? item.status : undefined
  if (!status) return null
  return {
    status,
    at: serializeDateValue(item.at),
    reason: normalizeString(item.reason) || undefined,
    additionalInfo: normalizeString(item.additionalInfo) || undefined,
    verifiedEmail: normalizeString(item.verifiedEmail) || undefined,
  }
}

function serializeCertifiedPdf(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const item = value as Record<string, unknown>
  const action = item.action === "accept" || item.action === "reject" ? item.action : null
  const storagePath = normalizeString(item.storagePath)
  const filename = normalizeString(item.filename)
  if (!action || !storagePath || !filename) return undefined
  return {
    action,
    actedAt: normalizeString(item.actedAt),
    verifiedEmail: normalizeString(item.verifiedEmail),
    reason: normalizeString(item.reason) || undefined,
    renderedProofText: normalizeString(item.renderedProofText),
    storagePath,
    filename,
    mime: "application/pdf" as const,
    size: normalizeNumber(item.size, 0),
    generatedAt: normalizeString(item.generatedAt),
    sourceVersion: normalizeString(item.sourceVersion) || undefined,
  }
}

function serializeOffer(offerId: string, data: Record<string, unknown>) {
  return {
    id: offerId,
    opportunityId: normalizeString(data.opportunityId),
    version: normalizeNumber(data.version, 1),
    status: normalizeString(data.status) || "DRAFT",
    snapshot: parseSnapshot(data.snapshot) || {
      products: [],
      vatPercent: 0,
      adjustmentPercent: 0,
      conditions: [],
      comments: "",
      subtotal: 0,
      total: 0,
    },
    recipientEmail: normalizeString(data.recipientEmail) || undefined,
    recipientName: normalizeString(data.recipientName) || undefined,
    subject: normalizeString(data.subject) || undefined,
    message: normalizeString(data.message) || undefined,
    emailAttachments: data.emailAttachments || [],
    pdfUrl: normalizeString(data.pdfUrl) || undefined,
    pdfStoragePath: normalizeString(data.pdfStoragePath) || undefined,
    pdfFilename: normalizeString(data.pdfFilename) || undefined,
    pdfMime: normalizeString(data.pdfMime) || undefined,
    pdfSize: normalizeNumber(data.pdfSize, 0) || undefined,
    actionToken: normalizeString(data.actionToken) || undefined,
    actionExpiresAt: serializeDateValue(data.actionExpiresAt),
    actionUsedAt: serializeDateValue(data.actionUsedAt),
    verification: serializeVerification(data.verification),
    response: serializeResponse(data.response),
    responseCertifiedPdf: serializeCertifiedPdf(data.responseCertifiedPdf),
    sentAt: serializeDateValue(data.sentAt),
    createdById: normalizeString(data.createdById),
    createdAt: serializeDateValue(data.createdAt),
    updatedAt: serializeDateValue(data.updatedAt),
  }
}

async function getOpportunityWithPermissions(params: {
  opportunityId: string
  userId: string
  mode: "view" | "edit"
}) {
  const [opportunitySnap, accessRows] = await Promise.all([
    adminDb.collection(CRM_COLLECTIONS.opportunities).doc(params.opportunityId).get(),
    adminDb
      .collection(CRM_COLLECTIONS.opportunityAccess)
      .where("opportunityId", "==", params.opportunityId)
      .where("userId", "==", params.userId)
      .limit(5)
      .get(),
  ])

  if (!opportunitySnap.exists) return null
  const opportunityData = opportunitySnap.data() as Record<string, unknown>
  const opportunity = {
    ownerId: String(opportunityData.ownerId || ""),
    readUserIds: Array.isArray(opportunityData.readUserIds) ? (opportunityData.readUserIds as string[]) : [],
    editUserIds: Array.isArray(opportunityData.editUserIds) ? (opportunityData.editUserIds as string[]) : [],
  }
  const explicitPermissions = accessRows.docs.map((row) => String(row.data().permission || "VIEW"))
  const hasAccess =
    params.mode === "view"
      ? hasOpportunityViewAccess(opportunity, params.userId, explicitPermissions as ("VIEW" | "EDIT")[])
      : hasOpportunityEditAccess(opportunity, params.userId, explicitPermissions as ("VIEW" | "EDIT")[])
  if (!hasAccess) return null

  return {
    snap: opportunitySnap,
    data: opportunityData,
  }
}

async function getNextOfferVersion(opportunityId: string) {
  const rows = await adminDb
    .collection(CRM_COLLECTIONS.offers)
    .where("opportunityId", "==", opportunityId)
    .orderBy("createdAt", "desc")
    .limit(1)
    .get()
  if (rows.empty) return 1
  return Math.max(1, Number(rows.docs[0].data()?.version || 0) + 1)
}

export async function GET(request: NextRequest) {
  try {
    const session = await requireRole(["admin", "dispecer", "tehnician"], request)
    if (!session.uid) {
      return NextResponse.json({ error: "Sesiune invalidă sau expirată." }, { status: 401 })
    }

    const opportunityId = normalizeString(request.nextUrl.searchParams.get("opportunityId"))
    if (!opportunityId) {
      return NextResponse.json({ error: "opportunityId este obligatoriu" }, { status: 400 })
    }

    const opportunity = await getOpportunityWithPermissions({
      opportunityId,
      userId: session.uid,
      mode: "view",
    })
    if (!opportunity) {
      return NextResponse.json({ error: "Oportunitatea nu există sau nu ai acces la ea." }, { status: 404 })
    }

    const rows = await adminDb
      .collection(CRM_COLLECTIONS.offers)
      .where("opportunityId", "==", opportunityId)
      .orderBy("createdAt", "desc")
      .limit(300)
      .get()

    return NextResponse.json({
      ok: true,
      items: rows.docs.map((doc) => serializeOffer(doc.id, doc.data() as Record<string, unknown>)),
    })
  } catch (error: unknown) {
    if (error instanceof RequireRoleError || error instanceof OfferAttachmentError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    logFirestoreIndexHintIfPresent(error, "GET /api/crm/offers")
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Nu s-au putut încărca ofertele." },
      { status: 500 }
    )
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const session = await requireRole(["admin", "dispecer"], request)
    if (!session.uid) return NextResponse.json({ error: "Sesiune invalidă sau expirată." }, { status: 401 })
    const body = await request.json().catch(() => null)
    const offerId = normalizeString(body?.offerId)
    const opportunityId = normalizeString(body?.opportunityId)
    if (!offerId || !opportunityId) {
      return NextResponse.json({ error: "offerId și opportunityId sunt obligatorii." }, { status: 400 })
    }
    const opportunity = await getOpportunityWithPermissions({ opportunityId, userId: session.uid, mode: "edit" })
    if (!opportunity) {
      return NextResponse.json({ error: "Oportunitatea nu există sau nu ai acces de editare." }, { status: 404 })
    }
    const offerRef = adminDb.collection(CRM_COLLECTIONS.offers).doc(offerId)
    const result = await adminDb.runTransaction(async (transaction) => {
      const offerSnap = await transaction.get(offerRef)
      if (!offerSnap.exists) return { error: "Draftul nu există.", status: 404 } as const
      const offer = offerSnap.data() as Record<string, unknown>
      if (normalizeString(offer.opportunityId) !== opportunityId) {
        return { error: "Draftul nu aparține oportunității.", status: 400 } as const
      }
      if (offer.status !== "DRAFT" || offer.sentAt) {
        return { error: "Se pot șterge doar ofertele draft. Ofertele emise se păstrează în istoric.", status: 409 } as const
      }
      transaction.delete(offerRef)
      return { offer } as const
    })
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status })
    await logOfferEvent({
      type: "OFFER_DRAFT_DELETED", source: "crm", status: "draft_deleted",
      offerId, opportunityId, actorId: session.uid, actorType: "staff",
      snapshot: result.offer.snapshot,
      payload: { version: result.offer.version ?? null },
    }, request)
    return NextResponse.json({ ok: true, offerId })
  } catch (error: unknown) {
    if (error instanceof RequireRoleError || error instanceof OfferAttachmentError) return NextResponse.json({ error: error.message }, { status: error.status })
    logFirestoreIndexHintIfPresent(error, "DELETE /api/crm/offers")
    return NextResponse.json({ error: error instanceof Error ? error.message : "Nu s-a putut șterge draftul." }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await requireRole(["admin", "dispecer"], request)
    if (!session.uid) {
      return NextResponse.json({ error: "Sesiune invalidă sau expirată." }, { status: 401 })
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: "Payload invalid" }, { status: 400 })

    const offerId = normalizeString(body.offerId)
    const opportunityId = normalizeString(body.opportunityId)
    const snapshot = parseSnapshot(body.snapshot)
    const recipientEmail = normalizeString(body.recipientEmail).toLowerCase()
    const recipientName = normalizeString(body.recipientName)
    const subject = normalizeString(body.subject)
    const message = normalizeString(body.message)

    if (!opportunityId) {
      return NextResponse.json({ error: "opportunityId este obligatoriu" }, { status: 400 })
    }
    if (!snapshot) {
      return NextResponse.json({ error: "snapshot invalid" }, { status: 400 })
    }
    if (recipientEmail && !isValidEmail(recipientEmail)) {
      return NextResponse.json({ error: "Email destinatar invalid" }, { status: 400 })
    }

    const opportunity = await getOpportunityWithPermissions({
      opportunityId,
      userId: session.uid,
      mode: "edit",
    })
    if (!opportunity) {
      return NextResponse.json({ error: "Oportunitatea nu există sau nu ai acces de editare." }, { status: 404 })
    }

    const emailAttachments = await resolveOfferAttachments({ kind: "crm", id: opportunityId }, body.emailAttachments)

    const offersCollection = adminDb.collection(CRM_COLLECTIONS.offers)

    if (offerId) {
      const offerRef = offersCollection.doc(offerId)
      const offerSnap = await offerRef.get()
      if (!offerSnap.exists) {
        return NextResponse.json({ error: "Draftul nu există." }, { status: 404 })
      }
      const offerData = offerSnap.data() as Record<string, unknown>
      if (normalizeString(offerData.opportunityId) !== opportunityId) {
        return NextResponse.json({ error: "Draftul nu aparține oportunității." }, { status: 400 })
      }
      if (normalizeString(offerData.status) !== "DRAFT") {
        return NextResponse.json({ error: "Se pot actualiza doar ofertele draft." }, { status: 400 })
      }

      await offerRef.set(
        {
          snapshot,
          recipientEmail: recipientEmail || null,
          recipientName: recipientName || null,
          subject: subject || null,
          message: message || null,
          emailAttachments,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      )

      await logOfferEvent({
        type: "OFFER_PREPARED",
        source: "crm",
        status: "draft_saved",
        offerId,
        opportunityId,
        actorId: session.uid,
        actorType: "staff",
        snapshot,
        payload: { version: Math.max(1, Number(offerData.version || 0)) },
      })

      return NextResponse.json({
        ok: true,
        offerId,
        version: Math.max(1, Number(offerData.version || 0)),
      })
    }

    const version = await getNextOfferVersion(opportunityId)
    const createdById = session.uid
    const newOfferRef = offersCollection.doc()
    await newOfferRef.set({
      opportunityId,
      version,
      status: "DRAFT",
      snapshot,
      recipientEmail: recipientEmail || null,
      recipientName: recipientName || null,
      subject: subject || null,
      message: message || null,
      emailAttachments,
      createdById,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })

    await logOfferEvent({
      type: "OFFER_PREPARED",
      source: "crm",
      status: "draft_created",
      offerId: newOfferRef.id,
      opportunityId,
      actorId: createdById,
      actorType: "staff",
      snapshot,
      payload: { version },
    })

    return NextResponse.json({ ok: true, offerId: newOfferRef.id, version })
  } catch (error: unknown) {
    if (error instanceof RequireRoleError || error instanceof OfferAttachmentError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    logFirestoreIndexHintIfPresent(error, "POST /api/crm/offers")
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Nu s-a putut salva draftul." },
      { status: 500 }
    )
  }
}
