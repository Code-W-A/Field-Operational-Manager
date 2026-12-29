import { buildOfferEmailAttachments } from "@/lib/offer/email-attachments.server"
import { OfferAttachmentError } from "@/lib/offer/email-attachments"
import { NextResponse, type NextRequest } from "next/server"
import { adminDb } from "@/lib/firebase/admin"
import { requireRole, RequireRoleError } from "@/lib/auth/require-role"
import { logEmailEventServer } from "@/lib/email/email-events.server"
import { validateTicketOfferForSend } from "@/lib/work-documents/ticket-offer-validation"
import {
  InviteStyleEmailSendError,
  sendInviteStyleEmail,
} from "@/lib/email/send-invite-style-email.server"

export async function POST(request: NextRequest) {
  // IMPORTANT: Request body can be read only once. Keep a copy for both success + error logging.
  let body: any = null
  try {
    body = await request.json()
  } catch {
    body = null
  }

  let lastEmailEventId: string | null = null
  try {
    const session = await requireRole(["admin", "dispecer"], request)
    if (!session.uid) {
      return NextResponse.json({ error: "Autentificare obligatorie (sesiune sau Bearer token)." }, { status: 401 })
    }

    const { to, subject, content, html, attachments, type } = body || {}
    let mailAttachments = attachments
    let offerIssuer: { userId: string; email: string } | undefined
    let offerVersionSavedAt: string | null = null
    const explicitLucrareId = typeof body?.lucrareId === "string" ? body.lucrareId.trim() : ""
    if (!to || !Array.isArray(to) || to.length === 0) {
      return NextResponse.json({ error: "Destinatari lipsă" }, { status: 400 })
    }
    // Recheck the persisted sending snapshot, including requests bypassing the editor.
    if (String(type || "").toUpperCase() === "OFFER") {
      const workId = explicitLucrareId || (Array.isArray(attachments) && attachments[0]?.lucrareId)
      if (!workId || typeof workId !== "string") return NextResponse.json({ error: "Tichetul ofertei lipsește." }, { status: 400 })
      const work = await adminDb.collection("lucrari").doc(workId).get()
      if (!work.exists) return NextResponse.json({ error: "Tichetul nu există." }, { status: 404 })
      const fieldErrors = validateTicketOfferForSend(work.data()?.offerActionSnapshot)
      if (Object.keys(fieldErrors).length) {
        return NextResponse.json({ error: "Completați toate câmpurile ofertei și regenerați oferta înainte de trimitere.", fieldErrors }, { status: 400 })
      }
      const pdf = Array.isArray(attachments) ? attachments[0] : null
      mailAttachments = await buildOfferEmailAttachments({ kind: "ticket", id: workId }, work.data()?.offerActionSnapshot?.emailAttachments, {
        filename: pdf?.filename || "oferta.pdf", contentType: "application/pdf",
        content: Buffer.from(typeof pdf?.content === "string" ? pdf.content : "", "base64"),
      })
      const actor = await adminDb.collection("users").doc(session.uid).get()
      offerIssuer = { userId: session.uid, email: String(actor.data()?.email || "").trim().toLowerCase() }
      offerVersionSavedAt = work.data()?.offerActionSnapshot?.savedAt || work.data()?.offerActionVersionSavedAt || null
    }
    // Which saved version left with this e-mail, for the history in the editors.
    const versionSavedAt = String(type || "").toUpperCase() === "DEVIZ" ? body?.versionSavedAt : offerVersionSavedAt

    const { messageId, emailEventId } = await sendInviteStyleEmail({
      to: to as string[],
      subject,
      content,
      html,
      attachments: mailAttachments,
      type,
      lucrareId: explicitLucrareId || undefined,
      source: explicitLucrareId ? "lucrari" : undefined,
      route: "/api/users/invite",
      flow: String(type || "invite").toLowerCase(),
      actorUserId: session.uid,
      ...(typeof versionSavedAt === "string" && versionSavedAt ? { metaExtra: { versionSavedAt: versionSavedAt.slice(0, 40) } } : {}),
    })
    lastEmailEventId = emailEventId

    // mark sent on lucrare (portal offer/deviz)
    try {
      const lucrareId =
        explicitLucrareId || (Array.isArray((attachments as any)) && (attachments as any)[0]?.lucrareId) || undefined
      if (lucrareId) {
        const emailStatusField =
          String(type || "").toUpperCase() === "DEVIZ" ? "lastDevizEmail" : "lastOfferEmail"
        const patch: Record<string, unknown> = {
          [emailStatusField]: {
            sentAt: new Date().toISOString(),
            to: (to as string[]) || [],
            status: "sent",
            messageId,
            ...(offerIssuer ? { issuer: offerIssuer, offerVersionSavedAt } : {}),
          },
        }
        if (String(type || "").toUpperCase() === "OFFER") {
          const workSnap = await adminDb.collection("lucrari").doc(String(lucrareId)).get()
          const currentCount = Number((workSnap.data() as any)?.offerSendCount || 0)
          patch.offerSendCount = currentCount + 1
          // Arhivarea urmărește trimiterea reușită, independent de regenerarea linkului.
          patch.offerArchiveSentAt = (patch[emailStatusField] as { sentAt: string }).sentAt
        }
        await adminDb.collection("lucrari").doc(String(lucrareId)).set(patch, { merge: true })
      }
    } catch (error) {
      console.error("Eroare la logging eveniment email sent:", error)
    }

    return NextResponse.json({
      success: true,
      messageId,
      emailEventId,
      acceptedBySmtp: true,
    })
  } catch (e: unknown) {
    if (e instanceof RequireRoleError || e instanceof OfferAttachmentError) {
      return NextResponse.json({ error: e.message }, { status: e.status })
    }
    console.error("Invite email error", e)

    const smtpError = e instanceof InviteStyleEmailSendError ? e.cause : e
    const err = smtpError as {
      message?: string
      code?: string
      command?: string
      response?: string
      responseCode?: number
    }
    const details = {
      message: err?.message,
      code: err?.code,
      command: err?.command,
      response: err?.response,
      responseCode: err?.responseCode,
    }

    let errorTo: string[] = []
    let errorSubject = "unknown"
    try {
      errorTo = Array.isArray(body?.to) ? body.to : []
      errorSubject = body?.subject || "Email – FOM"

      const explicitLucrareId = typeof body?.lucrareId === "string" ? body.lucrareId.trim() : ""
      const lucrareId =
        explicitLucrareId || (Array.isArray((body?.attachments as any)) && (body?.attachments as any)[0]?.lucrareId) || undefined
      if (lucrareId) {
        const emailStatusField =
          String(body?.type || "").toUpperCase() === "DEVIZ" ? "lastDevizEmail" : "lastOfferEmail"
        await adminDb.collection("lucrari").doc(String(lucrareId)).set(
          {
            [emailStatusField]: {
              sentAt: new Date().toISOString(),
              to: errorTo,
              status: "failed",
            },
          },
          { merge: true },
        )
      }
    } catch (parseError) {
      console.error("Eroare la parsarea body pentru logging:", parseError)
    }

    const failedEventId = e instanceof InviteStyleEmailSendError ? e.emailEventId : lastEmailEventId

    // Fallback log when queued event was never created (helper already marks failed when event exists)
    try {
      if (!failedEventId) {
        await logEmailEventServer({
          type:
            String(body?.type || "").toUpperCase() === "REPORT"
              ? "REPORT"
              : String(body?.type || "").toUpperCase() === "OFFER"
                ? "OFFER"
                : String(body?.type || "").toUpperCase() === "DEVIZ"
                  ? "DEVIZ"
                  : "INVITE",
          lucrareId:
            (typeof body?.lucrareId === "string" && body.lucrareId.trim()) ||
            (Array.isArray((body?.attachments as any)) && (body?.attachments as any)[0]?.lucrareId) ||
            undefined,
          to: errorTo,
          subject: errorSubject,
          status: "failed",
          provider: "smtp",
          error: details.message || String(e),
          meta: {
            route: "/api/users/invite",
            code: details.code,
            command: details.command,
          },
        })
      }
    } catch (eventError) {
      console.error("Eroare la update email event failed:", eventError)
    }

    return NextResponse.json(
      {
        error: "Eroare trimitere email",
        details,
        emailEventId: failedEventId,
        to: errorTo,
        subject: errorSubject,
      },
      { status: 500 },
    )
  }
}
