import { TechnicianError } from "@/lib/technician/errors"

/** A client-side error report from the FOM mobile app, normalized before it is stored. */
export type SupportReportDoc = {
  reference: string
  at: string
  action: string
  code: string
  category: string
  phase: string
  lastSuccess: string | null
  durationMs: number
  message: string
  technical: string
  fingerprint: string
  details: Record<string, string | number | boolean | null>
  steps: { stage: string; durationMs: number; ok: boolean; startedAfterMs?: number }[]
}

export const SUPPORT_REPORT_MAX_BYTES = 20_000
const ID = /^[a-zA-Z0-9_.:-]{1,80}$/
const KEY = /^[a-zA-Z0-9_.]{1,60}$/

const bad = (message: string): never => {
  throw new TechnicianError(message, 400)
}
const text = (value: unknown, max: number, fallback = ""): string =>
  typeof value === "string" ? value.trim().slice(0, max) : fallback
const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(value, 1e10)) : 0

/** Parses the raw request body, refusing oversized payloads before they are parsed. */
export function parseSupportReportBody(raw: string): SupportReportDoc {
  if (raw.length > SUPPORT_REPORT_MAX_BYTES) bad("Raportul este prea mare.")
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return bad("Raport invalid.")
  }
  const a = (body as { attempt?: Record<string, unknown> } | null)?.attempt
  if (!a || typeof a !== "object" || Array.isArray(a)) return bad("Raport invalid.")
  const reference = typeof a.reference === "string" && ID.test(a.reference) ? a.reference : ""
  if (!reference) return bad("Referința raportului este invalidă.")
  const at = typeof a.at === "string" && !Number.isNaN(Date.parse(a.at)) ? new Date(a.at).toISOString() : ""
  if (!at) return bad("Momentul raportului este invalid.")

  const details: SupportReportDoc["details"] = {}
  const rawDetails = a.details && typeof a.details === "object" && !Array.isArray(a.details) ? a.details : {}
  for (const [key, value] of Object.entries(rawDetails).slice(0, 80)) {
    if (!KEY.test(key)) continue
    if (typeof value === "string") details[key] = value.slice(0, 300)
    else if (typeof value === "number" && Number.isFinite(value)) details[key] = value
    else if (typeof value === "boolean" || value === null) details[key] = value
  }
  const steps = (Array.isArray(a.steps) ? a.steps : []).slice(-24).flatMap((s) => {
    const step = s as Record<string, unknown> | null
    if (!step || typeof step !== "object" || typeof step.stage !== "string") return []
    return [
      {
        stage: text(step.stage, 80),
        durationMs: num(step.durationMs),
        ok: step.ok === true,
        ...(typeof step.startedAfterMs === "number" ? { startedAfterMs: num(step.startedAfterMs) } : {}),
      },
    ]
  })
  return {
    reference,
    at,
    action: text(a.action, 80),
    code: text(a.code, 80, "UNKNOWN_ERROR"),
    category: text(a.category, 80, "unclassified"),
    phase: text(a.phase, 120),
    lastSuccess: text(a.lastSuccess, 120) || null,
    durationMs: num(a.durationMs),
    message: text(a.message, 400),
    technical: text(a.technical, 400),
    fingerprint: text(a.fingerprint, 16),
    details,
    steps,
  }
}

type Db = { doc(path: string): { set(data: unknown): Promise<unknown> } }

/** One document per (user, reference): a retried upload overwrites itself instead of duplicating. */
export async function storeSupportReport(
  db: Db,
  uid: string,
  report: SupportReportDoc,
  receivedAt: unknown,
) {
  const id = `${uid}_${report.reference}`
  await db.doc(`mobileErrorReports/${id}`).set({ uid, receivedAt, report })
  return id
}
