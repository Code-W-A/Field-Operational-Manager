import { Timestamp } from "firebase/firestore"

/** When the e-mail records saved with an empty time, `{}`, were made. Only the server can see it. */
export async function readMissingEmailTimes(): Promise<Record<string, string>> {
  const response = await fetch("/api/email/event-times", { cache: "no-store" })
  const found = response.ok ? await response.json() : null
  if (!found?.times) throw new Error("Datele e-mailurilor nu au putut fi citite.")
  return found.times
}

/** The records with their real time, newest first; those whose time is not known come last. */
export function withEmailTimes<T extends { id?: string; createdAt?: any }>(events: T[], times: Record<string, string>): T[] {
  const millis = (event: T) => (typeof event.createdAt?.toMillis === "function" ? event.createdAt.toMillis() : 0)
  return events
    .map((event) => {
      const at = millis(event) ? null : times[event.id || ""]
      return at ? { ...event, createdAt: Timestamp.fromDate(new Date(at)) } : event
    })
    .sort((a, b) => millis(b) - millis(a))
}
