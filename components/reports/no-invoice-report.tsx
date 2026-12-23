"use client"

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Info,
  Loader2,
  RotateCcw,
  Search,
} from "lucide-react"
import { downloadFile } from "@/components/reports/uninvoiced-report"
import { Badge, badgeVariants } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { toast } from "@/hooks/use-toast"
import { formatBucharestDateTime } from "@/lib/reports/date-range"
import { NO_INVOICE_REASON_OPTIONS, formatBucharestDate, formatLei, plainText } from "@/lib/reports/no-invoice"
import type {
  NoInvoiceCheck,
  NoInvoiceDateField,
  NoInvoiceReasonCategory,
  NoInvoiceReportResponse,
  NoInvoiceReportRow,
  NoInvoiceScope,
} from "@/lib/reports/types"
import { cn } from "@/lib/utils"

const ALL = "__all__"

/**
 * Data din câmpul „date” contează doar când e completă: cât timp se tastează anul,
 * browserul dă valori ca 0002-11-01, 0020-11-01, 0202-11-01, care nu trebuie trimise.
 */
function completeDay(value: string) {
  const match = /^(\d{4})-\d{2}-\d{2}$/.exec(value)
  const year = match ? Number(match[1]) : 0
  return year >= 2000 && year <= 2099 ? value : ""
}

function CheckBadge({ check }: { check: NoInvoiceCheck }) {
  const warning = check.level === "warning"
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className={cn(
            badgeVariants({ variant: "outline" }),
            "cursor-help gap-1 whitespace-nowrap font-normal",
            warning ? "border-amber-300 bg-amber-50 text-amber-900" : "border-slate-200 bg-slate-50 text-slate-700",
          )}
        >
          {warning ? <AlertTriangle className="h-3 w-3" /> : <Info className="h-3 w-3" />}
          {check.label}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-xs">{check.detail}</TooltipContent>
    </Tooltip>
  )
}

function DetailItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="whitespace-pre-wrap text-sm">{value || "—"}</div>
    </div>
  )
}

function RowDetails({ row }: { row: NoInvoiceReportRow }) {
  const { details } = row
  return (
    <div className="grid gap-4 py-2 lg:grid-cols-2">
      <div className="space-y-3">
        {row.checks.length > 0 ? (
          <div>
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Verificări</div>
            <ul className="mt-1 space-y-1 text-sm">
              {row.checks.map((check) => (
                <li key={check.code} className={check.level === "warning" ? "text-amber-900" : "text-slate-700"}>
                  <span className="font-medium">{check.label}:</span> {check.detail}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <DetailItem label="Motiv nefacturare" value={row.reasonText} />
        <DetailItem label="Defect reclamat" value={details.defectReclamat} />
        <DetailItem label="Constatare la locație" value={details.constatare} />
        <DetailItem label="Descriere intervenție" value={details.descriereInterventie} />
      </div>
      <div className="space-y-3">
        <DetailItem label="Echipament" value={row.equipment} />
        <DetailItem label="Contract" value={details.contract} />
        <DetailItem label="Garanție" value={details.warranty} />
        <DetailItem label="Intervenția următoare (același client și locație)" value={details.nextIntervention} />
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Piese / servicii în raport</div>
          {details.products.length ? (
            <div className="mt-1 overflow-x-auto rounded border bg-background">
              <table className="w-full text-sm">
                <thead className="bg-muted text-xs">
                  <tr>
                    <th className="px-2 py-1 text-left">Denumire</th>
                    <th className="px-2 py-1 text-right">Cant.</th>
                    <th className="px-2 py-1 text-right">PU</th>
                    <th className="px-2 py-1 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {details.products.map((product, index) => (
                    <tr key={index} className="border-t">
                      <td className="px-2 py-1">{product.name}</td>
                      <td className="px-2 py-1 text-right">{product.quantity} {product.um}</td>
                      <td className="px-2 py-1 text-right">{formatLei(product.price)}</td>
                      <td className="px-2 py-1 text-right">{formatLei(product.total)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t bg-muted/50 font-medium">
                    <td colSpan={3} className="px-2 py-1 text-right">Total fără TVA</td>
                    <td className="px-2 py-1 text-right">{formatLei(details.productsTotal)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : (
            <div className="text-sm">Fără piese în raport</div>
          )}
        </div>
      </div>
    </div>
  )
}

export function NoInvoiceReport() {
  const [report, setReport] = useState<NoInvoiceReportResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState<"xlsx" | "pdf" | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [searchDraft, setSearchDraft] = useState("")
  const [search, setSearch] = useState("")
  const [client, setClient] = useState(ALL)
  const [workType, setWorkType] = useState(ALL)
  const [technician, setTechnician] = useState(ALL)
  const [reason, setReason] = useState<NoInvoiceReasonCategory | "">("")
  const [onlyWarnings, setOnlyWarnings] = useState(false)
  const [scope, setScope] = useState<NoInvoiceScope>("archived")
  const [dateField, setDateField] = useState<NoInvoiceDateField>("intervention")
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [cursor, setCursor] = useState<string | null>(null)
  const [cursorHistory, setCursorHistory] = useState<Array<string | null>>([])
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())

  // Câmpul „date” își schimbă valoarea la fiecare segment tastat: datele se aplică la 0,5 s după ultima tastă.
  const [appliedDates, setAppliedDates] = useState({ from: "", to: "" })
  useEffect(() => {
    const next = { from: completeDay(from), to: completeDay(to) }
    const timer = window.setTimeout(() => {
      setAppliedDates((current) => (current.from === next.from && current.to === next.to ? current : next))
    }, 500)
    return () => window.clearTimeout(timer)
  }, [from, to])
  const appliedFrom = appliedDates.from
  const appliedTo = appliedDates.to
  const rangeError = appliedFrom && appliedTo && appliedTo < appliedFrom ? "Data de sfârșit trebuie să fie după data de început." : null

  const queryParams = useMemo(() => {
    const params = new URLSearchParams({ limit: "50" })
    if (search) params.set("search", search)
    if (client !== ALL) params.set("client", client)
    if (workType !== ALL) params.set("workType", workType)
    if (technician !== ALL) params.set("technician", technician)
    if (reason) params.set("reason", reason)
    if (onlyWarnings) params.set("onlyWarnings", "1")
    if (scope === "all") params.set("scope", "all")
    if (appliedFrom || appliedTo) params.set("dateField", dateField)
    if (appliedFrom) params.set("from", appliedFrom)
    if (appliedTo) params.set("to", appliedTo)
    if (cursor) params.set("cursor", cursor)
    return params
  }, [appliedFrom, appliedTo, client, cursor, dateField, onlyWarnings, reason, scope, search, technician, workType])

  // Doar ultima cerere are voie să schimbe ecranul: răspunsurile vechi, venite mai târziu, se ignoră.
  const latestRequest = useRef(0)

  const loadReport = useCallback(async () => {
    const requestId = ++latestRequest.current
    if (rangeError) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const response = await fetch(`/api/reports/no-invoice?${queryParams.toString()}`, { cache: "no-store" })
      const body = await response.json()
      if (requestId !== latestRequest.current) return
      if (!response.ok) throw new Error(body?.error || "Raportul nu a putut fi încărcat.")
      setReport(body)
    } catch (loadError) {
      if (requestId !== latestRequest.current) return
      setError(loadError instanceof Error ? loadError.message : "Raportul nu a putut fi încărcat.")
    } finally {
      if (requestId === latestRequest.current) setLoading(false)
    }
  }, [queryParams, rangeError])

  useEffect(() => {
    void loadReport()
  }, [loadReport])

  const resetPagination = () => {
    setCursor(null)
    setCursorHistory([])
    setExpanded(new Set())
  }

  /** Orice filtru nou pornește de la prima pagină. */
  const withReset = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value)
    resetPagination()
  }

  const applySearch = () => {
    resetPagination()
    setSearch(searchDraft.trim())
  }

  const resetFilters = () => {
    setSearchDraft("")
    setSearch("")
    setClient(ALL)
    setWorkType(ALL)
    setTechnician(ALL)
    setReason("")
    setOnlyWarnings(false)
    setScope("archived")
    setDateField("intervention")
    setFrom("")
    setTo("")
    setAppliedDates({ from: "", to: "" })
    resetPagination()
  }

  const exportReport = async (format: "xlsx" | "pdf") => {
    const params = new URLSearchParams(queryParams)
    params.delete("cursor")
    params.delete("limit")
    params.set("report", "no-invoice")
    params.set("format", format)
    setExporting(format)
    try {
      await downloadFile(`/api/reports/export?${params.toString()}`)
    } catch (exportError) {
      toast({
        title: "Export eșuat",
        description: exportError instanceof Error ? exportError.message : "Exportul nu a putut fi generat.",
        variant: "destructive",
      })
    } finally {
      setExporting(null)
    }
  }

  const nextPage = () => {
    if (!report?.nextCursor) return
    setCursorHistory((history) => [...history, cursor])
    setCursor(report.nextCursor)
    setExpanded(new Set())
  }

  const previousPage = () => {
    setCursorHistory((history) => {
      if (!history.length) return history
      const next = [...history]
      setCursor(next.pop() ?? null)
      return next
    })
    setExpanded(new Set())
  }

  const toggleRow = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const reasons = report?.summary.reasons ?? []
  const reasonTotal = reasons.reduce((sum, item) => sum + item.count, 0)
  const selectedReasonMissing = reason && !reasons.some((item) => item.value === reason)
  const filtersActive =
    Boolean(search || reason || onlyWarnings || from || to) ||
    client !== ALL || workType !== ALL || technician !== ALL || scope !== "archived"

  return (
    <TooltipProvider delayDuration={150}>
      <Card>
        <CardHeader className="gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <CardTitle>Tichete „Nu se facturează”</CardTitle>
            <CardDescription>
              Verifică motivele pentru care nu s-a emis factură. Semnalele galbene arată motivele care nu se potrivesc cu
              datele tichetului (garanție, contract, piese, tipul tichetului, intervenția următoare).
            </CardDescription>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void exportReport("xlsx")} disabled={Boolean(exporting) || loading || Boolean(rangeError)}>
              {exporting === "xlsx" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileSpreadsheet className="mr-2 h-4 w-4" />}
              XLSX
            </Button>
            <Button variant="outline" onClick={() => void exportReport("pdf")} disabled={Boolean(exporting) || loading || Boolean(rangeError)}>
              {exporting === "pdf" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
              PDF
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={reason === "" ? "default" : "outline"} onClick={() => withReset(setReason)("")}>
              Toate motivele
              <Badge variant="secondary" className="ml-2">{reasonTotal}</Badge>
            </Button>
            {reasons.map((item) => (
              <Button
                key={item.value}
                size="sm"
                variant={reason === item.value ? "default" : "outline"}
                onClick={() => withReset(setReason)(reason === item.value ? "" : item.value)}
              >
                {item.label}
                <Badge variant="secondary" className="ml-2">{item.count}</Badge>
              </Button>
            ))}
            {selectedReasonMissing ? (
              <Button size="sm" variant="default" onClick={() => withReset(setReason)("")}>
                {NO_INVOICE_REASON_OPTIONS.find((option) => option.value === reason)?.label}
                <Badge variant="secondary" className="ml-2">0</Badge>
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              aria-pressed={onlyWarnings}
              className={cn(
                onlyWarnings
                  ? "border-amber-600 bg-amber-600 text-white hover:bg-amber-700 hover:text-white"
                  : "border-amber-300 text-amber-900 hover:bg-amber-50",
              )}
              onClick={() => withReset(setOnlyWarnings)(!onlyWarnings)}
            >
              <AlertTriangle className="mr-2 h-4 w-4" />
              Doar cu semnale
              <Badge variant="secondary" className="ml-2">{report?.summary.withWarnings ?? 0}</Badge>
            </Button>
          </div>

          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
            <div className="flex gap-2">
              <Input
                value={searchDraft}
                onChange={(event) => setSearchDraft(event.target.value)}
                onKeyDown={(event) => event.key === "Enter" && applySearch()}
                placeholder="Caută tichet, client, motiv..."
              />
              <Button variant="secondary" size="icon" onClick={applySearch} aria-label="Caută">
                <Search className="h-4 w-4" />
              </Button>
            </div>
            <Select value={client} onValueChange={withReset(setClient)}>
              <SelectTrigger aria-label="Client"><SelectValue placeholder="Toți clienții" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Toți clienții</SelectItem>
                {report?.facets.clients.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={workType} onValueChange={withReset(setWorkType)}>
              <SelectTrigger aria-label="Tip tichet"><SelectValue placeholder="Toate tipurile" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Toate tipurile</SelectItem>
                {report?.facets.workTypes.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={technician} onValueChange={withReset(setTechnician)}>
              <SelectTrigger aria-label="Tehnician"><SelectValue placeholder="Toți tehnicienii" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Toți tehnicienii</SelectItem>
                {report?.facets.technicians.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="grid items-end gap-2 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_1fr_auto]">
            <div className="space-y-1.5">
              <Label>Tichete</Label>
              <Select value={scope} onValueChange={(value) => withReset(setScope)(value as NoInvoiceScope)}>
                <SelectTrigger aria-label="Tichete"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="archived">Doar arhivate</SelectItem>
                  <SelectItem value="all">Toate (și nearhivate)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Perioada după</Label>
              <Select value={dateField} onValueChange={(value) => withReset(setDateField)(value as NoInvoiceDateField)}>
                <SelectTrigger aria-label="Perioada după"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="intervention">Data intervenției</SelectItem>
                  <SelectItem value="archived">Data arhivării</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="no-invoice-from">De la</Label>
              <Input id="no-invoice-from" type="date" value={from} onChange={(event) => withReset(setFrom)(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="no-invoice-to">Până la</Label>
              <Input id="no-invoice-to" type="date" value={to} onChange={(event) => withReset(setTo)(event.target.value)} />
            </div>
            <Button variant="ghost" onClick={resetFilters} disabled={!filtersActive}>
              <RotateCcw className="mr-2 h-4 w-4" />
              Resetează
            </Button>
          </div>

          {rangeError || error ? (
            <div className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{rangeError || error}</div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <span>{report ? `${report.total} ${report.total === 1 ? "tichet" : "tichete"}` : "Se încarcă..."}</span>
            {report?.generatedAt ? <span>Actualizat la {formatBucharestDateTime(report.generatedAt)}</span> : null}
          </div>

          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10 px-2" />
                  <TableHead className="px-3">Tichet</TableHead>
                  <TableHead className="px-3">Client / locație</TableHead>
                  <TableHead className="px-3">Tip</TableHead>
                  <TableHead className="px-3">Intervenție</TableHead>
                  <TableHead className="px-3">Arhivat</TableHead>
                  <TableHead className="px-3">Tehnicieni</TableHead>
                  <TableHead className="px-3">Motiv</TableHead>
                  <TableHead className="px-3">Verificări</TableHead>
                  <TableHead className="w-12 px-2" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow><TableCell colSpan={10} className="h-32 text-center"><Loader2 className="mx-auto h-6 w-6 animate-spin" /></TableCell></TableRow>
                ) : report?.rows.length ? report.rows.map((row) => {
                  const open = expanded.has(row.id)
                  const showText = Boolean(row.reasonText) && plainText(row.reasonText) !== plainText(row.reasonLabel)
                  return (
                    <Fragment key={row.id}>
                      <TableRow className={cn("cursor-pointer", open && "bg-muted/40")} onClick={() => toggleRow(row.id)}>
                        <TableCell className="px-2">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            aria-expanded={open}
                            aria-label={open ? `Ascunde detaliile ${row.ticketNumber}` : `Arată detaliile ${row.ticketNumber}`}
                            onClick={(event) => {
                              event.stopPropagation()
                              toggleRow(row.id)
                            }}
                          >
                            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          </Button>
                        </TableCell>
                        <TableCell className="px-3 font-mono font-medium">
                          {/* Fără nr. de tichet sau de raport rămâne ID-ul documentului: îl scurtăm, cu ID-ul întreg la hover. */}
                          <div className="max-w-[110px] truncate" title={row.ticketNumber}>{row.ticketNumber}</div>
                        </TableCell>
                        <TableCell className="px-3">
                          <div className="font-medium">{row.client}</div>
                          <div className="max-w-[240px] text-xs text-muted-foreground">{row.location}</div>
                        </TableCell>
                        <TableCell className="px-3">{row.workType}</TableCell>
                        <TableCell className="px-3">{row.interventionDate}</TableCell>
                        <TableCell className="px-3">
                          {row.archivedAt ? (
                            <>
                              <div
                                className="whitespace-nowrap"
                                title={row.archivedApprox ? "Data arhivării nu a fost salvată; e data ultimei modificări (ca în pagina Arhivate)." : undefined}
                              >
                                {row.archivedApprox ? "≈ " : ""}{formatBucharestDate(row.archivedAt)}
                              </div>
                              {row.archivedBy !== "—" ? <div className="text-xs text-muted-foreground">{row.archivedBy}</div> : null}
                            </>
                          ) : (
                            <Badge variant="outline">{row.archived ? "Arhivat" : "Nearhivat"}</Badge>
                          )}
                        </TableCell>
                        <TableCell className="px-3">{row.technicians.join(", ") || "—"}</TableCell>
                        <TableCell className="px-3">
                          <Badge variant="secondary">{row.reasonLabel}</Badge>
                          {showText ? <div className="mt-1 max-w-[220px] text-xs text-muted-foreground">„{row.reasonText}”</div> : null}
                        </TableCell>
                        <TableCell className="px-3">
                          <div className="flex max-w-[260px] flex-wrap gap-1">
                            {row.checks.length
                              ? row.checks.map((check) => <CheckBadge key={check.code} check={check} />)
                              : <span className="text-xs text-muted-foreground">—</span>}
                          </div>
                        </TableCell>
                        <TableCell className="px-2">
                          <Button asChild variant="ghost" size="icon" onClick={(event) => event.stopPropagation()}>
                            <Link href={row.href} aria-label={`Deschide ${row.ticketNumber}`}><ExternalLink className="h-4 w-4" /></Link>
                          </Button>
                        </TableCell>
                      </TableRow>
                      {open ? (
                        <TableRow className="bg-muted/20 hover:bg-muted/20">
                          <TableCell colSpan={10}>
                            <RowDetails row={row} />
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  )
                }) : (
                  <TableRow><TableCell colSpan={10} className="h-28 text-center text-muted-foreground">Nu există tichete pentru filtrele selectate.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center justify-between">
            <Button variant="outline" onClick={previousPage} disabled={!cursorHistory.length || loading}>Înapoi</Button>
            <span className="text-sm text-muted-foreground">Pagina {cursorHistory.length + 1}</span>
            <Button variant="outline" onClick={nextPage} disabled={!report?.nextCursor || loading}>Înainte</Button>
          </div>
        </CardContent>
      </Card>
    </TooltipProvider>
  )
}
