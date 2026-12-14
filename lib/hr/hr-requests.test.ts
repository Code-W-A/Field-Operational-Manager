import test from "node:test"
import assert from "node:assert/strict"

import { formatHrRequestSerial, hrRequestDateLabel, nextHrRequestSerial, canIssueTravelOrder, technicianRequestKindError, technicianSelfServiceKinds, HR_REQUEST_KINDS } from "@/lib/hr/hr-requests"
import { validateHrRequestCreateInput } from "@/lib/hr/request-validation"
import type { HrRequest } from "@/lib/hr/types"

function overtimeRequest(overtimeHours: number): HrRequest {
  return {
    id: "req-1",
    employeeId: "emp-1",
    requesterUid: "user-1",
    sectorId: "sec-1",
    managerUid: "mgr-1",
    kind: "ADD_OVERTIME",
    status: "pending",
    payload: { kind: "ADD_OVERTIME", date: "2026-06-18", overtimeHours },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

test("hrRequestDateLabel — ADD_OVERTIME include durata în listă", () => {
  assert.match(hrRequestDateLabel(overtimeRequest(0.5)), /2026.*30 min/)
  assert.match(hrRequestDateLabel(overtimeRequest(1.5)), /2026.*1,5 h/)
  const withInterval = overtimeRequest(1.5)
  withInterval.payload = { kind: "ADD_OVERTIME", date: "2026-06-18", overtimeHours: 1.5, startTime: "09:00", endTime: "10:30" }
  assert.match(hrRequestDateLabel(withInterval), /09:00–10:30/)
  assert.doesNotMatch(hrRequestDateLabel(withInterval), /1,5 h/)
})

test("numărul de delegație este seria automată, nu prefixul id-ului", () => {
  assert.equal(formatHrRequestSerial(42), "0042")
  assert.equal(formatHrRequestSerial(undefined), "—")
  assert.equal(nextHrRequestSerial(41, 40), 42)
  assert.equal(nextHrRequestSerial(10, 57), 58)
  assert.equal(nextHrRequestSerial(undefined, undefined), 1)
  assert.notEqual(formatHrRequestSerial(42), "HR-MOBILE_G")
})

test("tehnicianul nu poate emite delegația; adminul și dispecerul pot", () => {
  assert.equal(canIssueTravelOrder("tehnician"), false)
  assert.equal(canIssueTravelOrder("client"), false)
  assert.equal(canIssueTravelOrder("admin"), true)
  assert.equal(canIssueTravelOrder("dispecer"), true)
  assert.equal(technicianSelfServiceKinds().includes("DEL"), false)
  assert.equal(HR_REQUEST_KINDS.includes("DEL"), true)
  assert.match(
    String(technicianRequestKindError("DEL")),
    /dispecer, admin sau HR/,
  )
  assert.equal(technicianRequestKindError("CO"), null)
  assert.equal(
    validateHrRequestCreateInput({
      employeeId: "emp",
      requesterUid: "admin",
      sectorId: "dep",
      managerUid: "mgr",
      kind: "DEL",
      payload: {
        kind: "DEL",
        startDate: "2026-11-05",
        endDate: "2026-11-06",
        clientName: "Primăria",
        reason: "Finalizare sistem camere",
      },
    }),
    null,
  )
})

test("bonul de decontat e un tip de cerere al salariatului, cu nr. bon și valoare în listă", () => {
  assert.equal(HR_REQUEST_KINDS.includes("BON"), true)
  assert.equal(technicianSelfServiceKinds().includes("BON"), true)
  assert.equal(technicianRequestKindError("BON"), null)
  const receipt: HrRequest = {
    id: "req-bon",
    employeeId: "emp-1",
    requesterUid: "user-1",
    sectorId: "sec-1",
    managerUid: "mgr-1",
    kind: "BON",
    status: "pending",
    payload: {
      kind: "BON",
      date: "2026-12-03",
      receiptNumber: "4567",
      amount: 1234.5,
      reason: "Cabluri",
      receiptPhotoUrl: "https://storage.example/bon.jpg",
    },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
  const label = hrRequestDateLabel(receipt)
  assert.match(label, /2026/)
  assert.match(label, /Bon 4567/)
  assert.match(label, /1\.234,50 lei/)
  assert.equal(
    validateHrRequestCreateInput({
      employeeId: "emp",
      requesterUid: "user-1",
      sectorId: "dep",
      managerUid: "mgr",
      kind: "BON",
      payload: receipt.payload,
    }),
    null,
  )
  assert.match(
    String(
      validateHrRequestCreateInput({
        employeeId: "emp",
        requesterUid: "user-1",
        sectorId: "dep",
        managerUid: "mgr",
        kind: "BON",
        payload: { ...receipt.payload, receiptPhotoUrl: "" } as any,
      }),
    ),
    /Fotografiază bonul/,
  )
})
