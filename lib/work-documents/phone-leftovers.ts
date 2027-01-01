/**
 * What a technician filled in on the phone and could no longer send from the ticket: it was
 * withdrawn, finished by a colleague, its equipment was changed... The app sends it to the office
 * by itself; the dispatcher reads it on the ticket page. It never enters the report.
 */
export type PhoneLeftover = {
  form: "intervention" | "revision" | "installation" | "completion"
  technicianId: string
  technicianName: string
  /** When the technician last changed it, on the phone. */
  savedAt: string
  receivedAt: string
  /** Why it could not be sent from its ticket: a code, so that the wording stays here. */
  reason: string
  equipment: string
  entries: { label: string; value: string }[]
  photos: { id: string; name: string; url: string; path: string }[]
}

const FORMS: Record<string, string> = {
  intervention: "Raport",
  revision: "Fișă revizie",
  installation: "Fișă zilnică",
  completion: "Proces-verbal",
}
const REASONS: Record<string, string> = {
  gone: "tichetul nu mai era pe lista tehnicianului",
  report: "raportul tichetului era deja finalizat",
  completion: "procesul-verbal era deja făcut",
  "sheet-closed": "fișa zilnică era deja închisă",
  "sheet-gone": "fișa zilnică nu mai era pe tichet",
  locked: "tichetul nu mai permitea modificări",
  equipment: "echipamentul nu mai era pe tichet",
  changed: "tichetul fusese schimbat de dispecer",
}

/** Which form of the ticket it was: «Fișă revizie · Barieră auto». */
export const leftoverForm = ({ form, equipment }: Pick<PhoneLeftover, "form" | "equipment">) =>
  [FORMS[form] || "Formular", equipment].filter(Boolean).join(" · ")

export const leftoverReason = (reason: string) =>
  `Nu a intrat în raport: ${REASONS[reason] || "tichetul nu mai putea fi completat pe telefon"}.`

export const leftoverHeading = ({ technicianName, savedAt }: Pick<PhoneLeftover, "technicianName" | "savedAt">) => {
  const at = new Date(savedAt)
  return [
    `Completat pe telefon de ${technicianName || "tehnician"}`,
    ...(Number.isNaN(at.getTime())
      ? []
      : [at.toLocaleString("ro-RO", {
          day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
          timeZone: "Europe/Bucharest",
        })]),
  ].join(", ")
}

/** The ones of a ticket, the latest first. */
export function phoneLeftovers(work: unknown): (PhoneLeftover & { id: string })[] {
  const held = (work as { phoneLeftovers?: Record<string, PhoneLeftover> } | null | undefined)?.phoneLeftovers
  if (!held || typeof held !== "object") return []
  return Object.entries(held)
    .flatMap(([id, one]) => (one && typeof one === "object" ? [{ ...one, id, entries: one.entries || [], photos: one.photos || [] }] : []))
    .sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)) || a.id.localeCompare(b.id))
}

/** Everything as one text, for «Loguri»: where it goes when its ticket was deleted. */
export const leftoverText = (one: PhoneLeftover) =>
  [
    `${leftoverHeading(one)} (${leftoverForm(one)})`,
    ...one.entries.map(({ label, value }) => `${label}: ${value}`),
    ...(one.photos.length ? [`Fotografii: ${one.photos.map((photo) => photo.url).join(" ")}`] : []),
  ].join(";\n")
