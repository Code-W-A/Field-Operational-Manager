"use client"

import { useEffect, useState } from "react"
import { toast } from "@/hooks/use-toast"
import { sameContent } from "@/lib/work-documents/shared"

type Kept<T> = { versions: number; content: T }

function readKept<T>(key: string): Kept<T> | null {
  try {
    // The offer used to leave here a copy of the rows of every ticket looked at, whether typed or not.
    for (const name of Object.keys(localStorage)) if (name.startsWith("offerDraft:")) localStorage.removeItem(name)
    return JSON.parse(localStorage.getItem(key) || "null")
  } catch {
    return null
  }
}

function keep(key: string, value: Kept<object> | null) {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value))
    else localStorage.removeItem(key)
  } catch {}
}

/**
 * What can be changed in a ticket's offer or deviz: as saved on the ticket and, over it, as typed since.
 * What is typed stays in this browser until it is saved or given up, so neither closing the window nor
 * leaving the ticket loses it. A version saved meanwhile by somebody else comes first.
 */
export function useDocumentDraft<T extends object>(kind: "offer" | "deviz", ticketId: string, empty: T) {
  const [saved, setSaved] = useState<(Kept<T> & { key: string }) | null>(null)
  const [typed, setTyped] = useState<T | null>(null)
  const unsaved = !!saved && !!typed && !sameContent(typed, saved.content)

  useEffect(() => {
    if (saved && typed) keep(saved.key, unsaved ? { versions: saved.versions, content: typed } : null)
  }, [saved, typed, unsaved])

  return {
    content: typed ?? saved?.content ?? empty,
    /** Before the ticket is read, nothing can be typed over it. */
    ready: !!saved,
    unsaved,

    /** Takes what is on the ticket. True if what was typed over this same version is back on the screen. */
    read(content: T, versions: number) {
      const key = `documentDraft:${kind}:${ticketId}`
      const kept = readKept<T>(key)
      const found = !!kept && kept.versions === versions
      if (kept && !found) {
        keep(key, null)
        toast({ title: "S-a salvat o versiune mai nouă", description: "Modificările nesalvate de pe acest dispozitiv nu se mai aplică." })
      }
      setSaved({ key, versions, content })
      setTyped(found ? { ...content, ...kept.content } : null)
      return found
    },

    edit(change: Partial<T>) {
      setTyped((now) => ({ ...(now ?? saved?.content ?? empty), ...change }))
    },

    /** This part is now both on the ticket and on the screen. `versions`: how many are saved, if it changed. */
    store(change: Partial<T>, versions?: number) {
      setSaved((now) => now && { ...now, versions: versions ?? now.versions, content: { ...now.content, ...change } })
      setTyped((now) => now && { ...now, ...change })
    },

    discard() {
      if (saved) keep(saved.key, null)
      setTyped(null)
    },
  }
}
