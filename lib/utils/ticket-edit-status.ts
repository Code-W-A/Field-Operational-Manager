import { WORK_STATUS } from "@/lib/utils/constants"

const names = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])

/**
 * The status of a ticket after the dispatcher edits it. `ticket` is the ticket as it is on the server now, not
 * as it was when the form was opened: a technician may have started it, or left it to be signed, in between.
 */
export function statusAfterEdit(
  ticket: { statusLucrare?: string; tehnicieni?: unknown },
  technicians: unknown,
): string {
  const status = String(ticket.statusLucrare || "")
  if ([WORK_STATUS.COMPLETED, WORK_STATUS.ARCHIVED, WORK_STATUS.NO_SIGNATURE, WORK_STATUS.CANCELED].includes(status)) return status
  const assigned = names(technicians)
  if (!assigned.length) return WORK_STATUS.LISTED
  // Started work stays started while somebody from its team is still on it.
  if (status === WORK_STATUS.IN_PROGRESS && names(ticket.tehnicieni).some((name) => assigned.includes(name))) return status
  return WORK_STATUS.ASSIGNED
}
