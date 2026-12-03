import test from "node:test"
import assert from "node:assert/strict"

import { formatAttendanceTimeHHmm } from "@/lib/attendance/attendance-timezone"
import { autoStopAppliesToSession, billedAutoStopMs, timeOnSameDayMs } from "@/lib/attendance/auto-pontaj-schedule"
import { buildAttendanceEntriesFromSessions } from "@/lib/attendance/sync-timesheet-entries"
import { buildAttendanceTimesheetCell } from "@/lib/attendance/sync-timesheet-merge"
import { closeOpenExtraTimeLogs } from "../../firebase-functions/src/eod-extra-logs"
import { calculateEmployeeTimesheetView } from "@/lib/hr/timesheet-summary"
import type { Employee, HrRequest, TimesheetCell } from "@/lib/hr/types"
import type { AttendanceSession } from "@/types/attendance"

const employee: Employee = {
  id: "emp-1",
  nume: "Popescu",
  prenume: "Ana",
  active: true,
  programLucruStart: "08:00",
  programLucruEnd: "17:00",
  pauzaStart: "12:00",
  pauzaEnd: "12:30",
}

function at(hour: number, minute = 0) {
  return new Date(2026, 11, 2, hour, minute, 0, 0).getTime()
}

function session(partial: Partial<AttendanceSession> & Pick<AttendanceSession, "id" | "sessionStart">): AttendanceSession {
  return {
    userId: "user-1",
    mode: "field",
    location: { lat: 0, lng: 0 },
    status: "completed",
    ...partial,
  } as AttendanceSession
}

function overtime(date: string, hours: number): HrRequest {
  return {
    id: "ot-1",
    employeeId: employee.id,
    requesterUid: "user-1",
    sectorId: "sector-1",
    managerUid: "manager-1",
    status: "approved",
    createdAt: 0,
    updatedAt: 0,
    kind: "ADD_OVERTIME",
    payload: { kind: "ADD_OVERTIME", date, overtimeHours: hours, startTime: "17:00", endTime: "18:30" },
  }
}

test("depontarea de la 23:00 scrie 17:00 în condică și păstrează cererea de ore suplimentare", () => {
  const start = at(8)
  const cron = at(23)
  const end = billedAutoStopMs({
    sessionStartMs: start,
    requestedEndMs: cron,
    programLucruEnd: "17:00",
    forceEndOfDay: true,
  })

  assert.equal(end, at(17))
  assert.equal(formatAttendanceTimeHHmm(start), "08:00")
  assert.equal(formatAttendanceTimeHHmm(end), "17:00")

  const entries = buildAttendanceEntriesFromSessions([
    session({ id: "auto-1", sessionStart: start, sessionEnd: end, checkOutAutoReason: "eod_force" }),
  ])
  const synced = buildAttendanceTimesheetCell({
    existingDay: {
      code: "WORK",
      entries: [{ start: "17:00", end: "18:30", project: "Ore suplimentare", sourceRequestId: "ot-1", sourceRequestKind: "ADD_OVERTIME" }],
    },
    computedEntries: entries,
    defaultBreak: { start: "12:00", end: "12:30" },
  })

  assert.ok(synced.cell)
  assert.equal(synced.cell.entries?.find((entry) => entry.project === "Pontaj")?.end, "17:00")
  assert.equal(synced.cell.entries?.some((entry) => entry.sourceRequestId === "ot-1"), true)

  const view = calculateEmployeeTimesheetView({
    employeeId: employee.id,
    monthKey: "2026-12",
    timesheet: { employeeId: employee.id, monthKey: "2026-12", days: { "2": synced.cell as TimesheetCell }, updatedAt: 0 },
    employee,
    requests: [overtime("2026-12-02", 1.5)],
  })

  assert.equal(view.summary.orePrezenta, 10)
  assert.equal(view.bank.overtime, 2)
  assert.equal(view.bank.display, "+2.0h")
  assert.equal(view.summary.oreSuplimentare, 1.5)
  assert.equal(view.summary.oreSarbatoriLegale, 0)
  assert.deepEqual(view.breakdown.suplimentare.map((line) => line.date), ["2026-12-02"])
})

test("o zi de concediu nu este rescrisă de sincronizarea depontării automate", () => {
  const synced = buildAttendanceTimesheetCell({
    existingDay: { code: "CO" },
    computedEntries: buildAttendanceEntriesFromSessions([
      session({ id: "auto-co", sessionStart: at(8), sessionEnd: at(17) }),
    ]),
  })

  assert.equal(synced.cell, null)
  assert.equal(synced.protectedCode, "CO")

  const view = calculateEmployeeTimesheetView({
    employeeId: employee.id,
    monthKey: "2026-12",
    timesheet: { employeeId: employee.id, monthKey: "2026-12", days: { "2": { code: "CO" } }, updatedAt: 0 },
    employee,
  })
  assert.equal(view.summary.orePrezenta, 0)
  assert.equal(view.bank.overtime, 0)
  assert.equal(view.summary.co, 0)
})

test("depontarea manuală și cea din timpul zilei nu sunt mutate la ora de program", () => {
  const start = at(8)
  const manual = billedAutoStopMs({
    sessionStartMs: start,
    requestedEndMs: at(18, 15),
    programLucruEnd: "17:00",
    forceEndOfDay: false,
  })
  const grace = billedAutoStopMs({
    sessionStartMs: start,
    requestedEndMs: at(17, 40),
    programLucruEnd: "17:00",
    forceEndOfDay: false,
  })

  assert.equal(formatAttendanceTimeHHmm(manual), "18:15")
  assert.equal(formatAttendanceTimeHHmm(grace), "17:40")
})

test("o sesiune deja închisă la 23:59 rămâne cu ora ei", () => {
  assert.equal(autoStopAppliesToSession("completed"), false)
  const storedEnd = at(23, 59)
  const entries = buildAttendanceEntriesFromSessions([
    session({ id: "old", sessionStart: at(8), sessionEnd: storedEnd, status: "completed" }),
  ])
  assert.equal(entries[0]?.end, "23:59")
})

test("tura începută după program nu primește o oră de final mai mică decât startul", () => {
  const start = at(20)
  const end = billedAutoStopMs({
    sessionStartMs: start,
    requestedEndMs: at(23),
    programLucruEnd: "17:00",
    forceEndOfDay: true,
  })
  assert.ok(end > start)
  assert.equal(formatAttendanceTimeHHmm(end), "23:59")
})

test("traseul deschis la 23:00 nu este tăiat înainte de ora lui de început", () => {
  const cron = at(23)
  const homeStart = at(17, 10)
  const closed = closeOpenExtraTimeLogs({
    logs: [
      { type: "to_home", startTime: homeStart },
      { type: "to_client", startTime: at(7), endTime: at(7, 40), minutesEligible: 40 },
    ],
    nowMs: cron,
    programLucruStart: "08:00",
    programLucruEnd: "17:00",
    timeOnSameDay: timeOnSameDayMs,
  })

  assert.ok(closed)
  const home = closed.find((log) => log.type === "to_home")
  assert.ok(home?.endTime && home.endTime > homeStart)
  assert.equal(home.endTime, at(18))
  assert.equal(home.minutesEligible, 50)
  assert.equal(closed.find((log) => log.type === "to_client")?.endTime, at(7, 40))

  const sessionEnd = billedAutoStopMs({
    sessionStartMs: at(8),
    requestedEndMs: cron,
    programLucruEnd: "17:00",
    forceEndOfDay: true,
  })
  const entries = buildAttendanceEntriesFromSessions([
    session({
      id: "route",
      sessionStart: at(8),
      sessionEnd,
      extraTimeLogs: closed as AttendanceSession["extraTimeLogs"],
    }),
  ])
  const route = entries.find((entry) => entry.project === "Traseu către casă")
  assert.equal(route?.start, "17:10")
  assert.equal(route?.end, "18:00")

  const cell = buildAttendanceTimesheetCell({
    computedEntries: entries,
    defaultBreak: { start: "12:00", end: "12:30" },
  })
  const view = calculateEmployeeTimesheetView({
    employeeId: employee.id,
    monthKey: "2026-12",
    timesheet: { employeeId: employee.id, monthKey: "2026-12", days: { "2": cell.cell as TimesheetCell }, updatedAt: 0 },
    employee,
  })
  assert.equal(view.summary.orePrezenta, 8.5)
  assert.equal(view.summary.oreTraseuDeLaClient, 0.83)
  assert.equal(view.bank.overtime, 0.5)
})
