type OfferEmailWork = {
  nrLucrare?: string
  numarRaport?: string
  echipament?: string
  locatie?: string
}

const clean = (value: string | undefined) => (value || "").replace(/\s+/g, " ").trim()

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!)
}

/** `reportUrl`: where the client opens the report of the ticket. Without a report, the number stays plain text. */
export function buildOfferEmailContent(work: OfferEmailWork, reportUrl?: string | null) {
  const number = clean(work.nrLucrare) || clean(work.numarRaport)
  const place = [clean(work.echipament), clean(work.locatie)]
  const label = [number, ...place].filter(Boolean).join(" — ")
  const subject = label ? `Ofertă pentru tichetul ${label}` : "Ofertă pentru tichet"
  const numberHtml = number && reportUrl
    ? `<a href="${escapeHtml(reportUrl)}" rel="noopener noreferrer" title="Deschide raportul tichetului" style="color:#0f56b3;text-decoration:underline">${escapeHtml(number)}</a>`
    : escapeHtml(number)
  const labelHtml = [numberHtml, ...place.map(escapeHtml)].filter(Boolean).join(" — ")

  return {
    subject,
    headingHtml: escapeHtml(subject),
    introductionHtml: `În vederea finalizării tichetului${labelHtml ? ` ${labelHtml}` : ""} am constatat că sunt necesare următoarele echipamente și servicii:`,
  }
}

const printed = (conditions: unknown): string[] =>
  (Array.isArray(conditions) ? conditions : []).filter((row): row is string => typeof row === "string" && !!row.trim()).map((row) => row.trim())

/** The same rows as under „Termeni și condiții” in the PDF of the offer. */
export function offerConditionsHtml(conditions: unknown): string {
  const rows = printed(conditions)
  if (!rows.length) return ""
  return `<div style="margin:14px 0;color:#0b1220">
      <p style="margin:0 0 4px;font-weight:600">Termeni și condiții:</p>
      <ul style="margin:0;padding-left:20px">${rows.map((row) => `<li style="margin:0 0 2px">${escapeHtml(row).replace(/\r?\n/g, "<br/>")}</li>`).join("")}</ul>
    </div>`
}

export function offerConditionsText(conditions: unknown): string {
  const rows = printed(conditions)
  return rows.length ? `Termeni și condiții:\n${rows.map((row) => `- ${row}`).join("\n")}` : ""
}
