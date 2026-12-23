import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import {
  NO_INVOICE_WORK_FIELDS,
  ReportInputError,
  applyNoInvoiceFilters,
  buildNoInvoiceChecks,
  buildNoInvoiceRows,
  classifyNoInvoiceReason,
  describeNoInvoiceFilters,
  formatWallClock,
  isNoInvoiceWork,
  mentionedInvoiceNumbers,
  mentionedTicketNumbers,
  parseNoInvoiceFilters,
  parseWorkDate,
  toNoInvoiceReportRow,
} from "./no-invoice"

const params = (values: Record<string, string>) => new URLSearchParams(values)
const codes = (work: any, context = {}) => buildNoInvoiceChecks(work, context).map((check) => check.code)

test("intră doar tichetele marcate „Nu se facturează” (cu sau fără diacritice)", () => {
  assert.equal(isNoInvoiceWork({ statusFacturare: "Nu se facturează" }), true)
  assert.equal(isNoInvoiceWork({ statusFacturare: "nu se factureaza" }), true)
  assert.equal(isNoInvoiceWork({ statusFacturare: "Nefacturat", motivNefacturare: "Garantie" }), false)
  assert.equal(isNoInvoiceWork({ statusFacturare: "Facturat" }), false)
  assert.equal(isNoInvoiceWork(null), false)
})

test("motivele din dialogul „Motiv nefacturare” sunt recunoscute exact", () => {
  const dialog = readFileSync(join(process.cwd(), "components/no-invoice-reason-dialog.tsx"), "utf8")
  const block = /const PREDEFINED_REASONS = \[([\s\S]*?)\n\]/.exec(dialog)?.[1] || ""
  const reasons = [...block.matchAll(/value:\s*"([^"]+)",\s*label:\s*"([^"]+)"/g)].map((match) => ({ value: match[1], label: match[2] }))
  assert.ok(reasons.length >= 7, "lista de motive din dialog nu a fost găsită")
  for (const reason of reasons) {
    if (reason.value === "altul") continue
    assert.deepEqual(classifyNoInvoiceReason(reason.label), { category: reason.value, predefined: true }, reason.label)
  }
})

test("textele vechi scrise de mână se încadrează după cuvinte-cheie", () => {
  const category = (text: string) => classifyNoInvoiceReason(text).category
  assert.equal(category("  GARANȚIE  "), "garantie")
  assert.equal(category("Echipament în garanție producător"), "garantie")
  assert.equal(category("Inclus în contract"), "contract-abonament")
  assert.equal(category("Abonament lunar"), "contract-abonament")
  assert.equal(category("Revizia e inclusă în abonament"), "revizie-abonament")
  assert.equal(category("Re-intervenție, greșeala noastră"), "reinterventie-nrg")
  assert.equal(category("Se va factura la următoarea intervenție"), "facturare-urmatoarea-interventie")
  assert.equal(category("Discount client fidel"), "discount-100")
  assert.equal(category("Client VIP"), "altul")
  assert.equal(category("   "), "fara-motiv")
  assert.equal(classifyNoInvoiceReason("Inclus în contract").predefined, false)
})

test("variantele vechi din producție: underscore, „pe cheltuiala NRG”, facturat pe alt tichet", () => {
  assert.deepEqual(classifyNoInvoiceReason("Contract_Abonament"), { category: "contract-abonament", predefined: true })
  assert.deepEqual(classifyNoInvoiceReason("Contract_abonament"), { category: "contract-abonament", predefined: true })
  const category = (text: string) => classifyNoInvoiceReason(text).category
  assert.equal(category("Interventie pe cheltuiala NRG"), "reinterventie-nrg")
  assert.equal(category("Interventie in contract"), "contract-abonament")
  assert.equal(category("Se considera interventie in garantie"), "garantie")
  for (const text of [
    "Se factureaza la Tichetul:#002114",
    "Sa facturat in ff NRG3663",
    "S-a facturat in re-interventie",
    "Se factureaza la finalizare",
    "Se factureaza la urmatoarea interventie",
  ]) assert.equal(category(text), "facturare-urmatoarea-interventie", text)
  for (const text of ["Nu se factureaza", "Au fost emise facturi pt fiecare telecomanda.", "Factruat de Alin", "Incasare Alin", "Timp interventie foarte scurt"]) {
    assert.equal(category(text), "altul", text)
  }
})

test("tichetele și facturile indicate în motiv", () => {
  assert.deepEqual(mentionedTicketNumbers("Se factureaza la Tichetul:#002114"), ["2114"])
  assert.deepEqual(mentionedTicketNumbers("vezi tichetul 2114 și #002200"), ["2200", "2114"])
  assert.deepEqual(mentionedTicketNumbers("Pavilion #1"), [])
  assert.deepEqual(mentionedInvoiceNumbers("Sa facturat in ff NRG3663"), ["NRG3663"])
  assert.deepEqual(mentionedInvoiceNumbers("factura NRG-3663 și ff 1250"), ["NRG3663", "1250"])
  assert.deepEqual(mentionedInvoiceNumbers("Se factureaza la Tichetul:#002114"), [])
})

test("datele tichetului se citesc în ora României", () => {
  assert.deepEqual(parseWorkDate("05.11.2026 14:30"), { year: 2026, month: 11, day: 5, hour: 14, minute: 30, hasTime: true })
  assert.equal(parseWorkDate("05.11.2026")?.hasTime, false)
  assert.equal(formatWallClock(parseWorkDate("05.11.2026 00:00")), "05.11.2026", "ora 00:00 e umplutură")
  assert.equal(formatWallClock(parseWorkDate("05.11.2026 14:30")), "05.11.2026 14:30")
  // „Tichet nou” salvează toISOString(): 22:30 UTC = 00:30 a doua zi la București (EET).
  assert.deepEqual(parseWorkDate("2026-11-05T22:30:00.000Z"), { year: 2026, month: 11, day: 6, hour: 0, minute: 30, hasTime: true })
  assert.equal(parseWorkDate({ toDate: () => new Date("2026-07-01T21:30:00.000Z") })?.day, 2)
  assert.equal(parseWorkDate("31.02.2026"), null)
  assert.equal(parseWorkDate("mâine"), null)
})

test("semnal: fără motiv", () => {
  assert.deepEqual(codes({ statusFacturare: "Nu se facturează", motivNefacturare: "" }), ["missing-reason"])
})

test("semnal: garanție neconfirmată de tehnician sau expirată", () => {
  const base = { motivNefacturare: "Garantie", tipLucrare: "Intervenție în garanție", dataInterventie: "10.11.2026 09:00" }
  const nuIntra = buildNoInvoiceChecks({ ...base, tehnicianGarantieDecizie: "nu_intra", tehnicianGarantieNuIntraMotiv: "Folosire incorectă" })
  assert.deepEqual(nuIntra.map((check) => check.code), ["warranty-unconfirmed"])
  assert.match(nuIntra[0].detail, /nu intră în garanție” \(Folosire incorectă\)/)
  assert.deepEqual(codes({ ...base, esteInGarantie: false }), ["warranty-unconfirmed"])
  const expired = buildNoInvoiceChecks({ ...base, garantieExpira: "09.11.2026" })
  assert.match(expired[0].detail, /a expirat la 09\.11\.2026, înainte de intervenția din 10\.11\.2026/)
  assert.deepEqual(codes({ ...base, garantieExpira: "10.11.2026", tehnicianGarantieDecizie: "confirma", esteInGarantie: true }), [])
  assert.deepEqual(codes({ ...base, tehnicianGarantieDecizie: "dupa_atelier" }), [])
})

test("semnal: abonament fără contract de tip Abonament", () => {
  const base = { motivNefacturare: "Contract abonament", tipLucrare: "Intervenție în contract" }
  assert.deepEqual(codes(base), ["no-subscription"])
  const onDemand = buildNoInvoiceChecks({ ...base, contract: "c1", contractNumber: "C-12", contractType: "La cerere" })
  assert.match(onDemand[0].detail, /C-12 este de tip „La cerere”, nu Abonament/)
  assert.deepEqual(codes({ ...base, contract: "c1", contractType: "Abonament" }), [])
  assert.deepEqual(codes({ ...base, contract: "c1" }), [], "tipul lipsă nu e semnal")
})

test("semnal: tip de tichet nepotrivit cu motivul", () => {
  const revision = { motivNefacturare: "Revizie cuprinsă în abonament", contract: "c1", contractType: "Abonament" }
  assert.deepEqual(codes({ ...revision, tipLucrare: "Intervenție în contract" }), ["type-mismatch"])
  assert.deepEqual(codes({ ...revision, tipLucrare: "Revizie" }), [])
  const nrg = { motivNefacturare: "Reintervenție pe cheltuiala NRG" }
  assert.deepEqual(codes({ ...nrg, tipLucrare: "Intervenție în garanție" }), ["type-mismatch"])
  assert.deepEqual(codes({ ...nrg, tipLucrare: "Re-Intervenție" }), [])
  assert.deepEqual(codes({ ...nrg, tipLucrare: "Intervenție în garanție", lucrareOriginala: "w0" }), [])
})

test("semnal: valoare în raport, deviz sau ofertă acceptată", () => {
  const work = {
    motivNefacturare: "Discount 100%",
    raportSnapshot: { products: [{ name: "Senzor", quantity: 2, price: 150, um: "buc" }, { denumire: "Manoperă", cantitate: "1", pretUnitar: "99,5" }] },
    devizTotal: 500,
    offerTotal: 1200,
    offerResponse: { status: "accept" },
  }
  const checks = buildNoInvoiceChecks(work)
  assert.deepEqual(checks.map((check) => check.code), ["billable-value"])
  assert.match(checks[0].detail, /2 poziții, 399,50 lei fără TVA/)
  assert.match(checks[0].detail, /deviz: 500,00 lei/)
  assert.match(checks[0].detail, /ofertă acceptată: 1\.200,00 lei/)
  assert.deepEqual(codes({ ...work, raportSnapshot: { products: [{ name: "Gratuit", quantity: 1, price: 0 }] }, devizTotal: 0, offerResponse: { status: "reject" } }), [])
})

test("semnal: tichet contra cost", () => {
  assert.deepEqual(codes({ motivNefacturare: "Client VIP", tipLucrare: "Intervenție contra cost" }), ["paid-intervention"])
})

const nextBase = {
  statusFacturare: "Nu se facturează",
  motivNefacturare: "Se facturează la următoarea intervenție",
  statusLucrare: "Arhivată",
  client: "Șantier Nord SRL",
  clientId: "c1",
  locatie: "Hala 1",
  locationId: "l1",
}

test("semnal: intervenția următoare la același client și aceeași locație", () => {
  const target = { ...nextBase, id: "a", nrLucrare: "#100", dataInterventie: "01.10.2026 10:00" }
  const invoiced = { id: "b", nrLucrare: "#105", clientId: "c1", locationId: "l1", dataInterventie: "15.10.2026 09:00", statusFacturare: "Facturat", facturaDocument: { numarFactura: "NRG-123" } }
  const otherLocation = { id: "c", clientId: "c1", locationId: "l2", dataInterventie: "05.10.2026 09:00", statusFacturare: "Nefacturat" }
  const canceled = { id: "d", clientId: "c1", locationId: "l1", dataInterventie: "03.10.2026 09:00", anulat: true }
  const earlier = { id: "e", clientId: "c1", locationId: "l1", dataInterventie: "01.09.2026 09:00", statusFacturare: "Facturat" }
  const row = (works: any[]) => buildNoInvoiceRows(works).find((item) => item.id === "a")!

  const ok = row([target, invoiced, otherLocation, canceled, earlier])
  assert.deepEqual(ok.checks.map((check) => [check.code, check.level, check.label]), [["billed-elsewhere", "info", "Facturat pe alt tichet"]])
  assert.match(ok.checks[0].detail, /^Intervenția următoare: #105 din 15\.10\.2026, facturat \(factura NRG-123\)/)
  assert.equal(ok.warningCount, 0)
  assert.match(ok.details.nextIntervention, /#105/)

  const uninvoiced = row([target, { ...invoiced, statusFacturare: "Nefacturat", facturaDocument: undefined }])
  assert.deepEqual(uninvoiced.checks.map((check) => [check.code, check.label]), [["billing-ticket-uninvoiced", "Următoarea intervenție nefacturată"]])
  assert.match(uninvoiced.checks[0].detail, /status facturare „Nefacturat”/)

  assert.deepEqual(row([target, otherLocation, canceled, earlier]).checks.map((check) => check.code), ["next-intervention-missing"])

  // ISO (moment UTC) după ora României a tichetului și potrivire după nume când lipsesc ID-urile.
  const byName = { ...target, clientId: undefined, locationId: undefined }
  const isoNext = { id: "f", nrLucrare: "#101", client: "santier nord srl", locatie: "HALA 1", dataInterventie: "2026-10-01T08:30:00.000Z", numarFactura: "F-9" }
  const iso = row([byName, isoNext])
  assert.deepEqual(iso.checks.map((check) => check.code), ["billed-elsewhere"])
  assert.match(iso.checks[0].detail, /#101/)
  assert.deepEqual(row([byName, { ...isoNext, dataInterventie: "2026-10-01T06:30:00.000Z" }]).checks.map((check) => check.code), ["next-intervention-missing"], "09:30 la București e înainte de 10:00")
})

test("tichetul sau factura din motiv au prioritate față de intervenția următoare", () => {
  const base = { ...nextBase, dataInterventie: "01.10.2026 10:00" }
  const nextUninvoiced = { id: "n", nrLucrare: "#002101", clientId: "c1", locationId: "l1", dataInterventie: "02.10.2026 10:00", statusFacturare: "Nefacturat" }
  const named = { id: "t", nrLucrare: "#002114", clientId: "c9", dataInterventie: "20.10.2026 10:00", statusFacturare: "Facturat", numarFactura: "NRG-4000" }
  const byTicket = buildNoInvoiceRows([{ ...base, id: "a", motivNefacturare: "Se factureaza la Tichetul:#002114" }, nextUninvoiced, named])[0]
  assert.deepEqual(byTicket.checks.map((check) => check.code), ["billed-elsewhere"])
  assert.match(byTicket.checks[0].detail, /^Tichetul indicat în motiv: #002114 din 20\.10\.2026, facturat \(factura NRG-4000\)/)
  assert.match(byTicket.details.nextIntervention, /#002101/, "detaliile arată în continuare intervenția următoare")

  const unpaid = buildNoInvoiceRows([{ ...base, id: "a", motivNefacturare: "Se factureaza la Tichetul:#002114" }, { ...named, statusFacturare: "Nefacturat", numarFactura: "" }])[0]
  assert.deepEqual(unpaid.checks.map((check) => [check.code, check.label]), [["billing-ticket-uninvoiced", "Tichetul indicat e nefacturat"]])

  const byInvoice = buildNoInvoiceRows([{ ...base, id: "a", motivNefacturare: "Sa facturat in ff NRG3663" }, nextUninvoiced, { ...named, numarFactura: "NRG 3663" }])[0]
  assert.deepEqual(byInvoice.checks.map((check) => check.code), ["billed-elsewhere"])
  assert.match(byInvoice.checks[0].detail, /^Factura NRG3663 din motiv apare pe tichetul: #002114/)

  const unknown = buildNoInvoiceRows([{ ...base, id: "a", motivNefacturare: "Se factureaza la Tichetul:#009999" }, nextUninvoiced])[0]
  assert.deepEqual(unknown.checks.map((check) => check.code), ["billing-ticket-uninvoiced"], "tichet inexistent → intervenția următoare")
})

test("data arhivării lipsă se aproximează din ultima modificare, ca în pagina Arhivate", () => {
  const [legacy] = buildNoInvoiceRows([{
    id: "l", statusFacturare: "Nu se facturează", motivNefacturare: "Garantie", statusLucrare: "Arhivată",
    updatedAt: { toDate: () => new Date("2026-09-30T22:15:00.000Z") },
  }])
  assert.equal(legacy.archivedApprox, true)
  assert.equal(legacy.archivedDay, "2026-10-01")
  assert.equal(legacy.archivedBy, "—")
  const [open] = buildNoInvoiceRows([{ id: "o", statusFacturare: "Nu se facturează", statusLucrare: "Finalizat", updatedAt: { toDate: () => new Date() } }])
  assert.equal(open.archivedAt, "")
  assert.equal(open.archivedApprox, false)
})

test("rândurile exclud anulatele, păstrează nearhivatele și sortează după arhivare", () => {
  const rows = buildNoInvoiceRows([
    { id: "old", statusFacturare: "Nu se facturează", motivNefacturare: "Garantie", statusLucrare: "Arhivată", archivedAt: { toDate: () => new Date("2026-10-01T08:00:00Z") } },
    { id: "new", statusFacturare: "Nu se facturează", motivNefacturare: "Garantie", statusLucrare: "Arhivată", archivedAt: { toDate: () => new Date("2026-11-01T08:00:00Z") } },
    { id: "open", statusFacturare: "Nu se facturează", motivNefacturare: "Garantie", statusLucrare: "Finalizat" },
    { id: "canceled", statusFacturare: "Nu se facturează", statusLucrare: "Arhivată", anulat: true, motivAnulare: "Dublură" },
    { id: "billed", statusFacturare: "Facturat", statusLucrare: "Arhivată" },
  ])
  assert.deepEqual(rows.map((row) => row.id), ["new", "old", "open"])
  assert.equal(rows[2].archived, false)
  assert.equal(rows[2].href, "/dashboard/lucrari/open")
  assert.equal(rows[0].href, "/dashboard/arhivate/new")
})

test("rândul arată motivul, arhivarea și detaliile pentru verificare", () => {
  const row = toNoInvoiceReportRow({
    id: "w1",
    nrLucrare: "#200",
    client: "Client",
    locatie: "Depozit",
    tipLucrare: "Intervenție în garanție",
    dataInterventie: "2026-11-05T22:30:00.000Z",
    statusLucrare: "Arhivată",
    statusFacturare: "Nu se facturează",
    motivNefacturare: "Garantie",
    archivedAt: { toDate: () => new Date("2026-11-30T22:30:00.000Z") },
    archivedBy: "Ana Dispecer",
    tehnicieni: ["Ion", " "],
    defectReclamat: "Nu pornește",
    raportSnapshot: { constatareLaLocatie: "Placă arsă", descriereInterventie: "Înlocuit placa", products: [{ name: "Placă", quantity: 1, price: 0 }] },
    contract: "c1",
    contractNumber: "C-7",
    contractType: "Abonament",
    tehnicianGarantieDecizie: "confirma",
    garantieExpira: "01.06.2027",
  })
  assert.equal(row.reasonCategory, "garantie")
  assert.equal(row.reasonLabel, "Garanție")
  assert.equal(row.reasonText, "Garantie")
  assert.equal(row.interventionDate, "06.11.2026 00:30")
  assert.equal(row.interventionDay, "2026-11-06")
  assert.equal(row.archivedDay, "2026-12-01")
  assert.equal(row.archivedApprox, false)
  assert.equal(row.archivedBy, "Ana Dispecer")
  assert.deepEqual(row.technicians, ["Ion"])
  assert.equal(row.details.constatare, "Placă arsă")
  assert.equal(row.details.descriereInterventie, "Înlocuit placa")
  assert.equal(row.details.contract, "C-7 (Abonament)")
  assert.match(row.details.warranty, /confirmă garanția; garanția expiră la 01\.06\.2027/)
  assert.equal(row.details.productsTotal, 0)
  assert.equal(row.details.nextIntervention, "—")
  assert.deepEqual(row.checks, [])
})

function sampleRows() {
  const archived = (day: string) => ({ toDate: () => new Date(`${day}T10:00:00.000Z`) })
  return buildNoInvoiceRows([
    { id: "g1", nrLucrare: "#1", client: "Alfa", tipLucrare: "Intervenție în garanție", tehnicieni: ["Ion"], statusFacturare: "Nu se facturează", motivNefacturare: "Garantie", statusLucrare: "Arhivată", dataInterventie: "03.11.2026 10:00", archivedAt: archived("2026-11-20"), esteInGarantie: false },
    { id: "g2", nrLucrare: "#2", client: "Beta", tipLucrare: "Intervenție în garanție", tehnicieni: ["Maria"], statusFacturare: "Nu se facturează", motivNefacturare: "Garantie", statusLucrare: "Arhivată", dataInterventie: "20.10.2026 10:00", archivedAt: archived("2026-11-02") },
    { id: "a1", nrLucrare: "#3", client: "Alfa", tipLucrare: "Intervenție în contract", tehnicieni: ["Ion", "Maria"], statusFacturare: "Nu se facturează", motivNefacturare: "Contract abonament", statusLucrare: "Arhivată", dataInterventie: "10.11.2026 10:00", archivedAt: archived("2026-11-12") },
    { id: "o1", nrLucrare: "#4", client: "Alfa", tipLucrare: "Revizie", tehnicieni: ["Ion"], statusFacturare: "Nu se facturează", motivNefacturare: "Client VIP", statusLucrare: "Finalizat", dataInterventie: "11.11.2026 10:00" },
  ])
}

test("filtrele: implicit doar arhivate; perioadă după intervenție sau arhivare", () => {
  const rows = sampleRows()
  assert.deepEqual(applyNoInvoiceFilters(rows).filteredRows.map((row) => row.id), ["g1", "a1", "g2"])
  assert.deepEqual(applyNoInvoiceFilters(rows, { scope: "all" }).filteredRows.map((row) => row.id), ["g1", "a1", "g2", "o1"])
  assert.deepEqual(applyNoInvoiceFilters(rows, { from: "2026-11-01", to: "2026-11-30" }).filteredRows.map((row) => row.id), ["g1", "a1"])
  assert.deepEqual(applyNoInvoiceFilters(rows, { dateField: "archived", from: "2026-11-01", to: "2026-11-15" }).filteredRows.map((row) => row.id), ["a1", "g2"])
  assert.deepEqual(applyNoInvoiceFilters(rows, { dateField: "archived", to: "2026-11-02", scope: "all" }).filteredRows.map((row) => row.id), ["g2"], "nearhivatele nu au dată de arhivare")
})

test("filtrele: client, tehnician, căutare fără diacritice, motiv și semnale", () => {
  const rows = sampleRows()
  assert.deepEqual(applyNoInvoiceFilters(rows, { client: "Alfa" }).filteredRows.map((row) => row.id), ["g1", "a1"])
  assert.deepEqual(applyNoInvoiceFilters(rows, { technician: "Maria" }).filteredRows.map((row) => row.id), ["a1", "g2"])
  assert.deepEqual(applyNoInvoiceFilters(rows, { search: "garantie" }).filteredRows.map((row) => row.id), ["g1", "g2"])
  assert.deepEqual(applyNoInvoiceFilters(rows, { reason: "contract-abonament" }).filteredRows.map((row) => row.id), ["a1"])
  assert.deepEqual(applyNoInvoiceFilters(rows, { onlyWarnings: true }).filteredRows.map((row) => row.id), ["g1", "a1"])
})

test("sumarul ignoră filtrul de motiv, dar ține cont de „Doar cu semnale”", () => {
  const rows = sampleRows()
  const plain = applyNoInvoiceFilters(rows, { reason: "garantie" })
  assert.equal(plain.filteredRows.length, 2)
  assert.equal(plain.summary.total, 3)
  assert.equal(plain.summary.withWarnings, 2)
  assert.deepEqual(plain.summary.reasons.map((item) => [item.value, item.count, item.warnings]), [["contract-abonament", 1, 1], ["garantie", 2, 1]])
  const flagged = applyNoInvoiceFilters(rows, { onlyWarnings: true })
  assert.deepEqual(flagged.summary.reasons.map((item) => [item.value, item.count]), [["contract-abonament", 1], ["garantie", 1]])
  assert.deepEqual(plain.facets.clients.map((item) => item.value), ["Alfa", "Beta"])
  assert.deepEqual(plain.facets.technicians.map((item) => item.value), ["Ion", "Maria"])
})

test("parametrii URL: valori implicite și date invalide", () => {
  assert.deepEqual(parseNoInvoiceFilters(params({})), {
    search: "", client: "", workType: "", technician: "", reason: "", onlyWarnings: false,
    scope: "archived", dateField: "intervention", from: "", to: "",
  })
  const parsed = parseNoInvoiceFilters(params({ reason: "garantie", onlyWarnings: "1", scope: "all", dateField: "archived", from: "2026-11-01", to: "2026-11-30" }))
  assert.equal(parsed.reason, "garantie")
  assert.equal(parsed.onlyWarnings, true)
  assert.equal(parsed.scope, "all")
  assert.equal(parsed.dateField, "archived")
  assert.equal(parseNoInvoiceFilters(params({ reason: "inventat" })).reason, "")
  assert.throws(() => parseNoInvoiceFilters(params({ from: "01.11.2026" })), ReportInputError)
  assert.throws(() => parseNoInvoiceFilters(params({ to: "2026-02-30" })), ReportInputError)
  assert.throws(() => parseNoInvoiceFilters(params({ from: "2026-11-30", to: "2026-11-01" })), /după data de început/)
})

test("descrierea filtrelor pentru export", () => {
  assert.equal(describeNoInvoiceFilters({}), "Tichete arhivate")
  assert.equal(
    describeNoInvoiceFilters({ scope: "all", dateField: "archived", from: "2026-11-01", to: "2026-11-30", client: "Alfa", reason: "garantie", onlyWarnings: true, search: "placă" }),
    "Toate tichetele (arhivate și nearhivate) · Data arhivării: 01.11.2026 – 30.11.2026 · Client: Alfa · Motiv: Garanție · Doar cu semnale · Căutare: „placă”",
  )
  assert.equal(describeNoInvoiceFilters({ from: "2026-11-01" }), "Tichete arhivate · Data intervenției: de la 01.11.2026")
})

/** Simulează proiecția Firestore `select(...)` cu căi imbricate. */
function project(work: any, fields: readonly string[]) {
  const result: any = { id: work.id }
  for (const field of fields) {
    const parts = field.split(".")
    let value = work
    for (const part of parts) value = value?.[part]
    if (value === undefined) continue
    let target = result
    for (const part of parts.slice(0, -1)) target = target[part] ??= {}
    target[parts[parts.length - 1]] = value
  }
  return result
}

test("proiecția Firestore conține tot ce citește raportul", () => {
  const heavy = { semnaturaTehnician: "data:image/png;base64,AAA", imaginiDefecte: [{ url: "x" }], products: [{ name: "ofertă", quantity: 9, price: 9 }] }
  const works = [
    {
      ...heavy, id: "a", nrLucrare: "#002100", client: "Șantier", clientId: "c1", locatie: "Hala", locationId: "l1",
      tipLucrare: "Intervenție contra cost", echipament: "Barieră", echipamentCod: "B1", dataInterventie: "01.10.2026 10:00",
      createdAt: { toDate: () => new Date("2026-09-30T08:00:00Z") }, updatedAt: { toDate: () => new Date("2026-10-05T08:00:00Z") },
      statusLucrare: "Arhivată", statusFacturare: "Nu se facturează", motivNefacturare: "Garantie", tehnicieni: ["Ion"],
      defectReclamat: "Nu pornește", raportSnapshot: { constatareLaLocatie: "C", descriereInterventie: "D", products: [{ name: "Piesă", quantity: 1, price: 10 }], semnaturaBeneficiar: "data:..." },
      contract: "k1", contractNumber: "C-1", contractType: "Cu plată la intervenție", tehnicianGarantieDecizie: "nu_intra",
      tehnicianGarantieNuIntraMotiv: "Lovit", esteInGarantie: false, garantieExpira: "01.09.2026", devizTotal: 50,
      offerTotal: 70, offerResponse: { status: "accept", at: "x", verifiedEmail: "client@example.test" }, lucrareOriginala: "w0", archivedBy: "Ana",
    },
    {
      ...heavy, id: "b", nrLucrare: "#002101", clientId: "c1", locationId: "l1", dataInterventie: "02.10.2026 10:00",
      statusLucrare: "Arhivată", statusFacturare: "Nu se facturează", motivNefacturare: "Se factureaza la Tichetul:#002102",
      archivedAt: { toDate: () => new Date("2026-10-06T08:00:00Z") },
    },
    { ...heavy, id: "c", nrLucrare: "#002102", clientId: "c2", dataInterventie: "03.10.2026 10:00", statusFacturare: "Facturat", facturaDocument: { numarFactura: "NRG 1", url: "u", fileName: "f.pdf", uploadedBy: "x" } },
    { ...heavy, id: "d", nrLucrare: "#002103", clientId: "c1", locationId: "l1", dataInterventie: "04.10.2026 10:00", statusFacturare: "Nu se facturează", motivNefacturare: "Sa facturat in ff NRG 1", statusLucrare: "Finalizat" },
    { ...heavy, id: "e", nrLucrare: "#002104", clientId: "c1", locationId: "l1", dataInterventie: "05.10.2026 10:00", statusFacturare: "Nu se facturează", statusLucrare: "Arhivată", anulat: true, motivAnulare: "Dublură" },
  ]
  const full = buildNoInvoiceRows(works)
  const projected = buildNoInvoiceRows(works.map((work) => project(work, NO_INVOICE_WORK_FIELDS)))
  assert.equal(full.length, 3)
  assert.ok(full.every((row) => row.checks.length > 0))
  assert.deepEqual(projected, full)
})
