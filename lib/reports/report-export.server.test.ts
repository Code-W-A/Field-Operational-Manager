import assert from "node:assert/strict"
import test from "node:test"
import ExcelJS from "exceljs"
import { presentAuditEvent } from "./activity-presentation"
import { exportActivityPdf, exportActivityXlsx, exportUninvoicedPdf, exportUninvoicedXlsx, UNINVOICED_PDF_COLUMNS } from "./report-export.server"
import type { AuditEvent, UninvoicedReportRow } from "./types"
import { buildNoInvoiceRows } from "./no-invoice"
import { exportNoInvoicePdf, exportNoInvoiceXlsx, NO_INVOICE_PDF_COLUMNS, NO_INVOICE_XLSX_HEADER } from "./report-export.server"

const generatedAt = new Date("2026-08-01T09:00:00.000Z")
const uninvoiced: UninvoicedReportRow[] = [{
  id: "w1", ticketNumber: "#001", client: "Șantier România", location: "București", workType: "Intervenție",
  equipment: "Ușă secțională (R72A123)",
  interventionDate: "01.08.2026", reportDate: generatedAt.toISOString(), technicians: ["Ion"], workStatus: "Finalizat",
  invoiceStatus: "Nefacturat", ageDays: 0, archived: false, href: "/dashboard/lucrari/w1",
}]
const activity: AuditEvent[] = [{
  id: "a1", occurredAt: generatedAt.toISOString(), actorId: "u1", actorName: "Ștefan", actorRole: "admin",
  module: "Tichete", action: "Actualizare tichet", outcome: "success", entityType: "Tichet", entityId: "w1",
  entityLabel: "#001", summary: "A schimbat starea", changes: [
    { field: "statusLucrare", label: "statusLucrare", before: "Nou", after: "Finalizat" },
    { field: "products", label: "products", before: "[]", after: '[{"denumire":"Filtru","cantitate":2}]' },
  ],
  source: "test", coverage: "complete",
}]

test("exporturile XLSX conțin același număr de rânduri", async () => {
  const uninvoicedExport = await exportUninvoicedXlsx(uninvoiced, generatedAt)
  const activityExport = await exportActivityXlsx(activity, generatedAt, "01.08.2026")
  for (const output of [uninvoicedExport, activityExport]) {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(output.body as any)
    assert.equal(workbook.worksheets[0].rowCount, 2)
  }
})

test("exportul nefacturate include coloana Echipament", async () => {
  const output = await exportUninvoicedXlsx(uninvoiced, generatedAt)
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(output.body as any)
  const header = (workbook.worksheets[0].getRow(1).values as ExcelJS.CellValue[]).slice(1).map(String)
  const row = (workbook.worksheets[0].getRow(2).values as ExcelJS.CellValue[]).slice(1).map(String)
  assert.ok(header.includes("Echipament"))
  assert.equal(header.indexOf("Echipament"), 4)
  assert.equal(row[header.indexOf("Echipament")], "Ușă secțională (R72A123)")
})

test("exportul nefacturate XLSX păstrează echipament gol ca —", async () => {
  const output = await exportUninvoicedXlsx([{
    ...uninvoiced[0],
    id: "w2",
    ticketNumber: "#002",
    equipment: "—",
  }], generatedAt)
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(output.body as any)
  const header = (workbook.worksheets[0].getRow(1).values as ExcelJS.CellValue[]).slice(1).map(String)
  const row = (workbook.worksheets[0].getRow(2).values as ExcelJS.CellValue[]).slice(1).map(String)
  assert.equal(row[header.indexOf("Echipament")], "—")
})

test("exportul PDF nefacturate include coloana Echipament în ordine", () => {
  const labels = UNINVOICED_PDF_COLUMNS.map((column) => column.label)
  assert.equal(labels.indexOf("Echipament"), 4)
  assert.equal(UNINVOICED_PDF_COLUMNS[4].value(uninvoiced[0]), "Ușă secțională (R72A123)")
  const pdf = exportUninvoicedPdf(uninvoiced, generatedAt)
  assert.equal(pdf.body.subarray(0, 4).toString(), "%PDF")
  assert.ok(pdf.body.length > 1_000)
})
test("exportul de activitate folosește texte lizibile și nu expune JSON", async () => {
  const output = await exportActivityXlsx(activity, generatedAt, "01.08.2026")
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(output.body as any)
  const values = workbook.worksheets[0].getRow(2).values as ExcelJS.CellValue[]
  const row = values.slice(1).map(String)
  const text = row.join(" | ")
  assert.match(text, /A actualizat tichetul #001/)
  assert.match(text, /Status tichet: Nou → Finalizat/)
  assert.match(text, /Produse ofertă: Niciun element → 1 produs/)
  assert.doesNotMatch(text, /statusLucrare|\{"denumire"/)
})

test("exportul explică semantic timpii reviziei și ascunde ID-urile echipamentelor", async () => {
  const revision = presentAuditEvent({
    ...activity[0],
    id: "revision-1",
    changes: [{
      field: "revisionEquipmentTimes",
      label: "revisionEquipmentTimes",
      before: '{"equipment-internal-id":{"startIso":"2026-08-01T08:00:00.000Z"}}',
      after: '{"equipment-internal-id":{"startIso":"2026-08-01T08:00:00.000Z","endIso":"2026-08-01T09:00:00.000Z","durationText":"1h 0m"}}',
    }],
  }, { equipmentLabels: { "equipment-internal-id": "Centrală termică (CT-01)" } })
  const output = await exportActivityXlsx([revision], generatedAt, "01.08.2026")
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(output.body as any)
  const values = workbook.worksheets[0].getRow(2).values as ExcelJS.CellValue[]
  const text = values.slice(1).map(String).join(" | ")
  assert.match(text, /A finalizat revizia pentru Centrală termică \(CT-01\)/)
  assert.match(text, /Revizie – Centrală termică \(CT-01\)/)
  assert.doesNotMatch(text, /equipment-internal-id|revisionEquipmentTimes|\{"/)
})

test("exporturile PDF sunt documente multipaginabile valide", () => {
  const first = exportUninvoicedPdf(uninvoiced, generatedAt)
  const second = exportActivityPdf(activity, generatedAt, "01.08.2026")
  assert.equal(first.body.subarray(0, 4).toString(), "%PDF")
  assert.equal(second.body.subarray(0, 4).toString(), "%PDF")
  assert.ok(first.body.length > 1_000)
  assert.ok(second.body.length > 1_000)
})

const noInvoiceRows = buildNoInvoiceRows([
  {
    id: "n1", nrLucrare: "#300", client: "Șantier", locatie: "Hala", tipLucrare: "Intervenție contra cost",
    statusFacturare: "Nu se facturează", motivNefacturare: "Client fidel, gratuit", statusLucrare: "Arhivată",
    archivedAt: generatedAt, archivedBy: "Ana", dataInterventie: "01.08.2026 10:00",
    raportSnapshot: { products: [{ name: "Filtru", quantity: 2, price: 50 }] },
  },
  { id: "n2", nrLucrare: "#301", client: "Beta", statusFacturare: "Nu se facturează", motivNefacturare: "Garantie", statusLucrare: "Arhivată", archivedAt: generatedAt },
])

test("exportul „Nu se facturează” XLSX are rândurile, sumarul pe motive și linkul tichetului", async () => {
  const output = await exportNoInvoiceXlsx(noInvoiceRows, generatedAt, "Tichete arhivate", "https://fom.example")
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(output.body as any)
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["Nu se facturează", "Sumar pe motive", "Informații"])
  const sheet = workbook.worksheets[0]
  assert.equal(sheet.rowCount, 3)
  const header = (sheet.getRow(1).values as ExcelJS.CellValue[]).slice(1).map(String)
  assert.deepEqual(header, NO_INVOICE_XLSX_HEADER)
  const cell = (label: string) => sheet.getRow(2).getCell(header.indexOf(label) + 1).value
  assert.equal(cell("Nr. tichet"), "#300")
  assert.equal(cell("Motiv (categorie)"), "Altul (text liber)")
  assert.equal(cell("Motiv (text)"), "Client fidel, gratuit")
  assert.match(String(cell("Semnale de verificat")), /Valoare în documente: .*100,00 lei[\s\S]*Contra cost/)
  assert.equal(cell("Piese în raport (lei, fără TVA)"), 100)
  const link = cell("Link tichet") as { text: string; hyperlink: string }
  assert.equal(link.hyperlink, "https://fom.example/dashboard/arhivate/n1")
  const summary = workbook.worksheets[1]
  const summaryRow = (index: number) => (summary.getRow(index).values as ExcelJS.CellValue[]).slice(1)
  assert.deepEqual(summaryRow(2), ["Garanție", 1, 0])
  assert.deepEqual(summaryRow(3), ["Altul (text liber)", 1, 1])
  assert.deepEqual(summaryRow(4), ["Total", 2, 1])
  assert.equal(workbook.worksheets[2].getRow(2).getCell(2).value, "Tichete arhivate")
})

test("exportul „Nu se facturează” PDF folosește toată lățimea paginii", () => {
  assert.equal(NO_INVOICE_PDF_COLUMNS.reduce((sum, column) => sum + column.width, 0), 277)
  const reason = NO_INVOICE_PDF_COLUMNS.find((column) => column.label === "Motiv")!
  assert.equal(reason.value(noInvoiceRows[0]), "Altul (text liber)\n„Client fidel, gratuit”")
  assert.equal(reason.value(noInvoiceRows[1]), "Garanție")
  const signals = NO_INVOICE_PDF_COLUMNS.find((column) => column.label === "Semnale de verificat")!
  assert.match(signals.value(noInvoiceRows[0]), /^• Valoare în documente: [\s\S]*\n• Contra cost: /)
  const archived = NO_INVOICE_PDF_COLUMNS.find((column) => column.label === "Arhivat")!
  assert.match(archived.value(noInvoiceRows[0]), /^\d{2}\.\d{2}\.\d{4}\nAna$/)
  const [approx] = buildNoInvoiceRows([
    { id: "n3", nrLucrare: "#302", statusFacturare: "Nu se facturează", statusLucrare: "Arhivată", updatedAt: generatedAt },
  ])
  assert.match(archived.value(approx), /^aprox\. \d{2}\.\d{2}\.\d{4}$/)
  // Noto Sans (fontul PDF-ului) n-are „≈”: jsPDF l-ar omite fără eroare.
  for (const row of [...noInvoiceRows, approx]) {
    for (const column of NO_INVOICE_PDF_COLUMNS) assert.doesNotMatch(column.value(row), /≈/)
  }
  const pdf = exportNoInvoicePdf(noInvoiceRows, generatedAt, "Tichete arhivate")
  assert.equal(pdf.body.subarray(0, 4).toString(), "%PDF")
  assert.ok(pdf.body.length > 1_000)
})
