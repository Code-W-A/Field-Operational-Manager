"use client"

import { useEffect, useState } from "react"
import { doc, onSnapshot } from "firebase/firestore"
import { db } from "@/lib/firebase/config"

/** Changes each time the ticket is saved on the server, by anybody. Undefined until the first answer. */
export function useTicketVersion(workId: string): string | undefined {
  const [version, setVersion] = useState<{ workId: string; value: string }>()
  useEffect(() => onSnapshot(
    doc(db, "lucrari", workId),
    (snapshot) => {
      const work = snapshot.data()
      if (work) setVersion({ workId, value: JSON.stringify([work.updatedAt ?? null, work.statusLucrare ?? null, work.installation ?? null]) })
    },
    // The page stays as it was read; its own refresh button remains.
    (error) => console.warn("Actualizările tichetului nu pot fi urmărite:", error),
  ), [workId])
  return version?.workId === workId ? version.value : undefined
}
