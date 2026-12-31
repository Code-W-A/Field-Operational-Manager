import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { build } from "esbuild"

/** The real proof PDF, over a simulated file storage. */
const saved: Array<{ path: string; bytes: Buffer }> = []
;(globalThis as any).__proofFiles = saved
const adapters: Record<string, string> = {
  "@/lib/firebase/admin": "export const adminApp = {};",
  "firebase-admin/storage": `const bucket = () => ({ file: path => ({ save: async bytes => { globalThis.__proofFiles.push({ path, bytes }) } }) }); export const getStorage = () => ({ bucket });`,
}
const proof = (async () => {
  const output = await build({
    entryPoints: ["lib/offer/certified-pdf.server.ts"], bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
    plugins: [{ name: "storage", setup(builder) {
      builder.onResolve({ filter: /^(@\/lib\/firebase\/admin|firebase-admin\/storage)$/ }, ({ path }) => ({ path, namespace: "mock" }))
      builder.onLoad({ filter: /.*/, namespace: "mock" }, ({ path }) => ({ contents: adapters[path], loader: "js" }))
    } }],
  })
  const module = { exports: {} as any }
  new Function("require", "module", "exports", output.outputFiles[0].text)(createRequire(resolve("package.json")), module, module.exports)
  return module.exports
})()

const products = [{ name: "Motor", quantity: 1, price: 100 }]
const answer = (status: string, extra = {}) => ({ status, at: new Date("2026-12-28T10:00:00Z"), verifiedEmail: "client@example.com", ...extra })

test("the record of the proof has no undefined field, which Firestore would refuse", async () => {
  const { generateCertifiedLucrariOfferPdf, generateCertifiedCrmOfferPdf } = await proof
  for (const action of ["accept", "reject"]) for (const extra of [{}, { reason: "Prea scump" }, { additionalInfo: "PO 1" }]) {
    const response = answer(action, extra)
    for (const record of [
      await generateCertifiedLucrariOfferPdf({ lucrareId: "ticket", work: { client: "Client", products, offerResponse: response }, action }),
      await generateCertifiedCrmOfferPdf({ offerId: "offer", opportunity: { code: "OP.1" }, offer: { opportunityId: "opp", snapshot: { products }, response }, action }),
    ]) {
      assert.deepEqual(Object.entries(record).filter(([, value]) => value === undefined), [])
      assert.equal(saved.find((file) => file.path === record.storagePath)?.bytes.subarray(0, 5).toString(), "%PDF-")
      assert.equal(record.reason, action === "reject" && "reason" in extra ? "Prea scump" : undefined)
    }
  }
})

test("the proof has the number of the accepted version, also after another one was saved", async () => {
  const { generateCertifiedLucrariOfferPdf, generateCertifiedCrmOfferPdf } = await proof
  const [first, second] = ["2026-12-20T10:00:00.000Z", "2026-12-28T11:00:00.000Z"]
  const work = {
    nrLucrare: "#002638", client: "Client", products, offerSendCount: 4, offerVersions: [{ savedAt: first }, { savedAt: second }],
    acceptedOfferSnapshot: { savedAt: first, products },
  }
  const record = await generateCertifiedLucrariOfferPdf({ lucrareId: "ticket", work: { ...work, offerResponse: answer("accept", { versionSavedAt: first }) }, action: "accept" })
  assert.equal(record.filename, "Oferta #002638-OF1 dovada acceptare.pdf")
  assert.match(record.storagePath, /^tichete\/ticket\/oferta-dovada\/\d+_Oferta__002638-OF1_dovada_acceptare\.pdf$/)
  const refused = await generateCertifiedCrmOfferPdf({
    offerId: "offer", opportunity: { code: "OP.26" }, offer: { opportunityId: "opp", version: 3, snapshot: { products }, response: answer("reject") }, action: "reject",
  })
  assert.equal(refused.filename, "Oferta #OP.26-OF3 dovada refuz.pdf")
  assert.match(refused.storagePath, /^crm\/opportunities\/opp\/offer-certified\/\d+_Oferta__OP\.26-OF3_dovada_refuz\.pdf$/)
})
