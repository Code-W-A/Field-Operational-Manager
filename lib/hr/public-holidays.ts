import type { HrHoliday } from "@/lib/hr/types"

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Intrare din Nager.Date `PublicHolidays/{year}/RO`. Câmpurile extra sunt ignorate. */
export type NagerPublicHoliday = {
  date?: unknown
  localName?: unknown
  types?: unknown
}

function localName(raw: NagerPublicHoliday): string {
  return typeof raw.localName === "string" ? raw.localName.trim() : ""
}

/**
 * Păstrează sărbătorile publice din anul cerut.
 * Aceeași dată (ex. 1 iunie 2026: Ziua Copilului și Rusaliile) devine o singură zi,
 * cu denumirile unite în ordinea din sursă.
 */
export function mapPublicHolidays(payload: unknown, year: number): HrHoliday[] {
  if (!Array.isArray(payload)) return []
  const prefix = `${year}-`
  const labelsByDate = new Map<string, string[]>()

  for (const entry of payload) {
    if (!entry || typeof entry !== "object") continue
    const raw = entry as NagerPublicHoliday
    const date = typeof raw.date === "string" ? raw.date : ""
    if (!ISO_DATE.test(date) || !date.startsWith(prefix)) continue
    if (!Array.isArray(raw.types) || !raw.types.includes("Public")) continue

    const labels = labelsByDate.get(date) ?? []
    const name = localName(raw)
    if (name && !labels.includes(name)) labels.push(name)
    labelsByDate.set(date, labels)
  }

  return [...labelsByDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, labels]) => ({
      date,
      label: labels.length > 0 ? labels.join(" / ") : undefined,
    }))
}

/**
 * Zilele deja în draft rămân neschimbate. Zilele noi se adaugă și lista se sortează.
 */
export function mergeImportedHolidays(
  existing: HrHoliday[],
  imported: HrHoliday[],
): { items: HrHoliday[]; added: number } {
  const seen = new Set(existing.map((item) => item.date))
  const items = [...existing]
  let added = 0

  for (const item of imported) {
    if (!item?.date || !ISO_DATE.test(item.date) || seen.has(item.date)) continue
    seen.add(item.date)
    const label = typeof item.label === "string" ? item.label.trim() : ""
    items.push({ date: item.date, label: label || undefined })
    added += 1
  }

  items.sort((a, b) => a.date.localeCompare(b.date))
  return { items, added }
}

export type OfficialHolidayImportResult =
  | { status: "error"; description: string }
  | { status: "closed" }
  | { status: "empty"; description: string; items: HrHoliday[] }
  | { status: "imported"; description: string; items: HrHoliday[]; added: number }

const IMPORT_FAILED = "Nu am putut prelua sărbătorile din calendarul oficial."

/**
 * Decide ce face dialogul după răspunsul de import.
 * Nu salvează: întoarce doar draftul nou, sau nimic dacă dialogul s-a închis.
 */
export function resolveOfficialHolidayImport(input: {
  ok: boolean
  body: { items?: unknown; error?: unknown } | null
  open: boolean
  draft: HrHoliday[]
  year: number
}): OfficialHolidayImportResult {
  const items = input.body?.items
  if (!input.ok || !Array.isArray(items)) {
    const error = input.body?.error
    return { status: "error", description: typeof error === "string" && error.trim() ? error : IMPORT_FAILED }
  }
  if (!input.open) return { status: "closed" }

  const merged = mergeImportedHolidays(input.draft, items as HrHoliday[])
  if (merged.added === 0) {
    return {
      status: "empty",
      items: merged.items,
      description: `Toate zilele oficiale pentru ${input.year} sunt deja în listă.`,
    }
  }
  const noun = merged.added === 1 ? "zi" : "zile"
  return {
    status: "imported",
    items: merged.items,
    added: merged.added,
    description: `Am adăugat ${merged.added} ${noun} pentru ${input.year}. Verifică lista, apoi salvează.`,
  }
}
