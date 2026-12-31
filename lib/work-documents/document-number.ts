import type { DocumentKind } from "./document-sends"

const withHash = (value: unknown) => {
  const number = String(value || "").trim().replace(/^#\s*/, "")
  return number && `#${number}`
}

/** «#002638»: the number a ticket is known by. Its internal id means nothing to anybody: without a number, it is empty. */
export function ticketNumber(ticket: { nrLucrare?: unknown; numarRaport?: unknown } | null | undefined): string {
  return withHash(ticket?.nrLucrare || ticket?.numarRaport)
}

/** «OF1», «DEV2». */
export function versionLabel(kind: DocumentKind, version: number): string {
  return `${kind === "offer" ? "OF" : "DEV"}${version}`
}

/** «#002638-OF1»: the same in the header of the document, in the name of its file and on the e-mail attachment. */
export function commercialNumber(kind: DocumentKind, number: unknown, version?: number): string {
  return [withHash(number), version && version > 0 ? versionLabel(kind, version) : ""].filter(Boolean).join("-")
}

/**
 * The number of a saved version: its place in the history, which is only ever added to. However many times it is sent,
 * it stays the same. Tickets older than the history have only the count of their sends.
 */
export function savedVersionNumber(kind: DocumentKind, ticket: any, savedAt?: unknown): number {
  const versions: Array<{ savedAt?: unknown }> = ticket?.[`${kind}Versions`] || []
  if (!versions.length) return Math.max(1, Number(ticket?.[`${kind}SendCount`]) || 0)
  const found = savedAt ? versions.findIndex((version) => String(version?.savedAt) === String(savedAt)) : -1
  return found < 0 ? versions.length : found + 1
}

/**
 * The version a CRM offer gets when it is issued: that of its draft or, without one, the next. `offers`: as the server
 * lists them, newest first.
 */
export function issuedOfferVersion(offers: Array<{ id: string; version: number }>, draftId?: string | null): number {
  const draft = offers.find((offer) => offer.id === draftId)
  return Math.max(1, draft ? draft.version : (offers[0]?.version || 0) + 1)
}

/**
 * What an editor has on the screen: the version saved at `savedAt` or, once something is changed, the one it would
 * become when saved.
 */
export function versionOnScreen(kind: DocumentKind, ticket: any, savedAt: unknown, changed: boolean): { saved: boolean; number: number } {
  const versions = ticket?.[`${kind}Versions`]?.length || 0
  const saved = !changed && (versions > 0 || Number(ticket?.[`${kind}SendCount`]) > 0)
  return { saved, number: saved ? savedVersionNumber(kind, ticket, savedAt) : versions + 1 }
}
