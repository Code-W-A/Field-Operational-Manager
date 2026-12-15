import test from "node:test"
import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { jsPDF } from "jspdf"
import { generateReceiptListPdf, type ReceiptListPdfInput } from "./receipt-list-pdf"

type Captured = { text: string; x: number; y: number; page: number }

/** Generează PDF-ul și reține tot textul scris (cu pagina și poziția). */
async function render(input: ReceiptListPdfInput, file: string) {
  const texts: Captured[] = []
  const event = [
    "initialized",
    function (this: jsPDF) {
      const original = this.text
      this.text = function (this: jsPDF, ...args: any[]) {
        if (typeof args[1] === "number") {
          texts.push({
            text: Array.isArray(args[0]) ? args[0].join(" ") : String(args[0]),
            x: args[1],
            y: args[2],
            page: this.getCurrentPageInfo().pageNumber,
          })
        }
        return (original as any).apply(this, args)
      } as typeof original
    },
  ]
  ;(jsPDF.API.events as any).push(event)
  try {
    const result = await generateReceiptListPdf(input)
    await mkdir("tmp/pdfs", { recursive: true })
    await writeFile(`tmp/pdfs/${file}`, result.bytes)
    return { ...result, texts, all: texts.map((t) => t.text) }
  } finally {
    const events = jsPDF.API.events as any
    events.splice(events.indexOf(event), 1)
  }
}

const bon = (
  id: string,
  date: string,
  receiptNumber: string,
  amount: number,
  reason: string,
  status: "pending" | "approved" | "rejected",
  documentSerial?: number,
) => ({
  id,
  kind: "BON",
  status,
  documentSerial,
  payload: { kind: "BON", date, receiptNumber, amount, reason, receiptPhotoUrl: `https://example.test/${id}.jpg` },
})

const generatedAt = new Date(Date.UTC(2026, 11, 14, 8, 5))

test("lista lunii: doar bonurile lunii, în ordinea datei, cu status și totaluri separate", async () => {
  const pdf = await render(
    {
      employeeName: "Ştefănescu Ana",
      departmentName: "Tehnic",
      monthKey: "2026-12",
      generatedAt,
      requests: [
        bon("c", "2026-12-10", "0099", 1234.5, "Piese de schimb", "approved", 12),
        bon("a", "2026-12-03", "45", 45.5, "Motorină pentru deplasare", "pending", 10),
        bon("b", "2026-12-05", "17", 0.3, "Parcare", "rejected", 11),
        bon("nov", "2026-11-28", "8", 99, "Bon din noiembrie", "approved", 9),
        { id: "co", kind: "CO", status: "approved", payload: { kind: "CO", startDate: "2026-12-01", endDate: "2026-12-02" } },
      ],
    },
    "receipt-list-month.pdf",
  )
  assert.equal(pdf.filename, "Lista_bonuri_2026-12_Stefanescu_Ana.pdf")
  assert.equal(pdf.pages, 1)
  assert.equal(pdf.rows, 3)
  assert.ok(pdf.bytes.length > 1000)
  assert.equal(new TextDecoder().decode(pdf.bytes.slice(0, 5)), "%PDF-")

  for (const expected of [
    "LISTA BONURILOR DE DECONTAT",
    "Decembrie 2026 (01.12.2026 – 31.12.2026)",
    // ş cu sedilă devine ș cu virgulă (fontul are doar forma corectă).
    "Salariat: Ștefănescu Ana",
    "Departament: Tehnic",
    "Motivul achiziției",
    "Valoare (lei)",
    "Total bonuri (3):",
    "1.280,30 lei",
    "Total aprobat de decontat (1):",
    "1.234,50 lei",
    "În așteptare (1):",
    "45,50 lei",
    "Respinse (1):",
    "0,30 lei",
    "Aprobat (șef ierarhic)",
    "Generat la 14.12.2026 10:05 · Pagina 1 din 1",
  ]) {
    assert.ok(pdf.all.includes(expected), `lipsește „${expected}”`)
  }
  assert.ok(!pdf.all.some((text) => text.includes("noiembrie")), "bonul din altă lună nu intră în listă")

  // Ordinea rândurilor: după data bonului (nu după data cererii).
  const rowY = (number: string) => pdf.texts.find((t) => t.text === `Bon ${number}` && t.x < 60)!.y
  assert.ok(rowY("45") < rowY("17"))
  assert.ok(rowY("17") < rowY("0099"))
  // Fiecare rând are statusul lui.
  for (const [number, status] of [
    ["45", "În așteptare"],
    ["17", "Respins"],
    ["0099", "Aprobat"],
  ]) {
    assert.ok(pdf.texts.some((t) => t.text === status && Math.abs(t.y - rowY(number)) < 0.01), `${number}: ${status}`)
  }
  assert.ok(pdf.texts.every((t) => t.y < 297 && t.x >= 0 && t.x <= 210), "tot textul e în pagină")
})

test("lista lungă trece pe mai multe pagini, cu antetul tabelului repetat și numerotare", async () => {
  const requests = Array.from({ length: 40 }, (_, index) =>
    bon(
      `r${index}`,
      `2026-12-${String((index % 28) + 1).padStart(2, "0")}`,
      String(1000 + index),
      10 + index / 100,
      index % 5 === 0 ? "Materiale de montaj pentru intervenția de la client, ".repeat(5) : "Consumabile",
      "approved",
      index + 1,
    ),
  )
  const pdf = await render({ employeeName: "Popescu Ion", monthKey: "2026-12", generatedAt, requests }, "receipt-list-long.pdf")
  assert.ok(pdf.pages >= 2, `${pdf.pages} pagini`)
  assert.equal(pdf.rows, 40)
  // Antetul tabelului apare o singură dată pe fiecare pagină cu rânduri.
  const rowPages = [...new Set(pdf.texts.filter((t) => /^\d+$/.test(t.text) && t.x < 20).map((t) => t.page))]
  assert.ok(rowPages.length >= 2)
  assert.deepEqual(
    pdf.texts.filter((t) => t.text === "Motivul achiziției").map((t) => t.page),
    rowPages,
  )
  for (let page = 1; page <= pdf.pages; page++) {
    assert.ok(pdf.all.includes(`Generat la 14.12.2026 10:05 · Pagina ${page} din ${pdf.pages}`))
  }
  // Paginile următoare spun al cui e tabelul; totalurile stau pe aceeași pagină cu semnăturile.
  const continuation = pdf.texts.filter((t) => t.text === "Lista bonurilor de decontat · Popescu Ion · Decembrie 2026")
  assert.deepEqual(
    continuation.map((t) => t.page),
    Array.from({ length: pdf.pages - 1 }, (_, index) => index + 2),
  )
  const pageOf = (text: string) => pdf.texts.find((t) => t.text === text)!.page
  assert.equal(pageOf("Total bonuri (40):"), pageOf("Aprobat (șef ierarhic)"))
  // Toate cele 40 de rânduri, numerotate 1..40 în coloana „Nr.”.
  const numbers = pdf.texts.filter((t) => /^\d+$/.test(t.text) && t.x < 20).map((t) => Number(t.text))
  assert.deepEqual(numbers, Array.from({ length: 40 }, (_, index) => index + 1))
  // Rândurile nu intră peste subsol.
  assert.ok(pdf.texts.filter((t) => !t.text.startsWith("Generat la")).every((t) => t.y < 280))
  // Suma: 40 × 10 + (0 + 1 + … + 39) / 100 = 407,80.
  assert.ok(pdf.all.includes("Total bonuri (40):"))
  assert.ok(pdf.all.includes("407,80 lei"))
})

test("luna fără bonuri: tabel gol cu mesaj, totaluri zero", async () => {
  const pdf = await render(
    { employeeName: "", monthKey: "2026-02", generatedAt, requests: [bon("x", "2026-03-01", "1", 5, "Altă lună", "approved")] },
    "receipt-list-empty.pdf",
  )
  assert.equal(pdf.rows, 0)
  assert.equal(pdf.pages, 1)
  assert.equal(pdf.filename, "Lista_bonuri_2026-02_salariat.pdf")
  assert.ok(pdf.all.includes("Nu există bonuri în această lună."))
  assert.ok(pdf.all.includes("Februarie 2026 (01.02.2026 – 28.02.2026)"))
  assert.ok(pdf.all.includes("Total bonuri (0):"))
  assert.ok(pdf.all.includes("0,00 lei"))
  assert.ok(pdf.all.includes("Salariat: —"))
})
