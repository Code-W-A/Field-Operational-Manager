import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { devizPdfFileName, generateDevizPdf, generateOfferPdf, offerPdfFileName, type OfferPdfInput } from "@/lib/utils/offer-pdf"
import { commercialNumber, issuedOfferVersion, savedVersionNumber, ticketNumber, versionOnScreen } from "./document-number"

const versions = [{ savedAt: "2026-12-20T10:00:00.000Z" }, { savedAt: "2026-12-21T10:00:00.000Z" }]

test("a ticket is known by its number, never by its internal id", () => {
  assert.equal(ticketNumber({ nrLucrare: "#002638", numarRaport: "#000001" }), "#002638")
  assert.equal(ticketNumber({ nrLucrare: "", numarRaport: " 002638 " }), "#002638")
  assert.equal(ticketNumber({ id: "NmrwKOwUaENTTxohWKsN" } as object), "")
  assert.equal(ticketNumber(null), "")
  assert.equal(commercialNumber("offer", "#002638", 1), "#002638-OF1")
  assert.equal(commercialNumber("deviz", "002638", 2), "#002638-DEV2")
  assert.equal(commercialNumber("offer", "", 1), "OF1")
  assert.equal(commercialNumber("offer", "OP.26"), "#OP.26")
})

test("a saved version keeps its number, however many times it is sent", () => {
  for (const sends of [0, 1, 7]) {
    const ticket = { offerVersions: versions, offerSendCount: sends, devizVersions: versions.slice(0, 1), devizSendCount: sends }
    assert.equal(savedVersionNumber("offer", ticket, versions[0].savedAt), 1)
    assert.equal(savedVersionNumber("offer", ticket, versions[1].savedAt), 2)
    assert.equal(savedVersionNumber("offer", ticket), 2, "without another one, the last")
    assert.equal(savedVersionNumber("offer", ticket, "2025-01-01T00:00:00.000Z"), 2, "an unknown one, the last")
    assert.equal(savedVersionNumber("deviz", ticket, versions[0].savedAt), 1)
  }
})

test("tickets older than the version history keep the count of their sends", () => {
  assert.equal(savedVersionNumber("offer", { offerSendCount: 3 }), 3)
  assert.equal(savedVersionNumber("deviz", { devizVersions: [] }), 1)
  assert.equal(savedVersionNumber("deviz", undefined), 1)
})

test("what is changed and not saved has the number it gets when saved", () => {
  const ticket = { offerVersions: versions, offerSendCount: 1 }
  assert.deepEqual(versionOnScreen("offer", ticket, versions[1].savedAt, false), { saved: true, number: 2 })
  assert.deepEqual(versionOnScreen("offer", ticket, versions[1].savedAt, true), { saved: false, number: 3 })
  // Someone else has saved meanwhile: the screen still shows the first one.
  assert.deepEqual(versionOnScreen("offer", ticket, versions[0].savedAt, false), { saved: true, number: 1 })
  assert.deepEqual(versionOnScreen("offer", {}, undefined, false), { saved: false, number: 1 })
  assert.deepEqual(versionOnScreen("deviz", { devizSendCount: 2 }, undefined, false), { saved: true, number: 2 })
  assert.deepEqual(versionOnScreen("deviz", { devizSendCount: 2 }, undefined, true), { saved: false, number: 1 })
})

test("a CRM offer is numbered as the server saves it", () => {
  const offers = [{ id: "third", version: 3 }, { id: "first", version: 1 }]
  assert.equal(issuedOfferVersion([]), 1)
  assert.equal(issuedOfferVersion(offers), 4, "a draft was deleted in between: the next is not their count")
  assert.equal(issuedOfferVersion(offers, "first"), 1)
  assert.equal(issuedOfferVersion(offers, "deleted"), 4)
})

const text = (pdf: Buffer) => execFileSync("pdftotext", ["-layout", "-", "-"], { input: pdf, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }).replace(/\s+/g, " ")
const missing = (() => { try { execFileSync("pdftotext", ["-v"], { stdio: "ignore" }); return false } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" } })()

test("the header, the text and the file have the same number", { skip: missing && "pdftotext is not installed" }, async () => {
  const input: OfferPdfInput = {
    id: "NmrwKOwUaENTTxohWKsN", numarRaport: "#002638", offerNumber: 1, client: "Client", equipmentName: "Ușă", locationName: "Sediu",
    products: [{ name: "Motor", quantity: 1, price: 100 }],
  }
  const offer = text(Buffer.from(await (await generateOfferPdf(input)).arrayBuffer()))
  assert.match(offer, /Oferta piese [sș]i servicii #002638-OF1 /)
  assert.match(offer, /Referitor la tichetul #002638, echipament U[sș][aă]/)
  assert.equal(offerPdfFileName(input), "Oferta #002638-OF1.pdf")
  assert.equal(offerPdfFileName(input, "previzualizare"), "Oferta #002638-OF1 previzualizare.pdf")
  assert.equal(offerPdfFileName(input, ""), "Oferta #002638-OF1.pdf")

  const deviz = text(Buffer.from(await (await generateDevizPdf({ ...input, offerNumber: 2 })).arrayBuffer()))
  assert.match(deviz, /Deviz #002638-DEV2 /)
  assert.match(deviz, /conform tichetului #002638 v[aă] facem cunoscut/)
  assert.match(deviz, /loca[tț]ia Sediu, echipamentul U[sș][aă]/)

  // The client is identified the same in both documents, and the same reduction has one name.
  const identified = { ...input, adjustmentPercent: 5, beneficiar: { name: "Client", cui: "RO123456", address: "Strada Fabricii 12, Cluj" } }
  for (const pdf of [await generateOfferPdf(identified), await generateDevizPdf(identified)]) {
    const printed = text(Buffer.from(await pdf.arrayBuffer()))
    assert.match(printed, /RO123456/)
    assert.match(printed, /Strada Fabricii 12, Cluj/)
    assert.match(printed, /Discount: 5%/)
    assert.doesNotMatch(printed, /Ajustare/)
  }
  assert.equal(devizPdfFileName({ ...input, offerNumber: 2 }), "Deviz #002638-DEV2.pdf")

  const unnumbered = { ...input, numarRaport: "" }
  for (const pdf of [await generateOfferPdf(unnumbered), await generateDevizPdf(unnumbered)]) {
    const printed = text(Buffer.from(await pdf.arrayBuffer()))
    assert.doesNotMatch(printed, /NmrwKOwUa/)
    assert.match(printed, /tichetul(ui)? dumneavoastr[aă]/)
  }
})
