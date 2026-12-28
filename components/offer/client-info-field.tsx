"use client"

import { Textarea } from "@/components/ui/textarea"
import { CLIENT_INFO_LABEL, CLIENT_INFO_MAX_LENGTH } from "@/lib/offer/client-info"

/** Asked on the public pages, right before an offer is accepted. */
export function ClientInfoField({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor="offer-client-info" className="block text-sm font-medium">Informații suplimentare (opțional)</label>
      <Textarea
        id="offer-client-info"
        rows={4}
        maxLength={CLIENT_INFO_MAX_LENGTH}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        placeholder="Ex.: număr comandă (PO), date de facturare"
      />
      <p className="text-xs text-muted-foreground">Le transmitem împreună cu acceptarea ofertei.</p>
    </div>
  )
}

/** The same text, for the staff. */
export function ClientInfoText({ value, className }: { value?: string | null; className?: string }) {
  const text = String(value || "").trim()
  if (!text) return null
  return (
    <p className={`whitespace-pre-line break-words ${className || "text-sm text-gray-700"}`}>
      <span className="font-medium">{CLIENT_INFO_LABEL}:</span> {text}
    </p>
  )
}
