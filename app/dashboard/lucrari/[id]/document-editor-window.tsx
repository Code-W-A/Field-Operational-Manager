"use client"

import { useRef, useState, type ReactNode } from "react"
import { CheckCircle, Download, XCircle } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { useFloatingDialog } from "@/components/ui/floating-dialog"
import type { ProductItem } from "@/components/product-table-form"
import { toast } from "@/hooks/use-toast"
import { cn } from "@/lib/utils"
import { versionLabel } from "@/lib/work-documents/document-number"
import { sendsByVersion, type DocumentKind } from "@/lib/work-documents/document-sends"
import { discountPercent } from "@/lib/work-documents/shared"
import { OtherSends, SendsUnavailable, VersionSends, type DocumentSendsState } from "./document-sends"

// Mark and colour as on the ticket page, where the two documents have a card each.
const TEXT = {
  offer: {
    mark: "O",
    color: "bg-blue-600",
    title: "Editor ofertă",
    description: "Editor ofertă: salvează versiuni și trimite oferta pe email către persoana de contact a locației.",
    history: "Istoric versiuni ofertă",
    recipient: "Oferta se va trimite la adresa de email: ",
    send: "Trimite ofertă",
    needsSave: "Salvați modificările înainte de trimiterea ofertei.",
  },
  deviz: {
    mark: "D",
    color: "bg-slate-600",
    title: "Editor deviz",
    description: "Editor deviz: salvează versiuni și trimite documentul pe email către persoana de contact a locației.",
    history: "Istoric versiuni deviz",
    recipient: "Devizul se va trimite la adresa de email: ",
    send: "Trimite deviz",
    needsSave: "Salvați modificările înainte de trimiterea devizului.",
  },
}

interface Action {
  label: string
  onClick: () => void
  disabled?: boolean
}

interface DocumentVersion {
  savedAt: string
  savedBy?: string
  total: number
  products: ProductItem[]
}

interface VersionHistoryProps {
  versions: DocumentVersion[]
  downloadingIndex: number | null
  onDownload: (index: number) => void
  onRestore: (index: number) => void
  /** The client's answer, on the version it was given for. */
  acceptedAt?: string | null
  rejectedAt?: string | null
  rejectionReason?: string | null
}

interface DocumentEditorWindowProps {
  kind: DocumentKind
  open: boolean
  onClose: () => void
  /** Something is being saved, sent or downloaded: until it ends, no button answers. */
  busy: boolean
  pickup?: "done" | "waiting" | "required"
  /** Why the document cannot be changed or sent now. */
  note?: string
  /** What is on the screen is not the last saved version, the one that is sent. */
  needsSave: boolean
  /** Given while something typed is not saved: goes back to what is on the ticket. */
  onDiscard?: () => void
  save: Action
  download: Action
  send: Omit<Action, "label">
  history: VersionHistoryProps
  /** The e-mails the document left with. */
  sent: DocumentSendsState
  children: ReactNode
}

/**
 * The window in which a ticket's offer and deviz are edited. People work with both at once, so the
 * two look the same: title bar, totals, history and buttons in the same places. The buttons stay at
 * the bottom, however long the document is, and each keeps its width whatever its label.
 * On a computer the window floats and the page behind it stays in use.
 */
export function DocumentEditorWindow({
  kind,
  open,
  onClose,
  busy,
  pickup,
  note,
  needsSave,
  onDiscard,
  save,
  download,
  send,
  history,
  sent,
  children,
}: DocumentEditorWindowProps) {
  const floating = useFloatingDialog(open)
  const windowRef = useRef<HTMLDivElement>(null)
  const text = TEXT[kind]
  const { byVersion, other } = sendsByVersion(history.versions, sent.sends)
  const close = () => {
    if (busy) return
    if (onDiscard) toast({ title: "Modificări nesalvate", description: "Rămân în editor, doar pe acest dispozitiv, până le salvați." })
    onClose()
  }
  const mayLoseChanges = () => !onDiscard || window.confirm("Renunțați la modificările nesalvate?")

  return (
    <Dialog open={open} modal={!floating.enabled} onOpenChange={(next) => { if (!next) close() }}>
      <DialogContent
        ref={windowRef}
        {...floating.contentProps}
        className="h-[95dvh] w-[calc(100%-2rem)] max-w-[1600px] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 focus:outline-none"
        // The window itself takes the focus: a field would scroll the document to it.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          windowRef.current?.focus({ preventScroll: true })
        }}
      >
        <div className={cn("flex items-center gap-3 border-b bg-slate-50 py-3 pl-4 pr-12 sm:pl-6", floating.enabled && "cursor-move")}>
          <span aria-hidden className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white", text.color)}>
            {text.mark}
          </span>
          <DialogTitle className="sm:min-w-[6.5rem]">{text.title}</DialogTitle>
          {pickup && (
            <Badge variant={pickup === "done" ? "default" : "secondary"}>
              {pickup === "done" ? "Tichet preluat" : pickup === "waiting" ? "Tichet nepreluat" : "Disponibil după preluare"}
            </Badge>
          )}
          <DialogDescription className="sr-only">{text.description}</DialogDescription>
        </div>

        <div className="overflow-y-auto overscroll-contain lg:grid lg:grid-cols-3 lg:overflow-hidden">
          <div className="space-y-4 overscroll-contain p-4 sm:p-6 lg:col-span-2 lg:overflow-y-auto">{children}</div>
          <div className="space-y-3 overscroll-contain border-t bg-slate-50/40 p-4 sm:p-6 lg:overflow-y-auto lg:border-l lg:border-t-0">
            <div className="text-sm font-medium">{text.history}</div>
            <SendsUnavailable from={sent} />
            <VersionHistory
              {...history}
              kind={kind}
              renderSends={(index) => <VersionSends kind={kind} from={sent} sends={byVersion[index]} />}
              onRestore={(index) => { if (mayLoseChanges()) history.onRestore(index) }}
              busy={busy}
            />
            <OtherSends kind={kind} from={sent} sends={other} />
          </div>
        </div>

        {/* The buttons are on the left: the app's messages come up over the lower right corner. */}
        <div className="flex flex-col gap-2 border-t bg-background px-4 py-3 sm:px-6 lg:flex-row-reverse lg:items-center lg:justify-end lg:gap-4">
          <div className="flex flex-wrap items-center gap-x-3 text-xs">
            <span aria-live="polite" className={note ? "text-muted-foreground" : "text-amber-700"}>
              {note || (needsSave && text.needsSave)}
            </span>
            {onDiscard && (
              <button
                type="button"
                className="py-1 underline underline-offset-2 hover:text-destructive disabled:opacity-50"
                onClick={() => { if (mayLoseChanges()) onDiscard() }}
                disabled={busy}
              >
                Renunță la modificări
              </button>
            )}
          </div>
          <div className="grid shrink-0 grid-cols-2 gap-2 md:flex [&>button]:whitespace-normal [&>button]:px-2 [&>button]:leading-tight">
            <Button className="md:w-44" onClick={save.onClick} disabled={busy || save.disabled}>{save.label}</Button>
            <Button className="md:w-40" variant="outline" onClick={download.onClick} disabled={busy || download.disabled}>
              <Download className="h-4 w-4" />
              {download.label}
            </Button>
            <Button className="md:w-36" onClick={send.onClick} disabled={busy || send.disabled}>{text.send}</Button>
            <Button className="md:w-24" variant="outline" onClick={close} disabled={busy}>Închide</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function VersionHistory({
  kind,
  renderSends,
  versions,
  downloadingIndex,
  onDownload,
  onRestore,
  acceptedAt,
  rejectedAt,
  rejectionReason,
  busy,
}: VersionHistoryProps & { kind: DocumentKind; renderSends: (index: number) => ReactNode; busy: boolean }) {
  const [viewIndex, setViewIndex] = useState<number | null>(null)
  const small = { size: "sm", className: "h-8 px-2.5 text-xs" } as const

  if (!versions.length) {
    return <div className="rounded border bg-white p-3 text-sm text-muted-foreground">Nu există versiuni salvate.</div>
  }
  return (
    <div className="divide-y rounded border bg-white">
      {versions.map((version, index) => {
        const accepted = !!acceptedAt && String(version.savedAt) === String(acceptedAt)
        const rejected = !!rejectedAt && String(version.savedAt) === String(rejectedAt)
        return (
          <div
            key={`${version.savedAt}-${index}`}
            className={cn(
              "p-3 text-sm",
              accepted && "rounded-md bg-green-50 ring-2 ring-green-500",
              rejected && "rounded-md bg-red-50 ring-2 ring-red-500",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium">{versionLabel(kind, index + 1)} · {new Date(version.savedAt).toLocaleString("ro-RO")}</div>
                {accepted && (
                  <Badge variant="secondary" className="my-1 gap-1 bg-green-200 text-green-800">
                    <CheckCircle className="h-3.5 w-3.5" /> Ofertă acceptată
                  </Badge>
                )}
                {rejected && (
                  <Badge variant="secondary" className="my-1 gap-1 bg-red-200 text-red-800">
                    <XCircle className="h-3.5 w-3.5" /> Ofertă refuzată
                  </Badge>
                )}
                <div className="text-xs text-muted-foreground">
                  {kind === "offer" ? "Salvată de" : "Salvat de"} {version.savedBy || "-"} • Total: {Number(version.total || 0).toFixed(2)} lei
                </div>
                {renderSends(index)}
              </div>
              <div className="ml-auto flex flex-wrap justify-end gap-1.5">
                <Button {...small} variant="outline" onClick={() => setViewIndex(index)}>Vizualizează</Button>
                <Button {...small} variant="outline" onClick={() => onDownload(index)} disabled={busy}>
                  <Download className="mr-1 h-3.5 w-3.5" />
                  {downloadingIndex === index ? "Se descarcă..." : "Descarcă"}
                </Button>
                <Button {...small} onClick={() => onRestore(index)} disabled={busy}>Restaurează</Button>
              </div>
            </div>
            {rejected && rejectionReason && (
              <div className="mt-1 text-xs text-red-900"><span className="font-medium">Motiv refuz:</span> {rejectionReason}</div>
            )}
            {viewIndex === index && (
              <div className="mt-2 rounded bg-slate-50 p-2 text-xs">
                {version.products?.length ? (
                  <ul className="list-inside list-disc space-y-1">
                    {version.products.map((product, row) => (
                      <li key={row}>{product.name} – {product.quantity} x {product.price} = {product.total} lei</li>
                    ))}
                  </ul>
                ) : (
                  <span className="text-muted-foreground">Fără produse</span>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function DocumentTotals({ vatPercent, discountInput, onDiscountChange, onDiscountBlur, discountInvalid, disabled, subtotal }: {
  vatPercent: number
  discountInput: string
  onDiscountChange: (value: string) => void
  onDiscountBlur: () => void
  discountInvalid?: boolean
  disabled: boolean
  subtotal: number
}) {
  const discount = discountPercent(discountInput)
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="grid w-full max-w-md grid-cols-2 gap-3">
        <label className="block text-xs text-muted-foreground">
          <span className="mb-1 block">TVA (%) — din Setări</span>
          <input
            type="text"
            inputMode="numeric"
            value={String(vatPercent)}
            readOnly
            className="w-full cursor-not-allowed rounded border bg-muted px-2 py-1 text-sm text-muted-foreground"
            title="Cota TVA se modifică în Setări → Sistem"
          />
        </label>
        <label className="block text-xs text-muted-foreground">
          <span className="mb-1 block">Discount (%)</span>
          <input
            type="text"
            inputMode="decimal"
            value={discountInput}
            aria-label="Discount (%)"
            aria-invalid={!!discountInvalid}
            onChange={(event) => onDiscountChange(event.target.value)}
            onBlur={onDiscountBlur}
            className="w-full rounded border px-2 py-1 text-sm text-foreground"
            disabled={disabled}
            placeholder="ex: 5"
          />
        </label>
      </div>
      <div className="ml-auto text-right text-sm">
        <div>Subtotal: <strong>{subtotal.toFixed(2)} lei</strong></div>
        <div>Discount: <strong>{discount ? `-${Number(discount.toFixed(2))}` : 0}%</strong></div>
        <div>Total după discount: <strong>{(subtotal * (1 - discount / 100)).toFixed(2)} lei</strong></div>
      </div>
    </div>
  )
}

/** Where the document goes and, once it was sent, what the mail server answered. */
export function DocumentRecipient({ kind, loading, email, locationLabel, work, sent }: {
  kind: DocumentKind
  loading: boolean
  email: string | null
  locationLabel?: string
  work: any
  sent: any
}) {
  const place = locationLabel
    || [work?.locatie || work?.clientInfo?.locationName, work?.clientInfo?.locationAddress].filter(Boolean).join(" — ")
  const details: [string, unknown][] = [
    ["Status", sent?.status],
    ["Către", sent?.recipient],
    ["MessageID", sent?.api?.messageId],
    ["EventID", sent?.api?.emailEventId],
    ["API error", sent?.apiError && JSON.stringify(sent.apiError)],
  ]
  return (
    <>
      <div className="rounded border border-blue-200 bg-blue-50 p-2 text-xs text-blue-800">
        {email ? (
          <>
            <span className="font-medium">{TEXT[kind].recipient}</span>
            <span>{email}</span>
            {place && <span>{` (Locație: ${place})`}</span>}
          </>
        ) : loading ? (
          "Se identifică adresa de email a persoanei de contact din locația tichetului..."
        ) : (
          "Nu există email valid pentru persoana de contact din locația tichetului."
        )}
      </div>
      {sent && (
        <div className="rounded border bg-slate-50 p-2 text-xs text-slate-800">
          <div className="mb-1 font-medium">Detalii trimitere</div>
          {details.filter(([, value]) => value).map(([label, value]) => (
            <div key={label}>{label}: <span className="break-all font-mono">{String(value)}</span></div>
          ))}
        </div>
      )}
    </>
  )
}
