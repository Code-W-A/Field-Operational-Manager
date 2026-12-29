import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { build } from "esbuild"
import { NextRequest } from "next/server"
import { readSends, sendsByVersion } from "./document-sends"

const V1 = "2026-12-18T15:00:00.000Z", V2 = "2026-12-18T15:23:12.000Z"
const versions = [{ savedAt: V1 }, { savedAt: V2 }]
const stamp = (iso: string) => ({ toDate: () => new Date(iso) })
// As the database gives them back: the time is only in the record itself.
const mail = (at: string, changes: any = {}) => ({
  type: "OFFER", status: "sent", to: ["contact@example.test"], messageId: `<${at}>`, createdAt: {}, updatedAt: {}, recordedAt: stamp(at), meta: { actorUserId: "alin" }, ...changes,
})
const names = { alin: "Alin Ionescu", ana: "Ana Pop" }

test("a saved offer that never left has no sends, and that is sure", () => {
  assert.deepEqual(readSends("offer", { offerVersions: versions }, []), { sends: [], complete: true })
  assert.deepEqual(readSends("offer", undefined, []), { sends: [], complete: true })
})

test("every send is told with its time, sender and addresses, newest first, at the version that left", () => {
  const { sends, complete } = readSends("offer", { offerSendCount: 3 }, [
    mail("2026-12-18T15:05:00.000Z"),
    mail("2026-12-18T15:25:00.000Z"),
    mail("2026-12-19T08:00:00.000Z", { meta: { actorUserId: "ana" }, to: ["a@example.test", "b@example.test"] }),
  ], names)
  assert.equal(complete, true)
  assert.deepEqual(sends[0], { at: "2026-12-19T08:00:00.000Z", status: "sent", to: ["a@example.test", "b@example.test"], by: "Ana Pop", versionSavedAt: null })
  const { byVersion, other } = sendsByVersion(versions, sends)
  assert.deepEqual(byVersion.map((list) => list.map((send) => send.at.slice(8, 16))), [["18T15:05"], ["19T08:00", "18T15:25"]])
  assert.deepEqual(other, [])
  // Once `createdAt` is saved right, it is the one that counts.
  assert.equal(readSends("offer", {}, [mail(V2, { createdAt: stamp(V1) })]).sends[0].at, V1)
  // The ticket page shows the versions newest first.
  assert.deepEqual(sendsByVersion([...versions].reverse(), sends).byVersion.map((list) => list.length), [2, 1])
})

test("a failed e-mail stays failed next to the one that left after it", () => {
  const { sends, complete } = readSends("offer", {
    offerSendCount: 1, lastOfferEmail: { status: "sent", sentAt: "2026-12-18T15:26:10.000Z", messageId: "<2026-12-18T15:26:00.000Z>", to: ["contact@example.test"] },
  }, [mail("2026-12-18T15:25:00.000Z", { status: "failed", messageId: undefined }), mail("2026-12-18T15:26:00.000Z")], names)
  assert.deepEqual(sends.map((send) => send.status), ["sent", "failed"])
  assert.equal(complete, true)
  // Only a failed one: the version did not leave, and nothing says it might have.
  const failed = readSends("offer", { lastOfferEmail: { status: "failed", sentAt: V2 } }, [mail("2026-12-18T15:25:00.000Z", { status: "failed" })])
  assert.deepEqual([failed.sends.map((send) => send.status), failed.complete], [["failed"], true])
})

test("the mark on the ticket fills in what the recorded e-mails miss, without counting a send twice", () => {
  const last = { status: "sent", sentAt: "2026-12-18T15:25:20.000Z", to: ["contact@example.test"], messageId: "<m>", issuer: { userId: "alin" }, offerVersionSavedAt: V1 }
  // The e-mail left, but its record was not closed.
  const queued = readSends("offer", { offerSendCount: 1, lastOfferEmail: last }, [mail("2026-12-18T15:25:00.000Z", { status: "queued", messageId: undefined, meta: {} })], names)
  assert.deepEqual(queued.sends, [{ at: "2026-12-18T15:25:00.000Z", status: "sent", to: ["contact@example.test"], by: "Alin Ionescu", versionSavedAt: V1 }])
  assert.equal(sendsByVersion(versions, queued.sends).byVersion[0].length, 1, "the recorded version comes before the time")
  // Its record is missing.
  const missing = readSends("offer", { offerSendCount: 1, lastOfferEmail: last }, [], names)
  assert.deepEqual([missing.sends.length, missing.sends[0].by, missing.complete], [1, "Alin Ionescu", true])
  // Another e-mail, an hour before.
  assert.equal(readSends("offer", { offerSendCount: 2, lastOfferEmail: last }, [mail("2026-12-18T14:25:00.000Z")], names).sends.length, 2)
})

test("a send without a recorded author takes the name on the ticket only if it is the last one", () => {
  const events = [mail("2026-02-10T10:00:00.000Z", { meta: {} }), mail("2026-02-12T10:00:00.000Z", { meta: {} })]
  assert.deepEqual(readSends("offer", { offerPreparedBy: "Dispecer Vechi" }, events).sends.map((send) => send.by), ["Dispecer Vechi", null])
  assert.deepEqual(readSends("offer", { offerPreparedBy: "—" }, events).sends.map((send) => send.by), [null, null])
})

test("older tickets with sends that were not recorded are not called unsent", () => {
  assert.equal(readSends("offer", { offerSendCount: 2 }, [mail("2026-01-20T10:00:00.000Z")]).complete, false)
  assert.equal(readSends("offer", { offerPreparedAt: stamp("2025-09-20T10:00:00.000Z") }, []).complete, false)
  assert.equal(readSends("deviz", { devizSendCount: 1 }, []).complete, false)
})

test("offer and deviz do not mix, nor with the other e-mails of the ticket; an unfinished send is not called sent", () => {
  const events = [mail("2026-12-18T15:25:00.000Z"), mail("2026-12-18T15:30:00.000Z", { type: "DEVIZ" }), mail("2026-12-18T15:31:00.000Z", { type: "REPORT" }), mail("2026-12-18T15:32:00.000Z", { type: "OFFER_CODE" })]
  assert.deepEqual(readSends("offer", { lastDevizEmail: { status: "sent", sentAt: V2 } }, events).sends.length, 1)
  assert.deepEqual(readSends("deviz", { offerSendCount: 5 }, events), {
    sends: [{ at: "2026-12-18T15:30:00.000Z", status: "sent", to: ["contact@example.test"], by: null, versionSavedAt: null }], complete: true,
  })
  assert.equal(readSends("offer", {}, [mail(V2, { status: "queued" })]).sends[0].status, "pending")
})

test("an e-mail older than every kept version belongs to none; an unknown version falls back on the time", () => {
  const send = (at: string, versionSavedAt: string | null = null) => ({ at, status: "sent" as const, to: [], by: null, versionSavedAt })
  assert.equal(sendsByVersion(versions, [send("2026-12-01T10:00:00.000Z")]).other.length, 1)
  assert.equal(sendsByVersion([], [send(V2)]).other.length, 1)
  assert.equal(sendsByVersion(versions, [send("2026-12-19T10:00:00.000Z", "altă versiune")]).byVersion[1].length, 1)
  // A computer whose clock is ahead saves "after" the e-mail left.
  assert.equal(sendsByVersion(versions, [send("2026-12-18T15:23:00.000Z", V2)]).byVersion[1].length, 1)
})

/** The real route, over a simulated database. */
const state = { role: "dispecer", work: null as any, events: [] as any[], fail: false, asked: [] as string[] }
;(globalThis as any).__documentSends = state
const adapters: Record<string, string> = {
  "@/lib/firebase/admin": `const s = globalThis.__documentSends; export const adminDb = { collection: name => ({
    doc: id => ({ get: async () => name === "users"
      ? { id, exists: id !== "gone", data: () => id === "alin" ? { displayName: "Alin Ionescu" } : id === "ana" ? { email: "ana@example.test" } : undefined }
      : { id, exists: !!s.work && id === "ticket", data: () => s.work } }),
    where: (field, op, value) => ({ get: async () => { if (s.fail) throw Error("offline"); s.asked.push([name, field, op, value].join(" ")); return { docs: s.events.map(({ recordedAt, ...event }) => ({ createTime: recordedAt, data: () => event })) } } }),
  }) };`,
  "@/lib/auth/require-role": `export class RequireRoleError extends Error { constructor(m, status) { super(m); this.status = status } }
    export async function requireVerifiedRole(roles) { const { role } = globalThis.__documentSends; if (!roles.includes(role)) throw new RequireRoleError("Nu ai permisiune.", 403); return { uid: "x", role } }`,
}
const route = (async () => {
  const output = await build({
    entryPoints: ["app/api/lucrari/[id]/document-sends/route.ts"], bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
    plugins: [{ name: "database", setup(builder) {
      builder.onResolve({ filter: /^@\/lib\// }, ({ path }) => adapters[path] ? { path, namespace: "mock" } : undefined)
      builder.onLoad({ filter: /.*/, namespace: "mock" }, ({ path }) => ({ contents: adapters[path], loader: "js" }))
    } }],
  })
  const module = { exports: {} as any }
  new Function("require", "module", "exports", output.outputFiles[0].text)(createRequire(resolve("package.json")), module, module.exports)
  return module.exports
})()
const get = async (query = "kind=offer", id = "ticket") =>
  (await route).GET(new NextRequest(`https://fom.test/api/lucrari/${id}/document-sends?${query}`), { params: Promise.resolve({ id }) })

test("the route names the senders and is read only by admin and dispatcher", async () => {
  state.work = { offerSendCount: 3 }
  state.events = [mail("2026-12-18T15:25:00.000Z"), mail("2026-12-18T15:26:00.000Z", { meta: { actorUserId: "ana" } }), mail("2026-12-18T15:27:00.000Z", { meta: { actorUserId: "gone" } })]
  for (const role of ["admin", "dispecer"]) {
    state.role = role
    const response = await get()
    assert.equal(response.status, 200)
    assert.match(response.headers.get("cache-control"), /no-store/)
    const body = await response.json()
    assert.deepEqual([body.complete, body.sends.map((send: any) => send.by)], [true, [null, "ana@example.test", "Alin Ionescu"]])
    assert.equal(body.sends[0].at, "2026-12-18T15:27:00.000Z")
  }
  assert.equal(state.asked[0], "emailEvents lucrareId == ticket")
  for (const role of ["tehnician", "client", ""]) { state.role = role; assert.equal((await get()).status, 403) }
  state.role = "admin"
  assert.equal((await get("kind=raport")).status, 400)
  assert.equal((await get("kind=offer", "altul")).status, 404)
  state.fail = true
  const failed = await get()
  assert.equal(failed.status, 500, "an unreadable list is an error, never an empty one")
  assert.equal((await failed.json()).sends, undefined)
})
