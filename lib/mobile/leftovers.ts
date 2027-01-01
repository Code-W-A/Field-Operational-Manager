import { createHash } from "node:crypto"
import { FieldValue, type DocumentReference, type Firestore } from "firebase-admin/firestore"
import type { Actor, RecordData } from "@/packages/fom-domain"
import { draftIdentity } from "@/packages/fom-domain/ticket-drafts"
import { TechnicianError } from "@/lib/technician/errors"
import { leftoverText, type PhoneLeftover } from "@/lib/work-documents/phone-leftovers"

/**
 * What was left on a technician's phone when its ticket could no longer take it. Kept on the
 * ticket, apart from the report and without changing the ticket's version, so a colleague working
 * on it is not disturbed; if the ticket was deleted, in «Loguri». Additive: older apps never call.
 */
type LeftoverEntry = {
  field: string
  label: string
  value: string
  /** The value as the ticket stores it, where that is not the text shown. */
  raw?: unknown
}
export type LeftoverForm = {
  key: string
  savedAt: string
  reason: string
  ticket: { number: string; client: string; type: string; equipment: string }
  entries: LeftoverEntry[]
  photos: string[]
}

export const LEFTOVER_MAX_BYTES = 400_000
/** The document of a ticket holds 1 MB in all: past this, what arrives goes to «Loguri». */
const TICKET_ROOM = 400_000
const MAX_ENTRIES = 400
const MAX_PHOTOS = 40
const MAX_VALUE = 12_000
const PHOTO_PURPOSES = ["photo", "installation", "leftover"]
/** A photo sent only for this keeps its own id, with this ending. */
const LEFTOVER_PHOTO = /_rest$/

const bad = (message: string): never => {
  throw new TechnicianError(message, 400)
}
const text = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value).trim() : "")
const list = (value: unknown): any[] => (Array.isArray(value) ? value : [])
const digest = (value: string) => createHash("sha256").update(value).digest("hex")

/** Parses the raw request body. What is over a limit is refused, never cut: the phone keeps its copy. */
export function parseLeftoverBody(raw: string, now = Date.now()): LeftoverForm {
  if (raw.length > LEFTOVER_MAX_BYTES) bad("Completarea este prea mare.")
  let body: any
  try {
    body = JSON.parse(raw)
  } catch {
    return bad("Completare invalidă.")
  }
  const form = body?.form
  if (!form || typeof form !== "object" || Array.isArray(form)) return bad("Completare invalidă.")
  if (typeof form.key !== "string" || !draftIdentity(form.key)) bad("Formular invalid.")
  const at = typeof form.savedAt === "string" ? Date.parse(form.savedAt) : NaN
  if (Number.isNaN(at)) bad("Momentul completării este invalid.")
  if (!Array.isArray(form.entries) || form.entries.length > MAX_ENTRIES) bad("Completare invalidă.")
  if (!Array.isArray(form.photos) || form.photos.length > MAX_PHOTOS) bad("Fotografii invalide.")
  const entries = form.entries.map((entry: any): LeftoverEntry => {
    const field = text(entry?.field), label = text(entry?.label), value = text(entry?.value)
    if (!field || !label || !value || field.length > 200 || label.length > 1_000 || value.length > MAX_VALUE)
      bad("Completare invalidă.")
    return { field, label, value, ...(entry.raw === undefined ? {} : { raw: entry.raw }) }
  })
  const photos: string[] = [...new Set<string>(form.photos.map((photo: any) => text(photo?.id)))]
  if (photos.some((id) => !/^[\w-]{8,120}$/.test(id))) bad("Fotografii invalide.")
  if (!entries.length && !photos.length) bad("Completare goală.")
  const label = (value: unknown) => text(value).slice(0, 300)
  return {
    key: form.key,
    // The phone's clock may be ahead.
    savedAt: new Date(Math.min(at, now)).toISOString(),
    reason: /^[a-z-]{1,40}$/.test(text(form.reason)) ? text(form.reason) : "",
    ticket: {
      number: label(form.ticket?.number), client: label(form.ticket?.client),
      type: label(form.ticket?.type), equipment: label(form.ticket?.equipment),
    },
    entries,
    photos,
  }
}

// Compared as the ticket stores them (it drops other fields and fills in the unit).
const products = (value: unknown) =>
  JSON.stringify(list(value).map((p) => [text(p?.name), text(p?.um) || "buc", Number(p?.quantity) || 0, Number(p?.price) || 0]))

/**
 * What the ticket still lacks of a form. The phone may not know: the answer to its own save was
 * lost, or the ticket is gone from its list, saved exactly as it was filled in here.
 */
export function missingFromTicket(form: Pick<LeftoverForm, "entries" | "photos">, held: RecordData) {
  const points = new Map<string, any>(
    list(held.sections).flatMap((section) => list(section?.items)).map((item) => [String(item?.id), item]),
  )
  const has = ({ field, value, raw }: LeftoverEntry) => {
    const own = raw === undefined ? value : raw
    if (field === "products") return products(own) === products(held.products)
    if (field === "points")
      return !!own && typeof own === "object" &&
        Object.entries(own).every(([id, state]) => text(points.get(id)?.state) === text(state))
    if (field.startsWith("point:")) {
      const point = points.get(field.slice("point:".length))
      return !!point && text(point.obs) === text(own)
    }
    // The client signed the document that is on the ticket: nothing to ask of them again.
    if (field === "beneficiarySignature")
      return !!(held.semnaturaBeneficiar || held.beneficiarySignature || held.documentSnapshot?.beneficiarySignature)
    if (typeof own === "boolean") return held[field] === own
    return text(held[field]) === text(own)
  }
  const photos = new Set([...list(held.photos), ...list(held.imaginiDefecte)].map((photo) => photo?.id))
  return {
    entries: form.entries.filter((entry) => !has(entry)),
    photos: form.photos.filter((id) => !photos.has(id) && !photos.has(id.replace(LEFTOVER_PHOTO, ""))),
  }
}

/** One place per technician and form: what is sent again replaces itself. */
export const leftoverId = (uid: string, key: string) => digest(`${uid}:${key}`).slice(0, 24)

/** The ticket as a phone receives it: what others left on their phones is for the office. */
export function withoutLeftovers<T extends RecordData>(work: T): T {
  const { phoneLeftovers: _held, ...rest } = work
  return rest as T
}

/** The form reached the ticket after all (given back to the technician): it is no longer left out. */
export function leftoverArrived(work: RecordData, uid: string, key: string): RecordData {
  const id = leftoverId(uid, key)
  return work.phoneLeftovers?.[id] ? { [`phoneLeftovers.${id}`]: FieldValue.delete() } : {}
}

/** The form that a phone command brings to the ticket. */
export function leftoverKey(action: string, workId: string, payload: RecordData): string | null {
  if (action === "revision.save") return `${workId}:revision:${payload.equipmentId}`
  if (["intervention.save", "report.later", "report.finalize"].includes(action)) return workId
  if (action !== "installation") return null
  if (payload.action === "complete") return `${workId}:completion`
  return ["save", "close", "stop"].includes(payload.action) ? `${workId}:sheet:${payload.sheetId}` : null
}

/** What was sent is on the ticket, in «Loguri», or was already there: every way the phone is done with it. */
export async function storeLeftover(db: Firestore, actor: Actor, form: LeftoverForm, now = new Date()) {
  const { workId, targetId, kind } = draftIdentity(form.key)!
  const workRef = db.collection("lucrari").doc(workId)
  const targetRef: DocumentReference | null =
    kind === "revision" ? workRef.collection("revisions").doc(targetId)
      : kind === "installation" ? workRef.collection("installationSheets").doc(targetId)
        : null
  return db.runTransaction(async (tx): Promise<"ticket" | "log" | "none"> => {
    const work = (await tx.get(workRef)).data()
    const target = work && targetRef ? (await tx.get(targetRef)).data() : undefined
    const files = await Promise.all(
      form.photos.map(async (id) => ({ id, file: (await tx.get(db.collection("mobileFiles").doc(`${actor.uid}_${id}`))).data() })),
    )
    if (files.some(({ file }) => file?.status !== "ready" || file.workId !== workId || !PHOTO_PURPOSES.includes(file.purpose)))
      throw new TechnicianError("Fotografia nu a ajuns întreagă la server.", 409)
    const held = !work ? {} : targetRef ? target || {} : kind === "completion" ? work.installation?.completion?.documentSnapshot || {} : work
    const missing = missingFromTicket(form, held)
    if (!missing.entries.length && !missing.photos.length) return "none"

    const id = leftoverId(actor.uid, form.key)
    const content = {
      form: kind,
      technicianId: actor.uid,
      technicianName: actor.displayName,
      savedAt: form.savedAt,
      reason: form.reason,
      equipment: form.ticket.equipment,
      entries: missing.entries.map(({ label, value }) => ({ label, value })),
      photos: missing.photos.map((photoId) => {
        const file = files.find((one) => one.id === photoId)!.file!
        return { id: photoId, name: String(file.name || ""), url: String(file.url), path: String(file.path) }
      }),
    }
    const mark = digest(JSON.stringify(content)).slice(0, 16)
    const leftover: PhoneLeftover = { ...content, receivedAt: now.toISOString() }
    const others = { ...work?.phoneLeftovers }
    delete others[id]
    if (!work || JSON.stringify(others).length + JSON.stringify(leftover).length > TICKET_ROOM) {
      const ticket = work || form.ticket
      tx.set(db.collection("logs").doc(`leftover_${id}_${mark}`), {
        timestamp: FieldValue.serverTimestamp(),
        utilizator: actor.displayName,
        utilizatorId: actor.uid,
        actiune: work ? "Completare rămasă pe telefon" : "Completare rămasă pe telefon, tichet șters",
        detalii: leftoverText(leftover),
        tip: "Informație",
        categorie: "Tehnician",
        lucrareId: workId,
        nrLucrare: text(work ? work.nrLucrare || work.numarRaport : form.ticket.number),
        client: text(ticket.client),
      })
      return "log"
    }
    const before = work.phoneLeftovers?.[id]
    // The same form once more: its answer was lost.
    if (before && digest(JSON.stringify({
      form: before.form, technicianId: before.technicianId, technicianName: before.technicianName,
      savedAt: before.savedAt, reason: before.reason, equipment: before.equipment,
      entries: list(before.entries).map(({ label, value }) => ({ label, value })),
      photos: list(before.photos).map(({ id, name, url, path }) => ({ id, name, url, path })),
    })).slice(0, 16) === mark) return "ticket"
    tx.update(workRef, { [`phoneLeftovers.${id}`]: leftover })
    // The office's bell. The ticket's own unread mark is also the technicians': it stays as it is.
    tx.set(db.collection("work_modifications").doc(`leftover_${workId}_${id}_${mark}`), {
      lucrareId: workId,
      lucrareTitle: [text(work.client), text(work.locatie)].filter(Boolean).join(" - ") || "Lucrare necunoscută",
      modificationType: "details",
      description: "Date rămase în afara raportului, completate pe telefon",
      modifiedBy: actor.uid,
      modifiedByName: actor.displayName,
      priority: "high",
      tipLucrare: text(work.tipLucrare),
      statusLucrare: text(work.statusLucrare),
      modifiedAt: FieldValue.serverTimestamp(),
      createdAt: FieldValue.serverTimestamp(),
      read: false,
    })
    return "ticket"
  })
}
