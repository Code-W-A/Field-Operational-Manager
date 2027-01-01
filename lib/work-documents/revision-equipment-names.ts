type Named = Record<string, any> | null | undefined

const text = (value: unknown) => String(value ?? "").trim()
const list = (value: unknown): any[] => (Array.isArray(value) ? value : [])

/** The equipment a Revizie was made for. */
export function revisionEquipmentIds(work: Named): string[] {
  if (text(work?.tipLucrare).toLowerCase() !== "revizie") return []
  const chosen = list(work?.equipmentIds).map(text).filter(Boolean)
  const ids = chosen.length ? chosen : Object.keys(work?.revision?.equipmentStatus || {}).map(text).filter(Boolean)
  return [...new Set(ids)]
}

/**
 * Names for the ticket list. An id says nothing to a person: what has no name is only counted.
 * From the sheets already started, then the ticket's own copy of the client (often without
 * equipment), then the client as it is now, which is not read for finished tickets.
 */
export function revisionEquipmentNames(work: Named, client?: Named, sheets?: Named[]): string[] {
  const ids = revisionEquipmentIds(work)
  const names = new Map<string, string>()
  for (const sheet of sheets || []) {
    const name = text(sheet?.equipmentName || sheet?.name)
    if (name) names.set(text(sheet?.equipmentId || sheet?.id), name)
  }
  for (const source of [work?.clientInfo, client])
    for (const equipment of [...list(source?.echipamente), ...list(source?.locatii).flatMap((place) => list(place?.echipamente))]) {
      const name = text(equipment?.nume || equipment?.name || equipment?.model || equipment?.cod)
      if (!name) continue
      for (const key of [text(equipment.id), text(equipment.cod)]) if (key) names.set(key, name)
    }
  const known = ids.flatMap((id) => names.get(id) || [])
  const missing = ids.length - known.length
  if (!missing) return known
  if (!known.length) return [ids.length === 1 ? "1 echipament" : `${ids.length} echipamente`]
  return [...known, `încă ${missing}`]
}
