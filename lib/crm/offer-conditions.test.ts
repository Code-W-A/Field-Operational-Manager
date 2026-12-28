import assert from "node:assert/strict"
import test from "node:test"
import { buildPricingConditions } from "@/lib/work-documents/shared"
import { parseCrmOfferConditions, readOfferTerms } from "./offer-conditions"

test("reads legacy snapshot labels regardless of case and preserves other conditions", () => {
  assert.deepEqual(parseCrmOfferConditions([
    "  PLATA: 100% în avans ", "Livrare : 10 zile", "Instalare: nu este inclusă",
    "Transport inclus", "Plata: condiție suplimentară",
  ]), {
    payment: "100% în avans", delivery: "10 zile", installation: "nu este inclusă",
    additional: ["Transport inclus", "Plata: condiție suplimentară"],
  })
})

test("missing conditions stay empty and are never filled with sample terms", () => {
  for (const value of [undefined, [], ["Plata:", "Livrare: ", "Instalare: \n"]]) {
    assert.deepEqual(parseCrmOfferConditions(value), { payment: "", delivery: "", installation: "", additional: [] })
  }
  assert.deepEqual(parseCrmOfferConditions(["Plata: numerar"]), { payment: "numerar", delivery: "", installation: "", additional: [] })
})

test("the free text is one more row, which comes back as it was typed", () => {
  const text = "Montaj în afara programului.\n\nAcces: poarta 2, tel. 0700"
  const rows = buildPricingConditions("avans", "10 zile", "2 zile", `  ${text}\n`)
  assert.deepEqual(rows, ["Plata: avans", "Livrare: 10 zile", "Instalare: 2 zile", `Informații suplimentare: ${text}`])
  assert.deepEqual(readOfferTerms(rows), { payment: "avans", delivery: "10 zile", installation: "2 zile", additional: text })
})

test("without a free text there are only the three terms, as before", () => {
  for (const typed of [undefined, "", " \n "]) assert.equal(buildPricingConditions("a", "b", "c", typed).length, 3)
  assert.equal(readOfferTerms(["Plata: a", "Livrare: b", "Instalare: c"]).additional, "")
  assert.equal(readOfferTerms(undefined).additional, "")
})

test("older conditions without a label are kept in the free text", () => {
  const terms = readOfferTerms(["Plata: a", "Transport inclus", "Garanție 2 ani", "Informaţii suplimentare: PO 12"])
  assert.equal(terms.additional, "Transport inclus\nGaranție 2 ani\nPO 12")
  assert.deepEqual(readOfferTerms(buildPricingConditions("a", "", "", terms.additional)).additional, terms.additional)
})
