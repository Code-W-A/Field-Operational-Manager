import test from "node:test"
import assert from "node:assert/strict"

import { buildAttendanceTimesheetCell } from "@/lib/attendance/sync-timesheet-merge"
import { filterHrApprovalRequests, hrRequestDateLabel } from "@/lib/hr/hr-requests"
import {
  isValidOvertimeDuration,
  overtimeHoursFromInterval,
  overtimeIntervalError,
} from "@/lib/hr/overtime-duration"
import {
  aggregateOvertimeGeneral,
  extractApprovedOvertime,
  formatOvertimeCSV,
  reconcileOvertimeWithTimesheets,
} from "@/lib/hr/overtime-report"
import { generateHrRequestPdfBuffer } from "@/lib/hr/request-pdf.server"
import { validateHrRequestPayload } from "@/lib/hr/request-validation"
import { buildTimesheetCellForHrRequest, daysByMonthFromRequest, removeHrRequestFromTimesheetCell } from "@/lib/hr/request-timesheet-sync"
import type { Employee, HrRequest, TimesheetCell } from "@/lib/hr/types"

function request(payload: HrRequest["payload"], extra: Partial<HrRequest> = {}): HrRequest {
  return {
    id: extra.id || "req-1",
    employeeId: extra.employeeId || "emp-1",
    employeeName: extra.employeeName || "Ana Popescu",
    requesterUid: "uid-1",
    sectorId: "sec-1",
    managerUid: "mgr-1",
    kind: "ADD_OVERTIME",
    status: extra.status || "approved",
    payload,
    createdAt: 0,
    updatedAt: 0,
    ...extra,
  }
}

const legacy = { kind: "ADD_OVERTIME" as const, date: "2026-05-17", overtimeHours: 1.5 }
const interval = { ...legacy, startTime: "09:00", endTime: "10:30" }
const employee: Employee = {
  id: "emp-1",
  nume: "Popescu",
  prenume: "Ana",
  active: true,
  programLucruEnd: "16:30",
}

function acceptLikeCreate(payload: { startTime?: unknown; endTime?: unknown; overtimeHours?: unknown }) {
  const intervalError = overtimeIntervalError(payload)
  if (intervalError) return intervalError
  const hasInterval = String(payload.startTime ?? "").trim() && String(payload.endTime ?? "").trim()
  if (!hasInterval && !isValidOvertimeDuration(payload.overtimeHours)) return "Durata orelor suplimentare este invalidă."
  return null
}

test("crearea acceptă cererea veche și o respinge dacă durata lipsește", () => {
  assert.equal(acceptLikeCreate(legacy), null)
  assert.equal(acceptLikeCreate({ kind: "ADD_OVERTIME", date: "2026-05-17", overtimeHours: 30 }), null)
  assert.equal(acceptLikeCreate({ overtimeHours: 0 }), "Durata orelor suplimentare este invalidă.")
  assert.equal(acceptLikeCreate({ overtimeHours: -1 }), "Durata orelor suplimentare este invalidă.")
  assert.equal(validateHrRequestPayload("ADD_OVERTIME", legacy), null)
})

test("crearea cere ambele ore, pe grila de 30 de minute, egale cu overtimeHours", () => {
  assert.equal(acceptLikeCreate(interval), null)
  assert.equal(acceptLikeCreate({ ...interval, overtimeHours: "1.5" }), null)
  assert.match(String(acceptLikeCreate({ ...interval, endTime: "" })), /început și ora de sfârșit/)
  assert.match(String(acceptLikeCreate({ ...interval, startTime: "09:10" })), /30/)
  assert.match(String(acceptLikeCreate({ ...interval, startTime: "10:30", endTime: "09:00" })), /sfârșitul/)
  assert.match(String(acceptLikeCreate({ ...interval, startTime: "23:30", endTime: "00:00" })), /sfârșitul/)
  assert.match(String(acceptLikeCreate({ ...interval, overtimeHours: 2 })), /interval/i)
  assert.equal(overtimeHoursFromInterval("16:00", "16:30"), 0.5)
  assert.equal(overtimeHoursFromInterval(" 09:00 ", "10:30"), 1.5)
  assert.match(String(validateHrRequestPayload("ADD_OVERTIME", { ...interval, date: "2026-02-31" })), /valid/)
})

test("condica veche pornește de la program și nu se mută dacă orele noi sunt invalide", () => {
  const cell = buildTimesheetCellForHrRequest({
    requestId: "legacy",
    kind: "ADD_OVERTIME",
    payload: legacy,
    existing: { code: "WORK", entries: [{ start: "08:00", end: "16:30", project: "Pontaj" }] },
    programEnd: "17:00",
  })
  assert.equal(cell?.entries?.find((entry) => entry.sourceRequestId === "legacy")?.start, "17:00")
  assert.equal(cell?.entries?.find((entry) => entry.sourceRequestId === "legacy")?.end, "18:30")
  assert.equal(cell?.code, "WORK")

  const fallback = buildTimesheetCellForHrRequest({
    requestId: "bad",
    kind: "ADD_OVERTIME",
    payload: { ...legacy, startTime: "09:10", endTime: "10:00" },
    programEnd: "16:30",
  })
  assert.equal(fallback?.entries?.[0]?.start, "16:30")
  assert.equal(fallback?.entries?.[0]?.end, "18:00")

  const blankTimes = buildTimesheetCellForHrRequest({
    requestId: "blank",
    kind: "ADD_OVERTIME",
    payload: { ...legacy, startTime: "  ", endTime: "" },
    programEnd: "16:30",
  })
  assert.equal(blankTimes?.entries?.[0]?.start, "16:30")
})

test("condica nouă scrie intervalul, îl înlocuiește la resincronizare și îl poate șterge", () => {
  const first = buildTimesheetCellForHrRequest({
    requestId: "ot",
    kind: "ADD_OVERTIME",
    payload: interval,
    existing: { code: "EMPTY" },
    programEnd: "16:30",
  })
  assert.equal(first?.hours, 1.5)
  assert.equal(first?.entries?.[0]?.start, "09:00")
  assert.equal(first?.entries?.[0]?.end, "10:30")
  assert.equal(first?.sourceRequestKind, "ADD_OVERTIME")

  const padded = buildTimesheetCellForHrRequest({
    requestId: "ot",
    kind: "ADD_OVERTIME",
    payload: { ...interval, startTime: "9:00" },
    existing: first,
    programEnd: "16:30",
  })
  assert.equal(padded?.entries?.filter((entry) => entry.sourceRequestId === "ot").length, 1)
  assert.equal(padded?.entries?.[0]?.start, "09:00")

  const replaced = buildTimesheetCellForHrRequest({
    requestId: "ot",
    kind: "ADD_OVERTIME",
    payload: { ...interval, startTime: "18:00", endTime: "19:30" },
    existing: padded,
    programEnd: "16:30",
  })
  assert.deepEqual(replaced?.entries?.map((entry) => [entry.start, entry.end]), [["18:00", "19:30"]])
  assert.equal(replaced?.hours, 1.5)

  const removed = removeHrRequestFromTimesheetCell(replaced!, "ot")
  assert.equal(removed, null)
})

test("intervalul cade în ziua cererii, inclusiv duminica, fără să șteargă pontajul", () => {
  assert.deepEqual(daysByMonthFromRequest("ADD_OVERTIME", interval), { "2026-05": [17] })
  const cell = buildTimesheetCellForHrRequest({
    requestId: "ot",
    kind: "ADD_OVERTIME",
    payload: interval,
    existing: {
      code: "WORK",
      entries: [{ start: "08:00", end: "16:30", project: "Pontaj" }],
      breaks: [{ start: "12:00", end: "12:30" }],
    },
    programEnd: "16:30",
  })
  assert.equal(cell?.entries?.[0]?.project, "Pontaj")
  assert.equal(cell?.entries?.[1]?.start, "09:00")
  assert.deepEqual(cell?.breaks, [{ start: "12:00", end: "12:30" }])
  assert.equal(cell?.code, "WORK")
})

test("sincronizarea de pontaj păstrează intervalul explicit, nu doar pe cel de după program", () => {
  const existing: TimesheetCell = {
    code: "WORK",
    entries: [
      { start: "08:00", end: "16:30", project: "Pontaj", attendanceSessionId: "old" },
      { start: "09:00", end: "10:30", project: "Ore suplimentare", sourceRequestId: "ot", sourceRequestKind: "ADD_OVERTIME" },
    ],
  }
  const result = buildAttendanceTimesheetCell({
    existingDay: existing,
    computedEntries: [{ start: "08:00", end: "16:30", project: "Pontaj", attendanceSessionId: "new", methodStart: "Play", methodEnd: "Stop" }],
  })
  const kept = result.cell?.entries?.find((entry) => entry.sourceRequestId === "ot")
  assert.equal(kept?.start, "09:00")
  assert.equal(kept?.end, "10:30")
  assert.equal(result.cell?.entries?.some((entry) => entry.attendanceSessionId === "new"), true)
  assert.equal(result.cell?.entries?.some((entry) => entry.attendanceSessionId === "old"), false)
})

test("raportul citește tot overtimeHours, cu sau fără interval", () => {
  const rows = extractApprovedOvertime(
    [
      request(legacy, { id: "old" }),
      request(interval, { id: "new", status: "approved" }),
      request(interval, { id: "pending", status: "pending" }),
    ],
    [employee],
  )
  assert.deepEqual(rows.map((row) => [row.requestId, row.hours, row.date]), [
    ["old", 1.5, "2026-05-17"],
    ["new", 1.5, "2026-05-17"],
  ])
  assert.equal(aggregateOvertimeGeneral(rows).totalHours, 3)
  const csv = formatOvertimeCSV(rows, "detailed")
  assert.match(csv, /1,5 h/)
  assert.doesNotMatch(csv, /09:00/)
})

test("reconcilierea ignoră intervalul cererii și confirmă doar pontajul real de după program", () => {
  const onlyRequest = reconcileOvertimeWithTimesheets({
    requests: [request(interval)],
    employees: [employee],
    timesheets: [{
      employeeId: "emp-1",
      monthKey: "2026-05",
      updatedAt: 0,
      days: { "17": { code: "WORK", entries: [{ start: "09:00", end: "10:30", project: "Ore suplimentare", sourceRequestId: "req-1", sourceRequestKind: "ADD_OVERTIME" }] } },
    }],
  })
  assert.equal(onlyRequest[0].status, "missing_attendance")
  assert.equal(onlyRequest[0].requestedMinutes, 90)
  assert.deepEqual(onlyRequest[0].evidenceEntries, [])

  const withPontaj = reconcileOvertimeWithTimesheets({
    requests: [request(interval)],
    employees: [employee],
    timesheets: [{
      employeeId: "emp-1",
      monthKey: "2026-05",
      updatedAt: 0,
      days: {
        "17": {
          code: "WORK",
          entries: [
            { start: "09:00", end: "10:30", project: "Ore suplimentare", sourceRequestId: "req-1", sourceRequestKind: "ADD_OVERTIME" },
            { start: "16:30", end: "18:00", project: "Pontaj" },
          ],
        },
      },
    }],
  })
  assert.equal(withPontaj[0].status, "confirmed")
  assert.equal(withPontaj[0].foundMinutes, 90)
  assert.deepEqual(withPontaj[0].evidenceEntries, ["16:30-18:00 (Pontaj)"])
})

test("lista și filtrul de aprobări păstrează cererea veche și o arată pe cea nouă cu interval", () => {
  const oldRequest = request(legacy, { id: "old", status: "pending" })
  const newRequest = request(interval, { id: "new", status: "pending" })
  assert.match(hrRequestDateLabel(oldRequest), /1,5 h/)
  assert.doesNotMatch(hrRequestDateLabel(oldRequest), /09:00/)
  assert.match(hrRequestDateLabel(newRequest), /09:00–10:30/)
  assert.deepEqual(
    filterHrApprovalRequests([oldRequest, newRequest], { kind: "ADD_OVERTIME", status: "pending" }).map((row) => row.id),
    ["old", "new"],
  )
})

function pdfText(buffer: Buffer) {
  return buffer.toString("latin1").replace(/<([0-9A-Fa-f]+)>/g, (_, hex: string) => {
    let text = ""
    for (let index = 0; index + 4 <= hex.length; index += 4) {
      text += String.fromCharCode(parseInt(hex.slice(index, index + 4), 16) + 0x1d)
    }
    return text
  })
}

test("PDF-ul vechi rămâne pe durată, iar cel nou include și intervalul", async () => {
  const oldPdf = await generateHrRequestPdfBuffer(request(legacy))
  const newPdf = await generateHrRequestPdfBuffer(request(interval, { employeeName: "Ana Popescu" }), { departmentName: "Operational" })
  const oldText = pdfText(oldPdf.buffer)
  const newText = pdfText(newPdf.buffer)
  assert.match(oldPdf.filename, /pdf/)
  assert.match(oldText, /17\.05\.2026/)
  assert.match(oldText, /1,5 h/)
  assert.doesNotMatch(oldText, /09:00/)
  assert.match(newText, /09:00/)
  assert.match(newText, /10:30/)
  assert.match(newText, /1,5 h/)
  assert.match(newText, /Operational/)
  assert.match(newText, /Ana Popescu/)
})
