import test from "node:test"
import assert from "node:assert/strict"
import type { Actor, RecordData } from "@/packages/fom-domain"
import {
  LEFTOVER_MAX_BYTES,
  leftoverArrived,
  leftoverId,
  leftoverKey,
  missingFromTicket,
  parseLeftoverBody,
  storeLeftover,
  withoutLeftovers,
} from "./leftovers"

const actor: Actor = { uid: "tech-a", role: "tehnician", displayName: "Ion Popescu" }
const entry = (field: string, value: string, raw?: unknown) => ({ field, label: `Câmp ${field}`, value, ...(raw === undefined ? {} : { raw }) })
const form = (extra: Record<string, unknown> = {}) => ({
  key: "work-1",
  savedAt: "2026-12-30T07:01:00.000Z",
  reason: "gone",
  ticket: { number: "002650", client: "Client test", type: "Intervenție garanție", equipment: "Barieră auto" },
  entries: [entry("constatareLaLocatie", "Senzor lovit")],
  photos: [] as { id: string }[],
  ...extra,
})
const parse = (extra: Record<string, unknown> = {}, now?: number) => parseLeftoverBody(JSON.stringify({ form: form(extra) }), now)

/** A database in memory: whole documents by path, dotted updates, one transaction at a time. */
function memory(initial: Record<string, RecordData>) {
  const docs = new Map(Object.entries(initial).map(([path, data]) => [path, structuredClone(data)]))
  const writes: string[] = []
  const ref = (path: string): any => ({
    path,
    collection: (name: string) => ({ doc: (id: string) => ref(`${path}/${name}/${id}`) }),
  })
  const tx = {
    get: async ({ path }: any) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
    set: ({ path }: any, data: RecordData) => { writes.push(path); docs.set(path, data) },
    update: ({ path }: any, patch: RecordData) => {
      assert.ok(docs.has(path), `update pe un document inexistent: ${path}`)
      writes.push(path)
      const next = docs.get(path)!
      for (const [key, value] of Object.entries(patch)) {
        const parts = key.split(".")
        let at = next
        for (const part of parts.slice(0, -1)) at = at[part] ||= {}
        at[parts.at(-1)!] = value
      }
    },
  }
  return {
    docs, writes,
    db: { collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }), runTransaction: (run: any) => run(tx) } as any,
  }
}
const work = (extra: RecordData = {}): RecordData => ({
  client: "Client test", locatie: "Locație 12", tipLucrare: "Intervenție garanție", statusLucrare: "Listată",
  nrLucrare: "002650", updatedAt: "v1", notificationRead: true, notificationReadBy: ["alin"], ...extra,
})
const photoFile = (extra: RecordData = {}): RecordData => ({
  status: "ready", workId: "work-1", purpose: "leftover", name: "poza.jpg", path: "mobile/tech-a/work-1/foto-1234_rest",
  url: "https://storage.example/foto-1234", token: "secret", ...extra,
})

test("what is not a form of a ticket, is empty or over a limit is refused", () => {
  assert.throws(() => parseLeftoverBody("{nu"), /invalidă/)
  assert.throws(() => parseLeftoverBody("x".repeat(LEFTOVER_MAX_BYTES + 1)), /prea mare/)
  assert.throws(() => parse({ key: "../users/x" }), /Formular invalid/)
  assert.throws(() => parse({ savedAt: "ieri" }), /Momentul/)
  assert.throws(() => parse({ entries: [], photos: [] }), /goală/)
  assert.throws(() => parse({ entries: [entry("constatareLaLocatie", "x".repeat(12_001))] }), /invalidă/)
  assert.throws(() => parse({ photos: [{ id: "../x" }] }), /Fotografii/)
  assert.throws(() => parse({ photos: Array.from({ length: 41 }, (_, i) => ({ id: `foto-000${i}` })) }), /Fotografii/)
})

test("a phone with its clock ahead does not write in the future, and an unknown reason stays empty", () => {
  const now = Date.parse("2026-12-30T07:00:00.000Z")
  assert.equal(parse({ savedAt: "2027-05-01T00:00:00.000Z" }, now).savedAt, "2026-12-30T07:00:00.000Z")
  assert.equal(parse({ reason: "<b>altceva</b>" }).reason, "")
})

test("what the ticket already has is not told as left out", () => {
  const held = {
    constatareLaLocatie: " Senzor lovit ", statusEchipament: "Funcțional", necesitaOferta: true, tehnicianConfirmaGarantie: false,
    products: [{ id: "p", name: "Senzor", um: "buc", quantity: 2, price: 10, total: 20 }],
    sections: [{ items: [{ id: "a", state: "functional", obs: "uzat" }, { id: "b", state: "functional" }] }],
    imaginiDefecte: [{ id: "foto-1234" }],
  }
  const missing = missingFromTicket(
    {
      entries: [
        entry("constatareLaLocatie", "Senzor lovit"),
        entry("descriereInterventie", "Am schimbat senzorul"),
        entry("necesitaOferta", "Da", true),
        entry("tehnicianConfirmaGarantie", "Da", true),
        entry("products", "Senzor · 2 buc", [{ name: "Senzor", quantity: 2, price: 10 }]),
        entry("points", "2 din 2", { a: "functional", b: "functional" }),
        entry("point:a", "uzat"),
        entry("point:b", "zgomot"),
        entry("point:manual-1", "Punct adăugat de tehnician", ""),
      ],
      photos: ["foto-1234", "foto-1234_rest", "foto-9999_rest"],
    },
    held,
  )
  assert.deepEqual(missing.entries.map((one) => one.field), ["descriereInterventie", "tehnicianConfirmaGarantie", "point:b", "point:manual-1"])
  assert.deepEqual(missing.photos, ["foto-9999_rest"])
})

test("other quantities, prices or point states are not the same thing", () => {
  const held = { products: [{ name: "Senzor", um: "buc", quantity: 2, price: 10 }], sections: [{ items: [{ id: "a", state: "functional" }] }] }
  const kept = (one: ReturnType<typeof entry>) => missingFromTicket({ entries: [one], photos: [] }, held).entries.length
  assert.equal(kept(entry("products", "Senzor · 2 buc", [{ name: "Senzor", quantity: 2, price: 11 }])), 1)
  assert.equal(kept(entry("products", "Senzor · 3 buc", [{ name: "Senzor", quantity: 3, price: 10 }])), 1)
  assert.equal(kept(entry("points", "1 din 1", { a: "nefunctional" })), 1)
  assert.equal(kept(entry("points", "1 din 1", { z: "functional" })), 1)
  // The status of a daily sheet: shown in words, compared as the ticket stores it.
  const status = { entries: [entry("installationStatus", "Finalizată", "completed")], photos: [] }
  assert.equal(missingFromTicket(status, { installationStatus: "completed" }).entries.length, 0)
  assert.equal(missingFromTicket(status, { installationStatus: "in_progress" }).entries.length, 1)
})

test("the client's signature is told only while no document of the ticket has one", () => {
  const signed = { entries: [entry("beneficiarySignature", "Ana Pop a semnat pe telefon")], photos: [] }
  assert.equal(missingFromTicket(signed, {}).entries.length, 1)
  for (const held of [{ semnaturaBeneficiar: "data:" }, { beneficiarySignature: "data:" }, { documentSnapshot: { beneficiarySignature: "data:" } }])
    assert.equal(missingFromTicket(signed, held).entries.length, 0)
})

test("the ticket receives it apart from the report, and its version and unread marks stay", async () => {
  const { db, docs } = memory({ "lucrari/work-1": work(), "mobileFiles/tech-a_foto-1234_rest": photoFile() })
  const stored = await storeLeftover(db, actor, parse({ photos: [{ id: "foto-1234_rest" }] }), new Date("2026-12-31T10:00:00Z"))
  assert.equal(stored, "ticket")
  const after = docs.get("lucrari/work-1")!
  assert.equal(after.updatedAt, "v1")
  assert.deepEqual(after.notificationReadBy, ["alin"])
  assert.equal(after.constatareLaLocatie, undefined)
  assert.deepEqual(after.phoneLeftovers[leftoverId("tech-a", "work-1")], {
    form: "intervention", technicianId: "tech-a", technicianName: "Ion Popescu", savedAt: "2026-12-30T07:01:00.000Z",
    receivedAt: "2026-12-31T10:00:00.000Z", reason: "gone", equipment: "Barieră auto",
    entries: [{ label: "Câmp constatareLaLocatie", value: "Senzor lovit" }],
    photos: [{ id: "foto-1234_rest", name: "poza.jpg", url: "https://storage.example/foto-1234", path: "mobile/tech-a/work-1/foto-1234_rest" }],
  })
  const bell = [...docs].filter(([path]) => path.startsWith("work_modifications/"))
  assert.equal(bell.length, 1)
  assert.equal(bell[0][1].lucrareId, "work-1")
  assert.equal(bell[0][1].modifiedBy, "tech-a")
})

test("the same form sent twice is told once; changed, it replaces itself", async () => {
  const { db, docs, writes } = memory({ "lucrari/work-1": work() })
  await storeLeftover(db, actor, parse())
  const count = writes.length
  assert.equal(await storeLeftover(db, actor, parse()), "ticket")
  assert.equal(writes.length, count, "a doua oară nu se scrie nimic")
  await storeLeftover(db, actor, parse({ savedAt: "2026-12-30T08:00:00.000Z", entries: [entry("constatareLaLocatie", "Senzor și braț lovite")] }))
  const held = docs.get("lucrari/work-1")!.phoneLeftovers
  assert.deepEqual(Object.values(held).map((one: any) => one.entries[0].value), ["Senzor și braț lovite"])
  await storeLeftover(db, { ...actor, uid: "tech-b", displayName: "Maria" }, parse())
  assert.equal(Object.keys(docs.get("lucrari/work-1")!.phoneLeftovers).length, 2, "doi tehnicieni, două completări")
})

test("a save whose answer was lost leaves nothing behind", async () => {
  const { db, writes } = memory({ "lucrari/work-1": work({ constatareLaLocatie: "Senzor lovit" }) })
  assert.equal(await storeLeftover(db, actor, parse()), "none")
  assert.deepEqual(writes, [])
})

test("sheets are compared with the sheet itself", async () => {
  const points = entry("points", "1 din 1", { a: "functional" })
  const sheet = { sections: [{ items: [{ id: "a", state: "functional" }] }], finalObservations: "" }
  const { db, docs } = memory({ "lucrari/work-1": work({ tipLucrare: "Revizie" }), "lucrari/work-1/revisions/eq-1": sheet })
  assert.equal(await storeLeftover(db, actor, parse({ key: "work-1:revision:eq-1", entries: [points] })), "none")
  assert.equal(await storeLeftover(db, actor, parse({ key: "work-1:revision:eq-2", entries: [points], reason: "equipment" })), "ticket")
  const [one] = Object.values(docs.get("lucrari/work-1")!.phoneLeftovers) as any[]
  assert.equal(one.form, "revision")
  assert.equal(one.reason, "equipment")
})

test("a deleted ticket: texts and photo links go to the log, once", async () => {
  const { db, docs, writes } = memory({ "mobileFiles/tech-a_foto-1234_rest": photoFile() })
  const body = () => parse({ photos: [{ id: "foto-1234_rest" }] })
  assert.equal(await storeLeftover(db, actor, body()), "log")
  assert.equal(await storeLeftover(db, actor, body()), "log")
  const logs = [...docs].filter(([path]) => path.startsWith("logs/"))
  assert.equal(logs.length, 1)
  assert.equal(logs[0][1].nrLucrare, "002650")
  assert.equal(logs[0][1].client, "Client test")
  assert.match(logs[0][1].detalii, /Ion Popescu, 30\.12\.2026, 09:01.*Senzor lovit.*https:\/\/storage\.example\/foto-1234/s)
  assert.ok(writes.every((path) => !path.startsWith("lucrari/")))
})

test("a ticket without room for more sends the rest to the log", async () => {
  const { db, docs } = memory({ "lucrari/work-1": work({ phoneLeftovers: { alta: { entries: [{ label: "x", value: "y".repeat(400_000) }] } } }) })
  assert.equal(await storeLeftover(db, actor, parse()), "log")
  assert.deepEqual(Object.keys(docs.get("lucrari/work-1")!.phoneLeftovers), ["alta"])
})

test("a photo of another ticket, of another kind or not fully uploaded is refused", async () => {
  for (const extra of [{ workId: "work-2" }, { purpose: "medical" }, { status: "uploading" }]) {
    const { db, writes } = memory({ "lucrari/work-1": work(), "mobileFiles/tech-a_foto-1234_rest": photoFile(extra) })
    await assert.rejects(storeLeftover(db, actor, parse({ photos: [{ id: "foto-1234_rest" }] })), (e: any) => e.status === 409)
    assert.deepEqual(writes, [])
  }
  const other = memory({ "lucrari/work-1": work(), "mobileFiles/tech-b_foto-1234_rest": photoFile() })
  await assert.rejects(storeLeftover(other.db, actor, parse({ photos: [{ id: "foto-1234_rest" }] })), (e: any) => e.status === 409)
})

test("phones do not receive it, and it goes once the form reaches its ticket", () => {
  const id = leftoverId("tech-a", "work-1")
  const held = { id: "work-1", client: "Client test", phoneLeftovers: { [id]: {}, alta: {} } }
  assert.deepEqual(withoutLeftovers(held), { id: "work-1", client: "Client test" })
  assert.deepEqual(Object.keys(leftoverArrived(held, "tech-a", "work-1")), [`phoneLeftovers.${id}`])
  assert.deepEqual(leftoverArrived(held, "tech-b", "work-1"), {})
  assert.deepEqual(leftoverArrived({ id: "work-1" }, "tech-a", "work-1"), {})
})

test("each command names the form it brings", () => {
  assert.equal(leftoverKey("intervention.save", "w", {}), "w")
  assert.equal(leftoverKey("report.finalize", "w", {}), "w")
  assert.equal(leftoverKey("revision.save", "w", { equipmentId: "e" }), "w:revision:e")
  assert.equal(leftoverKey("installation", "w", { action: "close", sheetId: "s" }), "w:sheet:s")
  assert.equal(leftoverKey("installation", "w", { action: "complete" }), "w:completion")
  assert.equal(leftoverKey("installation", "w", { action: "start" }), null)
  assert.equal(leftoverKey("verify", "w", {}), null)
})
