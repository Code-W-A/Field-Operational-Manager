import assert from "node:assert/strict"
import test from "node:test"
import { buildOfferEmailContent, offerConditionsHtml, offerConditionsText } from "./offer-email-content"

const work = { nrLucrare: "#002638", echipament: "Ușă <glisantă>", locatie: "Rezervelor 70" }

test("the number of the ticket opens the report; the subject and the heading stay text", () => {
  const { subject, headingHtml, introductionHtml } = buildOfferEmailContent(work, "https://fom.test/api/offer/report?lucrareId=a&t=b")
  assert.equal(subject, "Ofertă pentru tichetul #002638 — Ușă <glisantă> — Rezervelor 70")
  assert.ok(!headingHtml.includes("<a "))
  assert.match(introductionHtml, /^În vederea finalizării tichetului <a href="https:\/\/fom\.test\/api\/offer\/report\?lucrareId=a&amp;t=b"[^>]*>#002638<\/a> — Ușă &lt;glisantă&gt; — Rezervelor 70 am constatat/)
})

test("without a report, or without a number, there is no link", () => {
  for (const url of [undefined, null, ""]) assert.equal(
    buildOfferEmailContent(work, url).introductionHtml,
    "În vederea finalizării tichetului #002638 — Ușă &lt;glisantă&gt; — Rezervelor 70 am constatat că sunt necesare următoarele echipamente și servicii:",
  )
  assert.ok(!buildOfferEmailContent({ locatie: "Sediu" }, "https://fom.test").introductionHtml.includes("<a "))
  assert.match(buildOfferEmailContent({}, "https://fom.test").introductionHtml, /^În vederea finalizării tichetului am constatat/)
})

test("the conditions are listed as in the PDF, protected and with their line breaks", () => {
  const conditions = ["Plata: 100% avans", " ", "Informații suplimentare: poarta <2>\nacces & chei"]
  const html = offerConditionsHtml(conditions)
  assert.match(html, /Termeni și condiții:/)
  assert.equal(html.match(/<li /g)?.length, 2)
  assert.match(html, /Informații suplimentare: poarta &lt;2&gt;<br\/>acces &amp; chei/)
  assert.equal(offerConditionsText(conditions), "Termeni și condiții:\n- Plata: 100% avans\n- Informații suplimentare: poarta <2>\nacces & chei")
  for (const none of [undefined, [], [" "]]) assert.equal(offerConditionsHtml(none) + offerConditionsText(none), "")
})
