"use client"

import { useRef, type ChangeEvent, type Dispatch, type SetStateAction } from "react"
import { toast } from "@/hooks/use-toast"
import { getLucrareById, updateLucrare, type Lucrare } from "@/lib/firebase/firestore"

const MESSAGES = {
  descriere: { saved: "Nota internă a dispecerului a fost salvată.", failed: "Nu s-a putut salva nota internă a dispecerului." },
  comentariiOferta: { saved: "Comentariile ofertei au fost salvate.", failed: "Nu s-au putut salva comentariile." },
}
type Field = keyof typeof MESSAGES

/**
 * The texts typed straight into the ticket's page. They are saved on leaving their field, often by the very
 * click that closes the offer or the deviz, after which the page reads the ticket again: that must not put
 * the old text back over the one just typed.
 */
export function useTicketTexts(ticket: Lucrare | null, setTicket: Dispatch<SetStateAction<Lucrare | null>>) {
  const unsaved = useRef<Partial<Record<Field, string>>>({})
  const saves = useRef(0)

  async function save(field: Field) {
    if (!ticket?.id) return
    const text = ticket[field] || ""
    // The page is not blocked meanwhile: the click that leaves the field would find its button disabled.
    try {
      await updateLucrare(ticket.id, { [field]: text })
      toast({ title: "Actualizat", description: MESSAGES[field].saved })
    } catch (error) {
      console.error(MESSAGES[field].failed, error)
      toast({ title: "Eroare", description: MESSAGES[field].failed, variant: "destructive" })
    } finally {
      saves.current++
      if (unsaved.current[field] === text) delete unsaved.current[field]
    }
  }

  /** A ticket that has just come from the server, with what is still being typed or saved on this page. */
  const withTypedTexts = (read: Lucrare): Lucrare => ({ ...read, ...unsaved.current })

  /** The ticket as it is now, with what is still being typed or saved on this page. */
  async function readTicket(id: string): Promise<Lucrare | null> {
    const before = saves.current
    const read = await getLucrareById(id)
    // A text saved while reading may have been missed.
    return before === saves.current ? read && withTypedTexts(read) : readTicket(id)
  }

  const textField = (field: Field) => ({
    value: ticket?.[field] || "",
    onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
      const text = event.target.value
      unsaved.current[field] = text
      setTicket((now) => now && { ...now, [field]: text })
    },
    onBlur: () => void save(field),
  })

  return { textField, readTicket, withTypedTexts }
}
