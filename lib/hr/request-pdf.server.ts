import jsPDF from "jspdf"
import type { HrRequest } from "@/lib/hr/types"
import { hrRequestKindLabel, hrRequestStatusLabel } from "@/lib/hr/hr-requests"
import { formatOvertimeDuration } from "@/lib/hr/overtime-duration"
import { formatRomanianDateDotsISO, formatRomanianDateTime } from "@/lib/utils/date-utils"
import { ensurePdfFont } from "@/lib/pdf/font-loader"
import { formatLei, formatReceiptDate, isValidReceiptAmount } from "@/packages/fom-domain/receipts"

const COMPANY_NAME = "NRG Access Systems SRL"

function requestDateLabelDots(req: HrRequest) {
  const p: any = req.payload as any
  if (p?.startDate && p?.endDate) {
    return `${formatRomanianDateDotsISO(p.startDate)} → ${formatRomanianDateDotsISO(p.endDate)}`
  }
  if (p?.date && p?.startTime && p?.endTime) {
    return `${formatRomanianDateDotsISO(p.date)} • ${p.startTime}–${p.endTime}`
  }
  if (req.kind === "ADD_OVERTIME" && p?.date) {
    const dateLabel = formatRomanianDateDotsISO(p.date) || String(p.date)
    const duration = formatOvertimeDuration(p.overtimeHours)
    return duration !== "—" ? `${dateLabel} • ${duration}` : dateLabel
  }
  if (p?.date) return formatRomanianDateDotsISO(p.date) || String(p.date)
  return "—"
}

export async function generateHrRequestPdfBuffer(
  request: HrRequest,
  opts?: { departmentName?: string }
): Promise<{ buffer: Buffer; filename: string }> {
  const doc = new jsPDF()
  try {
    await ensurePdfFont(doc)
  } catch {}
  const margin = 20
  const pageWidth = doc.internal.pageSize.width
  const pageHeight = doc.internal.pageSize.height

  doc.setFont("helvetica", "bold")
  doc.setFontSize(14)
  doc.text(COMPANY_NAME, margin, 20)

  doc.setFontSize(16)
  const title = `CERERE: ${hrRequestKindLabel(request.kind).toUpperCase()}`
  const titleWidth = doc.getTextWidth(title)
  doc.text(title, (pageWidth - titleWidth) / 2, 50)

  doc.setLineWidth(0.5)
  doc.line(margin, 55, pageWidth - margin, 55)

  doc.setFont("helvetica", "normal")
  doc.setFontSize(11)

  const lines: string[] = []
  lines.push(`Angajat: ${request.employeeName || request.employeeId}`)
  lines.push(`Departament: ${opts?.departmentName || request.sectorId || "—"}`)
  const p: any = request.payload as any
  if (request.kind === "BON") {
    lines.push(`Data bonului: ${formatReceiptDate(String(p?.date ?? ""))}`)
    lines.push(`Nr. bon: ${String(p?.receiptNumber ?? "").trim() || "—"}`)
    lines.push(`Valoare: ${isValidReceiptAmount(p?.amount) ? formatLei(p.amount) : "—"}`)
  } else {
    lines.push(`Perioadă/zi: ${requestDateLabelDots(request)}`)
  }
  if (request.kind === "ADD_OVERTIME") {
    const duration = formatOvertimeDuration((request.payload as any)?.overtimeHours)
    if (duration !== "—") lines.push(`Ore suplimentare: ${duration}`)
  }
  lines.push(`Status: ${hrRequestStatusLabel(request.status)}`)

  const payloadReason = p?.reason
  if (payloadReason) lines.push(`${request.kind === "BON" ? "Motivul achiziției" : "Motiv"}: ${String(payloadReason)}`)
  if (request.status === "rejected" && request.rejectionReason) lines.push(`Motiv respingere: ${request.rejectionReason}`)

  const text = lines.join("\n")
  const wrapped = doc.splitTextToSize(text, pageWidth - 2 * margin)
  doc.text(wrapped, margin, 75)

  doc.setFontSize(8)
  doc.setTextColor(128, 128, 128)
  doc.text(`Generat automat la ${formatRomanianDateTime(new Date())}`, margin, pageHeight - 12)
  doc.setTextColor(0, 0, 0)

  const safeName = (request.employeeName || request.employeeId || "angajat").replace(/\s+/g, "_")
  const fileName = `Cerere_${request.kind}_${safeName}_${Date.now()}.pdf`
  const arrayBuffer = doc.output("arraybuffer")
  return { buffer: Buffer.from(arrayBuffer), filename: fileName }
}
