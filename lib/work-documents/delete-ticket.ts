import { isInstallationV1 } from "@/packages/fom-domain/installation"

/** What the admin is asked before a ticket is deleted: it says what goes with it and what stays. */
export function ticketDeleteQuestion(work: { tipLucrare?: string } | null | undefined): string {
  const question = "Sigur doriți să ștergeți acest tichet?"
  if (isInstallationV1(work)) return `${question} Sesiunile active vor fi eliberate. Fișele și fișierele asociate rămân păstrate.`
  if (work?.tipLucrare === "Revizie") return `${question} Fișele lui de revizie se șterg odată cu el și nu mai pot fi recuperate.`
  return question
}

/** Why a ticket was not deleted. The server's refusals are already written for the user. */
export function ticketDeleteError(error: unknown): string {
  const { code, name, message } = (error || {}) as { code?: string; name?: string; message?: string }
  if (code === "permission-denied") return "Nu aveți dreptul să ștergeți acest tichet."
  // Without a connection Firestore says «unavailable»; `fetch` throws a TypeError, worded by each browser.
  if (code === "unavailable" || (name === "TypeError" && /fetch|network|load failed/i.test(message || "")))
    return "Nu există conexiune la internet. Tichetul nu a fost șters."
  return !code && name === "Error" && message ? message : "Tichetul nu a fost șters. Încercați din nou."
}
