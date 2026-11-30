const IDENTIFIER = /^[a-zA-Z0-9_-]{1,128}$/
const ACTIONS = new Set(["save", "sign", "stop", "close", "complete", "photo", "deletePhoto", "pdf"])

export function commandId(): string {
  const generated = randomUuid() || randomBytes() || timedFallback()
  return IDENTIFIER.test(generated) ? generated : "cmd_fallback"
}

function randomUuid(): string | null {
  if (typeof crypto === "undefined" || typeof crypto.randomUUID !== "function") return null
  try {
    const id = crypto.randomUUID()
    return IDENTIFIER.test(id) ? id : null
  } catch {
    return null
  }
}

function randomBytes(): string | null {
  if (typeof crypto === "undefined" || typeof crypto.getRandomValues !== "function") return null
  try {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    return IDENTIFIER.test(id) ? id : null
  } catch {
    return null
  }
}

function timedFallback(): string {
  return `cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
}

export function commandReference(): string {
  const compact = commandId().replace(/[^a-zA-Z0-9]/g, "").slice(-8).toUpperCase()
  return IDENTIFIER.test(compact) ? compact : "EROARE"
}

export type InstallationCommandFailure = {
  action: string
  workId: string
  sheetId?: string
  revision?: number
  state?: string
  requestIdIncluded: boolean
  message: string
  at: string
  reference: string
}

export function installationCommandFailure(
  input: Omit<InstallationCommandFailure, "at" | "reference" | "message" | "action" | "workId"> & {
    action: string
    workId: string
    message: string
  },
): InstallationCommandFailure {
  const sheetId = token(input.sheetId)
  const state = token(input.state)
  return {
    action: ACTIONS.has(input.action) ? input.action : "save",
    workId: token(input.workId) || "",
    ...(sheetId ? { sheetId } : {}),
    ...(Number.isFinite(input.revision) ? { revision: input.revision } : {}),
    ...(state ? { state } : {}),
    requestIdIncluded: input.requestIdIncluded === true,
    message: safeMessage(input.message),
    at: new Date().toISOString(),
    reference: commandReference(),
  }
}

function token(value: string | undefined): string | undefined {
  const trimmed = value?.trim() || ""
  return IDENTIFIER.test(trimmed) ? trimmed : undefined
}

function safeMessage(message: string): string {
  return message.replace(/data:[^\s]+/gi, "[omise]").replace(/[\r\n]+/g, " ").trim().slice(0, 300)
}

export function formatInstallationCommandReport(report: InstallationCommandFailure): string {
  return [
    "FOM — Detalii eroare",
    `Ref: ${report.reference}`,
    `Ora: ${report.at}`,
    `Acțiune: ${report.action}`,
    `Lucrare: ${report.workId}`,
    report.sheetId ? `Fișă: ${report.sheetId}` : "",
    report.revision !== undefined ? `Revizie: ${report.revision}` : "",
    report.state ? `Stare: ${report.state}` : "",
    `requestId: ${report.requestIdIncluded ? "inclus" : "lipsă"}`,
    `Mesaj: ${report.message}`,
  ].filter(Boolean).join("\n")
}
