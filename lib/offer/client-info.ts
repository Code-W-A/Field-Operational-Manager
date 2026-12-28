/** What the client may write when accepting an offer, for example a purchase order number. */
export const CLIENT_INFO_LABEL = "Informații suplimentare de la client"
export const CLIENT_INFO_MAX_LENGTH = 1000

export function normalizeClientInfo(value: unknown): string {
  if (typeof value !== "string") return ""
  return value.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, CLIENT_INFO_MAX_LENGTH).trim()
}
