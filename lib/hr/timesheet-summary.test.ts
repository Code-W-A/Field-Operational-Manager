import test from "node:test"
import assert from "node:assert/strict"

import { formatTimesheetsCSV } from "@/lib/hr/export"
import { calculateEmployeeOvertimeBank, calculateEmployeeTimesheetSummary, calculateEmployeeTimesheetView } from "@/lib/hr/timesheet-summary"
import type { Employee, HrRequest, TimesheetCell, TimesheetMonth } from "@/lib/hr/types"

const employee: Employee = {
  id: "emp-1",
  nume: "Popescu",
  prenume: "Ana",
  active: true,
  programLucruStart: "08:00",
  programLucruEnd: "16:30",
  pauzaStart: "12:00",
  pauzaEnd: "12:30",
}

const work = (cell: Partial<TimesheetCell>): TimesheetCell => ({
  code: "WORK",
  ...cell,
})

const request = (partial: Partial<HrRequest> & Pick<HrRequest, "id" | "kind" | "payload">): HrRequest => ({
  employeeId: employee.id,
  requesterUid: "user-1",
  sectorId: "sector-1",
  managerUid: "manager-1",
  status: "approved",
  createdAt: 0,
  updatedAt: 0,
  ...partial,
})

function timesheet(days: TimesheetMonth["days"]): TimesheetMonth {
  return {
    employeeId: employee.id,
    monthKey: "2026-03",
    days,
    updatedAt: 0,
  }
}

test("timesheet summary calculates worked days, tickets, presence, bank and client travel", () => {
  const ts = timesheet({
    "2": work({
      hours: 99,
      entries: [{ start: "08:00", end: "16:30", project: "Pontaj" }],
    }),
    "3": work({ hours: 6 }),
    "4": work({
      entries: [
        { start: "07:00", end: "18:00", project: "Pontaj" },
        { start: "07:00", end: "08:00", project: "Traseu către client" },
        { start: "17:00", end: "18:00", project: "Traseu către casă" },
      ],
    }),
    "5": { code: "CO" },
    "6": { code: "DEL" },
    "7": work({ entries: [{ start: "09:00", end: "11:00", project: "Pontaj" }] }),
    "9": work({ hours: 8 }),
    "10": { code: "IN", hours: 2 },
  })

  const requests: HrRequest[] = [
    request({
      id: "co-1",
      kind: "CO",
      payload: { kind: "CO", startDate: "2026-03-05", endDate: "2026-03-05" },
    }),
    request({
      id: "del-1",
      kind: "DEL",
      payload: { kind: "DEL", startDate: "2026-03-06", endDate: "2026-03-06", clientName: "Client" },
    }),
    request({
      id: "in-1",
      kind: "IN",
      payload: { kind: "IN", date: "2026-03-10", startTime: "10:00", endTime: "12:00" },
    }),
  ]

  const summary = calculateEmployeeTimesheetSummary({
    employeeId: employee.id,
    monthKey: "2026-03",
    timesheet: ts,
    employee,
    requests,
    holidays: [{ date: "2026-03-09", label: "Test holiday" }],
  })
  const bank = calculateEmployeeOvertimeBank({
    employeeId: employee.id,
    monthKey: "2026-03",
    timesheet: ts,
    employee,
    requests,
    holidays: [{ date: "2026-03-09", label: "Test holiday" }],
  })

  assert.equal(summary.zileLucrate, 8)
  assert.equal(summary.ticheteMasa, 3)
  assert.equal(summary.orePrezenta, 34.5)
  assert.equal(summary.oreLucrateEfectiv, 0)
  assert.equal(summary.oreLucrateEfectivAplicabil, false)
  assert.equal(bank.overtime, -5.5)
  assert.equal(bank.display, "-5.5h")
  assert.equal(summary.oreTraseuLaClient, 1)
  assert.equal(summary.oreTraseuDeLaClient, 1)
  assert.equal(summary.co, 1)
  assert.equal(summary.del, 1)
  assert.equal(summary.totalTimpIN, 2)
  assert.equal(summary.oreC6, 2)
  assert.equal(summary.oreC7, 8)
})

test("timesheet summary excludes tickets for approved request days even when the cell is WORK", () => {
  const ts = timesheet({
    "2": work({ hours: 8 }),
    "3": work({ hours: 8 }),
  })
  const requests: HrRequest[] = [
    request({
      id: "in-ticket-block",
      kind: "IN",
      payload: { kind: "IN", date: "2026-03-03", startTime: "10:00", endTime: "11:00" },
    }),
  ]

  const summary = calculateEmployeeTimesheetSummary({
    employeeId: employee.id,
    monthKey: "2026-03",
    timesheet: ts,
    employee,
    requests,
  })

  assert.equal(summary.zileLucrate, 2)
  assert.equal(summary.orePrezenta, 16)
  assert.equal(summary.ticheteMasa, 1)
  assert.equal(summary.totalTimpIN, 1)
})

test("overtime bank uses a fixed eight-hour norm for each WORK day", () => {
  const shortScheduleEmployee: Employee = {
    ...employee,
    programLucruStart: "09:00",
    programLucruEnd: "15:30",
    pauzaStart: "12:00",
    pauzaEnd: "12:30",
  }
  const bank = calculateEmployeeOvertimeBank({
    employeeId: employee.id,
    monthKey: "2026-03",
    timesheet: timesheet({ "2": work({ hours: 6 }), "5": { code: "CO" } }),
    employee: shortScheduleEmployee,
  })

  assert.equal(bank.overtime, -2)
  assert.equal(bank.display, "-2.0h")
})

test("timesheet summary counts approved CO and DEL ranges only for the selected month", () => {
  const requests: HrRequest[] = [
    request({
      id: "co-range",
      kind: "CO",
      payload: { kind: "CO", startDate: "2026-02-27", endDate: "2026-03-02" },
    }),
    request({
      id: "del-range",
      kind: "DEL",
      payload: { kind: "DEL", startDate: "2026-03-30", endDate: "2026-04-02", clientName: "Client" },
    }),
    request({
      id: "co-pending",
      kind: "CO",
      status: "pending",
      payload: { kind: "CO", startDate: "2026-03-10", endDate: "2026-03-12" },
    }),
  ]

  const summary = calculateEmployeeTimesheetSummary({
    employeeId: employee.id,
    monthKey: "2026-03",
    timesheet: timesheet({}),
    employee,
    requests,
  })

  assert.equal(summary.co, 2)
  assert.equal(summary.del, 2)
})

test("timesheet summary ignores invalid intervals for IN, pontaj and travel", () => {
  const ts = timesheet({
    "2": work({
      entries: [
        { start: "bad", end: "10:00", project: "Pontaj" },
        { start: "12:00", end: "11:00", project: "Traseu către client" },
      ],
    }),
  })
  const requests: HrRequest[] = [
    request({
      id: "bad-in",
      kind: "IN",
      payload: { kind: "IN", date: "2026-03-02", startTime: "13:00", endTime: "12:00" },
    }),
  ]

  const summary = calculateEmployeeTimesheetSummary({
    employeeId: employee.id,
    monthKey: "2026-03",
    timesheet: ts,
    employee,
    requests,
  })

  assert.equal(summary.zileLucrate, 1)
  assert.equal(summary.orePrezenta, 0)
  assert.equal(summary.ticheteMasa, 0)
  assert.equal(summary.oreTraseuLaClient, 0)
  assert.equal(summary.totalTimpIN, 0)
})

test("timesheet summary classifies outside-program pontaj into C1-C5 buckets", () => {
  const ts = timesheet({
    "2": work({
      entries: [{ start: "06:00", end: "22:00", project: "Pontaj" }],
    }),
  })

  const summary = calculateEmployeeTimesheetSummary({
    employeeId: employee.id,
    monthKey: "2026-03",
    timesheet: ts,
    employee,
  })

  assert.equal(summary.orePrezenta, 15.5)
  assert.equal(summary.oreC1, 2)
  assert.equal(summary.oreC2, 5.5)
  assert.equal(summary.oreC3, 2)
  assert.equal(summary.oreC4, 2)
  assert.equal(summary.oreC5, 3.5)
})

test("formatTimesheetsCSV exports the same summary columns used by the UI", () => {
  const ts = timesheet({
    "1": work({
      entries: [{ start: "07:30", end: "08:00", project: "Traseu către client" }],
    }),
    "2": work({
      entries: [{ start: "08:00", end: "16:30", project: "Pontaj" }],
    }),
  })
  const csv = formatTimesheetsCSV("2026-03", [employee], [ts], {
    requests: [
      request({
        id: "co-export",
        kind: "CO",
        payload: { kind: "CO", startDate: "2026-03-04", endDate: "2026-03-04" },
      }),
      request({
        id: "in-export",
        kind: "IN",
        payload: { kind: "IN", date: "2026-03-05", startTime: "10:00", endTime: "11:30" },
      }),
    ],
  })

  const [header, row] = csv.split("\n")
  assert.match(header, /"Zile lucrate","Tichete de masă","Ore prezență","Bancă de ore","Ore traseu la client","Zile CO","Zile DEL","Ore IN"/)
  assert.match(row, /"Ana Popescu"/)
  assert.match(row, /"2","1","8","-8\.0h","0\.5","1","0","1\.5","8"/)
})

test("overtime requests split into weekday 150% and holiday or Sunday 200%", () => {
  const requests: HrRequest[] = [
    request({
      id: "ot-week",
      kind: "ADD_OVERTIME",
      payload: { kind: "ADD_OVERTIME", date: "2026-03-03", overtimeHours: 1.5, startTime: "16:30", endTime: "18:00" },
    }),
    request({
      id: "ot-legacy",
      kind: "ADD_OVERTIME",
      payload: { kind: "ADD_OVERTIME", date: "2026-03-04", overtimeHours: 30 },
    }),
    request({
      id: "ot-sat",
      kind: "ADD_OVERTIME",
      payload: { kind: "ADD_OVERTIME", date: "2026-03-07", overtimeHours: 1 },
    }),
    request({
      id: "ot-sun",
      kind: "ADD_OVERTIME",
      payload: { kind: "ADD_OVERTIME", date: "2026-03-08", overtimeHours: 2 },
    }),
    request({
      id: "ot-holiday",
      kind: "ADD_OVERTIME",
      payload: { kind: "ADD_OVERTIME", date: "2026-03-09", overtimeHours: 1.5 },
    }),
    request({
      id: "ot-pending",
      kind: "ADD_OVERTIME",
      status: "pending",
      payload: { kind: "ADD_OVERTIME", date: "2026-03-03", overtimeHours: 4 },
    }),
    request({
      id: "ot-other",
      kind: "ADD_OVERTIME",
      employeeId: "emp-2",
      payload: { kind: "ADD_OVERTIME", date: "2026-03-03", overtimeHours: 3 },
    }),
  ]

  const view = calculateEmployeeTimesheetView({
    employeeId: employee.id,
    monthKey: "2026-03",
    timesheet: timesheet({
      "8": work({
        entries: [{ start: "10:00", end: "12:00", project: "Ore suplimentare", sourceRequestKind: "ADD_OVERTIME" }],
      }),
      "9": { code: "SL" },
    }),
    employee,
    requests,
    holidays: [{ date: "2026-03-09", label: "Test" }],
  })

  assert.equal(view.summary.oreSuplimentare, 3)
  assert.equal(view.summary.oreSarbatoriLegale, 3.5)
  assert.deepEqual(
    view.breakdown.suplimentare.map((line) => line.date),
    ["2026-03-03", "2026-03-04", "2026-03-07"],
  )
  assert.deepEqual(
    view.breakdown.sarbatoriDuminica.map((line) => `${line.date}:${line.hours}`),
    ["2026-03-08:2", "2026-03-09:1.5"],
  )
})

test("holiday column does not invent eight hours and keeps the request out of the weekday column", () => {
  const view = calculateEmployeeTimesheetView({
    employeeId: employee.id,
    monthKey: "2026-03",
    timesheet: timesheet({
      "8": work({ hours: 4 }),
      "9": { code: "SL" },
    }),
    employee,
    holidays: [{ date: "2026-03-09", label: "Test" }],
    requests: [
      request({
        id: "ot-sun-plain",
        kind: "ADD_OVERTIME",
        payload: { kind: "ADD_OVERTIME", date: "2026-03-08", overtimeHours: 1 },
      }),
    ],
  })

  assert.equal(view.summary.oreSarbatoriLegale, 5)
  assert.equal(view.summary.oreSuplimentare, 0)
  assert.equal(view.breakdown.prezenta.some((line) => line.date === "2026-03-08"), true)
})

test("hour bank is presence minus eight times WORK days and lists those days", () => {
  const view = calculateEmployeeTimesheetView({
    employeeId: employee.id,
    monthKey: "2026-03",
    timesheet: timesheet({
      "2": work({ hours: 9 }),
      "5": { code: "CO" },
    }),
    employee,
  })

  assert.equal(view.bank.overtime, 1)
  assert.equal(view.bank.display, "+1.0h")
  assert.deepEqual(view.breakdown.banca.map((line) => line.date), ["2026-03-02"])
  assert.equal(view.summary.zileLucrate, 2)
})

test("actual worked hours come from reports only for named technicians", () => {
  const reports = [
    {
      id: "r1",
      tehnicieni: ["Ana Popescu", "Ion Ionescu"],
      durataInterventie: "2h 15m",
      dataSosire: "02.03.2026",
    },
    {
      id: "r2",
      tehnicieni: ["Ana Popescu"],
      dataSosire: "03.03.2026",
    },
  ]
  const view = calculateEmployeeTimesheetView({
    employeeId: employee.id,
    monthKey: "2026-03",
    timesheet: timesheet({ "2": work({ hours: 8 }) }),
    employee,
    technicianNames: ["Ana Popescu"],
    reports,
  })

  assert.equal(view.summary.oreLucrateEfectivAplicabil, true)
  assert.equal(view.summary.oreLucrateEfectiv, 2.25)
  assert.equal(view.summary.orePrezenta, 8)
  assert.deepEqual(
    view.breakdown.lucrateEfectiv.map((line) => line.source),
    ["Raport", "Raport fără durată"],
  )

  const other = calculateEmployeeTimesheetSummary({
    employeeId: "emp-2",
    monthKey: "2026-03",
    timesheet: timesheet({ "2": work({ hours: 8 }) }),
    employee: { ...employee, id: "emp-2" },
    technicianNames: ["Ion Ionescu"],
    reports,
  })
  assert.equal(other.oreLucrateEfectiv, 2.25)
})
