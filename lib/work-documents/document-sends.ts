import { toDateSafe } from "@/lib/utils/time-format"

export type DocumentKind = "offer" | "deviz"

/** One e-mail with the offer or the deviz of a ticket. */
export interface DocumentSend {
  at: string
  /** `sent`: the mail server took it. `pending`: it was started and nothing is known since. */
  status: "sent" | "failed" | "pending"
  to: string[]
  by: string | null
  /** The version it carried; missing in what was sent before it was recorded. */
  versionSavedAt: string | null
}

export interface DocumentSends {
  /** Newest first. */
  sends: DocumentSend[]
  /** False when the ticket counts more sends than were found: a version without one may still have been sent. */
  complete: boolean
}

const STATUS: Record<string, DocumentSend["status"]> = {
  sent: "sent", delivered: "sent", failed: "failed", bounced: "failed", queued: "pending",
}
/** Between starting an e-mail and marking the ticket. */
const SAME_SEND_MS = 2 * 60_000

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "")
const time = (value: unknown) => toDateSafe(value)?.getTime() || 0
const addresses = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : [])

const emailEvents = (kind: DocumentKind, events: any[]) => events.filter((event) => event?.type === (kind === "offer" ? "OFFER" : "DEVIZ"))
const lastEmail = (kind: DocumentKind, work: any) => (kind === "offer" ? work?.lastOfferEmail : work?.lastDevizEmail)

/** The users whose names `readSends` needs. */
export function sendActorIds(kind: DocumentKind, work: any, events: any[]): string[] {
  const ids = [...emailEvents(kind, events).map((event) => event.meta?.actorUserId), lastEmail(kind, work)?.issuer?.userId]
  return [...new Set(ids.map(text).filter(Boolean))]
}

/**
 * Puts together the e-mails recorded for a ticket and the last one marked on the ticket itself.
 * `recordedAt` is when the database made the record: `createdAt` was saved empty, `{}`, in all of them.
 */
export function readSends(kind: DocumentKind, work: any, events: any[], names: Record<string, string> = {}): DocumentSends {
  const found = emailEvents(kind, events).flatMap((event) => {
    const at = time(event.createdAt) || time(event.recordedAt)
    const status = STATUS[event.status]
    if (!at || !status) return []
    return [{
      at, status, to: addresses(event.to), messageId: text(event.messageId),
      actorId: text(event.meta?.actorUserId), versionSavedAt: text(event.meta?.versionSavedAt),
    }]
  })

  const last = lastEmail(kind, work)
  const lastAt = time(last?.sentAt)
  if (lastAt && STATUS[last.status] === "sent") {
    const messageId = text(last.messageId)
    const near = (send: (typeof found)[number]) => Math.abs(send.at - lastAt) <= SAME_SEND_MS
    const same = found.find((send) => messageId && send.messageId === messageId)
      || found.find((send) => send.status !== "failed" && (!messageId || !send.messageId) && near(send))
    const actorId = text(last.issuer?.userId)
    const versionSavedAt = text(last.offerVersionSavedAt)
    if (same) {
      same.status = "sent"
      same.actorId ||= actorId
      same.versionSavedAt ||= versionSavedAt
    } else {
      found.push({ at: lastAt, status: "sent", to: addresses(last.to), messageId, actorId, versionSavedAt })
    }
  }
  found.sort((a, b) => b.at - a.at)

  // Written on the ticket at every successful send, so they speak only of the last one.
  const preparedBy = text(work?.[`${kind}PreparedBy`])
  const sent = found.filter((send) => send.status === "sent")
  const expected = Math.max(Number(work?.[`${kind}SendCount`]) || 0, work?.[`${kind}PreparedAt`] ? 1 : 0)
  return {
    sends: found.map((send) => ({
      at: new Date(send.at).toISOString(),
      status: send.status,
      to: send.to,
      by: names[send.actorId] || (send === sent[0] && preparedBy !== "—" && preparedBy) || null,
      versionSavedAt: send.versionSavedAt || null,
    })),
    complete: sent.length >= expected,
  }
}

/**
 * The e-mails of each version, in the order of `versions`. The editors always send the last saved
 * version: where it was not recorded, it is the last one saved before the e-mail left.
 */
export function sendsByVersion(versions: Array<{ savedAt?: unknown }>, sends: DocumentSend[]) {
  const byVersion: DocumentSend[][] = versions.map(() => [])
  const other: DocumentSend[] = []
  const saved = versions.map((version) => time(version.savedAt))
  for (const send of sends) {
    let index = send.versionSavedAt ? versions.findIndex((version) => String(version.savedAt) === send.versionSavedAt) : -1
    if (index < 0) {
      const at = time(send.at)
      saved.forEach((savedAt, i) => { if (savedAt && savedAt <= at && (index < 0 || savedAt >= saved[index])) index = i })
    }
    ;(byVersion[index] || other).push(send)
  }
  return { byVersion, other }
}
