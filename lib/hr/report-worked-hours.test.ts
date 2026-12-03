import test from "node:test"
import assert from "node:assert/strict"

import {
  parseDurationHours,
  reportCalendarDate,
  reportDurationHours,
  sumTechnicianReportHours,
} from "@/lib/hr/report-worked-hours"

test("parseDurationHours reads the report text formats", () => {
  assert.equal(parseDurationHours("2h 15m"), 2.25)
  assert.equal(parseDurationHours("1 h"), 1)
  assert.equal(parseDurationHours("0h 2m"), 0.03)
  assert.equal(parseDurationHours("30m"), 0.5)
  assert.equal(parseDurationHours("1,5"), 1.5)
  assert.equal(parseDurationHours("-"), null)
  assert.equal(parseDurationHours(""), null)
})

test("report duration prefers the frozen snapshot, then the field, then arrival and departure", () => {
  assert.equal(
    reportDurationHours({
      durataInterventie: "5h 0m",
      raportSnapshot: { durataInterventie: "1 h" },
    }),
    1,
  )
  assert.equal(
    reportDurationHours({
      timpSosire: "2026-03-02T07:00:00.000Z",
      timpPlecare: "2026-03-02T08:30:00.000Z",
    }),
    1.5,
  )
  assert.equal(reportDurationHours({ timpSosire: "2026-03-02T07:00:00.000Z" }), 0)
})

test("report calendar date uses arrival instant, then the Romanian arrival label", () => {
  const fromLabel = reportCalendarDate({ dataSosire: "02.03.2026" })
  assert.equal(fromLabel, "2026-03-02")
  const fromIso = reportCalendarDate({ timpSosire: "2026-03-02T10:00:00.000Z" })
  assert.match(fromIso || "", /^2026-03-0[12]$/)
})

test("each technician on a report receives the full duration, once, in the selected month", () => {
  const reports = [
    {
      id: "same",
      tehnicieni: ["Ana Popescu", "Ion Ionescu"],
      durataInterventie: "2h 0m",
      dataSosire: "02.03.2026",
    },
    {
      id: "same",
      tehnicieni: ["Ana Popescu"],
      durataInterventie: "9h 0m",
      dataSosire: "02.03.2026",
    },
    {
      id: "other-month",
      tehnicieni: ["Ana Popescu"],
      durataInterventie: "4h 0m",
      dataSosire: "02.04.2026",
    },
    {
      id: "diacritics",
      tehnicieni: ["Ana Popescu"],
      durataInterventie: "1h 0m",
      dataSosire: "04.03.2026",
    },
  ]

  const ana = sumTechnicianReportHours({ monthKey: "2026-03", names: ["ana popescu"], reports })
  const ion = sumTechnicianReportHours({ monthKey: "2026-03", names: ["Ion Ionescu"], reports })

  assert.equal(ana.hours, 3)
  assert.equal(ion.hours, 2)
  assert.equal(sumTechnicianReportHours({ monthKey: "2026-03", names: [], reports }).hours, 0)
})
