import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { build } from "esbuild"
import { NextRequest } from "next/server"

/** The real route and the real report, over a simulated database. */
const state = { work: null as any, logs: [] as any[], writes: 0 }
;(globalThis as any).__reportLink = state
const adapters: Record<string, string> = {
  "@/lib/firebase/admin": `const s = globalThis.__reportLink; export const adminApp = {}; export const adminDb = { collection: () => ({ doc: id => ({
    get: async () => ({ id, exists: !!s.work && id === "ticket", data: () => id === "ticket" ? s.work : undefined }),
    set: async () => { s.writes++ }, update: async () => { s.writes++ },
    collection: () => ({ get: async () => ({ docs: [] }) }),
  }) }) };`,
  "@/lib/offer/portal-audit": `export const logOfferPortalEvent = async event => { globalThis.__reportLink.logs.push(event) };`,
  "@/lib/installations/service": `export const installationService = () => { throw Error("unexpected") };`,
}
const route = (async () => {
  const output = await build({
    entryPoints: ["app/api/offer/report/route.ts"], bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
    plugins: [{ name: "database", setup(builder) {
      builder.onResolve({ filter: /^@\/lib\// }, ({ path }) => adapters[path] ? { path, namespace: "mock" } : undefined)
      // What the report does not use, but its module also exports.
      builder.onResolve({ filter: /^\.\/service$/ }, ({ importer }) => importer.includes("lib/technician") ? { path: "technician-service", namespace: "mock" } : undefined)
      builder.onLoad({ filter: /.*/, namespace: "mock" }, ({ path }) => ({
        contents: adapters[path] || "export class TechnicianError extends Error {}; export const technicianService = () => ({});", loader: "js",
      }))
    } }],
  })
  const module = { exports: {} as any }
  new Function("require", "module", "exports", output.outputFiles[0].text)(createRequire(resolve("package.json")), module, module.exports)
  return module.exports
})()

const ticket = (changes = {}) => ({
  nrLucrare: "#002638", numarRaport: "#002638", raportGenerat: true, tipLucrare: "Intervenție", client: "Asociația Țintă", locatie: "Rezervelor 70", echipament: "Ușă glisantă",
  offerActionToken: "good", offerActionExpiresAt: { toDate: () => new Date(Date.now() + 60_000) },
  raportSnapshot: { constatareLaLocatie: "Motor defect", descriereInterventie: "Verificare", products: [], dataGenerare: "2026-12-20T10:00:00.000Z" },
  ...changes,
})
const open = async (query: string) => (await route).GET(new NextRequest(`https://fom.test/api/offer/report?${query}`))

test("the link of the offer opens the report, also after the answer, and changes nothing", async () => {
  for (const changes of [{}, { offerActionUsedAt: new Date(), offerResponse: { status: "accept" } }]) {
    state.work = ticket(changes); state.writes = 0
    const response = await open("lucrareId=ticket&t=good")
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("content-type"), "application/pdf")
    assert.equal(response.headers.get("content-disposition"), 'inline; filename="Raport #002638.pdf"')
    assert.match(response.headers.get("cache-control"), /no-store/)
    assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString(), "%PDF-")
    assert.equal(state.writes, 0)
    assert.equal(state.logs.at(-1).status, "success")
  }
})

test("a wrong, replaced or expired link shows a short page and nothing about the ticket", async () => {
  const cases: Array<[string, any, number]> = [
    ["", ticket(), 400], ["lucrareId=ticket", ticket(), 400], ["lucrareId=a/b&t=good", ticket(), 400],
    ["lucrareId=other&t=good", ticket(), 404], ["lucrareId=ticket&t=old", ticket(), 404],
    ["lucrareId=ticket&t=undefined", ticket({ offerActionToken: undefined }), 404],
    ["lucrareId=ticket&t=good", ticket({ offerActionExpiresAt: { toDate: () => new Date(0) } }), 410],
    ["lucrareId=ticket&t=good", ticket({ raportGenerat: false }), 404],
    ["lucrareId=ticket&t=good", ticket({ tipLucrare: "Instalare", installation: { schemaVersion: 1 } }), 404],
  ]
  for (const [query, work, status] of cases) {
    state.work = work
    const response = await open(query)
    assert.equal(response.status, status, query)
    assert.match(response.headers.get("content-type"), /text\/html/)
    assert.doesNotMatch(await response.text(), /Țintă|Rezervelor|002638|good/)
  }
})
