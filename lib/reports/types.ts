export type AuditOutcome = "success" | "fail"
export type AuditCoverage = "complete" | "legacy_partial"

export interface AuditChange {
  field: string
  label: string
  before?: string
  after?: string
  presentation?: AuditChangePresentation
}

export type AuditChangeKind = "added" | "removed" | "changed"

export interface AuditValueItem {
  label: string
  value: string
}

export interface AuditValuePresentation {
  text: string
  empty: boolean
  items: AuditValueItem[]
}

export interface AuditChangePresentation {
  label: string
  kind: AuditChangeKind
  summary?: string
  eventTitle?: string
  before: AuditValuePresentation
  after: AuditValuePresentation
}

export interface AuditEventPresentation {
  title: string
  description: string
  actionLabel: string
  moduleLabel: string
  entityLabel: string
  entityHref?: string
  changeCount: number
}

export interface AuditEvent {
  id: string
  occurredAt: string
  actorId: string
  actorName: string
  actorRole?: string
  module: string
  action: string
  outcome: AuditOutcome
  entityType: string
  entityId?: string
  entityLabel?: string
  summary: string
  changes: AuditChange[]
  source: string
  coverage: AuditCoverage
  presentation?: AuditEventPresentation
}

export interface UninvoicedReportRow {
  id: string
  ticketNumber: string
  client: string
  location: string
  workType: string
  equipment: string
  interventionDate: string
  reportDate: string
  technicians: string[]
  workStatus: string
  invoiceStatus: string
  ageDays: number
  archived: boolean
  href: string
}

export interface ReportFacet {
  value: string
  label: string
}

export interface UninvoicedReportResponse {
  rows: UninvoicedReportRow[]
  total: number
  nextCursor: string | null
  generatedAt: string
  facets: {
    clients: ReportFacet[]
    workTypes: ReportFacet[]
    workStatuses: ReportFacet[]
  }
}

export interface ActivityReportResponse {
  rows: AuditEvent[]
  total: number
  nextCursor: string | null
  generatedAt: string
  coverageStartAt: string | null
  includesLegacyPartial: boolean
}

export interface ReportUserOption {
  id: string
  name: string
  email: string
  role: string
}

export type NoInvoiceReasonCategory =
  | "contract-abonament"
  | "revizie-abonament"
  | "garantie"
  | "discount-100"
  | "reinterventie-nrg"
  | "facturare-urmatoarea-interventie"
  | "altul"
  | "fara-motiv"

export type NoInvoiceCheckCode =
  | "missing-reason"
  | "warranty-unconfirmed"
  | "no-subscription"
  | "type-mismatch"
  | "billable-value"
  | "paid-intervention"
  | "next-intervention-missing"
  | "billing-ticket-uninvoiced"
  | "billed-elsewhere"

/** Semnal calculat din datele tichetului: „warning” = de verificat, „info” = context. */
export interface NoInvoiceCheck {
  code: NoInvoiceCheckCode
  level: "warning" | "info"
  label: string
  detail: string
}

export interface NoInvoiceProduct {
  name: string
  um: string
  quantity: number
  price: number
  total: number
}

export interface NoInvoiceReportRow {
  id: string
  ticketNumber: string
  client: string
  location: string
  workType: string
  equipment: string
  /** „dd.MM.yyyy HH:mm” (ora României) sau „—”. */
  interventionDate: string
  /** YYYY-MM-DD, pentru filtrul de perioadă; gol dacă lipsește. */
  interventionDay: string
  archived: boolean
  /** ISO; când `archivedAt` lipsește (tichete vechi) e `updatedAt`, ca în pagina Arhivate. */
  archivedAt: string
  /** true când data arhivării e aproximată din `updatedAt`. */
  archivedApprox: boolean
  archivedDay: string
  archivedBy: string
  workStatus: string
  technicians: string[]
  reasonCategory: NoInvoiceReasonCategory
  reasonLabel: string
  reasonText: string
  checks: NoInvoiceCheck[]
  warningCount: number
  details: {
    defectReclamat: string
    constatare: string
    descriereInterventie: string
    products: NoInvoiceProduct[]
    productsTotal: number
    contract: string
    warranty: string
    nextIntervention: string
  }
  href: string
}

export type NoInvoiceScope = "archived" | "all"
export type NoInvoiceDateField = "intervention" | "archived"

export interface NoInvoiceFilters {
  search?: string
  client?: string
  workType?: string
  technician?: string
  reason?: NoInvoiceReasonCategory | ""
  onlyWarnings?: boolean
  scope?: NoInvoiceScope
  dateField?: NoInvoiceDateField
  /** YYYY-MM-DD inclusiv. */
  from?: string
  /** YYYY-MM-DD inclusiv. */
  to?: string
}

export interface NoInvoiceReasonCount {
  value: NoInvoiceReasonCategory
  label: string
  count: number
  warnings: number
}

export interface NoInvoiceSummary {
  /** Tichete după perioadă/client/tip/tehnician/căutare (fără filtrul de motiv și de semnale). */
  total: number
  withWarnings: number
  /** Numărul pe motive; ține cont de „Doar cu semnale”, nu de filtrul de motiv. */
  reasons: NoInvoiceReasonCount[]
}

export interface NoInvoiceReportResponse {
  rows: NoInvoiceReportRow[]
  total: number
  nextCursor: string | null
  generatedAt: string
  summary: NoInvoiceSummary
  facets: {
    clients: ReportFacet[]
    workTypes: ReportFacet[]
    technicians: ReportFacet[]
  }
}
