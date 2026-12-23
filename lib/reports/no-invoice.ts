import { REPORT_TIMEZONE } from "@/lib/reports/date-range"
import { formatEquipmentLabel } from "@/lib/reports/uninvoiced"
import { isLucrareAnulata } from "@/lib/utils/work-canceled"
import type {
  NoInvoiceCheck,
  NoInvoiceFilters,
  NoInvoiceProduct,
  NoInvoiceReasonCategory,
  NoInvoiceReasonCount,
  NoInvoiceReportRow,
  NoInvoiceSummary,
  ReportFacet,
} from "@/lib/reports/types"

/** Eroare de intrare (filtre invalide): rutele o întorc ca 400. */
export class ReportInputError extends Error {}

/**
 * Singurele câmpuri citite de raport (proiecție Firestore `select`). Documentele complete au semnături și poze:
 * pe producție, colecția `lucrari` are ~55 MB complet față de ~2 MB cu aceste câmpuri.
 * Testul de proiecție din no-invoice.test.ts cere ca rândurile să fie identice cu cele din documentele complete.
 */
export const NO_INVOICE_WORK_FIELDS = [
  "nrLucrare",
  "numarRaport",
  "client",
  "clientId",
  "locatie",
  "locationName",
  "locationId",
  "tipLucrare",
  "echipament",
  "echipamentCod",
  "dataInterventie",
  "createdAt",
  "updatedAt",
  "statusLucrare",
  "statusFacturare",
  "motivNefacturare",
  "numarFactura",
  "facturaDocument.numarFactura",
  "facturaDocument.url",
  "facturaDocument.fileName",
  "archivedAt",
  "archivedBy",
  "tehnicieni",
  "anulat",
  "motivAnulare",
  "anulatAt",
  "defectReclamat",
  "constatareLaLocatie",
  "descriereInterventie",
  "raportSnapshot.constatareLaLocatie",
  "raportSnapshot.descriereInterventie",
  "raportSnapshot.products",
  "contract",
  "contractNumber",
  "contractType",
  "tehnicianGarantieDecizie",
  "tehnicianGarantieNuIntraMotiv",
  "esteInGarantie",
  "garantieExpira",
  "devizTotal",
  "offerTotal",
  "offerResponse.status",
  "lucrareOriginala",
] as const

/** Ordinea din sumar, export și filtrul de motiv. */
export const NO_INVOICE_REASON_OPTIONS: ReadonlyArray<{ value: NoInvoiceReasonCategory; label: string }> = [
  { value: "contract-abonament", label: "Contract abonament" },
  { value: "revizie-abonament", label: "Revizie cuprinsă în abonament" },
  { value: "garantie", label: "Garanție" },
  { value: "discount-100", label: "Discount 100%" },
  { value: "reinterventie-nrg", label: "Reintervenție pe cheltuiala NRG" },
  { value: "facturare-urmatoarea-interventie", label: "Se facturează la următoarea intervenție" },
  { value: "altul", label: "Altul (text liber)" },
  { value: "fara-motiv", label: "Fără motiv" },
]

/**
 * Textele salvate de dialogul „Motiv nefacturare” (components/no-invoice-reason-dialog.tsx),
 * fără diacritice și cu litere mici. Testul no-invoice.test.ts verifică să rămână la fel ca în dialog.
 */
const PREDEFINED_REASON_TEXTS: Readonly<Record<string, NoInvoiceReasonCategory>> = {
  "contract abonament": "contract-abonament",
  "revizie cuprinsa in abonament": "revizie-abonament",
  garantie: "garantie",
  "discount 100%": "discount-100",
  "reinterventie pe cheltuiala nrg": "reinterventie-nrg",
  "se factureaza la urmatoarea interventie": "facturare-urmatoarea-interventie",
}

/** Litere mici, fără diacritice (și ș/ț cu virgulă sau sedilă), „_” ca spațiu („Contract_Abonament” vechi), spații comprimate. */
export function plainText(value: unknown) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("ro-RO")
    .replace(/[_\s]+/g, " ")
    .trim()
}

function clean(value: unknown, fallback = "—") {
  const text = String(value ?? "").trim()
  return text || fallback
}

export function noInvoiceReasonLabel(category: NoInvoiceReasonCategory) {
  return NO_INVOICE_REASON_OPTIONS.find((option) => option.value === category)?.label || "Altul (text liber)"
}

export function isNoInvoiceReasonCategory(value: unknown): value is NoInvoiceReasonCategory {
  return NO_INVOICE_REASON_OPTIONS.some((option) => option.value === value)
}

/** Textul spune că s-a facturat / se facturează pe alt tichet sau mai târziu („S-a facturat în re-intervenție”, „ff NRG3663”). */
function billedElsewhereText(value: string) {
  if (!value.includes("factur")) return false
  return (
    value.includes("urmatoare") ||
    value.includes("tichet") ||
    /#\s*\d/.test(value) ||
    value.includes("interven") ||
    value.includes("finaliz") ||
    /(^|[^a-z])ff([^a-z]|$)/.test(value)
  )
}

/** Motivul exact din dialog are prioritate; textele vechi scrise de mână se încadrează după cuvinte-cheie. */
export function classifyNoInvoiceReason(text: unknown): { category: NoInvoiceReasonCategory; predefined: boolean } {
  const value = plainText(text)
  if (!value) return { category: "fara-motiv", predefined: false }
  const exact = PREDEFINED_REASON_TEXTS[value]
  if (exact) return { category: exact, predefined: true }
  if (billedElsewhereText(value) || (value.includes("urmatoare") && value.includes("interven"))) {
    return { category: "facturare-urmatoarea-interventie", predefined: false }
  }
  if (value.includes("reinterven") || value.includes("re-interven") || value.includes("cheltuiala nrg")) {
    return { category: "reinterventie-nrg", predefined: false }
  }
  if (value.includes("garan")) return { category: "garantie", predefined: false }
  if (value.includes("revizi") && value.includes("abonament")) return { category: "revizie-abonament", predefined: false }
  if (value.includes("abonament") || value.includes("contract")) return { category: "contract-abonament", predefined: false }
  if (value.includes("discount") || value.includes("100%")) return { category: "discount-100", predefined: false }
  return { category: "altul", predefined: false }
}

// ── Date ─────────────────────────────────────────────────────────────────────

export interface WallClock {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  hasTime: boolean
}

const RO_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[\s,T]+(\d{1,2}):(\d{2}))?/
const ISO_DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_LIKE = /^\d{4}-\d{2}-\d{2}T/

function validDay(year: number, month: number, day: number) {
  const probe = new Date(Date.UTC(year, month - 1, day))
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day
}

function toInstant(value: any): Date | null {
  if (value == null || value === "") return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof value?.toDate === "function") {
    const date = value.toDate()
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date : null
  }
  if (typeof value === "object") {
    const seconds = typeof value.seconds === "number" ? value.seconds : typeof value._seconds === "number" ? value._seconds : null
    return seconds == null ? null : new Date(seconds * 1000)
  }
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? null : date
  }
  return null
}

export function bucharestWallClock(date: Date): WallClock {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date)
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value || 0)
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), hasTime: true }
}

/**
 * Datele tichetelor apar în mai multe formate: „dd.MM.yyyy HH:mm” (ora României, din listă și dashboard),
 * ISO cu oră (moment UTC, din „Tichet nou”), Timestamp Firestore. Totul devine ora României.
 */
export function parseWorkDate(value: unknown): WallClock | null {
  if (value == null || value === "") return null
  if (typeof value === "string") {
    const text = value.trim()
    const ro = RO_DATE.exec(text)
    if (ro) {
      const day = Number(ro[1])
      const month = Number(ro[2])
      const year = Number(ro[3])
      const hasTime = ro[4] !== undefined
      const hour = hasTime ? Number(ro[4]) : 0
      const minute = hasTime ? Number(ro[5]) : 0
      if (!validDay(year, month, day) || hour > 23 || minute > 59) return null
      return { year, month, day, hour, minute, hasTime }
    }
    const dayOnly = ISO_DAY_ONLY.exec(text)
    if (dayOnly) {
      const year = Number(dayOnly[1])
      const month = Number(dayOnly[2])
      const day = Number(dayOnly[3])
      return validDay(year, month, day) ? { year, month, day, hour: 0, minute: 0, hasTime: false } : null
    }
    if (!ISO_LIKE.test(text)) return null
  }
  const instant = toInstant(value)
  return instant ? bucharestWallClock(instant) : null
}

const pad = (value: number) => String(value).padStart(2, "0")

export function dayKey(clock: WallClock | null) {
  return clock ? `${clock.year}-${pad(clock.month)}-${pad(clock.day)}` : ""
}

function clockOrder(clock: WallClock | null) {
  return clock ? Date.UTC(clock.year, clock.month - 1, clock.day, clock.hour, clock.minute) : null
}

/** Ora „00:00” e umplutură (data a fost aleasă fără oră), deci nu se afișează. */
export function formatWallClock(clock: WallClock | null, withTime = true) {
  if (!clock) return "—"
  const date = `${pad(clock.day)}.${pad(clock.month)}.${clock.year}`
  const showTime = withTime && clock.hasTime && (clock.hour !== 0 || clock.minute !== 0)
  return showTime ? `${date} ${pad(clock.hour)}:${pad(clock.minute)}` : date
}

/** „YYYY-MM-DD” → „dd.MM.yyyy”. */
export function formatDayKey(day: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  return match ? `${match[3]}.${match[2]}.${match[1]}` : day
}

/** Data (fără oră) a unui moment ISO, în ora României. */
export function formatBucharestDate(value: string) {
  const instant = toInstant(value)
  return instant ? formatWallClock(bucharestWallClock(instant), false) : "—"
}

function interventionClock(work: any) {
  return parseWorkDate(work?.dataInterventie)
}

/** Pentru ordine: data intervenției, altfel data creării. */
function orderClock(work: any) {
  return interventionClock(work) ?? parseWorkDate(work?.createdAt)
}

// ── Facturare, produse ───────────────────────────────────────────────────────

function toNumber(value: unknown) {
  const number = typeof value === "number" ? value : Number(String(value ?? "").trim().replace(",", "."))
  return Number.isFinite(number) ? number : 0
}

const round2 = (value: number) => Math.round(value * 100) / 100

export function formatLei(value: number) {
  return `${new Intl.NumberFormat("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)} lei`
}

/** Produsele înghețate la generarea raportului (aceleași calcule ca pe pagina tichetului). */
export function reportProducts(work: any): NoInvoiceProduct[] {
  const list = Array.isArray(work?.raportSnapshot?.products) ? work.raportSnapshot.products : []
  return list
    .filter((item: unknown) => item && typeof item === "object")
    .map((item: any) => {
      const quantity = toNumber(item.quantity ?? item.cantitate)
      const price = toNumber(item.price ?? item.pretUnitar ?? item.pret)
      return {
        name: clean(item.name ?? item.denumire ?? item.title),
        um: clean(item.um, "buc"),
        quantity,
        price,
        total: round2(quantity * price),
      }
    })
}

export function isInvoicedWork(work: any) {
  if (String(work?.numarFactura || "").trim()) return true
  const document = work?.facturaDocument
  if (document && (document.url || document.fileName || document.numarFactura)) return true
  return plainText(work?.statusFacturare) === "facturat"
}

export function isNoInvoiceWork(work: any) {
  return Boolean(work) && plainText(work.statusFacturare) === "nu se factureaza"
}

function isArchivedWork(work: any) {
  return plainText(work?.statusLucrare) === "arhivata"
}

function ticketLabel(work: any) {
  return String(work?.nrLucrare || work?.numarRaport || work?.id || "—")
}

/** „#002114” → „2114” (primul grup de cifre, fără zerouri în față). */
function ticketKey(value: unknown) {
  const digits = /\d+/.exec(String(value ?? ""))?.[0] || ""
  return digits.replace(/^0+/, "")
}

/** „NRG 3663”, „nrg-3663” → „NRG3663”. */
function invoiceKey(value: unknown) {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")
}

/** Tichetele indicate în motiv: „#002114”, „Tichetul:#002114”, „tichetul 2114”. */
export function mentionedTicketNumbers(text: unknown): string[] {
  const value = String(text ?? "")
  const found = new Set<string>()
  for (const match of value.matchAll(/#\s*(\d{3,7})(?!\d)/g)) found.add(ticketKey(match[1]))
  for (const match of value.matchAll(/tichet\w*\s*(?:nr\.?)?\s*:?\s*#?\s*(\d{3,7})(?!\d)/gi)) found.add(ticketKey(match[1]))
  found.delete("")
  return [...found]
}

/** Facturile indicate în motiv: „ff NRG3663”, „factura NRG-3663”, „factura 3663”. */
export function mentionedInvoiceNumbers(text: unknown): string[] {
  const value = String(text ?? "")
  const found = new Set<string>()
  for (const match of value.matchAll(/(?<![A-Za-z])([A-Za-z]{2,6})[\s.-]*(\d{3,})(?!\d)/g)) {
    if (!/^(ff|fact|nr|tichet)$/i.test(match[1])) found.add(invoiceKey(`${match[1]}${match[2]}`))
  }
  for (const match of value.matchAll(/\b(?:ff|fact\w*)\.?\s*(?:nr\.?\s*)?(\d{3,})(?!\d)/gi)) found.add(invoiceKey(match[1]))
  found.delete("")
  return [...found]
}

function isReintervention(work: any) {
  return plainText(work?.tipLucrare).replace(/-/g, "") === "reinterventie" || Boolean(String(work?.lucrareOriginala || "").trim())
}

// ── Intervenția următoare ────────────────────────────────────────────────────

interface IndexedWork {
  work: any
  id: string
  order: number | null
  clientId: string
  clientName: string
  locationId: string
  locationName: string
  canceled: boolean
}

export interface InterventionIndex {
  byKey: Map<string, IndexedWork[]>
  byWork: Map<any, IndexedWork>
}

function indexWork(work: any): IndexedWork {
  return {
    work,
    id: String(work?.id || ""),
    order: clockOrder(orderClock(work)),
    clientId: String(work?.clientId || "").trim(),
    clientName: plainText(work?.client),
    locationId: String(work?.locationId || "").trim(),
    locationName: plainText(work?.locatie || work?.locationName),
    canceled: isLucrareAnulata(work),
  }
}

function clientKeys(item: IndexedWork) {
  const keys: string[] = []
  if (item.clientId) keys.push(`id:${item.clientId}`)
  if (item.clientName) keys.push(`name:${item.clientName}`)
  return keys
}

function sameClient(a: IndexedWork, b: IndexedWork) {
  if (a.clientId && b.clientId) return a.clientId === b.clientId
  return Boolean(a.clientName) && a.clientName === b.clientName
}

function sameLocation(a: IndexedWork, b: IndexedWork) {
  if (a.locationId && b.locationId) return a.locationId === b.locationId
  return a.locationName === b.locationName
}

export function buildInterventionIndex(works: any[]): InterventionIndex {
  const byKey = new Map<string, IndexedWork[]>()
  const byWork = new Map<any, IndexedWork>()
  for (const work of works) {
    if (!work || typeof work !== "object") continue
    const item = indexWork(work)
    byWork.set(work, item)
    for (const key of clientKeys(item)) {
      const bucket = byKey.get(key)
      if (bucket) bucket.push(item)
      else byKey.set(key, [item])
    }
  }
  return { byKey, byWork }
}

/** Primul tichet neanulat de după acesta, la același client și aceeași locație. */
export function findNextIntervention(work: any, index: InterventionIndex): any | null {
  const self = index.byWork.get(work) ?? indexWork(work)
  if (self.order == null) return null
  const seen = new Set<IndexedWork>()
  let best: IndexedWork | null = null
  for (const key of clientKeys(self)) {
    for (const candidate of index.byKey.get(key) || []) {
      if (seen.has(candidate)) continue
      seen.add(candidate)
      if (candidate.work === work || (self.id && candidate.id === self.id)) continue
      if (candidate.canceled || candidate.order == null || candidate.order <= self.order) continue
      if (!sameClient(self, candidate) || !sameLocation(self, candidate)) continue
      if (!best || candidate.order < best.order! || (candidate.order === best.order && candidate.id < best.id)) best = candidate
    }
  }
  return best?.work ?? null
}

function nextInterventionText(next: any) {
  const when = formatWallClock(orderClock(next), false)
  const invoice = String(next?.facturaDocument?.numarFactura || next?.numarFactura || "").trim()
  const billing = isInvoicedWork(next)
    ? `facturat${invoice ? ` (factura ${invoice})` : ""}`
    : `status facturare „${clean(next?.statusFacturare, "Nefacturat")}”`
  return `${ticketLabel(next)} din ${when}, ${billing}`
}

// ── Semnale ──────────────────────────────────────────────────────────────────

export interface NoInvoiceCheckContext {
  /** null = nu există; undefined = necalculat (semnalul nu se evaluează). */
  nextIntervention?: any | null
  /** Tichetul indicat în motiv („Se facturează la tichetul #002114”), dacă există. */
  mentionedTicket?: any | null
  /** Tichetul pe care apare factura indicată în motiv („s-a facturat în ff NRG3663”). */
  mentionedInvoice?: { number: string; work: any } | null
}

/** Unde ar trebui să fie facturat: tichetul sau factura din motiv au prioritate față de intervenția următoare. */
function billingReference(context: NoInvoiceCheckContext) {
  if (context.mentionedTicket) {
    return { work: context.mentionedTicket, source: "ticket" as const, intro: "Tichetul indicat în motiv" }
  }
  if (context.mentionedInvoice) {
    return {
      work: context.mentionedInvoice.work,
      source: "invoice" as const,
      intro: `Factura ${context.mentionedInvoice.number} din motiv apare pe tichetul`,
    }
  }
  if (context.nextIntervention !== undefined) {
    return { work: context.nextIntervention, source: "next" as const, intro: "Intervenția următoare" }
  }
  return null
}

function sentence(parts: string[]) {
  const text = parts.join("; ")
  return `${text.charAt(0).toLocaleUpperCase("ro-RO")}${text.slice(1)}.`
}

export function buildNoInvoiceChecks(work: any, context: NoInvoiceCheckContext = {}): NoInvoiceCheck[] {
  const checks: NoInvoiceCheck[] = []
  const { category } = classifyNoInvoiceReason(work?.motivNefacturare)
  const workType = plainText(work?.tipLucrare)
  const intervention = interventionClock(work)

  if (category === "fara-motiv") {
    checks.push({
      code: "missing-reason",
      level: "warning",
      label: "Fără motiv",
      detail: "Tichetul e marcat „Nu se facturează”, dar motivul nu e completat.",
    })
  }

  if (category === "garantie") {
    const problems: string[] = []
    if (work?.tehnicianGarantieDecizie === "nu_intra") {
      const why = String(work?.tehnicianGarantieNuIntraMotiv || "").trim()
      problems.push(`tehnicianul a ales „nu intră în garanție”${why ? ` (${why})` : ""}`)
    }
    if (work?.esteInGarantie === false) problems.push("tehnicianul a declarat echipamentul în afara garanției")
    const expiry = parseWorkDate(work?.garantieExpira)
    if (expiry && intervention && dayKey(expiry) < dayKey(intervention)) {
      problems.push(`garanția a expirat la ${formatWallClock(expiry, false)}, înainte de intervenția din ${formatWallClock(intervention, false)}`)
    }
    if (problems.length) {
      checks.push({ code: "warranty-unconfirmed", level: "warning", label: "Garanție neconfirmată", detail: sentence(problems) })
    }
  }

  if (category === "contract-abonament" || category === "revizie-abonament") {
    const contractNumber = String(work?.contractNumber || "").trim()
    const contractType = String(work?.contractType || "").trim()
    const hasContract = Boolean(String(work?.contract || "").trim() || contractNumber)
    if (!hasContract) {
      checks.push({
        code: "no-subscription",
        level: "warning",
        label: "Fără abonament",
        detail: "Motivul invocă abonamentul, dar tichetul nu are contract asociat.",
      })
    } else if (contractType && plainText(contractType) !== "abonament") {
      checks.push({
        code: "no-subscription",
        level: "warning",
        label: "Fără abonament",
        detail: `Contractul ${contractNumber || "asociat"} este de tip „${contractType}”, nu Abonament.`,
      })
    }
  }

  if (category === "revizie-abonament" && workType !== "revizie") {
    checks.push({
      code: "type-mismatch",
      level: "warning",
      label: "Tip nepotrivit",
      detail: `Motivul este „Revizie cuprinsă în abonament”, dar tichetul este de tip „${clean(work?.tipLucrare)}”.`,
    })
  }
  if (category === "reinterventie-nrg" && !isReintervention(work)) {
    checks.push({
      code: "type-mismatch",
      level: "warning",
      label: "Tip nepotrivit",
      detail: `Motivul este „Reintervenție pe cheltuiala NRG”, dar tichetul (${clean(work?.tipLucrare)}) nu este o reintervenție.`,
    })
  }

  const values: string[] = []
  const products = reportProducts(work)
  const productsTotal = round2(products.reduce((sum, item) => sum + item.total, 0))
  if (productsTotal > 0) {
    values.push(`piese/servicii în raport: ${products.length} ${products.length === 1 ? "poziție" : "poziții"}, ${formatLei(productsTotal)} fără TVA`)
  }
  const devizTotal = toNumber(work?.devizTotal)
  if (devizTotal > 0) values.push(`deviz: ${formatLei(devizTotal)}`)
  const offerTotal = toNumber(work?.offerTotal)
  if (work?.offerResponse?.status === "accept" && offerTotal > 0) values.push(`ofertă acceptată: ${formatLei(offerTotal)}`)
  if (values.length) {
    checks.push({ code: "billable-value", level: "warning", label: "Valoare în documente", detail: sentence(values) })
  }

  if (workType === "interventie contra cost") {
    checks.push({
      code: "paid-intervention",
      level: "warning",
      label: "Contra cost",
      detail: "Tichetul este de tip „Intervenție contra cost”.",
    })
  }

  const reference = category === "facturare-urmatoarea-interventie" ? billingReference(context) : null
  if (reference && !reference.work) {
    checks.push({
      code: "next-intervention-missing",
      level: "warning",
      label: "Fără intervenție ulterioară",
      detail: "Nu există încă un tichet ulterior la același client și aceeași locație.",
    })
  } else if (reference && isInvoicedWork(reference.work)) {
    checks.push({
      code: "billed-elsewhere",
      level: "info",
      label: "Facturat pe alt tichet",
      detail: `${reference.intro}: ${nextInterventionText(reference.work)}.`,
    })
  } else if (reference) {
    checks.push({
      code: "billing-ticket-uninvoiced",
      level: "warning",
      label: reference.source === "next" ? "Următoarea intervenție nefacturată" : "Tichetul indicat e nefacturat",
      detail: `${reference.intro}: ${nextInterventionText(reference.work)}.`,
    })
  }

  return checks
}

// ── Rânduri ──────────────────────────────────────────────────────────────────

function contractText(work: any) {
  const contractNumber = String(work?.contractNumber || "").trim()
  const contractType = String(work?.contractType || "").trim()
  const hasContract = Boolean(String(work?.contract || "").trim() || contractNumber)
  if (!hasContract) return "Fără contract"
  return `${contractNumber || "Contract fără număr"}${contractType ? ` (${contractType})` : ""}`
}

const WARRANTY_DECISIONS: Record<string, string> = {
  confirma: "tehnicianul confirmă garanția",
  nu_intra: "tehnicianul: nu intră în garanție",
  dupa_atelier: "tehnicianul: se decide după verificarea în atelier",
}

function warrantyText(work: any) {
  const parts: string[] = []
  const decision = WARRANTY_DECISIONS[String(work?.tehnicianGarantieDecizie || "")]
  if (decision) {
    const why = work?.tehnicianGarantieDecizie === "nu_intra" ? String(work?.tehnicianGarantieNuIntraMotiv || "").trim() : ""
    parts.push(why ? `${decision} (${why})` : decision)
  }
  if (work?.esteInGarantie === true) parts.push("declarat în garanție")
  if (work?.esteInGarantie === false) parts.push("declarat în afara garanției")
  const expiry = parseWorkDate(work?.garantieExpira)
  if (expiry) parts.push(`garanția expiră la ${formatWallClock(expiry, false)}`)
  return parts.length ? sentence(parts) : "—"
}

function longText(value: unknown) {
  return String(value ?? "").trim() || "—"
}

export function toNoInvoiceReportRow(work: any, context: NoInvoiceCheckContext = {}): NoInvoiceReportRow {
  const id = String(work?.id || "")
  const reasonText = String(work?.motivNefacturare ?? "").trim()
  const { category } = classifyNoInvoiceReason(reasonText)
  const intervention = interventionClock(work)
  const archived = isArchivedWork(work)
  // Majoritatea tichetelor arhivate n-au `archivedAt`: ca pagina Arhivate, folosim `updatedAt`, marcat aproximativ.
  const exactArchivedAt = archived ? toInstant(work?.archivedAt) : null
  const archivedAt = exactArchivedAt ?? (archived ? toInstant(work?.updatedAt) : null)
  const products = reportProducts(work)
  const checks = buildNoInvoiceChecks(work, context)
  const snapshot = work?.raportSnapshot && typeof work.raportSnapshot === "object" ? work.raportSnapshot : {}

  return {
    id,
    ticketNumber: ticketLabel(work),
    client: clean(work?.client),
    location: clean(work?.locatie || work?.locationName),
    workType: clean(work?.tipLucrare),
    equipment: formatEquipmentLabel(work?.echipament, work?.echipamentCod),
    interventionDate: formatWallClock(intervention),
    interventionDay: dayKey(intervention),
    archived,
    archivedAt: archivedAt?.toISOString() || "",
    archivedApprox: Boolean(archivedAt) && !exactArchivedAt,
    archivedDay: archivedAt ? dayKey(bucharestWallClock(archivedAt)) : "",
    archivedBy: archived ? clean(work?.archivedBy) : "—",
    workStatus: clean(work?.statusLucrare),
    technicians: Array.isArray(work?.tehnicieni) ? work.tehnicieni.map((name: unknown) => String(name ?? "").trim()).filter(Boolean) : [],
    reasonCategory: category,
    reasonLabel: noInvoiceReasonLabel(category),
    reasonText,
    checks,
    warningCount: checks.filter((check) => check.level === "warning").length,
    details: {
      defectReclamat: longText(work?.defectReclamat),
      constatare: longText(snapshot.constatareLaLocatie ?? work?.constatareLaLocatie),
      descriereInterventie: longText(snapshot.descriereInterventie ?? work?.descriereInterventie),
      products,
      productsTotal: round2(products.reduce((sum, item) => sum + item.total, 0)),
      contract: contractText(work),
      warranty: warrantyText(work),
      nextIntervention: context.nextIntervention ? nextInterventionText(context.nextIntervention) : "—",
    },
    href: archived ? `/dashboard/arhivate/${id}` : `/dashboard/lucrari/${id}`,
  }
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Cele mai recent arhivate primele (nearhivatele la final), apoi după data intervenției. */
function compareRows(a: NoInvoiceReportRow, b: NoInvoiceReportRow) {
  return (
    compareText(b.archivedAt, a.archivedAt) ||
    compareText(b.interventionDay, a.interventionDay) ||
    b.ticketNumber.localeCompare(a.ticketNumber, "ro")
  )
}

/** Toate tichetele „Nu se facturează” neanulate (arhivate sau nu); `works` = toată colecția `lucrari`. */
export function buildNoInvoiceRows(works: any[]): NoInvoiceReportRow[] {
  const index = buildInterventionIndex(works)
  const ticketsByNumber = new Map<string, any>()
  const ticketsByInvoice = new Map<string, any>()
  for (const work of works) {
    if (!work || typeof work !== "object") continue
    for (const value of [work.nrLucrare, work.numarRaport]) {
      const key = ticketKey(value)
      if (key && !ticketsByNumber.has(key)) ticketsByNumber.set(key, work)
    }
    for (const value of [work.facturaDocument?.numarFactura, work.numarFactura]) {
      const key = invoiceKey(value)
      if (key && !ticketsByInvoice.has(key)) ticketsByInvoice.set(key, work)
    }
  }

  return works
    .filter((work) => isNoInvoiceWork(work) && !isLucrareAnulata(work))
    .map((work) => {
      const mentionedTicket = mentionedTicketNumbers(work.motivNefacturare)
        .map((number) => ticketsByNumber.get(number))
        .find((candidate) => candidate && candidate !== work) ?? null
      const invoiceNumber = mentionedInvoiceNumbers(work.motivNefacturare)
        .find((number) => ticketsByInvoice.has(number) && ticketsByInvoice.get(number) !== work)
      return toNoInvoiceReportRow(work, {
        nextIntervention: findNextIntervention(work, index),
        mentionedTicket,
        mentionedInvoice: invoiceNumber ? { number: invoiceNumber, work: ticketsByInvoice.get(invoiceNumber) } : null,
      })
    })
    .sort(compareRows)
}

// ── Filtre și sumar ──────────────────────────────────────────────────────────

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function isValidDayKey(value: string) {
  const match = DAY_PATTERN.exec(value)
  return Boolean(match) && validDay(Number(match![1]), Number(match![2]), Number(match![3]))
}

export function parseNoInvoiceFilters(params: { get(name: string): string | null }): NoInvoiceFilters {
  const text = (name: string) => String(params.get(name) || "").trim()
  const from = text("from")
  const to = text("to")
  if (from && !isValidDayKey(from)) throw new ReportInputError("Data de început trebuie să aibă formatul YYYY-MM-DD.")
  if (to && !isValidDayKey(to)) throw new ReportInputError("Data de sfârșit trebuie să aibă formatul YYYY-MM-DD.")
  if (from && to && to < from) throw new ReportInputError("Data de sfârșit trebuie să fie după data de început.")
  const reason = text("reason")
  const onlyWarnings = text("onlyWarnings")
  return {
    search: text("search"),
    client: text("client"),
    workType: text("workType"),
    technician: text("technician"),
    reason: isNoInvoiceReasonCategory(reason) ? reason : "",
    onlyWarnings: onlyWarnings === "1" || onlyWarnings === "true",
    scope: text("scope") === "all" ? "all" : "archived",
    dateField: text("dateField") === "archived" ? "archived" : "intervention",
    from,
    to,
  }
}

/** Filtrele într-un rând de text, pentru export. */
export function describeNoInvoiceFilters(filters: NoInvoiceFilters) {
  const parts = [filters.scope === "all" ? "Toate tichetele (arhivate și nearhivate)" : "Tichete arhivate"]
  if (filters.from || filters.to) {
    const field = filters.dateField === "archived" ? "Data arhivării" : "Data intervenției"
    const range = filters.from && filters.to
      ? `${formatDayKey(filters.from)} – ${formatDayKey(filters.to)}`
      : filters.from
        ? `de la ${formatDayKey(filters.from)}`
        : `până la ${formatDayKey(filters.to!)}`
    parts.push(`${field}: ${range}`)
  }
  if (filters.client) parts.push(`Client: ${filters.client}`)
  if (filters.workType) parts.push(`Tip: ${filters.workType}`)
  if (filters.technician) parts.push(`Tehnician: ${filters.technician}`)
  if (filters.reason) parts.push(`Motiv: ${noInvoiceReasonLabel(filters.reason)}`)
  if (filters.onlyWarnings) parts.push("Doar cu semnale")
  if (filters.search) parts.push(`Căutare: „${filters.search}”`)
  return parts.join(" · ")
}

export function summarizeNoInvoiceReasons(rows: NoInvoiceReportRow[]): NoInvoiceReasonCount[] {
  return NO_INVOICE_REASON_OPTIONS.map((option) => {
    const matching = rows.filter((row) => row.reasonCategory === option.value)
    return {
      value: option.value,
      label: option.label,
      count: matching.length,
      warnings: matching.filter((row) => row.warningCount > 0).length,
    }
  }).filter((item) => item.count > 0)
}

function facet(values: string[]): ReportFacet[] {
  return Array.from(new Set(values.map((value) => String(value ?? "").trim()).filter((value) => value && value !== "—")))
    .sort((a, b) => a.localeCompare(b, "ro"))
    .map((value) => ({ value, label: value }))
}

function rowHaystack(row: NoInvoiceReportRow) {
  return plainText([
    row.ticketNumber,
    row.client,
    row.location,
    row.workType,
    row.equipment,
    row.interventionDate,
    row.archivedBy,
    row.technicians.join(" "),
    row.reasonLabel,
    row.reasonText,
    row.checks.map((check) => check.label).join(" "),
    row.details.contract,
  ].join(" "))
}

export function applyNoInvoiceFilters(rows: NoInvoiceReportRow[], filters: NoInvoiceFilters = {}): {
  filteredRows: NoInvoiceReportRow[]
  summary: NoInvoiceSummary
  facets: { clients: ReportFacet[]; workTypes: ReportFacet[]; technicians: ReportFacet[] }
} {
  const scoped = filters.scope === "all" ? rows : rows.filter((row) => row.archived)
  const search = plainText(filters.search)
  const base = scoped.filter((row) => {
    if (filters.client && row.client !== filters.client) return false
    if (filters.workType && row.workType !== filters.workType) return false
    if (filters.technician && !row.technicians.includes(filters.technician)) return false
    if (filters.from || filters.to) {
      const day = filters.dateField === "archived" ? row.archivedDay : row.interventionDay
      if (!day) return false
      if (filters.from && day < filters.from) return false
      if (filters.to && day > filters.to) return false
    }
    return !search || rowHaystack(row).includes(search)
  })
  const flagged = base.filter((row) => row.warningCount > 0)
  const reasonBase = filters.onlyWarnings ? flagged : base
  const filteredRows = filters.reason ? reasonBase.filter((row) => row.reasonCategory === filters.reason) : reasonBase
  return {
    filteredRows,
    summary: { total: base.length, withWarnings: flagged.length, reasons: summarizeNoInvoiceReasons(reasonBase) },
    facets: {
      clients: facet(scoped.map((row) => row.client)),
      workTypes: facet(scoped.map((row) => row.workType)),
      technicians: facet(scoped.flatMap((row) => row.technicians)),
    },
  }
}
