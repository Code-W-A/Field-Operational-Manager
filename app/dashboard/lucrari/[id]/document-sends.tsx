"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { CheckCircle, HelpCircle, XCircle } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import type { DocumentKind, DocumentSend, DocumentSends } from "@/lib/work-documents/document-sends"

export interface DocumentSendsState extends DocumentSends {
  state: "loading" | "ready" | "error"
  reload: () => void
}

/** The e-mails with a ticket's offer or deviz, read again when `change` is another one. */
export function useDocumentSends(kind: DocumentKind, ticketId: string, enabled: boolean, change?: unknown): DocumentSendsState {
  const [read, setRead] = useState<DocumentSends & { state: DocumentSendsState["state"] }>({ state: "loading", sends: [], complete: false })
  const turn = useRef(0)

  const reload = useCallback(() => {
    const mine = ++turn.current
    const show = (next: typeof read) => { if (mine === turn.current) setRead(next) }
    // What was read before a send would still call the version unsent.
    show({ state: "loading", sends: [], complete: false })
    void fetch(`/api/lucrari/${encodeURIComponent(ticketId)}/document-sends?kind=${kind}`, { cache: "no-store" })
      .then(async (response) => {
        const found = response.ok ? await response.json() : null
        if (!Array.isArray(found?.sends)) throw new Error("Răspuns invalid")
        show({ state: "ready", sends: found.sends, complete: found.complete === true })
      })
      .catch(() => show({ state: "error", sends: [], complete: false }))
  }, [kind, ticketId])

  useEffect(() => {
    if (!enabled) return
    reload()
    return () => { turn.current++ }
  }, [enabled, reload, change])

  // Closed and opened again, what was read before is no longer sure.
  return enabled ? { ...read, reload } : { state: "loading", sends: [], complete: false, reload }
}

const LOOK = {
  sent: { icon: CheckCircle, color: "bg-green-100 text-green-800 hover:bg-green-100", label: { offer: "Trimisă", deviz: "Trimis" } },
  failed: { icon: XCircle, color: "bg-red-100 text-red-800 hover:bg-red-100", label: { offer: "Trimitere eșuată", deviz: "Trimitere eșuată" } },
  pending: { icon: HelpCircle, color: "bg-amber-100 text-amber-900 hover:bg-amber-100", label: { offer: "Trimitere neconfirmată", deviz: "Trimitere neconfirmată" } },
}

const localTime = (at: string) => new Date(at).toLocaleString("ro-RO", { dateStyle: "short", timeStyle: "short" })

/** Whether a version left by e-mail: when, sent by whom and to whom. */
export function VersionSends({ kind, from, sends, formatAt = localTime }: {
  kind: DocumentKind
  from: DocumentSendsState
  sends: DocumentSend[]
  formatAt?: (at: string) => string
}) {
  if (from.state === "error") return null
  if (from.state === "loading") return <div className="mt-1.5 text-xs leading-5 text-muted-foreground">Se verifică trimiterea...</div>
  if (!sends.length) {
    return from.complete
      ? <div className="mt-1.5 flex"><Badge variant="secondary" className="font-medium">{kind === "offer" ? "Netrimisă" : "Netrimis"}</Badge></div>
      : <div className="mt-1.5 text-xs leading-5 text-muted-foreground">Fără date despre trimitere</div>
  }
  return (
    <ul className="mt-1.5 space-y-1">
      {sends.map((send, index) => {
        const look = LOOK[send.status]
        return (
          <li key={`${send.at}-${index}`} className="text-xs leading-5 [overflow-wrap:anywhere]">
            <Badge variant="secondary" className={cn("mr-1.5 gap-1 whitespace-nowrap align-middle font-medium", look.color)}>
              <look.icon aria-hidden className="h-3.5 w-3.5" /> {look.label[kind]}
            </Badge>
            {formatAt(send.at)}{send.by ? ` de ${send.by}` : ", expeditor neînregistrat"}{send.to.length > 0 && `, către ${send.to.join(", ")}`}
          </li>
        )
      })}
    </ul>
  )
}

/** Shown once for all the versions, when nothing can be said about any of them. */
export function SendsUnavailable({ from }: { from: DocumentSendsState }) {
  if (from.state !== "error") return null
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-2 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
      Nu s-a putut verifica trimiterea.
      <button type="button" className="underline underline-offset-2" onClick={from.reload}>Reîncearcă</button>
    </div>
  )
}

/** E-mails older than every version kept on the ticket. */
export function OtherSends({ kind, from, sends, formatAt }: Parameters<typeof VersionSends>[0]) {
  if (from.state !== "ready" || !sends.length) return null
  return (
    <div className="rounded border bg-white p-3 text-sm">
      <div className="text-xs text-muted-foreground">Trimiteri dinaintea versiunilor păstrate</div>
      <VersionSends kind={kind} from={from} sends={sends} formatAt={formatAt} />
    </div>
  )
}
