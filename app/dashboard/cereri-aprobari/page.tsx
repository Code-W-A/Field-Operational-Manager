"use client"

import { useEffect, useMemo, useState } from "react"
import { DashboardShell } from "@/components/dashboard-shell"
import { DashboardHeader } from "@/components/dashboard-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { Spinner } from "@/components/ui/spinner"
import { ClipboardList, Pencil, Download, ExternalLink, Trash2, Receipt } from "lucide-react"
import { useAuth } from "@/contexts/AuthContext"
import type { HrRequest, HrRequestKind, HrRequestPayload, HrRequestStatus } from "@/lib/hr/types"
import {
  decideHrRequest,
  deletePendingHrRequest,
  subscribeDepartments,
  subscribeHrRequestsForEmployee,
  subscribeHrRequestsForViewer,
  syncHrRequestToTimesheets,
  updateHrRequestByManager,
} from "@/lib/hr/storage"
import {
  filterHrApprovalRequests,
  formatHrRequestSerial,
  HR_APPROVAL_FILTER_ALL,
  HR_REQUEST_KINDS,
  hrRequestDateLabel,
  hrRequestKindLabel,
  hrRequestStatusLabel,
} from "@/lib/hr/hr-requests"
import { toast } from "@/hooks/use-toast"
import { generateHrRequestDOCX } from "@/lib/hr/request-docx-generator"
import { OvertimeDurationFields } from "@/components/hr/overtime-duration-fields"
import {
  formatOvertimeDuration,
  overtimeHoursFromInterval,
  overtimeHoursFromParts,
  overtimePartsFromHours,
} from "@/lib/hr/overtime-duration"
import { validateHrRequestPayload } from "@/lib/hr/request-validation"
import { ReceiptListPanel } from "@/components/hr/receipt-list-panel"
import { ShareImageButton } from "@/components/share-image-button"
import {
  RECEIPT_NUMBER_MAX_LENGTH,
  formatLei,
  formatLeiNumber,
  formatReceiptDate,
  isValidReceiptAmount,
  parseLeiAmount,
} from "@/packages/fom-domain/receipts"

function canEditPayload(kind: HrRequestKind) {
  // for now allow editing payload fields for all kinds
  return Boolean(kind)
}

function clonePayload(payload: HrRequestPayload): HrRequestPayload {
  return JSON.parse(JSON.stringify(payload)) as HrRequestPayload
}

function formatOvertimeHoursForDetail(payload: HrRequestPayload): string {
  const raw = payload.kind === "ADD_OVERTIME" ? payload.overtimeHours : (payload as { overtimeHours?: unknown }).overtimeHours
  return formatOvertimeDuration(raw)
}

export default function CereriAprobariPage() {
  const { user, userData } = useAuth()
  const [requests, setRequests] = useState<HrRequest[]>([])
  const [departmentsById, setDepartmentsById] = useState<Record<string, string>>({})
  const [filterKind, setFilterKind] = useState<typeof HR_APPROVAL_FILTER_ALL | HrRequestKind>(HR_APPROVAL_FILTER_ALL)
  const [filterEmployeeId, setFilterEmployeeId] = useState<string>(HR_APPROVAL_FILTER_ALL)
  const [filterStatus, setFilterStatus] = useState<typeof HR_APPROVAL_FILTER_ALL | HrRequestStatus>("pending")
  const [selected, setSelected] = useState<HrRequest | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectionReason, setRejectionReason] = useState("")
  const [editOpen, setEditOpen] = useState(false)
  const [editPayload, setEditPayload] = useState<HrRequestPayload | null>(null)
  const [editOriginalPayload, setEditOriginalPayload] = useState<HrRequestPayload | null>(null)
  const [saving, setSaving] = useState(false)
  const [savingAction, setSavingAction] = useState<"approve" | "reject" | "edit" | "delete" | null>(null)
  const [editAmountText, setEditAmountText] = useState("")
  const [receiptListOpen, setReceiptListOpen] = useState(false)
  const [receiptEmployeeId, setReceiptEmployeeId] = useState("")
  const [receiptEmployeeRequests, setReceiptEmployeeRequests] = useState<HrRequest[]>([])

  useEffect(() => {
    if (!user?.uid) return
    const unsub = subscribeHrRequestsForViewer({
      role: userData?.role,
      uid: user.uid,
      onChange: setRequests,
    })
    return () => unsub()
  }, [user?.uid, userData?.role])

  useEffect(() => {
    const unsub = subscribeDepartments({
      onChange: (deps) => {
        const map: Record<string, string> = {}
        for (const d of deps) map[d.id] = d.name
        setDepartmentsById(map)
      },
    })
    return () => unsub()
  }, [])

  const employeeOptions = useMemo(() => {
    const byId = new Map<string, string>()
    for (const request of requests) {
      if (!request.employeeId || byId.has(request.employeeId)) continue
      byId.set(request.employeeId, request.employeeName?.trim() || request.employeeId)
    }
    return Array.from(byId.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "ro"))
  }, [requests])

  // Bonurile nu intră în condică: aprobarea sau editarea lor nu sincronizează pontajul.
  const syncsTimesheet = (kind: HrRequestKind) => kind !== "BON"

  const receiptEmployeeOptions = useMemo(
    () => employeeOptions.filter((employee) => requests.some((r) => r.kind === "BON" && r.employeeId === employee.id)),
    [employeeOptions, requests],
  )

  useEffect(() => {
    // Lista bonurilor se face din toate cererile salariatului, ca PDF-ul scos de el din telefon.
    if (!receiptListOpen || !receiptEmployeeId) {
      setReceiptEmployeeRequests([])
      return
    }
    const unsub = subscribeHrRequestsForEmployee({
      employeeId: receiptEmployeeId,
      onChange: setReceiptEmployeeRequests,
      onError: () => setReceiptEmployeeRequests([]),
    })
    return () => unsub()
  }, [receiptListOpen, receiptEmployeeId])

  const openReceiptList = () => {
    const preferred =
      filterEmployeeId !== HR_APPROVAL_FILTER_ALL && receiptEmployeeOptions.some((e) => e.id === filterEmployeeId)
        ? filterEmployeeId
        : receiptEmployeeOptions[0]?.id || ""
    setReceiptEmployeeId(preferred)
    setReceiptListOpen(true)
  }

  const filtersAreDefault =
    filterKind === HR_APPROVAL_FILTER_ALL &&
    filterEmployeeId === HR_APPROVAL_FILTER_ALL &&
    filterStatus === "pending"

  const filtered = useMemo(
    () =>
      filterHrApprovalRequests(requests, {
        kind: filterKind,
        employeeId: filterEmployeeId,
        status: filterStatus,
      }),
    [requests, filterKind, filterEmployeeId, filterStatus],
  )

  const resetFilters = () => {
    setFilterKind(HR_APPROVAL_FILTER_ALL)
    setFilterEmployeeId(HR_APPROVAL_FILTER_ALL)
    setFilterStatus("pending")
  }

  const openDetail = (r: HrRequest) => {
    setSelected(r)
    setDetailOpen(true)
    setRejectionReason("")
    setRejectOpen(false)
    setEditOpen(false)
    setEditPayload(null)
    setEditOriginalPayload(null)
  }

  const approve = async () => {
    if (!user?.uid || !selected) return
    const request = selected
    try {
      setSaving(true)
      setSavingAction("approve")
      await decideHrRequest({ requestId: request.id, status: "approved", decidedByUid: user.uid })
    } catch (e: any) {
      toast({ title: "Eroare", description: e?.message || "Nu am putut aproba.", variant: "destructive" })
      setSaving(false)
      setSavingAction(null)
      return
    }
    // Decizia e salvată: închidem imediat; condica se sincronizează în fundal.
    toast({ title: "Aprobat", description: "Cererea a fost aprobată." })
    setDetailOpen(false)
    setSaving(false)
    setSavingAction(null)
    if (!syncsTimesheet(request.kind)) return
    // Sync to condică (hrTimesheets) so it's visible immediately when opening condica.
    try {
      const res = await syncHrRequestToTimesheets({
        requestId: request.id,
        employeeId: request.employeeId,
        kind: request.kind,
        payload: request.payload,
        overwriteConflicts: true,
      })
      if (res.updated || res.removed || res.skipped) {
        toast({
          title: "Condică sincronizată",
          description: `Actualizate: ${res.updated} • Șterse: ${res.removed} • Sărite (conflict): ${res.skipped}`,
        })
      }
    } catch (err: any) {
      toast({
        title: "Aprobat, dar...",
        description: err?.message || "Nu am putut sincroniza condica. Reîncearcă din condică.",
        variant: "destructive",
      })
    }
  }

  const reject = async () => {
    if (!user?.uid || !selected) return
    if (!rejectionReason.trim()) {
      toast({ title: "Motiv obligatoriu", description: "Completează motivul refuzului.", variant: "destructive" })
      return
    }
    try {
      setSaving(true)
      setSavingAction("reject")
      await decideHrRequest({
        requestId: selected.id,
        status: "rejected",
        decidedByUid: user.uid,
        rejectionReason: rejectionReason.trim(),
      })
      toast({ title: "Respins", description: "Cererea a fost respinsă." })
      setDetailOpen(false)
      setRejectOpen(false)
    } catch (e: any) {
      toast({ title: "Eroare", description: e?.message || "Nu am putut respinge.", variant: "destructive" })
    } finally {
      setSaving(false)
      setSavingAction(null)
    }
  }

  const beginEdit = () => {
    if (!selected) return
    const cloned = clonePayload(selected.payload)
    setEditOriginalPayload(cloned)
    setEditPayload(clonePayload(cloned))
    setEditAmountText(
      cloned.kind === "BON" && isValidReceiptAmount(cloned.amount) ? formatLeiNumber(cloned.amount) : "",
    )
    setEditOpen(true)
  }

  const saveEdit = async () => {
    if (!user?.uid || !selected || !editPayload) return
    try {
      let payload = editPayload
      if (payload.kind === "BON") {
        const amount = parseLeiAmount(editAmountText)
        if (amount === null) {
          throw new Error("Valoarea bonului trebuie să fie mai mare decât zero, cu cel mult două zecimale (ex. 45,50).")
        }
        payload = {
          ...payload,
          amount,
          receiptNumber: String(payload.receiptNumber ?? "").trim(),
          reason: String(payload.reason ?? "").trim(),
        }
      }
      const validationError = validateHrRequestPayload(selected.kind, payload)
      if (validationError) throw new Error(validationError)
      setSaving(true)
      setSavingAction("edit")
      await updateHrRequestByManager({
        requestId: selected.id,
        managerUid: user.uid,
        updates: { payload },
      })
      // If request is already approved, also sync the updated payload to condică.
      if (selected.status === "approved" && syncsTimesheet(selected.kind)) {
        try {
          const res = await syncHrRequestToTimesheets({
            requestId: selected.id,
            employeeId: selected.employeeId,
            kind: selected.kind,
            payload,
            oldPayload: editOriginalPayload ?? selected.payload,
            overwriteConflicts: true,
          })
          if (res.updated || res.removed || res.skipped) {
            toast({
              title: "Condică sincronizată",
              description: `Actualizate: ${res.updated} • Șterse: ${res.removed} • Sărite (conflict): ${res.skipped}`,
            })
          }
        } catch (err: any) {
          toast({
            title: "Actualizat, dar...",
            description: err?.message || "Nu am putut sincroniza condica. Reîncearcă din condică.",
            variant: "destructive",
          })
        }
      }
      toast({ title: "Actualizat", description: "Cererea a fost actualizată." })
      setEditOpen(false)
    } catch (e: any) {
      toast({ title: "Eroare", description: e?.message || "Nu am putut salva.", variant: "destructive" })
    } finally {
      setSaving(false)
      setSavingAction(null)
    }
  }

  const removePendingRequest = async () => {
    if (!selected) return
    const confirmed = window.confirm(
      "Sigur vrei să ștergi definitiv această cerere în așteptare? Acțiunea nu poate fi anulată.",
    )
    if (!confirmed) return

    try {
      setSaving(true)
      setSavingAction("delete")
      await deletePendingHrRequest(selected.id)
      toast({ title: "Cerere ștearsă", description: "Cererea în așteptare a fost ștearsă." })
      setDetailOpen(false)
    } catch (e: any) {
      toast({ title: "Eroare", description: e?.message || "Nu am putut șterge cererea.", variant: "destructive" })
    } finally {
      setSaving(false)
      setSavingAction(null)
    }
  }

  return (
    <DashboardShell>
      <DashboardHeader
        heading={
          <span className="flex items-center gap-2">
            <ClipboardList className="h-5 w-5" />
            Concedii si evenimente
          </span>
        }
        text="Aprobă/respinge/editează cererile primite de la tehnicieni (în funcție de sectoarele alocate)."
        headerAction={
          receiptEmployeeOptions.length ? (
            <Button size="sm" variant="outline" onClick={openReceiptList}>
              <Receipt className="h-4 w-4 mr-1" />
              Listă bonuri (PDF)
            </Button>
          ) : null
        }
      />

      <Card className="shadow-sm">
        <CardHeader>
          <CardTitle className="text-base">Cererile primite</CardTitle>
        </CardHeader>
        <CardContent>
          {!user?.uid ? (
            <div className="text-sm text-muted-foreground">Trebuie să fii autentificat.</div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="hr-filter-kind">Tip</Label>
                  <Select value={filterKind} onValueChange={(value) => setFilterKind(value as typeof filterKind)}>
                    <SelectTrigger id="hr-filter-kind" className="w-[240px]">
                      <SelectValue placeholder="Toate tipurile" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={HR_APPROVAL_FILTER_ALL}>Toate tipurile</SelectItem>
                      {HR_REQUEST_KINDS.map((kind) => (
                        <SelectItem key={kind} value={kind}>
                          {hrRequestKindLabel(kind)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="hr-filter-employee">Angajat</Label>
                  <Select value={filterEmployeeId} onValueChange={setFilterEmployeeId}>
                    <SelectTrigger id="hr-filter-employee" className="w-[240px]">
                      <SelectValue placeholder="Toți angajații" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={HR_APPROVAL_FILTER_ALL}>Toți angajații</SelectItem>
                      {employeeOptions.map((employee) => (
                        <SelectItem key={employee.id} value={employee.id}>
                          {employee.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="hr-filter-status">Status</Label>
                  <Select value={filterStatus} onValueChange={(value) => setFilterStatus(value as typeof filterStatus)}>
                    <SelectTrigger id="hr-filter-status" className="w-[200px]">
                      <SelectValue placeholder="Toate statusurile" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={HR_APPROVAL_FILTER_ALL}>Toate statusurile</SelectItem>
                      <SelectItem value="pending">{hrRequestStatusLabel("pending")}</SelectItem>
                      <SelectItem value="approved">{hrRequestStatusLabel("approved")}</SelectItem>
                      <SelectItem value="rejected">{hrRequestStatusLabel("rejected")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {!filtersAreDefault ? (
                  <Button type="button" variant="outline" onClick={resetFilters}>
                    Resetează
                  </Button>
                ) : null}
              </div>

              <p data-testid="hr-approvals-count" className="text-sm text-muted-foreground">
                Afișate {filtered.length} din {requests.length}
              </p>

              {requests.length === 0 ? (
                <div className="text-sm text-muted-foreground">Nu există concedii si evenimente.</div>
              ) : filtered.length === 0 ? (
                <div data-testid="hr-approvals-empty-filtered" className="text-sm text-muted-foreground">
                  Nicio cerere nu corespunde filtrelor.
                </div>
              ) : (
                <div className="space-y-3">
                  {filtered.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => openDetail(r)}
                      className="w-full text-left flex items-center justify-between rounded-lg border p-3 bg-muted/20 hover:bg-muted/40 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="font-medium truncate flex flex-wrap items-center gap-2">
                          <Badge variant="outline" className="font-mono shrink-0">
                            #{formatHrRequestSerial(r.documentSerial)}
                          </Badge>
                          <span>
                            {r.employeeName || r.employeeId} • {hrRequestKindLabel(r.kind)}
                          </span>
                        </div>
                        <div className="text-xs text-muted-foreground mt-1 flex flex-wrap items-center gap-3">
                          <span>{hrRequestDateLabel(r)}</span>
                          <span>Departament: {r.sectorId ? (departmentsById[r.sectorId] || "—") : "—"}</span>
                        </div>
                        {r.timesheetClearedAt ? (
                          <div className="text-xs text-amber-700 mt-1">
                            Notă: șters din condică după aprobare.
                          </div>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2 ml-3">
                        <Badge
                          variant={
                            r.status === "approved" ? "default" : r.status === "pending" ? "secondary" : "destructive"
                          }
                        >
                          {hrRequestStatusLabel(r.status)}
                        </Badge>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={detailOpen}
        onOpenChange={(v) => {
          if (saving) return
          setDetailOpen(v)
        }}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Detalii cerere</DialogTitle>
          </DialogHeader>

          {selected ? (
            <div className="space-y-4">
              <div className="rounded-lg border p-3 bg-muted/20">
                <div className="text-sm flex flex-wrap items-center gap-2 mb-2">
                  <span className="text-muted-foreground">Nr. cerere:</span>
                  <Badge variant="secondary" className="font-mono">
                    #{formatHrRequestSerial(selected.documentSerial)}
                  </Badge>
                </div>
                <div className="text-sm">
                  <span className="text-muted-foreground">Angajat:</span>{" "}
                  <span className="font-semibold">{selected.employeeName || selected.employeeId}</span>
                </div>
                <div className="text-sm mt-1">
                  <span className="text-muted-foreground">Tip:</span>{" "}
                  <span className="font-semibold">{hrRequestKindLabel(selected.kind)}</span>
                </div>
                {selected.payload.kind === "BON" ? (
                  <>
                    <div className="text-sm mt-1">
                      <span className="text-muted-foreground">Nr. bon:</span>{" "}
                      <span className="font-semibold">{selected.payload.receiptNumber || "—"}</span>
                    </div>
                    <div className="text-sm mt-1">
                      <span className="text-muted-foreground">Data bonului:</span>{" "}
                      <span className="font-semibold">{formatReceiptDate(selected.payload.date)}</span>
                    </div>
                    <div className="text-sm mt-1">
                      <span className="text-muted-foreground">Valoare:</span>{" "}
                      <span className="font-semibold">
                        {isValidReceiptAmount(selected.payload.amount) ? formatLei(selected.payload.amount) : "—"}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="text-sm mt-1">
                    <span className="text-muted-foreground">Perioadă/zi:</span>{" "}
                    <span className="font-semibold">{hrRequestDateLabel(selected)}</span>
                  </div>
                )}
                <div className="text-sm mt-1">
                  <span className="text-muted-foreground">Departament:</span>{" "}
                  <span className="font-semibold">
                    {selected.sectorId ? (departmentsById[selected.sectorId] || "—") : "—"}
                  </span>
                </div>
                {selected.kind === "ADD_OVERTIME" ? (
                  <div className="text-sm mt-1">
                    <span className="text-muted-foreground">Ore suplimentare:</span>{" "}
                    <span className="font-semibold">{formatOvertimeHoursForDetail(selected.payload)}</span>
                  </div>
                ) : null}
                <div className="text-sm mt-2">
                  <Badge
                    variant={
                      selected.status === "approved"
                        ? "default"
                        : selected.status === "pending"
                          ? "secondary"
                          : "destructive"
                    }
                  >
                    {hrRequestStatusLabel(selected.status)}
                  </Badge>
                </div>
              </div>

              {"reason" in (selected.payload as any) && (selected.payload as any).reason ? (
                <div className="rounded-lg border p-3">
                  <div className="text-xs text-muted-foreground">
                    {selected.kind === "BON" ? "Motivul achiziției" : "Motiv"}
                  </div>
                  <div className="text-sm">{String((selected.payload as any).reason)}</div>
                </div>
              ) : null}

              {selected.payload.kind === "BON" ? (
                <div className="rounded-lg border p-3" data-testid="hr-receipt-photo">
                  <div className="text-xs text-muted-foreground mb-2">Fotografia bonului</div>
                  {String(selected.payload.receiptPhotoUrl || "").trim() ? (
                    <div className="space-y-2">
                      <a href={selected.payload.receiptPhotoUrl} target="_blank" rel="noopener noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={selected.payload.receiptPhotoUrl}
                          alt={`Bonul nr. ${selected.payload.receiptNumber || ""}`}
                          className="max-h-80 w-auto rounded border bg-muted/20 object-contain"
                        />
                      </a>
                      <div className="flex flex-wrap gap-2">
                        <Button asChild variant="outline" size="sm">
                          <a href={selected.payload.receiptPhotoUrl} target="_blank" rel="noopener noreferrer">
                            <ExternalLink className="h-4 w-4 mr-2" />
                            Deschide fotografia
                          </a>
                        </Button>
                        <ShareImageButton
                          url={String(selected.payload.receiptPhotoUrl)}
                          fileName={`Bon_${selected.payload.receiptNumber || "decont"}`}
                          shareTitle={`Bonul nr. ${selected.payload.receiptNumber || ""}`.trim()}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="text-sm text-destructive">Lipsește fotografia bonului.</div>
                  )}
                </div>
              ) : null}

              {selected.kind === "CM" ? (
                <div className="rounded-lg border p-3">
                  <div className="text-xs text-muted-foreground mb-2">Document medical</div>
                  {String((selected.payload as any)?.medicalDocumentUrl || "").trim() ? (
                    <Button asChild variant="outline" size="sm">
                      <a
                        href={String((selected.payload as any).medicalDocumentUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink className="h-4 w-4 mr-2" />
                        Vezi document medical
                      </a>
                    </Button>
                  ) : (
                    <div className="text-sm text-destructive">
                      Lipsește documentul medical atașat.
                    </div>
                  )}
                </div>
              ) : null}

              {selected.timesheetClearedAt ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                  <div className="text-xs font-semibold text-amber-900">Notă</div>
                  <div className="text-sm text-amber-900/90">
                    Cererea a fost <b>ștearsă din condică</b> după aprobare{selected.timesheetClearedDateISO ? ` (zi: ${selected.timesheetClearedDateISO})` : ""}.
                    {selected.timesheetClearedNote ? ` ${selected.timesheetClearedNote}` : ""}
                  </div>
                </div>
              ) : null}

              {selected.status === "rejected" && selected.rejectionReason ? (
                <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3">
                  <div className="text-xs text-destructive">Motiv respingere</div>
                  <div className="text-sm">{selected.rejectionReason}</div>
                </div>
              ) : null}
            </div>
          ) : null}

          <DialogFooter className="gap-2">
            {selected && (selected.status === "pending" || selected.status === "approved") ? (
              <>
                <Button variant="outline" onClick={() => selected && generateHrRequestDOCX(selected)} disabled={saving}>
                  <Download className="h-4 w-4 mr-2" />
                  Document
                </Button>
                <Button variant="outline" onClick={beginEdit} disabled={saving || !canEditPayload(selected.kind)}>
                  <Pencil className="h-4 w-4 mr-2" />
                  Editează
                </Button>
                {selected.status === "pending" ? (
                  <>
                    <Button variant="destructive" onClick={removePendingRequest} disabled={saving}>
                      {saving && savingAction === "delete" ? (
                        <>
                          <Spinner className="h-4 w-4 mr-2 border-muted-foreground border-t-transparent" />
                          Se șterge...
                        </>
                      ) : (
                        <>
                          <Trash2 className="h-4 w-4 mr-2" />
                          Șterge
                        </>
                      )}
                    </Button>
                    <Button variant="destructive" onClick={() => setRejectOpen(true)} disabled={saving}>
                      Refuză
                    </Button>
                    <Button onClick={approve} disabled={saving}>
                      {saving && savingAction === "approve" ? (
                        <>
                          <Spinner className="h-4 w-4 mr-2 border-muted-foreground border-t-transparent" />
                          Se procesează...
                        </>
                      ) : (
                        "Aprobă"
                      )}
                    </Button>
                  </>
                ) : null}
              </>
            ) : (
              <>
                {selected ? (
                  <Button variant="outline" onClick={() => generateHrRequestDOCX(selected)}>
                    <Download className="h-4 w-4 mr-2" />
                    Document
                  </Button>
                ) : null}
                <Button variant="outline" onClick={() => setDetailOpen(false)}>
                  Închide
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={rejectOpen}
        onOpenChange={(v) => {
          if (saving) return
          setRejectOpen(v)
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Refuză cererea</DialogTitle>
          </DialogHeader>
          <div className="grid gap-2">
            <Label>Motiv refuz *</Label>
            <Textarea value={rejectionReason} onChange={(e) => setRejectionReason(e.target.value)} rows={4} />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRejectOpen(false)} disabled={saving}>
              Anulează
            </Button>
            <Button variant="destructive" onClick={reject} disabled={saving || !rejectionReason.trim()}>
              {saving && savingAction === "reject" ? (
                <>
                  <Spinner className="h-4 w-4 mr-2 border-muted-foreground border-t-transparent" />
                  Se procesează...
                </>
              ) : (
                "Confirmă refuz"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={editOpen}
        onOpenChange={(v) => {
          if (saving) return
          setEditOpen(v)
          if (!v) setEditPayload(null)
        }}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Editează cererea</DialogTitle>
          </DialogHeader>

          {selected && editPayload ? (
            <div className="space-y-4">
              {(selected.kind === "CO" || selected.kind === "CFP" || selected.kind === "CM" || selected.kind === "DEL") &&
              editPayload.kind === selected.kind ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="grid gap-2">
                      <Label>De la</Label>
                      <Input
                        type="date"
                        value={editPayload.startDate}
                        onChange={(e) => setEditPayload({ ...editPayload, startDate: e.target.value } as any)}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label>Până la</Label>
                      <Input
                        type="date"
                        value={editPayload.endDate}
                        onChange={(e) => setEditPayload({ ...editPayload, endDate: e.target.value } as any)}
                      />
                    </div>
                  </div>

                  {selected.kind === "CO" ? (
                    <div className="grid grid-cols-2 gap-4">
                      <div className="grid gap-2">
                        <Label>Ora început eveniment</Label>
                        <Input
                          type="time"
                          value={(editPayload as any).eventStartTime || ""}
                          onChange={(e) => setEditPayload({ ...(editPayload as any), eventStartTime: e.target.value } as any)}
                        />
                      </div>
                      <div className="grid gap-2">
                        <Label>Ora sfârșit eveniment</Label>
                        <Input
                          type="time"
                          value={(editPayload as any).eventEndTime || ""}
                          onChange={(e) => setEditPayload({ ...(editPayload as any), eventEndTime: e.target.value } as any)}
                        />
                      </div>
                    </div>
                  ) : null}

                  {selected.kind === "DEL" ? (
                    <div className="grid gap-2">
                      <Label>Nume client (delegație)</Label>
                      <Input
                        value={(editPayload as any).clientName || ""}
                        onChange={(e) => setEditPayload({ ...(editPayload as any), clientName: e.target.value } as any)}
                        placeholder="Ex: ACME Industrial SRL"
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}

              {selected.kind === "IN" && editPayload.kind === "IN" ? (
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="grid gap-2">
                    <Label>Data</Label>
                    <Input type="date" value={editPayload.date} onChange={(e) => setEditPayload({ ...editPayload, date: e.target.value } as any)} />
                  </div>
                  <div className="grid gap-2">
                    <Label>Ora start</Label>
                    <Input
                      type="time"
                      value={editPayload.startTime}
                      onChange={(e) => setEditPayload({ ...editPayload, startTime: e.target.value } as any)}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label>Ora end</Label>
                    <Input
                      type="time"
                      value={editPayload.endTime}
                      onChange={(e) => setEditPayload({ ...editPayload, endTime: e.target.value } as any)}
                    />
                  </div>
                </div>
              ) : null}

              {selected.kind === "ADD_OVERTIME" && editPayload.kind === "ADD_OVERTIME" ? (
                editPayload.startTime || editPayload.endTime ? (
                  <div className="grid gap-4 md:grid-cols-3">
                    <div className="grid gap-2">
                      <Label>Data</Label>
                      <Input type="date" value={editPayload.date} onChange={(e) => setEditPayload({ ...editPayload, date: e.target.value })} />
                    </div>
                    <div className="grid gap-2">
                      <Label>Ora început</Label>
                      <Input
                        type="time"
                        step={1800}
                        value={editPayload.startTime ?? ""}
                        onChange={(e) => {
                          const startTime = e.target.value
                          const hours = overtimeHoursFromInterval(startTime, editPayload.endTime)
                          setEditPayload({
                            ...editPayload,
                            startTime,
                            overtimeHours: hours ?? editPayload.overtimeHours,
                          })
                        }}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label>Ora sfârșit</Label>
                      <Input
                        type="time"
                        step={1800}
                        value={editPayload.endTime ?? ""}
                        onChange={(e) => {
                          const endTime = e.target.value
                          const hours = overtimeHoursFromInterval(editPayload.startTime, endTime)
                          setEditPayload({
                            ...editPayload,
                            endTime,
                            overtimeHours: hours ?? editPayload.overtimeHours,
                          })
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="grid gap-2">
                      <Label>Data</Label>
                      <Input type="date" value={editPayload.date} onChange={(e) => setEditPayload({ ...editPayload, date: e.target.value })} />
                    </div>
                    <div className="grid gap-2">
                      <Label>Durată ore suplimentare</Label>
                      <OvertimeDurationFields
                        value={overtimePartsFromHours(editPayload.overtimeHours)}
                        onChange={(parts) =>
                          setEditPayload({
                            ...editPayload,
                            overtimeHours: overtimeHoursFromParts(parts.hours, parts.minutes),
                          })
                        }
                      />
                    </div>
                  </div>
                )
              ) : null}

              {selected.kind === "BON" && editPayload.kind === "BON" ? (
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="grid gap-2">
                    <Label htmlFor="edit-bon-number">Nr. bon</Label>
                    <Input
                      id="edit-bon-number"
                      value={editPayload.receiptNumber}
                      maxLength={RECEIPT_NUMBER_MAX_LENGTH}
                      onChange={(e) => setEditPayload({ ...editPayload, receiptNumber: e.target.value })}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="edit-bon-date">Data bonului</Label>
                    <Input
                      id="edit-bon-date"
                      type="date"
                      value={editPayload.date}
                      onChange={(e) => setEditPayload({ ...editPayload, date: e.target.value })}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="edit-bon-amount">Valoare (lei)</Label>
                    <Input
                      id="edit-bon-amount"
                      inputMode="decimal"
                      value={editAmountText}
                      onChange={(e) => setEditAmountText(e.target.value)}
                      placeholder="Ex: 45,50"
                    />
                    {editAmountText.trim() && parseLeiAmount(editAmountText) === null ? (
                      <p className="text-xs text-destructive">Scrie suma cu virgulă și cel mult două zecimale, ex. 45,50.</p>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="grid gap-2">
                <Label>{selected.kind === "BON" ? "Motivul achiziției" : "Motiv (opțional)"}</Label>
                <Textarea
                  value={(editPayload as any).reason ?? ""}
                  onChange={(e) => setEditPayload({ ...(editPayload as any), reason: e.target.value } as any)}
                  rows={3}
                />
              </div>
            </div>
          ) : null}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setEditOpen(false)} disabled={saving}>
              Anulează
            </Button>
            <Button onClick={saveEdit} disabled={saving || !editPayload}>
              {saving && savingAction === "edit" ? (
                <>
                  <Spinner className="h-4 w-4 mr-2 border-muted-foreground border-t-transparent" />
                  Se procesează...
                </>
              ) : (
                "Salvează"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={receiptListOpen} onOpenChange={setReceiptListOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Lista bonurilor de decontat</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="receipt-list-employee">Angajat</Label>
              <Select value={receiptEmployeeId} onValueChange={setReceiptEmployeeId}>
                <SelectTrigger id="receipt-list-employee" className="w-[280px]">
                  <SelectValue placeholder="Alege angajatul" />
                </SelectTrigger>
                <SelectContent>
                  {receiptEmployeeOptions.map((employee) => (
                    <SelectItem key={employee.id} value={employee.id}>
                      {employee.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {receiptEmployeeId ? (
              <ReceiptListPanel
                key={receiptEmployeeId}
                requests={receiptEmployeeRequests}
                employeeName={receiptEmployeeOptions.find((e) => e.id === receiptEmployeeId)?.name || ""}
                departmentsById={departmentsById}
              />
            ) : null}
            <p className="text-xs text-muted-foreground">
              PDF-ul conține toate bonurile angajatului din luna aleasă, cu statusul lor, și totalul aprobat de decontat.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReceiptListOpen(false)}>
              Închide
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DashboardShell>
  )
}
