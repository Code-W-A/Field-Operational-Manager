"use client"

import { useEffect, useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { collection, onSnapshot, query, where } from "firebase/firestore"

import { DashboardHeader } from "@/components/dashboard-header"
import { DashboardShell } from "@/components/dashboard-shell"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

import { TimesheetLegend } from "@/components/hr/timesheet-legend"
import { TimesheetGrid } from "@/components/hr/timesheet-grid"
import { SummaryDayBreakdown } from "@/components/hr/summary-day-breakdown"
import { TimesheetListView } from "@/components/hr/timesheet-list-view"
import { DayEntryPopover } from "@/components/hr/day-entry-popover"
import { AddDayEntryDialog } from "@/components/hr/add-day-entry-dialog"
import { DeleteTimesheetDialog } from "@/components/hr/delete-timesheet-dialog"
import { LeaveRequestsSection } from "@/components/hr/leave-requests-section"
import { CreateLeaveRequestDialog } from "@/components/hr/create-leave-request-dialog"
import type { TimesheetExtraColumn } from "@/components/hr/timesheet-grid"
import type { Department, Employee, HrRequest, HrRequestKind, TimesheetCell, TimesheetCode, TimesheetMonth, TimesheetMonthKey } from "@/lib/hr/types"
import { getEmployeeFullName } from "@/lib/hr/types"
import { hrRequestKindLabel } from "@/lib/hr/hr-requests"
import { formatOvertimeDuration } from "@/lib/hr/overtime-duration"
import {
  deleteTimesheetRange,
  daysInMonth,
  getCurrentMonthKey,
  seedHrIfEmpty,
  getEmployeeByUserUid,
  subscribeEmployees,
  subscribeDepartments,
  subscribeHrDefaults,
  subscribeHrRequestsForMonth,
  subscribeTimesheetsForMonth,
  upsertTimesheetCell,
  upsertTimesheetCells,
  updateHrRequestByManager,
  syncHrRequestToTimesheets,
} from "@/lib/hr/storage"
import { Plus, Trash2, LayoutGrid, List, Download, Minimize2, Maximize2, Info } from "lucide-react"
import { cn } from "@/lib/utils"
import { exportTimesheetsToCSV } from "@/lib/hr/export"
import { useAuth } from "@/contexts/AuthContext"
import { toast } from "@/hooks/use-toast"
import { db } from "@/lib/firebase/config"
import type { AttendanceSession } from "@/types/attendance"
import type { HrDefaults, HrHoliday } from "@/lib/hr/types"
import { saveHrHolidays, subscribeHrHolidays } from "@/lib/hr/storage"
import { LegalHolidaysDialog } from "@/components/hr/legal-holidays-dialog"
import { formatRomanianDate } from "@/lib/utils/date-utils"
import { syncAttendanceToTimesheet } from "@/lib/attendance/sync-timesheet"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Spinner } from "@/components/ui/spinner"
import {
  getConfiguredBreak,
  getExpectedWorkMinutes,
  getTimesheetCellMinutes,
  minutesToHM,
  type HMRange,
  isValidHMRange,
} from "@/lib/hr/time-calc"
import { calculateEmployeeTimesheetSummary, calculateEmployeeTimesheetView } from "@/lib/hr/timesheet-summary"
import type { TechnicianReport } from "@/lib/hr/report-worked-hours"

function InfoTooltipButton({
  tooltip,
  contentClassName,
  buttonClassName = "text-muted-foreground hover:text-foreground",
  ariaLabel = "Info",
}: {
  tooltip: React.ReactNode
  contentClassName?: string
  buttonClassName?: string
  ariaLabel?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={buttonClassName}
          aria-label={ariaLabel}
          aria-expanded={open}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setOpen((v) => !v)
          }}
        >
          <Info className="h-3.5 w-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent className={cn("max-w-[420px] text-sm leading-snug", contentClassName)}>{tooltip}</TooltipContent>
    </Tooltip>
  )
}

function ColumnInfoLabel({
  label,
  tooltip,
}: {
  label: React.ReactNode
  tooltip: React.ReactNode
}) {
  return (
    <span className="inline-flex items-center gap-1">
      <span>{label}</span>
      <InfoTooltipButton tooltip={tooltip} />
    </span>
  )
}

function toMonthInputValue(monthKey: TimesheetMonthKey) {
  return monthKey
}

function fromMonthInputValue(v: string): TimesheetMonthKey {
  // HTML month input returns yyyy-MM
  return v as TimesheetMonthKey
}

function technicianNamesForEmployee(
  employee: Employee,
  technicians: Array<{ uid: string; displayName: string }>,
): string[] {
  const full = getEmployeeFullName(employee).trim()
  const linked =
    technicians.find((tech) => employee.userUid && tech.uid === employee.userUid) ??
    technicians.find((tech) => full && normalizeNameForMatch(tech.displayName) === normalizeNameForMatch(full))
  if (!linked) return []
  const names = new Set<string>()
  if (linked.displayName.trim()) names.add(linked.displayName.trim())
  if (full) names.add(full)
  return [...names]
}

function normalizeNameForMatch(value: string | undefined | null): string {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
}

function parseHM(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!m) return null
  const hh = Number(m[1])
  const mm = Number(m[2])
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null
  return hh * 60 + mm
}

function findOverlapPair(entries: Array<{ start: string; end: string }>) {
  const ranges = entries
    .map((e) => {
      const s = parseHM(e.start)
      const en = parseHM(e.end)
      if (s == null || en == null || s >= en) return null
      return { start: s, end: en, label: `${e.start}–${e.end}` }
    })
    .filter(Boolean) as Array<{ start: number; end: number; label: string }>
  if (ranges.length <= 1) return null
  ranges.sort((a, b) => (a.start - b.start) || (a.end - b.end))
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].start < ranges[i - 1].end) {
      return { a: ranges[i - 1].label, b: ranges[i].label }
    }
  }
  return null
}

function findOverlapWithExisting(
  existing: Array<{ start: string; end: string }>,
  next: Array<{ start: string; end: string }>
) {
  const existingRanges = existing
    .map((e) => {
      const s = parseHM(e.start)
      const en = parseHM(e.end)
      if (s == null || en == null || s >= en) return null
      return { start: s, end: en, labelStart: e.start, labelEnd: e.end }
    })
    .filter(Boolean) as Array<{ start: number; end: number; labelStart: string; labelEnd: string }>
  if (!existingRanges.length) return null
  for (const e of next) {
    const s = parseHM(e.start)
    const en = parseHM(e.end)
    if (s == null || en == null || s >= en) continue
    for (const ex of existingRanges) {
      if (s < ex.end && ex.start < en) {
        return {
          incoming: `${e.start}–${e.end}`,
          existing: `${ex.labelStart}–${ex.labelEnd}`,
        }
      }
    }
  }
  return null
}

function findBreakOutsideEntries(
  entries: Array<{ start: string; end: string }>,
  breaks: Array<{ start: string; end: string }>
) {
  const entryRanges = entries
    .map((e) => {
      const s = parseHM(e.start)
      const en = parseHM(e.end)
      if (s == null || en == null || s >= en) return null
      return { start: s, end: en, labelStart: e.start, labelEnd: e.end }
    })
    .filter(Boolean) as Array<{ start: number; end: number; labelStart: string; labelEnd: string }>
  if (!entryRanges.length) return null
  for (const b of breaks) {
    const s = parseHM(b.start)
    const en = parseHM(b.end)
    if (s == null || en == null || s >= en) continue
    const inside = entryRanges.some((e) => s >= e.start && en <= e.end)
    if (!inside) {
      return {
        breakLabel: `${b.start}–${b.end}`,
      }
    }
  }
  return null
}

function calculateMonthKPIs(
  monthKey: TimesheetMonthKey,
  employees: Employee[],
  timesheets: TimesheetMonth[],
  hrDefaults: HrDefaults,
  activeMetaByEmployee?: Record<string, { day: number; monthKey: TimesheetMonthKey }>
) {
  const dim = daysInMonth(monthKey)
  const today = new Date().getDate()
  const currentMonth = getCurrentMonthKey()
  const isCurrentMonth = monthKey === currentMonth
  
  let totalHoursMonth = 0
  let expectedHours = 0
  let employeesOnLeave = 0
  
  for (const emp of employees) {
    const ts = timesheets.find((t) => t.monthKey === monthKey && t.employeeId === emp.id)
    
    for (let d = 1; d <= dim; d++) {
      const cell = ts?.days?.[String(d)]
      if (!cell) continue
      
      if (cell.code === "WORK") {
        totalHoursMonth += getTimesheetCellMinutes({
          cell,
          defaultBreak: getConfiguredBreak(emp, hrDefaults),
        }) / 60
        expectedHours += getExpectedWorkMinutes(emp, hrDefaults) / 60
      } else if (cell.code === "CO") {
        if (isCurrentMonth && d === today) {
          employeesOnLeave++
        }
      }
    }
  }
  
  const diffHours = totalHoursMonth - expectedHours

  const activeEmployeesToday = (() => {
    if (!isCurrentMonth) return 0
    if (!activeMetaByEmployee) return 0
    const employeeIds = new Set(employees.map((e) => e.id))
    return Object.entries(activeMetaByEmployee).filter(([employeeId, meta]) => {
      return employeeIds.has(employeeId) && meta.monthKey === monthKey && meta.day === today
    }).length
  })()
  
  return {
    totalHoursMonth: Math.round(totalHoursMonth),
    avgHoursPerEmployee: employees.length > 0 ? totalHoursMonth / employees.length : 0,
    activeEmployeesToday,
    employeesOnLeave,
    diffHours: Math.round(diffHours),
  }
}

function enumerateDatesInclusive(startDate: string, endDate: string): string[] {
  const start = new Date(startDate)
  const end = new Date(endDate)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return []
  const dates: string[] = []
  const d = new Date(start)
  while (d <= end) {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, "0")
    const day = String(d.getDate()).padStart(2, "0")
    dates.push(`${y}-${m}-${day}`)
    d.setDate(d.getDate() + 1)
  }
  return dates
}

export default function CondicaPrezentaPage() {
  const { user, userData } = useAuth()
  const debugEnabled = process.env.NEXT_PUBLIC_ENABLE_DEBUG_PANEL === "true"
  const searchParams = useSearchParams()
  const initialEmployeeId = searchParams.get("employeeId") ?? "all"
  const initialMonthKey = (searchParams.get("month") as TimesheetMonthKey) || getCurrentMonthKey()

  const [monthKey, setMonthKey] = useState<TimesheetMonthKey>(initialMonthKey)
  const [employees, setEmployees] = useState<Employee[]>([])
  const [employeeFilter, setEmployeeFilter] = useState<string>(initialEmployeeId)
  const [timesheets, setTimesheets] = useState<TimesheetMonth[]>([])
  const [leaveRequests, setLeaveRequests] = useState<HrRequest[]>([])
  const [departments, setDepartments] = useState<Department[]>([])
  const [activeSessions, setActiveSessions] = useState<Record<string, AttendanceSession>>({})
  const [hrDefaults, setHrDefaults] = useState<HrDefaults>({})

  const [cellOpen, setCellOpen] = useState(false)
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(null)
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const [anchorRect, setAnchorRect] = useState<{ top: number; left: number; right: number; bottom: number; width: number; height: number } | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [addDefaults, setAddDefaults] = useState<{ employeeId?: string; startDate?: string } | null>(null)
  const [deleteDefaults, setDeleteDefaults] = useState<{ employeeId?: string; startDate?: string; endDate?: string } | null>(null)
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid")
  const [compactMode, setCompactMode] = useState(() => {
    // Load from localStorage on initial mount
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("condica-compact-mode")
      return saved === "true"
    }
    return false
  })
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false)
  const [myEmployeeId, setMyEmployeeId] = useState<string | undefined>(undefined)
  const [legendOpen, setLegendOpen] = useState(false)
  const [holidaysOpen, setHolidaysOpen] = useState(false)
  const [holidays, setHolidays] = useState<HrHoliday[]>([])
  const [technicianUsers, setTechnicianUsers] = useState<Array<{ uid: string; displayName: string }>>([])
  const [reportsByName, setReportsByName] = useState<Record<string, TechnicianReport[]>>({})
  const [editApprovedRequestOpen, setEditApprovedRequestOpen] = useState(false)
  const [editApprovedRequestSaving, setEditApprovedRequestSaving] = useState(false)
  const [editApprovedPayload, setEditApprovedPayload] = useState<any>(null)
  const [editApprovedOriginalPayload, setEditApprovedOriginalPayload] = useState<any>(null)
  const [employeesLoading, setEmployeesLoading] = useState(true)
  const [timesheetsLoading, setTimesheetsLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let unsub: null | (() => void) = null
    setEmployeesLoading(true)
    setLoadError(null)
    ;(async () => {
      try {
        await seedHrIfEmpty({ monthKey })
      } catch {
        // ignore
      }
      unsub = subscribeEmployees({
        onChange: (e) => {
          setEmployees(e.filter((x) => x.active))
          setEmployeesLoading(false)
        },
        onError: () => {
          setEmployeesLoading(false)
          setLoadError("Nu am putut încărca salariații. Încearcă din nou.")
        },
      })
    })()
    return () => unsub?.()
  }, [reloadKey])

  useEffect(() => {
    const year = Number(monthKey.split("-")[0])
    if (!Number.isFinite(year)) return
    const unsub = subscribeHrHolidays({
      year,
      onChange: setHolidays,
      onError: () => undefined,
    })
    return () => unsub()
  }, [monthKey])

  useEffect(() => {
    const unsub = subscribeDepartments({
      onChange: setDepartments,
      onError: () => undefined,
    })
    return () => unsub()
  }, [])

  useEffect(() => {
    const unsub = subscribeHrDefaults({
      onChange: setHrDefaults,
      onError: () => undefined,
    })
    return () => unsub()
  }, [])

  useEffect(() => {
    const q = query(collection(db, "users"), where("role", "==", "tehnician"))
    const unsub = onSnapshot(
      q,
      (snapshot) => {
        setTechnicianUsers(
          snapshot.docs.map((docSnap) => ({
            uid: docSnap.id,
            displayName: String(docSnap.data()?.displayName || ""),
          })),
        )
      },
      () => setTechnicianUsers([]),
    )
    return () => unsub()
  }, [])

  const technicianReportNames = useMemo(() => {
    const names = new Set<string>()
    for (const employee of employees) {
      for (const name of technicianNamesForEmployee(employee, technicianUsers)) names.add(name)
    }
    return [...names].sort()
  }, [employees, technicianUsers])

  useEffect(() => {
    if (technicianReportNames.length === 0) {
      setReportsByName({})
      return
    }
    const unsubs = technicianReportNames.map((name) =>
      onSnapshot(
        query(collection(db, "lucrari"), where("tehnicieni", "array-contains", name)),
        (snapshot) => {
          const rows: TechnicianReport[] = snapshot.docs.map((docSnap) => {
            const data = docSnap.data() as any
            const snapshotData = data?.raportSnapshot
            return {
              id: docSnap.id,
              tehnicieni: Array.isArray(data?.tehnicieni) ? data.tehnicieni.map(String) : [],
              durataInterventie: data?.durataInterventie ? String(data.durataInterventie) : undefined,
              timpSosire: data?.timpSosire ? String(data.timpSosire) : undefined,
              timpPlecare: data?.timpPlecare ? String(data.timpPlecare) : undefined,
              dataSosire: data?.dataSosire ? String(data.dataSosire) : undefined,
              raportSnapshot: snapshotData
                ? {
                    durataInterventie: snapshotData.durataInterventie ? String(snapshotData.durataInterventie) : undefined,
                    timpPlecare: snapshotData.timpPlecare ? String(snapshotData.timpPlecare) : undefined,
                  }
                : undefined,
            }
          })
          setReportsByName((prev) => ({ ...prev, [name]: rows }))
        },
        () => setReportsByName((prev) => ({ ...prev, [name]: [] })),
      ),
    )
    return () => unsubs.forEach((unsub) => unsub())
  }, [technicianReportNames])

  const technicianReports = useMemo(() => {
    const byId = new Map<string, TechnicianReport>()
    for (const name of technicianReportNames) {
      for (const row of reportsByName[name] ?? []) {
        if (row.id) byId.set(row.id, row)
      }
    }
    return [...byId.values()]
  }, [reportsByName, technicianReportNames])

  useEffect(() => {
    let unsub: null | (() => void) = null
    setTimesheetsLoading(true)
    setLoadError(null)
    unsub = subscribeTimesheetsForMonth({
      monthKey,
      onChange: (next) => {
        setTimesheets(next)
        setTimesheetsLoading(false)
      },
      onError: () => {
        setTimesheetsLoading(false)
        setLoadError("Nu am putut încărca condica. Încearcă din nou.")
      },
    })
    return () => unsub?.()
  }, [monthKey, reloadKey])

  useEffect(() => {
    const q = query(collection(db, "attendance"), where("status", "==", "active"))
    const unsub = onSnapshot(q, (snapshot) => {
      const next: Record<string, AttendanceSession> = {}
      snapshot.docs.forEach((docSnap) => {
        const data = docSnap.data() as any
        // Prefer explicit employeeId; fallback to mapping by userUid (older sessions / missing link).
        let employeeId = data.employeeId ? String(data.employeeId) : ""
        if (!employeeId && data.userId) {
          const byUser = employees.find((e) => String((e as any).userUid || "") === String(data.userId))
          if (byUser?.id) employeeId = byUser.id
        }
        if (!employeeId && data.userName) {
          const sessionName = normalizeNameForMatch(String(data.userName || ""))
          const byName = employees.find((e) => normalizeNameForMatch(getEmployeeFullName(e)) === sessionName)
          if (byName?.id) employeeId = byName.id
        }
        if (!employeeId) return
        const sessionStart = typeof data.sessionStart === "number"
          ? data.sessionStart
          : data.sessionStart?.toMillis?.()
        if (!sessionStart || !Number.isFinite(sessionStart)) return
        next[employeeId] = {
          id: docSnap.id,
          ...data,
          sessionStart,
          sessionEnd: data.sessionEnd
            ? (typeof data.sessionEnd === "number" ? data.sessionEnd : data.sessionEnd?.toMillis?.())
            : undefined,
          createdAt: typeof data.createdAt === "number" ? data.createdAt : data.createdAt?.toMillis?.() || Date.now(),
          updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : data.updatedAt?.toMillis?.() || Date.now(),
        } as AttendanceSession
      })
      setActiveSessions(next)
    })
    return () => unsub()
  }, [employees])

  useEffect(() => {
    if (!debugEnabled) return
    try {
      console.log("[CONDICA] month snapshot", {
        monthKey,
        employees: employees.length,
        timesheets: timesheets.length,
      })
    } catch {
      // ignore
    }
  }, [debugEnabled, monthKey, employees.length, timesheets.length])

  useEffect(() => {
    let unsub: null | (() => void) = null
    unsub = subscribeHrRequestsForMonth({
      monthKey,
      kinds: ["CO", "CFP", "CM", "DEL", "IN"],
      onChange: setLeaveRequests,
    })
    return () => unsub?.()
  }, [monthKey])

  useEffect(() => {
    let mounted = true
    if (!user?.uid) {
      setMyEmployeeId(undefined)
      return
    }
    void getEmployeeByUserUid(user.uid).then((emp) => {
      if (mounted) setMyEmployeeId(emp?.id)
    })
    return () => {
      mounted = false
    }
  }, [user?.uid])

  // Save compact mode preference to localStorage
  useEffect(() => {
    if (typeof window !== "undefined") {
      localStorage.setItem("condica-compact-mode", String(compactMode))
    }
  }, [compactMode])

  const visibleEmployees = useMemo(() => {
    const base = [...employees].sort((a, b) =>
      getEmployeeFullName(a).localeCompare(getEmployeeFullName(b))
    )
    const isAdminOrDispatcher = userData?.role === "admin" || userData?.role === "dispecer"
    if (isAdminOrDispatcher || !user?.uid) return base
    const uid = user.uid
    return base.filter((e) => {
      if (e.superiorUid && e.superiorUid === uid) return true
      const managerUidBySector = e.managerUidBySector || {}
      return Object.values(managerUidBySector).some((v) => String(v) === uid)
    })
  }, [employees, user?.uid, userData?.role])

  const filteredEmployees = useMemo(() => {
    if (!employeeFilter || employeeFilter === "all") return visibleEmployees
    return visibleEmployees.filter((e) => e.id === employeeFilter)
  }, [visibleEmployees, employeeFilter])

  useEffect(() => {
    if (employeeFilter === "all") return
    if (!employeeFilter) return
    const exists = visibleEmployees.some((e) => e.id === employeeFilter)
    if (!exists) {
      setEmployeeFilter(visibleEmployees[0]?.id ?? "all")
    }
  }, [visibleEmployees, employeeFilter])

  const getCell = (employeeId: string, day: number): TimesheetCell | undefined => {
    const ts = timesheets.find((t) => t.monthKey === monthKey && t.employeeId === employeeId)
    return ts?.days?.[String(day)]
  }

  const formatHmFromMs = (ms: number) => {
    const d = new Date(ms)
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  }

  const activeMetaByEmployee = useMemo(() => {
    const next: Record<string, { day: number; monthKey: TimesheetMonthKey; startLabel: string }> = {}
    Object.entries(activeSessions).forEach(([employeeId, session]) => {
      const startMs = session.sessionStart
      if (!startMs || !Number.isFinite(startMs)) return
      const d = new Date(startMs)
      const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` as TimesheetMonthKey
      next[employeeId] = { day: d.getDate(), monthKey: mk, startLabel: formatHmFromMs(startMs) }
    })
    return next
  }, [activeSessions])

  const isActiveCell = (employeeId: string, day: number) => {
    const meta = activeMetaByEmployee[employeeId]
    return Boolean(meta && meta.monthKey === monthKey && meta.day === day)
  }

  const getEmployeeTimesheet = (employeeId: string) => {
    return timesheets.find((t) => t.monthKey === monthKey && t.employeeId === employeeId) ?? null
  }

  const employeeById = useMemo(() => {
    return Object.fromEntries(employees.map((e) => [e.id, e] as const))
  }, [employees])

  const getEmployeeDefaultBreak = (employeeId: string): HMRange | null => {
    const emp = employeeById[employeeId]
    const start = String(emp?.pauzaStart || hrDefaults.pauzaStart || "").trim()
    const end = String(emp?.pauzaEnd || hrDefaults.pauzaEnd || "").trim()
    const r = { start, end }
    return isValidHMRange(r) ? r : null
  }

  const normalizeKey = (s: string) =>
    String(s || "")
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()

  const overlapMinutes = (aStart: number, aEnd: number, bStart: number, bEnd: number) => {
    const s = Math.max(aStart, bStart)
    const e = Math.min(aEnd, bEnd)
    return Math.max(0, e - s)
  }

  const sumEntryMinutes = (
    entries: NonNullable<TimesheetCell["entries"]>,
    predicate: (e: NonNullable<TimesheetCell["entries"]>[number]) => boolean,
    window?: { start: number; end: number },
  ) => {
    return entries.reduce((sum, e) => {
      if (!predicate(e)) return sum
      const s = parseHM(e.start)
      const en = parseHM(e.end)
      if (s == null || en == null || en <= s) return sum
      if (!window) return sum + (en - s)
      return sum + overlapMinutes(s, en, window.start, window.end)
    }, 0)
  }

  const getScheduleMinutes = (employeeId: string) => {
    const emp = employeeById[employeeId]
    const startRaw = String(emp?.programLucruStart || hrDefaults.programLucruStart || "08:00")
    const endRaw = String(emp?.programLucruEnd || hrDefaults.programLucruEnd || "16:30")
    const start = parseHM(startRaw)
    const end = parseHM(endRaw)
    if (start == null || end == null || end <= start) return null
    return { start, end, duration: end - start }
  }

  const countDaysInRangeForMonth = (startDate: string, endDate: string) => {
    const start = new Date(startDate)
    const end = new Date(endDate)
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0
    let count = 0
    const d = new Date(start)
    while (d <= end) {
      const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` as TimesheetMonthKey
      if (mk === monthKey) count += 1
      d.setDate(d.getDate() + 1)
    }
    return count
  }

  const hoursFromInterval = (startTime: string, endTime: string) => {
    const s = parseHM(startTime)
    const e = parseHM(endTime)
    if (s == null || e == null || e <= s) return 0
    return (e - s) / 60
  }

  const timesheetViews = useMemo(() => {
    const map = new Map<string, ReturnType<typeof calculateEmployeeTimesheetView>>()
    for (const employee of employees) {
      map.set(
        employee.id,
        calculateEmployeeTimesheetView({
          employeeId: employee.id,
          monthKey,
          timesheet: timesheets.find((t) => t.employeeId === employee.id && t.monthKey === monthKey) ?? null,
          employee,
          hrDefaults,
          requests: leaveRequests,
          holidays,
          technicianNames: technicianNamesForEmployee(employee, technicianUsers),
          reports: technicianReports,
        }),
      )
    }
    return map
  }, [employees, monthKey, timesheets, hrDefaults, leaveRequests, holidays, technicianUsers, technicianReports])

  const getSummary = (employeeId: string) => {
    return (
      timesheetViews.get(employeeId)?.summary ??
      calculateEmployeeTimesheetSummary({
        employeeId,
        monthKey,
        timesheet: getEmployeeTimesheet(employeeId),
        employee: employeeById[employeeId],
        hrDefaults,
        requests: leaveRequests,
        holidays,
      })
    )
  }

  const getBreakdown = (employeeId: string) => timesheetViews.get(employeeId)?.breakdown

  const openEdit = (params: { employeeId: string; day: number; anchorRect: { top: number; left: number; right: number; bottom: number; width: number; height: number } }) => {
    const same = selectedEmployeeId === params.employeeId && selectedDay === params.day
    if (same && cellOpen) {
      setCellOpen(false)
      return
    }
    setSelectedEmployeeId(params.employeeId)
    setSelectedDay(params.day)
    setAnchorRect(params.anchorRect)
    setCellOpen(true)
  }

  const currentEmployeeName = useMemo(() => {
    if (!selectedEmployeeId) return ""
    return employees.find((e) => e.id === selectedEmployeeId)?.fullName ?? selectedEmployeeId
  }, [selectedEmployeeId, employees])

  const selectedCell = useMemo(() => {
    if (!selectedEmployeeId || !selectedDay) return undefined
    return getCell(selectedEmployeeId, selectedDay)
  }, [selectedEmployeeId, selectedDay, timesheets, monthKey])

  const activeSessionStart = useMemo(() => {
    if (!selectedEmployeeId || !selectedDay) return null
    const meta = activeMetaByEmployee[selectedEmployeeId]
    if (!meta) return null
    if (meta.monthKey !== monthKey || meta.day !== selectedDay) return null
    return meta.startLabel
  }, [activeMetaByEmployee, selectedEmployeeId, selectedDay, monthKey])

  const selectedActiveSession = useMemo(() => {
    if (!selectedEmployeeId || !selectedDay) return null
    const meta = activeMetaByEmployee[selectedEmployeeId]
    if (!meta || meta.monthKey !== monthKey || meta.day !== selectedDay) return null
    return activeSessions[selectedEmployeeId] ?? null
  }, [activeMetaByEmployee, activeSessions, selectedEmployeeId, selectedDay, monthKey])

  useEffect(() => {
    if (!debugEnabled) return
    if (!selectedEmployeeId || !selectedDay) return
    const ts = timesheets.find((t) => t.monthKey === monthKey && t.employeeId === selectedEmployeeId)
    const dayKey = String(selectedDay)
    try {
      console.log("[CONDICA] cell snapshot", {
        monthKey,
        employeeId: selectedEmployeeId,
        day: selectedDay,
        dayKey,
        cell: ts?.days?.[dayKey] ?? null,
        timesheetDocExists: Boolean(ts),
      })
    } catch {
      // ignore
    }
  }, [debugEnabled, selectedEmployeeId, selectedDay, timesheets, monthKey])

  const subtitle = useMemo(() => {
    if (!selectedDay) return ""
    const [yStr, mStr] = monthKey.split("-")
    const date = new Date(Number(yStr), Number(mStr) - 1, selectedDay)
    return `Data ${formatRomanianDate(date)}`
  }, [monthKey, selectedDay])

  const selectedDateISO = useMemo(() => {
    if (!selectedDay) return null
    const [yStr, mStr] = monthKey.split("-")
    const dd = String(selectedDay).padStart(2, "0")
    return `${yStr}-${mStr}-${dd}`
  }, [monthKey, selectedDay])

  const selectedApprovedRequest = useMemo(() => {
    if (!selectedEmployeeId || !selectedDateISO) return null
    const date = selectedDateISO
    const approved = leaveRequests.filter((r) => r.status === "approved" && r.employeeId === selectedEmployeeId)
    const inRange = (start: string, end: string) => start <= date && date <= end
    for (const r of approved) {
      const p: any = r.payload as any
      if (r.kind === "IN" || r.kind === "ADD_OVERTIME" || r.kind === "CORRECT_HOURS") {
        if (String(p?.date || "") === date) return r
        continue
      }
      if (r.kind === "CO" || r.kind === "CFP" || r.kind === "CM" || r.kind === "DEL") {
        const s = String(p?.startDate || "")
        const e = String(p?.endDate || "")
        if (s && e && inRange(s, e)) return r
      }
    }
    return null
  }, [leaveRequests, selectedEmployeeId, selectedDateISO])

  const selectedApprovedRequestLabel = useMemo(() => {
    const r = selectedApprovedRequest
    if (!r) return null
    const p: any = r.payload as any
    if (r.kind === "IN") {
      return `${hrRequestKindLabel(r.kind)} • ${String(p?.date || "—")} • ${String(p?.startTime || "—")}–${String(p?.endTime || "—")}`
    }
    if (r.kind === "ADD_OVERTIME") {
      const duration = formatOvertimeDuration(p?.overtimeHours)
      return duration !== "—"
        ? `${hrRequestKindLabel(r.kind)} • ${duration}`
        : hrRequestKindLabel(r.kind)
    }
    if (r.kind === "CORRECT_HOURS") {
      return `${hrRequestKindLabel(r.kind)} • ${String(p?.date || "—")}`
    }
    if (r.kind === "CO" || r.kind === "CFP" || r.kind === "CM" || r.kind === "DEL") {
      return `${hrRequestKindLabel(r.kind)} • ${String(p?.startDate || "—")} → ${String(p?.endDate || "—")}`
    }
    return hrRequestKindLabel(r.kind)
  }, [selectedApprovedRequest])

  const daysFromRequestInMonth = (reqKind: HrRequestKind, payload: any, mk: TimesheetMonthKey): number[] => {
    if (!payload) return []
    const set = new Set<number>()
    const isInMonth = (iso: string) => String(iso).startsWith(`${mk}-`)
    if (reqKind === "IN") {
      const date = String(payload?.date || "")
      if (isInMonth(date)) {
        const d = Number(date.slice(`${mk}-`.length))
        if (Number.isFinite(d) && d >= 1 && d <= 31) set.add(d)
      }
      return Array.from(set).sort((a, b) => a - b)
    }
    if (reqKind === "CO" || reqKind === "CFP" || reqKind === "CM" || reqKind === "DEL") {
      const start = String(payload?.startDate || "")
      const end = String(payload?.endDate || "")
      if (!start || !end) return []
      enumerateDatesInclusive(start, end).forEach((iso) => {
        if (!isInMonth(iso)) return
        const d = Number(iso.slice(`${mk}-`.length))
        if (Number.isFinite(d) && d >= 1 && d <= 31) set.add(d)
      })
      return Array.from(set).sort((a, b) => a - b)
    }
    return []
  }

  const openEditApprovedRequest = () => {
    if (!selectedApprovedRequest) return
    // deep clone payload for safe editing
    const original = JSON.parse(JSON.stringify(selectedApprovedRequest.payload ?? {}))
    setEditApprovedOriginalPayload(original)
    setEditApprovedPayload(JSON.parse(JSON.stringify(original)))
    setEditApprovedRequestOpen(true)
  }

  const saveEditApprovedRequest = async () => {
    if (!user?.uid) return
    if (!selectedApprovedRequest?.id || !editApprovedPayload) return
    try {
      setEditApprovedRequestSaving(true)
      const requestId = selectedApprovedRequest.id

      await updateHrRequestByManager({
        requestId: selectedApprovedRequest.id,
        managerUid: user.uid,
        updates: { payload: editApprovedPayload },
      })

      const sync = await syncHrRequestToTimesheets({
        requestId,
        employeeId: selectedApprovedRequest.employeeId,
        kind: selectedApprovedRequest.kind,
        payload: editApprovedPayload,
        oldPayload: editApprovedOriginalPayload,
        overwriteConflicts: true,
      })

      toast({ title: "Actualizat", description: "Am actualizat cererea aprobată." })
      if (sync.updated || sync.removed || sync.skipped) {
        toast({
          title: "Condică sincronizată",
          description: `Actualizate: ${sync.updated} • Șterse: ${sync.removed} • Sărite (conflict): ${sync.skipped}`,
        })
      }
      setEditApprovedRequestOpen(false)
    } catch (e: any) {
      toast({ title: "Eroare", description: e?.message || "Nu am putut actualiza cererea.", variant: "destructive" })
    } finally {
      setEditApprovedRequestSaving(false)
    }
  }

  const calculateOvertimeBank = (employeeId: string) => {
    return timesheetViews.get(employeeId)?.bank ?? { overtime: 0, display: "+0.0h" }
  }

  const kpis = useMemo(
    () => calculateMonthKPIs(monthKey, visibleEmployees, timesheets, hrDefaults, activeMetaByEmployee),
    [monthKey, visibleEmployees, timesheets, hrDefaults, activeMetaByEmployee]
  )

  const holidayLabelsByDay = useMemo(() => {
    const map: Record<number, string | undefined> = {}
    const prefix = `${monthKey}-`
    holidays.forEach((h) => {
      if (!h?.date?.startsWith(prefix)) return
      const dayStr = h.date.slice(prefix.length)
      const d = Number(dayStr)
      if (!Number.isFinite(d) || d < 1 || d > 31) return
      map[d] = h.label || "Sărbătoare legală"
    })
    return map
  }, [holidays, monthKey])

  const requestMetaByEmployeeDay = useMemo(() => {
    const map: Record<string, Record<number, { kind: HrRequestKind; label: string }>> = {}
    const approved = leaveRequests.filter((r) => r.status === "approved")
    const isInMonth = (dateStr: string) => String(dateStr).startsWith(`${monthKey}-`)

    const addDay = (employeeId: string, dateStr: string, kind: HrRequestKind) => {
      if (!isInMonth(dateStr)) return
      const dayStr = dateStr.slice(`${monthKey}-`.length)
      const day = Number(dayStr)
      if (!Number.isFinite(day) || day < 1 || day > 31) return
      if (!map[employeeId]) map[employeeId] = {}
      if (!map[employeeId][day]) {
        map[employeeId][day] = { kind, label: hrRequestKindLabel(kind) }
      }
    }

    approved.forEach((req) => {
      if (!req.employeeId) return
      const kind = req.kind
      const payload: any = req.payload as any
      if (kind === "CO" || kind === "CFP" || kind === "CM" || kind === "DEL") {
        if (!payload?.startDate || !payload?.endDate) return
        enumerateDatesInclusive(String(payload.startDate), String(payload.endDate)).forEach((d) => addDay(req.employeeId, d, kind))
        return
      }
      if (kind === "IN") {
        if (!payload?.date) return
        addDay(req.employeeId, String(payload.date), kind)
      }
    })

    return map
  }, [leaveRequests, monthKey])

  const extraColumns: TimesheetExtraColumn[] = useMemo(
    () => [
      {
        id: "zile_lucrate",
        label: (
          <ColumnInfoLabel
            label="Zile lucrate"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">Formula</div>
                <div>
                  <b>Zile lucrate</b> = numărul de zile din luna selectată care sunt completate în condică (nu sunt „goale”).
                </div>
                <div className="text-muted-foreground">Include orice tip de zi (lucru, weekend, sărbătoare, concedii etc.), atâta timp cât există o înregistrare.</div>
              </div>
            }
          />
        ),
        widthPx: 90,
        render: (e) => getSummary(e.id).zileLucrate,
      },
      {
        id: "tichete_masa",
        label: (
          <ColumnInfoLabel
            label="Tichete de masă"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">Formula</div>
                <div>
                  <b>Tichete</b> = numărul de zile cu <b>WORK</b>, doar <b>L–V</b>, non-sărbătoare legală, fără
                  cereri aprobate <b>CO/CFP/CM/DEL/IN</b>, cu ore efective <b>{">"} 0</b>.
                </div>
                <div className="text-muted-foreground">
                  Orele efective sunt calculate din intervalele zilei (cu pauze), iar fallback-ul este câmpul de ore al celulei.
                </div>
              </div>
            }
          />
        ),
        widthPx: 110,
        render: (e) => getSummary(e.id).ticheteMasa,
      },
      {
        id: "ore_prezenta",
        label: (
          <ColumnInfoLabel
            label="Ore prezență"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">Formula</div>
                <div>
                  <b>Ore prezență</b> = suma orelor trecute în condică pentru zilele de <b>lucru</b> (WORK).
                </div>
                <div className="text-muted-foreground">
                  Zilele care nu sunt „WORK” nu intră aici. Click pe sumă arată zilele.
                </div>
              </div>
            }
          />
        ),
        widthPx: 110,
        render: (e) => {
          const orePrezenta = getSummary(e.id).orePrezenta
          return (
            <SummaryDayBreakdown
              value={minutesToHM(Math.round(Number(orePrezenta || 0) * 60))}
              lines={getBreakdown(e.id)?.prezenta ?? []}
            />
          )
        },
      },
      {
        id: "ore_lucrate_efectiv",
        label: (
          <ColumnInfoLabel
            label="Ore lucrate efectiv"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">Formula</div>
                <div>
                  Doar pentru <b>tehnicieni</b>. Suma duratelor din rapoartele în care apar în luna selectată.
                  Dacă sunt mai mulți tehnicieni pe același raport, fiecare primește durata întreagă.
                </div>
                <div className="text-muted-foreground">
                  Nu se calculează din condică. Pentru ceilalți salariați coloana rămâne goală.
                </div>
              </div>
            }
          />
        ),
        widthPx: 140,
        render: (e) => {
          const summary = getSummary(e.id)
          if (!summary.oreLucrateEfectivAplicabil) return "—"
          return (
            <SummaryDayBreakdown
              value={minutesToHM(Math.round(Number(summary.oreLucrateEfectiv || 0) * 60))}
              lines={getBreakdown(e.id)?.lucrateEfectiv ?? []}
              emptyLabel="Niciun raport în luna aceasta."
            />
          )
        },
      },
      { 
        id: "banca_ore", 
        label: (
          <ColumnInfoLabel
            label="Bancă de ore"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">Formula</div>
                <div>
                  <b>Bancă</b> = ore de prezență − (8 ore × numărul zilelor cu cod WORK).
                </div>
                <div className="text-muted-foreground">
                  Pozitiv = peste normă; negativ = sub normă. Concediile și zilele fără WORK nu scad banca.
                </div>
              </div>
            }
          />
        ), 
        widthPx: 110, 
        render: (e) => {
          const bank = calculateOvertimeBank(e.id)
          const days = getBreakdown(e.id)?.banca ?? []
          return (
            <SummaryDayBreakdown
              lines={days}
              footer={days.length ? `Bancă = prezență − 8 × ${days.length} zile WORK` : undefined}
              value={
                <span className={cn(
                  "font-semibold",
                  bank.overtime > 0 ? "text-emerald-600" : bank.overtime < 0 ? "text-rose-600" : "text-muted-foreground"
                )}>
                  {bank.display}
                </span>
              }
            />
          )
        }
      },
      {
        id: "traseu_la",
        label: (
          <ColumnInfoLabel
            label="Ore traseu la client"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">Formula</div>
                <div>
                  Se adună durata intervalelor marcate <b>„Traseu către client”</b>.
                </div>
                <div className="text-muted-foreground">Durata unui interval = ora de final − ora de start.</div>
              </div>
            }
          />
        ),
        widthPx: 130,
        render: (e) => (
          <SummaryDayBreakdown
            value={getSummary(e.id).oreTraseuLaClient}
            lines={getBreakdown(e.id)?.traseuLa ?? []}
          />
        ),
      },
      {
        id: "traseu_de",
        label: (
          <ColumnInfoLabel
            label="Ore traseu de la client"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">Formula</div>
                <div>
                  Se adună durata intervalelor marcate <b>„Traseu către casă”</b>.
                </div>
              </div>
            }
          />
        ),
        widthPx: 140,
        render: (e) => (
          <SummaryDayBreakdown
            value={getSummary(e.id).oreTraseuDeLaClient}
            lines={getBreakdown(e.id)?.traseuDe ?? []}
          />
        ),
      },
      {
        id: "co",
        label: (
          <ColumnInfoLabel
            label="Zile CO"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">Formula</div>
                <div>
                  <b>Zile CO</b> = numărul de zile din cererile de <b>concediu de odihnă</b> <b>aprobate</b> care se suprapun cu luna selectată.
                </div>
                <div className="text-muted-foreground">Se ia din cererile aprobate, nu din ce este completat manual în ziua respectivă.</div>
              </div>
            }
          />
        ),
        widthPx: 80,
        render: (e) => getSummary(e.id).co,
      },
      {
        id: "del",
        label: (
          <ColumnInfoLabel
            label="Zile DEL"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">Formula</div>
                <div>
                  <b>Zile DEL</b> = numărul de zile din cererile de <b>delegație</b> <b>aprobate</b> care se suprapun cu luna selectată.
                </div>
              </div>
            }
          />
        ),
        widthPx: 80,
        render: (e) => getSummary(e.id).del,
      },
      {
        id: "in",
        label: (
          <ColumnInfoLabel
            label="Ore Învoire"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">Formula</div>
                <div>
                  <b>Ore Învoire</b> = suma duratelor din cererile <b>IN aprobate</b> (ora final − ora start), pentru zile din luna selectată.
                </div>
              </div>
            }
          />
        ),
        widthPx: 110,
        render: (e) => (
          <SummaryDayBreakdown
            value={getSummary(e.id).totalTimpIN}
            lines={getBreakdown(e.id)?.invoire ?? []}
          />
        ),
      },
      {
        id: "ore_suplimentare",
        label: (
          <ColumnInfoLabel
            label="Ore suplimentare"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">150%</div>
                <div>
                  Suma cererilor de <b>ore suplimentare aprobate</b>, pentru toți salariații, în zilele de luni–sâmbătă care nu sunt sărbătoare legală.
                </div>
                <div className="text-muted-foreground">Cererile din duminică sau sărbătoare legală nu intră aici.</div>
              </div>
            }
          />
        ),
        widthPx: 140,
        render: (e) => (
          <SummaryDayBreakdown
            value={getSummary(e.id).oreSuplimentare}
            lines={getBreakdown(e.id)?.suplimentare ?? []}
          />
        ),
      },
      {
        id: "ore_sl",
        label: (
          <ColumnInfoLabel
            label="Ore sărbători legale + Duminică"
            tooltip={
              <div className="space-y-2">
                <div className="font-semibold">200%</div>
                <div>
                  Orele pontate în <b>duminică</b> și în <b>sărbători legale</b>, plus cererile de ore suplimentare aprobate în aceleași zile.
                </div>
                <div className="text-muted-foreground">
                  Dacă ziua nu are ore trecute, contribuie cu 0. O cerere deja scrisă în condică nu se adună a doua oară.
                </div>
              </div>
            }
          />
        ),
        widthPx: 180,
        render: (e) => (
          <SummaryDayBreakdown
            value={getSummary(e.id).oreSarbatoriLegale}
            lines={getBreakdown(e.id)?.sarbatoriDuminica ?? []}
          />
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [timesheetViews]
  )

  return (
    <TooltipProvider>
      <DashboardShell>
        <DashboardHeader
          heading="Condică prezență"
          text=""
          headerAction={
            <div className="flex flex-col sm:flex-row gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLegendOpen((v) => !v)}
            >
              Vezi legendă
            </Button>
            <Button
              variant={viewMode === "grid" ? "default" : "outline"}
              size="sm"
              onClick={() => setViewMode(viewMode === "grid" ? "list" : "grid")}
            >
              {viewMode === "grid" ? <LayoutGrid className="h-4 w-4 mr-2" /> : <List className="h-4 w-4 mr-2" />}
              {viewMode === "grid" ? "Grid" : "Listă"}
            </Button>
            {viewMode === "grid" && (
              <Button
                variant={compactMode ? "default" : "outline"}
                size="sm"
                onClick={() => setCompactMode(!compactMode)}
                title={compactMode ? "Modul detaliat" : "Modul compact"}
              >
                {compactMode ? <Maximize2 className="h-4 w-4 mr-2" /> : <Minimize2 className="h-4 w-4 mr-2" />}
                {compactMode ? "Detaliat" : "Compact"}
              </Button>
            )}
            {userData?.role === "admin" || userData?.role === "dispecer" ? (
              <Button variant="outline" size="sm" onClick={() => setHolidaysOpen(true)}>
                Sărbători legale
              </Button>
            ) : null}
            {userData?.role === "admin" || userData?.role === "dispecer" ? (
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  try {
                    const d = new Date()
                    d.setDate(d.getDate() - 1)
                    d.setHours(0, 0, 0, 0)
                    await syncAttendanceToTimesheet(d)
                    toast({ title: "Sincronizare completă", description: "Am re-sincronizat pontajul pentru ziua de ieri." })
                  } catch (err) {
                    toast({
                      title: "Eroare la sincronizare",
                      description: err instanceof Error ? err.message : "Nu am putut re-sincroniza pontajul.",
                      variant: "destructive",
                    })
                  }
                }}
              >
                Re-sincronizează (ieri)
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              onClick={() => exportTimesheetsToCSV(monthKey, filteredEmployees, timesheets, { requests: leaveRequests, holidays, hrDefaults })}
            >
              <Download className="h-4 w-4 mr-2" />
              Export CSV
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setDeleteDefaults({ employeeId: employeeFilter !== "all" ? employeeFilter : undefined, startDate: `${monthKey}-01`, endDate: `${monthKey}-01` })
                setDeleteOpen(true)
              }}
              className="sm:order-last border-primary text-primary hover:bg-primary/10"
            >
              <Trash2 className="h-4 w-4 mr-2" />
              Șterge
            </Button>
            <Button
              onClick={() => {
                setAddDefaults({ employeeId: employeeFilter !== "all" ? employeeFilter : undefined })
                setAddOpen(true)
              }}
              className="sm:order-last"
            >
              <Plus className="h-4 w-4 mr-2" />
              Adaugă
            </Button>
            <Input
              type="month"
              value={toMonthInputValue(monthKey)}
              onChange={(e) => setMonthKey(fromMonthInputValue(e.target.value))}
              className="w-[170px]"
            />
            <Select value={employeeFilter} onValueChange={setEmployeeFilter}>
              <SelectTrigger className="w-[220px]">
                <SelectValue placeholder="Filtru salariat" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Toți salariații</SelectItem>
                {employees
                  .slice()
                  .sort((a, b) => getEmployeeFullName(a).localeCompare(getEmployeeFullName(b)))
                  .map((e) => (
                    <SelectItem key={e.id} value={e.id}>
                      {getEmployeeFullName(e)}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            </div>
          }
        />

      {employeesLoading || timesheetsLoading ? (
        <div data-testid="condica-loading" className="mb-4 text-sm text-muted-foreground">Se încarcă condica...</div>
      ) : null}
      {loadError ? (
        <div data-testid="condica-error" role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <span>{loadError}</span>
          <Button variant="outline" size="sm" onClick={() => setReloadKey((value) => value + 1)}>Reîncearcă</Button>
        </div>
      ) : null}
      {!employeesLoading && !timesheetsLoading && !loadError && filteredEmployees.length === 0 ? (
        <div data-testid="condica-empty" className="mb-4 rounded-md border px-3 py-2 text-sm text-muted-foreground">Nu există salariați activi pentru filtrul selectat.</div>
      ) : null}

      {userData?.role !== "admin" && userData?.role !== "dispecer" ? (
        <div className="mb-3 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-700">
          Afișez doar salariații pe care îi coordonezi.
        </div>
      ) : null}

      {/* KPI Dashboard Cards */}
      <TooltipProvider>
      <div className="grid gap-3 md:grid-cols-5 mb-4">
        <Card className="border-l-4 border-l-emerald-500">
          <CardHeader className="pb-1 pt-3">
            <CardTitle className="text-xs text-muted-foreground flex items-center justify-between gap-2">
              <span>Ore lucrate luna</span>
              <InfoTooltipButton
                tooltip={
                  <>
                    <b>Total ore</b> = suma orelor din condică pentru toate zilele de lucru (WORK), în luna selectată.
                    <br />
                    Dacă într-o zi de lucru nu există intervale sau un total salvat, se consideră <b>0 ore</b>.
                  </>
                }
                contentClassName="max-w-[320px]"
              />
            </CardTitle>
          </CardHeader>
          <CardContent className="pb-3">
            <div data-testid="condica-kpi-total-hours" className="text-xl font-bold text-emerald-700">{kpis.totalHoursMonth}h</div>
          </CardContent>
        </Card>
        
        <Card className="border-l-4 border-l-blue-500">
          <CardHeader className="pb-1 pt-3">
            <CardTitle className="text-xs text-muted-foreground flex items-center justify-between gap-2">
              <span>Angajați activi azi</span>
              <InfoTooltipButton
                tooltip={
                  <>
                    Numărul de salariați din lista afișată care au <b>pontaj activ</b> (Play fără Stop) <b>astăzi</b>.
                    <br />
                    Se calculează doar pentru <b>luna curentă</b>.
                  </>
                }
                contentClassName="max-w-[320px]"
              />
            </CardTitle>
          </CardHeader>
          <CardContent className="pb-3">
            <div className="text-xl font-bold text-blue-700">{kpis.activeEmployeesToday}</div>
          </CardContent>
        </Card>
        
        <Card className="border-l-4 border-l-amber-500">
          <CardHeader className="pb-1 pt-3">
            <CardTitle className="text-xs text-muted-foreground flex items-center justify-between gap-2">
              <span>În concediu (CO)</span>
              <InfoTooltipButton
                tooltip={
                  <>
                    Numărul de salariați care au în condică, la data de <b>astăzi</b>, codul <b>CO</b>.
                    <br />
                    Se calculează doar pentru <b>luna curentă</b>.
                  </>
                }
                contentClassName="max-w-[320px]"
              />
            </CardTitle>
          </CardHeader>
          <CardContent className="pb-3">
            <div className="text-xl font-bold text-amber-700">{kpis.employeesOnLeave}</div>
          </CardContent>
        </Card>
        
        <Card className={`border-l-4 ${kpis.diffHours >= 0 ? 'border-l-emerald-500' : 'border-l-rose-500'}`}>
          <CardHeader className="pb-1 pt-3">
            <CardTitle className="text-xs text-muted-foreground flex items-center justify-between gap-2">
              <span>Peste/Sub normă</span>
              <InfoTooltipButton
                tooltip={
                  <>
                    <b>Diferență</b> = (total ore de lucru din condică) − (8 ore × numărul zilelor de lucru), cumulat pe salariații afișați.
                    <br />
                    Pozitiv = peste normă; negativ = sub normă.
                  </>
                }
                contentClassName="max-w-[320px]"
              />
            </CardTitle>
          </CardHeader>
          <CardContent className="pb-3">
            <div className={`text-xl font-bold ${kpis.diffHours >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
              {kpis.diffHours >= 0 ? '+' : ''}{kpis.diffHours}h
            </div>
          </CardContent>
        </Card>
        
        <Card className="border-l-4 border-l-primary">
          <CardHeader className="pb-1 pt-3">
            <CardTitle className="text-xs text-muted-foreground flex items-center justify-between gap-2">
              <span>Medie ore/angajat</span>
              <InfoTooltipButton
                tooltip={
                  <>
                    <b>Medie</b> = (total ore de lucru din condică) / (număr salariați afișați).
                    <br />
                    Se calculează doar din zilele de lucru (WORK).
                  </>
                }
                contentClassName="max-w-[320px]"
              />
            </CardTitle>
          </CardHeader>
          <CardContent className="pb-3">
            <div className="text-xl font-bold text-primary">{kpis.avgHoursPerEmployee.toFixed(1)}h</div>
          </CardContent>
        </Card>
      </div>
      </TooltipProvider>

      {legendOpen ? (
        <div className="fixed bottom-4 right-4 z-40 w-[320px] max-w-[calc(100vw-32px)]">
          <Card className="shadow-xl">
            <CardHeader className="py-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm">Legendă</CardTitle>
                <Button variant="ghost" size="sm" onClick={() => setLegendOpen(false)}>
                  Închide
                </Button>
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              <TimesheetLegend />
            </CardContent>
          </Card>
        </div>
      ) : null}

      <div className="mb-8">
        {viewMode === "grid" ? (
          <TimesheetGrid
            monthKey={monthKey}
            employees={filteredEmployees}
            getCell={getCell}
            onCellClick={openEdit}
            isActiveCell={isActiveCell}
            extraColumns={extraColumns}
            holidayLabelsByDay={holidayLabelsByDay}
            requestMetaByEmployeeDay={requestMetaByEmployeeDay}
            className="shadow-sm"
            compact={compactMode}
            getDefaultBreakForEmployee={getEmployeeDefaultBreak}
          />
        ) : (
          <TimesheetListView
            monthKey={monthKey}
            employees={filteredEmployees}
            getCell={getCell}
            onCellClick={openEdit}
            isActiveCell={isActiveCell}
            holidayLabelsByDay={holidayLabelsByDay}
            requestMetaByEmployeeDay={requestMetaByEmployeeDay}
            getDefaultBreakForEmployee={getEmployeeDefaultBreak}
          />
        )}
      </div>

      <LegalHolidaysDialog
        open={holidaysOpen}
        onOpenChange={setHolidaysOpen}
        year={Number(monthKey.split("-")[0])}
        items={holidays}
        onSave={async (items) => {
          const year = Number(monthKey.split("-")[0])
          if (!Number.isFinite(year)) return
          await saveHrHolidays({ year, items, updatedByUid: user?.uid })
        }}
      />

      <DayEntryPopover
        open={cellOpen}
        onOpenChange={(v) => {
          setCellOpen(v)
          if (!v) setAnchorRect(null)
        }}
        title={currentEmployeeName}
        subtitle={subtitle}
        cell={selectedCell}
        activeSessionStart={activeSessionStart}
        activeSession={selectedActiveSession}
        anchorRect={anchorRect}
        approvedRequestLabel={selectedApprovedRequestLabel}
        onOpenEditApprovedRequest={selectedApprovedRequest ? openEditApprovedRequest : null}
        onOpenAddDialog={() => {
          if (!selectedEmployeeId || !selectedDateISO) return
          setCellOpen(false)
          setAnchorRect(null)
          setAddDefaults({ employeeId: selectedEmployeeId, startDate: selectedDateISO })
          setAddOpen(true)
        }}
        onOpenDeleteDialog={() => {
          if (!selectedEmployeeId || !selectedDateISO) return
          setCellOpen(false)
          setAnchorRect(null)
          setDeleteDefaults({ employeeId: selectedEmployeeId, startDate: selectedDateISO, endDate: selectedDateISO })
          setDeleteOpen(true)
        }}
        onSaveCell={async (next) => {
          if (!selectedEmployeeId || !selectedDay) return
          const normalized: TimesheetCell = {
            ...next,
            code: (next.code ?? "WORK") as TimesheetCode,
          }
          try {
            await upsertTimesheetCell({ monthKey, employeeId: selectedEmployeeId, day: selectedDay, cell: normalized })
          } catch (error) {
            toast({
              title: "Eroare",
              description: error instanceof Error ? error.message : "Nu am putut salva ziua din condică.",
              variant: "destructive",
            })
            throw error
          }
        }}
        dateISO={selectedDateISO}
        defaultBreak={selectedEmployeeId ? getEmployeeDefaultBreak(selectedEmployeeId) : null}
      />

      <Dialog
        open={editApprovedRequestOpen}
        onOpenChange={(v) => {
          if (editApprovedRequestSaving) return
          setEditApprovedRequestOpen(v)
          if (!v) {
            setEditApprovedPayload(null)
            setEditApprovedOriginalPayload(null)
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Editează cererea aprobată</DialogTitle>
          </DialogHeader>

          {selectedApprovedRequest && editApprovedPayload ? (
            <div className="space-y-4">
              <div className="rounded-lg border p-3 bg-muted/20">
                <div className="text-sm">
                  <span className="text-muted-foreground">Tip:</span>{" "}
                  <span className="font-semibold">{hrRequestKindLabel(selectedApprovedRequest.kind)}</span>
                </div>
                <div className="text-xs text-muted-foreground mt-1">
                  Notă: editarea de aici modifică <b>cererea HR</b> (nu completează automat condica).
                </div>
              </div>

              {(selectedApprovedRequest.kind === "CO" ||
                selectedApprovedRequest.kind === "CFP" ||
                selectedApprovedRequest.kind === "CM" ||
                selectedApprovedRequest.kind === "DEL") && (
                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-2">
                    <Label>De la</Label>
                    <Input
                      type="date"
                      value={String(editApprovedPayload.startDate || "")}
                      onChange={(e) => setEditApprovedPayload({ ...editApprovedPayload, startDate: e.target.value })}
                      disabled={editApprovedRequestSaving}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label>Până la</Label>
                    <Input
                      type="date"
                      value={String(editApprovedPayload.endDate || "")}
                      onChange={(e) => setEditApprovedPayload({ ...editApprovedPayload, endDate: e.target.value })}
                      disabled={editApprovedRequestSaving}
                    />
                  </div>
                </div>
              )}

              {selectedApprovedRequest.kind === "IN" && (
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="grid gap-2">
                    <Label>Data</Label>
                    <Input
                      type="date"
                      value={String(editApprovedPayload.date || "")}
                      onChange={(e) => setEditApprovedPayload({ ...editApprovedPayload, date: e.target.value })}
                      disabled={editApprovedRequestSaving}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label>Ora start</Label>
                    <Input
                      type="time"
                      value={String(editApprovedPayload.startTime || "")}
                      onChange={(e) => setEditApprovedPayload({ ...editApprovedPayload, startTime: e.target.value })}
                      disabled={editApprovedRequestSaving}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label>Ora end</Label>
                    <Input
                      type="time"
                      value={String(editApprovedPayload.endTime || "")}
                      onChange={(e) => setEditApprovedPayload({ ...editApprovedPayload, endTime: e.target.value })}
                      disabled={editApprovedRequestSaving}
                    />
                  </div>
                </div>
              )}

              <div className="grid gap-2">
                <Label>Motiv (opțional)</Label>
                <Textarea
                  value={String(editApprovedPayload.reason ?? "")}
                  onChange={(e) => setEditApprovedPayload({ ...editApprovedPayload, reason: e.target.value })}
                  rows={3}
                  disabled={editApprovedRequestSaving}
                />
              </div>
            </div>
          ) : null}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setEditApprovedRequestOpen(false)} disabled={editApprovedRequestSaving}>
              Anulează
            </Button>
            <Button onClick={saveEditApprovedRequest} disabled={editApprovedRequestSaving || !selectedApprovedRequest || !editApprovedPayload}>
              {editApprovedRequestSaving ? (
                <>
                  <Spinner className="h-4 w-4 mr-2 border-muted-foreground border-t-transparent" />
                  Se salvează...
                </>
              ) : (
                "Salvează"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AddDayEntryDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        employees={employees}
        defaultEmployeeId={addDefaults?.employeeId ?? (employeeFilter !== "all" ? employeeFilter : undefined)}
        defaultStartDate={addDefaults?.startDate}
        defaultBreakStart={
          (() => {
            const id = addDefaults?.employeeId ?? (employeeFilter !== "all" ? employeeFilter : undefined)
            if (!id) return hrDefaults.pauzaStart
            return employeeById[id]?.pauzaStart || hrDefaults.pauzaStart
          })() || undefined
        }
        defaultBreakEnd={
          (() => {
            const id = addDefaults?.employeeId ?? (employeeFilter !== "all" ? employeeFilter : undefined)
            if (!id) return hrDefaults.pauzaEnd
            return employeeById[id]?.pauzaEnd || hrDefaults.pauzaEnd
          })() || undefined
        }
        allowedMonthKey={monthKey}
        onSubmitRange={async ({ employeeId, startDate, endDate, project, entries, breaks, includeConcediu, includeSarbatori, includeWeekend, hours, monthKey: submittedMonthKey }) => {
          // Basic date range: we only support same-month ranges for now.
          if (submittedMonthKey !== monthKey) throw new Error("Alege o dată în luna afișată în condică.")
          const start = new Date(startDate)
          const end = new Date(endDate)
          if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
            throw new Error("Intervalul de date este invalid.")
          }

          const entryOverlap = findOverlapPair(entries)
          if (entryOverlap) {
            toast({
              title: "Intervale suprapuse",
              description: `Conflict între ${entryOverlap.a} și ${entryOverlap.b}.`,
              variant: "destructive",
            })
            throw new Error("Intervale suprapuse.")
          }
          const breakOverlap = findOverlapPair(breaks)
          if (breakOverlap) {
            toast({
              title: "Pauze suprapuse",
              description: `Conflict între ${breakOverlap.a} și ${breakOverlap.b}.`,
              variant: "destructive",
            })
            throw new Error("Pauze suprapuse.")
          }
          const breakOutside = findBreakOutsideEntries(entries, breaks)
          if (breakOutside) {
            toast({
              title: "Pauză în afara intervalelor",
              description: `Pauza ${breakOutside.breakLabel} trebuie să fie în interiorul unui interval de lucru.`,
              variant: "destructive",
            })
            throw new Error("Pauza trebuie să fie în interiorul unui interval de lucru.")
          }

          const cells: Array<{ day: number; cell: TimesheetCell }> = []
          const d = new Date(start)
          while (d <= end) {
            const day = d.getDate()
            // Skip weekends/holidays/etc only if toggles are off and the existing code indicates such.
            const existing = getCell(employeeId, day)
            const existingCode = existing?.code
            if (existingCode === "CO" && !includeConcediu) {
              d.setDate(d.getDate() + 1)
              continue
            }
            if (existingCode === "SL" && !includeSarbatori) {
              d.setDate(d.getDate() + 1)
              continue
            }
            if (existingCode === "WE" && !includeWeekend) {
              d.setDate(d.getDate() + 1)
              continue
            }

            const existingOverlap = findOverlapWithExisting(existing?.entries ?? [], entries)
            if (existingOverlap) {
              toast({
                title: "Intervale suprapuse",
                description: `Conflict între ${existingOverlap.incoming} și ${existingOverlap.existing} în data ${String(day).padStart(2, "0")}.${monthKey.split("-")[1]}.${monthKey.split("-")[0]}.`,
                variant: "destructive",
              })
              throw new Error("Intervale suprapuse.")
            }
            const breakExistingOverlap = findOverlapWithExisting(existing?.breaks ?? [], breaks)
            if (breakExistingOverlap) {
              toast({
                title: "Pauze suprapuse",
                description: `Conflict între ${breakExistingOverlap.incoming} și ${breakExistingOverlap.existing} în data ${String(day).padStart(2, "0")}.${monthKey.split("-")[1]}.${monthKey.split("-")[0]}.`,
                variant: "destructive",
              })
              throw new Error("Pauze suprapuse.")
            }

            const cell: TimesheetCell = {
              code: existingCode && existingCode !== "EMPTY" ? existingCode : "WORK",
              hours,
              entries: entries.map((e) => ({ ...e, project: project ?? e.project })),
              breaks,
            }
            cells.push({ day, cell })
            d.setDate(d.getDate() + 1)
          }
          await upsertTimesheetCells({ monthKey, employeeId, cells })
        }}
      />

      <DeleteTimesheetDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        employees={employees}
        defaultEmployeeId={deleteDefaults?.employeeId ?? (employeeFilter !== "all" ? employeeFilter : undefined)}
        defaultStartDate={deleteDefaults?.startDate ?? `${monthKey}-01`}
        defaultEndDate={deleteDefaults?.endDate ?? `${monthKey}-01`}
        onSubmitRange={async ({ employeeId, startDate, endDate, deleteEntries, deleteBreaks, monthKey: mk }) => {
          // Deleting is supported only within the currently displayed month.
          if (mk !== monthKey) throw new Error("Alege un interval din luna afișată în condică.")
          const start = new Date(startDate)
          const end = new Date(endDate)
          if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
            throw new Error("Intervalul de date este invalid.")
          }
          if (end < start) {
            throw new Error("Data de oprire trebuie să fie după data de început.")
          }
          const startDay = start.getDate()
          const endDay = end.getDate()
          await deleteTimesheetRange({ monthKey, employeeId, startDay, endDay, deleteEntries, deleteBreaks })
        }}
      />

      <LeaveRequestsSection
        monthKey={monthKey}
        employees={employees}
        leaveRequests={leaveRequests}
        onCreateRequest={() => setLeaveDialogOpen(true)}
      />

      <CreateLeaveRequestDialog
        open={leaveDialogOpen}
        onOpenChange={setLeaveDialogOpen}
        employees={employees}
        defaultEmployeeId={
          employeeFilter !== "all" ? employeeFilter : myEmployeeId
        }
        requesterUid={user?.uid ?? ""}
        departments={departments}
      />
      </DashboardShell>
    </TooltipProvider>
  )
}
