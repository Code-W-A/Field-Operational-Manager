"use client"

import { useEffect, useMemo, useState } from "react"
import { Download } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { toast } from "@/hooks/use-toast"
import type { HrRequest } from "@/lib/hr/types"
import { generateReceiptListPdf } from "@/lib/hr/receipt-list-pdf"
import {
  RECEIPT_KIND,
  defaultReceiptMonth,
  formatLei,
  formatReceiptMonth,
  receiptListModel,
  receiptMonths,
} from "@/packages/fom-domain/receipts"

/** Departamentele bonurilor din luna aleasă (de obicei unul singur). */
function receiptDepartmentName(
  requests: HrRequest[],
  monthKey: string,
  departmentsById: Record<string, string>,
  fallbackSectorId?: string,
): string {
  const ids = new Set(
    requests
      .filter((r) => r.kind === RECEIPT_KIND && String((r.payload as any)?.date ?? "").startsWith(`${monthKey}-`))
      .map((r) => r.sectorId)
      .filter(Boolean),
  )
  if (!ids.size && fallbackSectorId) ids.add(fallbackSectorId)
  return Array.from(ids)
    .map((id) => departmentsById[id] || "")
    .filter(Boolean)
    .join(", ")
}

/**
 * Lista lunară a bonurilor de decontat ale unui salariat: luna, totalurile și PDF-ul de printat.
 * `requests` sunt cererile salariatului (orice tip); se folosesc doar bonurile.
 */
export function ReceiptListPanel({
  requests,
  employeeName,
  departmentsById,
  fallbackSectorId,
}: {
  requests: HrRequest[]
  employeeName: string
  departmentsById: Record<string, string>
  fallbackSectorId?: string
}) {
  const months = useMemo(() => receiptMonths(requests), [requests])
  const [month, setMonth] = useState("")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!month || !months.includes(month)) setMonth(defaultReceiptMonth(requests) ?? "")
  }, [months, month, requests])

  const model = useMemo(() => (month ? receiptListModel(requests, month) : null), [requests, month])

  const download = async () => {
    if (!month) return
    setBusy(true)
    try {
      const { bytes, filename } = await generateReceiptListPdf({
        employeeName,
        departmentName: receiptDepartmentName(requests, month, departmentsById, fallbackSectorId),
        monthKey: month,
        requests,
      })
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }))
      const link = document.createElement("a")
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e: any) {
      toast({ title: "Eroare", description: e?.message || "Nu am putut genera lista bonurilor.", variant: "destructive" })
    } finally {
      setBusy(false)
    }
  }

  if (!months.length) {
    return <div className="text-sm text-muted-foreground">Nu există bonuri de decontat.</div>
  }

  return (
    <div className="flex flex-wrap items-end gap-4" data-testid="receipt-list-panel">
      <div className="space-y-1.5">
        <Label htmlFor="receipt-list-month">Luna</Label>
        <Select value={month} onValueChange={setMonth}>
          <SelectTrigger id="receipt-list-month" className="w-[200px]">
            <SelectValue placeholder="Alege luna" />
          </SelectTrigger>
          <SelectContent>
            {months.map((key) => (
              <SelectItem key={key} value={key}>
                {formatReceiptMonth(key)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {model ? (
        <div className="text-sm space-y-0.5" data-testid="receipt-list-totals">
          <div>
            {model.totals.count} {model.totals.count === 1 ? "bon" : "bonuri"} • total {formatLei(model.totals.total)}
          </div>
          <div className="text-muted-foreground">
            Aprobat: <span className="font-semibold text-foreground">{formatLei(model.totals.approved)}</span>
            {model.totals.pendingCount ? ` • În așteptare: ${formatLei(model.totals.pending)}` : ""}
            {model.totals.rejectedCount ? ` • Respinse: ${formatLei(model.totals.rejected)}` : ""}
          </div>
        </div>
      ) : null}
      <Button type="button" variant="outline" onClick={download} disabled={busy || !month}>
        <Download className="h-4 w-4 mr-2" />
        {busy ? "Se generează..." : "Descarcă lista (PDF)"}
      </Button>
    </div>
  )
}
