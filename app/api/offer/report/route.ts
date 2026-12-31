import { NextResponse, type NextRequest } from "next/server"
import { adminDb } from "@/lib/firebase/admin"
import { logOfferPortalEvent } from "@/lib/offer/portal-audit"
import { servicePdf } from "@/lib/technician/documents"
import { documentFileName } from "@/lib/work-documents/document-file-name"
import { ticketNumber } from "@/lib/work-documents/document-number"
import { escapeHtml } from "@/lib/work-documents/offer-email-content"
import { canResendReport } from "@/lib/work-documents/report-resend"

export const runtime = "nodejs"
export const maxDuration = 60
export const preferredRegion = "fra1"

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" }

function page(message: string, status: number) {
  return new NextResponse(
    `<!doctype html><html lang="ro"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>Raportul tichetului</title></head>
<body style="margin:0;padding:24px;background:#f8fafc;color:#0f172a;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif">
<div style="max-width:480px;margin:10vh auto 0;padding:20px;background:#fff;border:1px solid #e2e8f0;border-radius:12px">
<h1 style="margin:0 0 8px;font-size:18px">Raportul tichetului</h1><p style="margin:0;line-height:1.5">${escapeHtml(message)}</p></div></body></html>`,
    { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } },
  )
}

/**
 * The report of a ticket, opened by the client from the offer e-mail. The key is the one of the
 * accept and refuse links; it also opens the report after the answer. Nothing on the ticket changes.
 */
export async function GET(request: NextRequest) {
  const workId = String(request.nextUrl.searchParams.get("lucrareId") || "").trim()
  const token = String(request.nextUrl.searchParams.get("t") || "").trim()
  const log = (status: string, details: string) =>
    logOfferPortalEvent({ lucrareId: workId || undefined, action: "report-open", status, token, details, meta: { route: "/api/offer/report" } })
  try {
    if (!/^[\w-]{1,160}$/.test(workId) || !token) return page("Linkul este incomplet. Deschideți-l din emailul cu oferta.", 400)
    const snap = await adminDb.collection("lucrari").doc(workId).get()
    const work: Record<string, any> = { ...snap.data(), id: snap.id }
    if (!snap.exists || !work.offerActionToken || work.offerActionToken !== token) {
      await log("invalid", "Token invalid sau înlocuit.")
      return page("Linkul nu mai este valabil. Dacă ați primit o ofertă mai nouă pentru acest tichet, folosiți linkul din ultimul email.", 404)
    }
    const expiresAt = work.offerActionExpiresAt?.toDate?.() ?? (work.offerActionExpiresAt ? new Date(work.offerActionExpiresAt) : null)
    if (expiresAt && Date.now() > expiresAt.getTime()) {
      await log("expired", "Link expirat.")
      return page("Linkul a expirat. Contactați-ne pentru o copie a raportului.", 410)
    }
    if (!canResendReport(work)) return page("Raportul acestui tichet nu este disponibil. Contactați-ne pentru detalii.", 404)

    const pdf = await servicePdf(adminDb, work)
    await log("success", "Raport deschis din emailul ofertei.")
    return new NextResponse(new Uint8Array(pdf), {
      headers: { ...headers, "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${documentFileName("Raport", ticketNumber(work))}"` },
    })
  } catch (error) {
    console.error("[offer/report] Raportul nu a putut fi generat", error)
    await log("error", String(error instanceof Error ? error.message : error)).catch(() => {})
    return page("Raportul nu poate fi deschis acum. Încercați din nou peste câteva minute.", 500)
  }
}
