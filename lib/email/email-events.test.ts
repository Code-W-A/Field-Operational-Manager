import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { build } from "esbuild"
import { FieldValue, Timestamp } from "firebase-admin/firestore"
import { Timestamp as PageTimestamp } from "firebase/firestore"
import { NextRequest } from "next/server"
import { readMissingEmailTimes, withEmailTimes } from "./email-event-times"

const state = { role: "dispecer", fail: false, written: [] as any[], existing: undefined as any, asked: [] as any[], records: [] as any[] }
;(globalThis as any).__emailEvents = state
const adapters: Record<string, string> = {
  "@/lib/firebase/admin": `const s = globalThis.__emailEvents
    const ref = { set: async (data, options) => { s.written.push({ data, options }) } }
    const query = { select: (...fields) => { s.asked.push(["select", ...fields]); return query }, get: async () => { if (s.fail) throw Error("offline"); return { docs: s.records } } }
    export const adminDb = {
      collection: (name) => ({ add: async (data) => { s.written.push({ data }); return { id: "new" } }, doc: () => ref, where: (...args) => { s.asked.push([name, ...args]); return query } }),
      runTransaction: (run) => run({ get: async () => ({ exists: !!s.existing, data: () => s.existing }), set: (_, data, options) => { s.written.push({ data, options }) } }),
    }`,
  "@/lib/auth/require-role": `export class RequireRoleError extends Error { constructor(m, status) { super(m); this.status = status } }
    export async function requireVerifiedRole(roles) { if (!roles.includes(globalThis.__emailEvents.role)) throw new RequireRoleError("Nu ai permisiune.", 403) }`,
}
const load = async (entry: string) => {
  const output = await build({
    entryPoints: [entry], bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
    plugins: [{ name: "database", setup(builder) {
      builder.onResolve({ filter: /^@\/lib\// }, ({ path }) => adapters[path] ? { path, namespace: "mock" } : undefined)
      builder.onLoad({ filter: /.*/, namespace: "mock" }, ({ path }) => ({ contents: adapters[path], loader: "js" }))
    } }],
  })
  const module = { exports: {} as any }
  new Function("require", "module", "exports", output.outputFiles[0].text)(createRequire(resolve("package.json")), module, module.exports)
  return module.exports
}
const writer = load("lib/email/email-events.server.ts")
const route = load("app/api/email/event-times/route.ts")
const isServerTime = (value: any) => value instanceof FieldValue && value.isEqual(FieldValue.serverTimestamp())

test("a recorded e-mail carries the server's time, and everything else is saved as before", async () => {
  state.written = []
  const at = new Date("2026-12-18T15:25:00.000Z")
  await (await writer).logEmailEventServer({
    type: "OFFER", status: "queued", to: [" Contact@Example.test ", "contact@example.test", ""], subject: undefined,
    meta: { route: "/x", empty: undefined, list: [1, undefined, { a: undefined, b: 2 }], at },
  })
  const [{ data }] = state.written
  assert.ok(isServerTime(data.createdAt), "it was saved as {}")
  assert.ok(isServerTime(data.updatedAt))
  assert.deepEqual(data.to, ["contact@example.test"])
  assert.equal("subject" in data, false)
  assert.deepEqual(data.meta, { route: "/x", list: [1, { b: 2 }], at })
  assert.deepEqual([data.cc, data.bcc], [[], []])
})

test("the outcome of an e-mail updates its time and keeps what was already recorded about it", async () => {
  const { updateEmailEventServer } = await writer
  state.written = []
  await updateEmailEventServer("e", { status: "sent", messageId: "<m>" })
  assert.deepEqual(state.written[0].options, { merge: true })
  assert.ok(isServerTime(state.written[0].data.updatedAt))
  assert.equal("createdAt" in state.written[0].data, false, "the time it was made is never changed")

  const before = Timestamp.fromDate(new Date("2026-12-18T15:25:00.000Z")), after = new Date("2026-12-18T15:26:00.000Z")
  state.written = []
  state.existing = { meta: { actorUserId: "alin", queuedAt: before, checkedAt: before, smtp: { code: "A", port: 465 }, imapSentCopy: { ok: false, error: "x" } } }
  await updateEmailEventServer("e", { status: "failed", meta: { checkedAt: after, smtp: { code: "B", host: undefined }, imapSentCopy: { ok: true } } })
  const { data, options } = state.written[0]
  assert.deepEqual(options, { merge: true })
  assert.ok(isServerTime(data.updatedAt))
  assert.ok(data.meta.queuedAt instanceof Timestamp)
  assert.equal(data.meta.checkedAt, after)
  assert.deepEqual([data.meta.actorUserId, data.meta.smtp, data.meta.imapSentCopy], ["alin", { code: "B", port: 465 }, { ok: true }])
})

test("the list of e-mails is newest first, whether the time was saved or only known by the server", () => {
  const saved = (iso: string) => PageTimestamp.fromDate(new Date(iso))
  // As the database orders them: the ones without a time come before all the others.
  const events = [
    { id: "march", createdAt: {} }, { id: "unknown", createdAt: {} }, { id: "december", createdAt: {} },
    { id: "after the repair", createdAt: saved("2026-12-30T08:00:00.000Z") }, { id: "last year", createdAt: saved("2025-11-02T08:00:00.000Z") },
  ]
  const listed = withEmailTimes(events, { march: "2026-03-01T08:00:00.000Z", december: "2026-12-18T15:25:00.000Z", "last year": "2020-01-01T00:00:00.000Z" })
  assert.deepEqual(listed.map((event) => event.id), ["after the repair", "december", "march", "last year", "unknown"])
  assert.equal((listed[1].createdAt as any).toDate().toISOString(), "2026-12-18T15:25:00.000Z")
  assert.equal((listed[3].createdAt as any).toDate().toISOString(), "2025-11-02T08:00:00.000Z", "a saved time is never replaced")
  assert.deepEqual(events[0], { id: "march", createdAt: {} })
  // Without the server's answer the page still lists them all.
  assert.deepEqual(withEmailTimes(events, {}).map((event) => event.id), ["after the repair", "last year", "march", "unknown", "december"])
})

test("the server gives only the missing times, only to admin and dispatcher", async (t) => {
  const { GET } = await route
  const get = () => GET(new NextRequest("https://fom.test/api/email/event-times"))
  state.records = [{ id: "a", createTime: Timestamp.fromDate(new Date("2026-03-01T08:00:00.000Z")), data: () => assert.fail("the content is not needed") }]
  for (const role of ["admin", "dispecer"]) {
    state.role = role
    state.asked = []
    const response = await get()
    assert.equal(response.status, 200)
    assert.match(response.headers.get("cache-control"), /no-store/)
    assert.deepEqual(await response.json(), { times: { a: "2026-03-01T08:00:00.000Z" } })
    assert.deepEqual(state.asked, [["emailEvents", "createdAt", "==", {}], ["select"]])
  }
  for (const role of ["tehnician", "client", ""]) { state.role = role; assert.equal((await get()).status, 403) }
  state.role = "admin"
  state.fail = true
  const failed = await get()
  assert.equal(failed.status, 500)

  t.mock.method(globalThis, "fetch", async () => failed)
  await assert.rejects(readMissingEmailTimes(), /nu au putut fi citite/)
})
