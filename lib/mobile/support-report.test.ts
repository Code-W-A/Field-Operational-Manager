import test from "node:test"
import assert from "node:assert/strict"
import { parseSupportReportBody, storeSupportReport, SUPPORT_REPORT_MAX_BYTES } from "./support-report"

const attempt = (extra: Record<string, unknown> = {}) => ({
  reference: "local-abc123",
  at: "2026-12-09T10:00:00.000Z",
  action: "Salvează",
  code: "INVALID_SERVER_RESPONSE",
  category: "retryable",
  phase: "trimitere comandă",
  lastSuccess: "verificare acces",
  durationMs: 1200,
  message: "Serverul nu a răspuns.",
  technical: "Mesaj intern omis",
  fingerprint: "deadbeef",
  details: { appVersion: "1.0.4", networkConnected: true, httpStatus: 503, nested: { x: 1 }, "bad key!": "x" },
  steps: [{ stage: "trimitere comandă", durationMs: 900, ok: false, startedAfterMs: 10 }],
  ...extra,
})

test("a valid report is normalized and unknown detail shapes are dropped", () => {
  const doc = parseSupportReportBody(JSON.stringify({ attempt: attempt() }))
  assert.equal(doc.reference, "local-abc123")
  assert.equal(doc.code, "INVALID_SERVER_RESPONSE")
  assert.deepEqual(doc.details, { appVersion: "1.0.4", networkConnected: true, httpStatus: 503 })
  assert.equal(doc.steps.length, 1)
  assert.equal(doc.at, "2026-12-09T10:00:00.000Z")
})

test("text fields are capped", () => {
  const doc = parseSupportReportBody(JSON.stringify({ attempt: attempt({ message: "x".repeat(5000), action: "y".repeat(500) }) }))
  assert.equal(doc.message.length, 400)
  assert.equal(doc.action.length, 80)
})

test("an oversized or malformed body is refused", () => {
  assert.throws(() => parseSupportReportBody("x".repeat(SUPPORT_REPORT_MAX_BYTES + 1)), /prea mare/)
  assert.throws(() => parseSupportReportBody("{not json"), /invalid/)
  assert.throws(() => parseSupportReportBody(JSON.stringify({})), /invalid/)
})

test("an unsafe reference or time is refused", () => {
  assert.throws(() => parseSupportReportBody(JSON.stringify({ attempt: attempt({ reference: "../x/y" }) })), /Referința/)
  assert.throws(() => parseSupportReportBody(JSON.stringify({ attempt: attempt({ at: "yesterday" }) })), /Momentul/)
})

test("one document per user and reference, so a retry does not duplicate", async () => {
  const writes: { path: string; data: unknown }[] = []
  const db = { doc: (path: string) => ({ set: async (data: unknown) => void writes.push({ path, data }) }) }
  const report = parseSupportReportBody(JSON.stringify({ attempt: attempt() }))
  const first = await storeSupportReport(db, "tech-a", report, "t1")
  const second = await storeSupportReport(db, "tech-a", report, "t2")
  assert.equal(first, second)
  assert.equal(writes[0].path, "mobileErrorReports/tech-a_local-abc123")
  assert.equal(writes.length, 2)
  assert.notEqual(await storeSupportReport(db, "tech-b", report, "t3"), first)
})
