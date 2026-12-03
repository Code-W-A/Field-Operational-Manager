type ExtraLog = {
  type?: string
  startTime?: number
  endTime?: number
  minutesEligible?: number
}

/**
 * Închide traseele rămase deschise la depontarea automată.
 * `nowMs` este ora cronului, nu ora de program scrisă pe sesiune.
 * Regulile sunt aceleași cu `finalizeOpenExtraTimeLogs` din client.
 */
export function closeOpenExtraTimeLogs<T extends ExtraLog>(params: {
  logs: T[] | null | undefined
  nowMs: number
  programLucruStart?: string
  programLucruEnd?: string
  timeOnSameDay: (ts: number, hhmm: string | undefined, fallback: { h: number; m: number }) => number
}): T[] | undefined {
  const current = params.logs
  if (!current?.length) return undefined

  let changed = false
  const updated = current.map((log) => {
    if (!log || log.endTime) return log
    const start = Number(log.startTime)
    if (!Number.isFinite(start)) return log
    changed = true
    if (log.type === "to_client") {
      const eightAm = params.timeOnSameDay(start, "08:00", { h: 8, m: 0 })
      const programStart = params.timeOnSameDay(start, params.programLucruStart ?? "08:00", { h: 8, m: 0 })
      const effectiveEnd = Math.min(params.nowMs, Math.min(eightAm, programStart))
      return {
        ...log,
        endTime: effectiveEnd,
        minutesEligible: Math.max(0, Math.floor((effectiveEnd - start) / 60000)),
      }
    }
    if (log.type === "to_home") {
      const programEnd = params.timeOnSameDay(start, params.programLucruEnd ?? "16:30", { h: 16, m: 30 })
      const effectiveEnd = Math.min(params.nowMs, start + 60 * 60 * 1000, programEnd + 60 * 60 * 1000)
      const elapsed = Math.floor((effectiveEnd - start) / 60000)
      return {
        ...log,
        endTime: effectiveEnd,
        minutesEligible: Math.max(0, Math.min(60, elapsed)),
      }
    }
    return log
  })

  return changed ? updated : undefined
}
