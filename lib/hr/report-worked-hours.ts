import { romanianWorkDate } from "@/packages/fom-domain/work-time"

export type TechnicianReport = {
  id?: string
  tehnicieni?: string[]
  durataInterventie?: string
  timpSosire?: string
  timpPlecare?: string
  dataSosire?: string
  raportSnapshot?: {
    durataInterventie?: string
    timpPlecare?: string
  }
}

export type ReportHourLine = {
  date: string
  hours: number
  source: string
}

function round2(value: number) {
  return Math.round(value * 100) / 100
}

export function normalizeReportName(value: string) {
  return String(value || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
}

/** Durată înghețată pe raport: „2h 15m”, „1 h”, „30m”. Null dacă textul nu spune o durată. */
export function parseDurationHours(text: string | undefined | null): number | null {
  const raw = String(text ?? "").trim()
  if (!raw || raw === "-") return null
  const hoursAndMinutes = /(\d+)\s*h(?:\s*(\d+)\s*m)?/i.exec(raw)
  if (hoursAndMinutes) {
    const hours = Number(hoursAndMinutes[1])
    const minutes = hoursAndMinutes[2] ? Number(hoursAndMinutes[2]) : 0
    return round2(hours + minutes / 60)
  }
  const minutesOnly = /^(\d+)\s*m$/i.exec(raw)
  if (minutesOnly) return round2(Number(minutesOnly[1]) / 60)
  const decimal = /^(\d+(?:[.,]\d+)?)$/.exec(raw)
  if (decimal) return round2(Number(decimal[1].replace(",", ".")))
  return null
}

function isoFromRomanianDate(value: string | undefined): string | null {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(value || "").trim())
  if (!match) return null
  return `${match[3]}-${match[2]}-${match[1]}`
}

/** Ziua în care tehnicianul apare pe raport: sosirea, apoi data sosirii. */
export function reportCalendarDate(report: TechnicianReport): string | null {
  const fromInstant = isoFromRomanianDate(romanianWorkDate(report.timpSosire))
  if (fromInstant) return fromInstant
  const fromLabel = isoFromRomanianDate(report.dataSosire)
  if (fromLabel) return fromLabel
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(String(report.dataSosire || "").trim())
  return iso ? iso[1] : null
}

export function reportDurationHours(report: TechnicianReport): number {
  const frozen = parseDurationHours(report.raportSnapshot?.durataInterventie)
  if (frozen != null) return frozen
  const stored = parseDurationHours(report.durataInterventie)
  if (stored != null) return stored
  const start = Date.parse(String(report.timpSosire || ""))
  const end = Date.parse(String(report.raportSnapshot?.timpPlecare || report.timpPlecare || ""))
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    return round2((end - start) / 3_600_000)
  }
  return 0
}

/**
 * Fiecare tehnician de pe raport primește durata întreagă. Raportul se numără o dată,
 * în ziua sosirii, doar dacă luna cerută se potrivește.
 */
export function sumTechnicianReportHours(params: {
  monthKey: string
  names: string[]
  reports?: TechnicianReport[]
}): { hours: number; days: ReportHourLine[] } {
  const wanted = new Set(params.names.map(normalizeReportName).filter(Boolean))
  if (wanted.size === 0) return { hours: 0, days: [] }

  const seen = new Set<string>()
  const days: ReportHourLine[] = []
  let hours = 0

  for (const report of params.reports ?? []) {
    const id = String(report.id || "")
    if (id && seen.has(id)) continue
    const onReport = (report.tehnicieni ?? []).some((name) => wanted.has(normalizeReportName(name)))
    if (!onReport) continue
    if (id) seen.add(id)

    const date = reportCalendarDate(report)
    if (!date || !date.startsWith(`${params.monthKey}-`)) continue
    const duration = reportDurationHours(report)
    hours += duration
    days.push({
      date,
      hours: duration,
      source: duration > 0 ? "Raport" : "Raport fără durată",
    })
  }

  days.sort((a, b) => a.date.localeCompare(b.date) || a.source.localeCompare(b.source))
  return { hours: round2(hours), days }
}
