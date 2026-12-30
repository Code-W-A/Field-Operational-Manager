type RevisionWork = { tipLucrare?: unknown; equipmentIds?: unknown; revision?: { equipmentStatus?: Record<string, unknown> } | null }

/** How many of a revision's equipments are done. Null when it is not a revision, or nobody has started it. */
export function revisionProgress(work: RevisionWork | null | undefined): { done: number; total: number } | null {
  if (String(work?.tipLucrare ?? "").toLowerCase() !== "revizie") return null
  const status = work?.revision?.equipmentStatus || {}
  const listed = Array.isArray(work?.equipmentIds) ? work.equipmentIds.map(String).filter(Boolean) : []
  const ids = [...new Set(listed.length ? listed : Object.keys(status))]
  if (!ids.some((id) => status[id] === "done" || status[id] === "in_progress")) return null
  return { done: ids.filter((id) => status[id] === "done").length, total: ids.length }
}
