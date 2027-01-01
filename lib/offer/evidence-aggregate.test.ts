import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { build } from "esbuild"

const stamp = (iso: string) => ({ toDate: () => new Date(iso) })
const T = (time: string) => `2026-12-18T${time}.000Z`
const state = { work: {} as any, emails: [] as any[], offerEvents: [] as any[], audit: [] as any[] }
;(globalThis as any).__evidence = state
const module_ = (async () => {
  const output = await build({
    entryPoints: ["lib/offer/evidence-aggregate.server.ts"], bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
    plugins: [{ name: "database", setup(builder) {
      builder.onResolve({ filter: /^@\/lib\/firebase\/admin$/ }, ({ path }) => ({ path, namespace: "mock" }))
      builder.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ loader: "js", contents: `const s = globalThis.__evidence
        const rows = { emailEvents: "emails", offerEvents: "offerEvents", offerAudit: "audit" }
        const list = (name) => { const q = { where: () => q, orderBy: () => q, limit: () => q, get: async () => ({ docs: (s[rows[name]] || []).map(({ id, createTime, ...data }) => ({ id, createTime, data: () => data })) }) }; return q }
        export const adminDb = { collection: (name) => ({ ...list(name), doc: () => ({ get: async () => ({ exists: true, data: () => s.work }), collection: list }) }) }` }))
    } }],
  })
  const module = { exports: {} as any }
  new Function("require", "module", "exports", output.outputFiles[0].text)(createRequire(resolve("package.json")), module, module.exports)
  return module.exports
})()
// As the database gives them back: the time is only in the record itself.
const mail = (id: string, at: string, changes: any = {}) => ({
  id, createTime: stamp(at), createdAt: {}, updatedAt: {}, type: "OFFER", status: "sent", to: ["client@example.test"], subject: "Ofertă", messageId: `<${id}>`, ...changes,
})
const failure = (id: string, at: string, changes: any = {}) => mail(id, at, { status: "failed", messageId: undefined, ...changes })
const pack = async (next: Partial<typeof state>) => {
  Object.assign(state, { work: {}, emails: [], offerEvents: [], audit: [] }, next)
  return (await module_).buildLucrariEvidencePack("ticket")
}
const rows = (from: any) => from.timeline.map((item: any) => [item.label, item.at])
const SENT = "Email ofertă trimis", FAILED = "Trimitere ofertă eșuată", UNSURE = "Trimitere ofertă neconfirmată"
const UNTOLD = /nu are eveniment de email trimis/

test("an offer whose only e-mail failed is never told as sent", async () => {
  const found = await pack({
    emails: [failure("f", T("15:25:00"))],
    // Marked half a minute later, once the mail server gave up.
    work: { lastOfferEmail: { status: "failed", sentAt: T("15:25:31"), to: ["client@example.test"] } },
  })
  assert.deepEqual(rows(found), [[FAILED, T("15:25:00")]], "one failure, told once, with its date")
  assert.deepEqual([found.summary.sentAt, found.summary.sentTo, found.summary.messageId], [null, null, null])
  assert.equal((found.warnings || []).some((warning: string) => UNTOLD.test(warning)), false)
  assert.equal(found.timeline[0].type, "OFFER_EMAIL_SENT", "the stored kind stays the same")
  assert.equal(found.timeline[0].missing.includes("timestamp"), false)
})

test("a failed e-mail and the one sent right after it are both told", async () => {
  const last = { status: "sent", sentAt: T("15:25:05"), to: ["client@example.test"], messageId: "<s>" }
  const found = await pack({ emails: [failure("f", T("15:25:00")), mail("s", T("15:25:03"))], work: { lastOfferEmail: last } })
  assert.deepEqual(rows(found), [[SENT, T("15:25:03")], [FAILED, T("15:25:00")]])
  assert.deepEqual([found.summary.sentAt, found.summary.messageId], [T("15:25:05"), "<s>"])
})

test("a later failure does not hide when the offer really left", async () => {
  const found = await pack({
    emails: [mail("s", T("10:00:00")), failure("f", T("15:25:00"), { to: ["other@example.test"] })],
    work: { lastOfferEmail: { status: "failed", sentAt: T("15:25:02"), to: ["other@example.test"] } },
  })
  assert.deepEqual(rows(found), [[FAILED, T("15:25:00")], [SENT, T("10:00:00")]])
  assert.deepEqual([found.summary.sentAt, found.summary.sentTo, found.summary.messageId], [T("10:00:00"), ["client@example.test"], "<s>"])
})

test("a sent offer is told once, from its most complete record", async () => {
  const found = await pack({
    offerEvents: [{ id: "o", type: "OFFER_EMAIL_SENT", status: "sent", createdAt: stamp(T("15:25:04")), messageId: "<s>", eventHash: "h", email: "client@example.test", payload: { to: ["client@example.test"] } }],
    emails: [mail("s", T("15:25:00"))],
    work: { lastOfferEmail: { status: "sent", sentAt: T("15:25:12"), to: ["client@example.test"], messageId: "<s>" } },
  })
  assert.deepEqual(found.timeline.map((item: any) => [item.id, item.label, item.dataTier]), [["offerEvents/o", SENT, "complete"]])
})

test("an e-mail without a known outcome is not told as sent, and old records without a state still are", async () => {
  const unsure = await pack({ emails: [mail("q", T("15:25:00"), { status: "queued", messageId: undefined })] })
  assert.deepEqual(rows(unsure), [[UNSURE, T("15:25:00")]])
  const old = await pack({ work: { lastOfferEmail: { sentAt: "2025-09-20T08:00:00.000Z", to: ["client@example.test"] } } })
  assert.deepEqual(rows(old), [[SENT, "2025-09-20T08:00:00.000Z"]])
  assert.equal(old.summary.sentAt, "2025-09-20T08:00:00.000Z")
  // A time that was saved comes before the one of the record.
  const dated = await pack({ emails: [mail("s", T("15:25:00"), { createdAt: stamp(T("15:24:59")) })] })
  assert.deepEqual(rows(dated), [[SENT, T("15:24:59")]])
})

test("other events, and other e-mails of the ticket, are told as before", async () => {
  const found = await pack({ audit: [{ id: "a", action: "send-code", status: "sent", createdAt: stamp(T("15:30:00")) }], emails: [{ ...mail("r", T("15:00:00")), type: "REPORT" }] })
  assert.deepEqual(rows(found), [["Cod validare trimis", T("15:30:00")]])
})

test("the steps at the portal are told by how they ended, not only by what was tried", async () => {
  const step = (id: string, action: string, status: string, minute: number) =>
    ({ id, action, status, createdAt: stamp(T(`15:${String(minute).padStart(2, "0")}:00`)) })
  const found = await pack({ audit: [
    step("a", "link-open", "ready", 1), step("b", "link-open", "used", 2), step("c", "link-open", "invalid", 3),
    step("d", "send-code", "throttled", 4), step("e", "send-code", "sent", 5),
    step("f", "verify-code", "invalid_code", 6), step("g", "verify-code", "verified", 7),
    step("h", "respond-accept", "verification_required", 8), step("i", "respond-accept", "success", 9), step("j", "respond-reject", "success", 10),
    step("k", "report-open", "opened", 11),
  ] })
  assert.deepEqual(found.timeline.map((item: any) => item.label).reverse(), [
    "Link ofertă deschis", "Link ofertă deschis", "Link ofertă nevalabil",
    "Cod validare netrimis", "Cod validare trimis",
    "Cod validare respins", "Cod validare confirmat",
    "Răspuns neînregistrat", "Ofertă acceptată", "Ofertă refuzată",
    "Raport deschis din ofertă",
  ])
  // Records older than the state keep their name.
  const old = await pack({ audit: [{ id: "a", action: "verify-code", createdAt: stamp(T("15:30:00")) }] })
  assert.deepEqual(rows(old), [["Cod validare confirmat", T("15:30:00")]])
})

test("an acceptance that was stopped does not stand for the accepted offer", async () => {
  const found = await pack({
    audit: [{ id: "a", action: "respond-accept", status: "verification_required", createdAt: stamp(T("15:30:00")) }],
    work: {},
  })
  assert.equal(found.timeline.some((item: any) => item.type === "OFFER_ACCEPTED"), false)
})
