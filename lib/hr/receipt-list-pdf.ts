import { jsPDF } from "jspdf"
import { ensurePdfFont } from "@/lib/pdf/font-loader"
import { romanianWorkDate, romanianWorkTime } from "@/packages/fom-domain/work-time"
import {
  formatLei,
  formatLeiNumber,
  formatReceiptDate,
  formatReceiptMonth,
  receiptListModel,
  receiptMonthBounds,
  receiptStatusLabel,
  type ReceiptRow,
} from "@/packages/fom-domain/receipts"

/**
 * Lista bonurilor de decontat ale unui salariat, pe o lună: tabel, totaluri, semnături.
 * Fără Node sau Firebase: rulează identic pe server (descărcarea din telefon) și în browser.
 */
export type ReceiptListPdfInput = {
  employeeName: string
  departmentName?: string
  /** yyyy-mm */
  monthKey: string
  /** Orice cereri ale salariatului; se păstrează doar bonurile din luna cerută. */
  requests: ReadonlyArray<{ id?: string; kind?: string; status?: string; documentSerial?: number; payload?: unknown }>
  generatedAt?: Date
}

const COMPANY_NAME = process.env.NEXT_PUBLIC_HR_COMPANY_NAME || "NRG Access Systems SRL"
const PAGE_WIDTH = 210
const PAGE_HEIGHT = 297
const MARGIN = 14
const CONTENT_WIDTH = PAGE_WIDTH - 2 * MARGIN
const FOOTER_Y = PAGE_HEIGHT - 10
const BOTTOM_LIMIT = PAGE_HEIGHT - 18
const LINE_HEIGHT = 4.2
const CELL_PADDING = 1.6

type Column = { key: "index" | "number" | "date" | "reason" | "amount" | "status"; title: string; width: number; align: "left" | "right" }
const COLUMNS: Column[] = [
  { key: "index", title: "Nr.", width: 10, align: "left" },
  { key: "number", title: "Document", width: 32, align: "left" },
  { key: "date", title: "Data", width: 22, align: "left" },
  { key: "reason", title: "Motivul achiziției", width: 0, align: "left" },
  { key: "amount", title: "Valoare (lei)", width: 26, align: "right" },
  { key: "status", title: "Status", width: 24, align: "left" },
]
COLUMNS[3]!.width = CONTENT_WIDTH - COLUMNS.reduce((sum, column) => sum + column.width, 0)

/** Diacritice corecte (ș, ț cu virgulă) și text pe un singur rând. */
function pdfText(value: unknown): string {
  return String(value ?? "")
    .normalize("NFC")
    .replace(/ş/g, "ș")
    .replace(/Ş/g, "Ș")
    .replace(/ţ/g, "ț")
    .replace(/Ţ/g, "Ț")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
}

function asciiFileName(value: string): string {
  return (
    value
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^\w -]/g, "")
      .trim()
      .replace(/\s+/g, "_")
      .slice(0, 60) || "salariat"
  )
}

function cellText(row: ReceiptRow, index: number, key: Column["key"]): string {
  switch (key) {
    case "index":
      return String(index + 1)
    case "number":
      return `${row.documentType === "factura" ? "Factură" : "Bon"} ${pdfText(row.receiptNumber) || "—"}`
    case "date":
      return formatReceiptDate(row.date)
    case "reason":
      return pdfText(row.reason) || "—"
    case "amount":
      return formatLeiNumber(row.amount)
    case "status":
      return receiptStatusLabel(row.status)
  }
}

export async function generateReceiptListPdf(
  input: ReceiptListPdfInput,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; filename: string; pages: number; rows: number }> {
  const model = receiptListModel(input.requests, input.monthKey)
  const generatedAt = input.generatedAt ?? new Date()
  const generatedLabel = `${romanianWorkDate(generatedAt)} ${romanianWorkTime(generatedAt)}`.trim()
  const bounds = receiptMonthBounds(input.monthKey)
  const doc = new jsPDF({ unit: "mm", format: "a4" })
  // Fără fontul Unicode (caz rar) PDF-ul se generează oricum, ca celelalte documente.
  await ensurePdfFont(doc)
  const font = (style: "normal" | "bold", size: number) => {
    doc.setFont("helvetica", style)
    doc.setFontSize(size)
  }

  // Antet
  font("bold", 11)
  doc.setTextColor(0, 0, 0)
  doc.text(pdfText(COMPANY_NAME), MARGIN, 16)
  font("bold", 15)
  doc.text("LISTA BONURILOR DE DECONTAT", PAGE_WIDTH / 2, 28, { align: "center" })
  font("normal", 11)
  doc.text(
    `${formatReceiptMonth(input.monthKey)} (${formatReceiptDate(bounds.start)} – ${formatReceiptDate(bounds.end)})`,
    PAGE_WIDTH / 2,
    35,
    { align: "center" },
  )
  font("normal", 10)
  doc.text(`Salariat: ${pdfText(input.employeeName) || "—"}`, MARGIN, 46)
  doc.text(`Departament: ${pdfText(input.departmentName) || "—"}`, MARGIN, 52)

  let y = 59
  // Pe paginile următoare: cine și ce lună, ca o foaie printată să nu se piardă de listă.
  const continuation = `Lista bonurilor de decontat · ${pdfText(input.employeeName) || "—"} · ${formatReceiptMonth(input.monthKey)}`
  const newPage = () => {
    doc.addPage()
    font("normal", 8)
    doc.setTextColor(120, 120, 120)
    doc.text(continuation, MARGIN, 12)
    doc.setTextColor(0, 0, 0)
    y = 17
  }
  const drawHeader = () => {
    const height = 8
    doc.setFillColor(235, 238, 243)
    doc.setDrawColor(150, 150, 150)
    doc.setLineWidth(0.2)
    doc.rect(MARGIN, y, CONTENT_WIDTH, height, "FD")
    font("bold", 9)
    doc.setTextColor(0, 0, 0)
    let x = MARGIN
    for (const column of COLUMNS) {
      const textX = column.align === "right" ? x + column.width - CELL_PADDING : x + CELL_PADDING
      doc.text(column.title, textX, y + 5.4, { align: column.align })
      if (x > MARGIN) doc.line(x, y, x, y + height)
      x += column.width
    }
    y += height
  }
  drawHeader()

  font("normal", 9)
  if (!model.rows.length) {
    doc.setDrawColor(150, 150, 150)
    doc.rect(MARGIN, y, CONTENT_WIDTH, 9)
    doc.setTextColor(90, 90, 90)
    doc.text("Nu există bonuri în această lună.", MARGIN + CELL_PADDING, y + 5.8)
    doc.setTextColor(0, 0, 0)
    y += 9
  }
  model.rows.forEach((row, index) => {
    font("normal", 9)
    const lines = COLUMNS.map((column) => {
      const text = cellText(row, index, column.key)
      return column.key === "reason" || column.key === "number"
        ? (doc.splitTextToSize(text, column.width - 2 * CELL_PADDING) as string[])
        : [text]
    })
    const height = Math.max(7, Math.max(...lines.map((cell) => cell.length)) * LINE_HEIGHT + 2.6)
    if (y + height > BOTTOM_LIMIT) {
      newPage()
      drawHeader()
      font("normal", 9)
    }
    doc.setDrawColor(150, 150, 150)
    doc.setLineWidth(0.2)
    doc.rect(MARGIN, y, CONTENT_WIDTH, height)
    // Bonurile respinse nu se decontează: rămân în listă, scrise cu gri.
    if (row.status === "rejected") doc.setTextColor(120, 120, 120)
    else doc.setTextColor(0, 0, 0)
    let x = MARGIN
    COLUMNS.forEach((column, columnIndex) => {
      const textX = column.align === "right" ? x + column.width - CELL_PADDING : x + CELL_PADDING
      doc.text(lines[columnIndex]!, textX, y + 4.6, { align: column.align, lineHeightFactor: 1.15 })
      if (x > MARGIN) doc.line(x, y, x, y + height)
      x += column.width
    })
    doc.setTextColor(0, 0, 0)
    y += height
  })

  // Totaluri
  const totals = model.totals
  const totalLines: Array<[string, string, boolean]> = [
    [`Total bonuri (${totals.count}):`, formatLei(totals.total), false],
    [`Total aprobat de decontat (${totals.approvedCount}):`, formatLei(totals.approved), true],
    [`În așteptare (${totals.pendingCount}):`, formatLei(totals.pending), false],
    [`Respinse (${totals.rejectedCount}):`, formatLei(totals.rejected), false],
  ]
  // Totalurile și semnăturile rămân împreună, pe aceeași pagină.
  if (y + 8 + totalLines.length * 6 + 12 + 18 > BOTTOM_LIMIT) newPage()
  y += 8
  for (const [label, value, strong] of totalLines) {
    font(strong ? "bold" : "normal", strong ? 11 : 10)
    doc.text(label, MARGIN + CONTENT_WIDTH - 38, y, { align: "right" })
    doc.text(value, MARGIN + CONTENT_WIDTH, y, { align: "right" })
    y += 6
  }

  // Semnături
  y += 12
  const half = CONTENT_WIDTH / 2
  font("bold", 10)
  doc.text("Salariat", MARGIN, y)
  doc.text("Aprobat (șef ierarhic)", MARGIN + half + 6, y)
  font("normal", 10)
  doc.text(pdfText(input.employeeName) || "—", MARGIN, y + 6)
  doc.text("Nume:", MARGIN + half + 6, y + 6)
  doc.text("Semnătura: ____________________", MARGIN, y + 16)
  doc.text("Semnătura: ____________________", MARGIN + half + 6, y + 16)

  // Subsol pe fiecare pagină
  const pages = doc.getNumberOfPages()
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page)
    font("normal", 8)
    doc.setTextColor(120, 120, 120)
    doc.text(
      `Generat la ${generatedLabel} · Pagina ${page} din ${pages}`,
      PAGE_WIDTH / 2,
      FOOTER_Y,
      { align: "center" },
    )
  }
  doc.setTextColor(0, 0, 0)

  return {
    bytes: new Uint8Array(doc.output("arraybuffer")),
    filename: `Lista_bonuri_${input.monthKey}_${asciiFileName(pdfText(input.employeeName))}.pdf`,
    pages,
    rows: model.rows.length,
  }
}
