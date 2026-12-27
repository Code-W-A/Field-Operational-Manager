import test from "node:test"
import assert from "node:assert/strict"
import { discountPercent, editorProducts, resolveRecipientEmailForLocation as resolve, sameContent } from "./shared"

const work = {
  locationId: "loc-1", persoanaContact: "Marf Admin", locatie: "Avangarde Home",
  clientInfo: { locationEmail: "support@marf.ro", email: "support@marf.ro", contactEmail: "support@marf.ro" },
  email: "support@marf.ro", persoanaContactEmail: "support@marf.ro",
}
const location = {
  id: "loc-1", nume: "Avangarde Home", adresa: "Strada Crinului 25",
  email: "location@example.com",
  persoaneContact: [{ nume: "Alt Contact", email: "other@example.com" }, { nume: "Marf Admin", email: "suport@marf.ro" }],
}

test("current named location contact overrides all historical ticket addresses", () => {
  assert.equal(resolve({ locatii: [location], email: "client@example.com" }, work), "suport@marf.ro")
})

test("location ID wins over a stale location name", () => {
  assert.equal(resolve({ locatii: [{ ...location, id: "other", nume: "Old", persoaneContact: [] }, location] }, { ...work, locatie: "Old" }), "suport@marf.ro")
})

test("legacy tickets resolve location by name or address", () => {
  for (const legacy of [
    { ...work, locationId: undefined },
    { ...work, locationId: undefined, locatie: undefined, clientInfo: { locationAddress: location.adresa } },
  ]) assert.equal(resolve({ locatii: [location] }, legacy), "suport@marf.ro")
})

test("fallback order uses only current location and client data", () => {
  const client = { locatii: [structuredClone(location)], email: "client@example.com", persoaneContact: [{ email: "general@example.com" }] }
  client.locatii[0].persoaneContact[1].email = "invalid"
  assert.equal(resolve(client, work), "other@example.com")
  client.locatii[0].persoaneContact = []
  assert.equal(resolve(client, work), "location@example.com")
  client.locatii[0].email = ""
  assert.equal(resolve(client, work), "client@example.com")
  client.email = ""
  assert.equal(resolve(client, work), "general@example.com")
  client.persoaneContact = []
  assert.equal(resolve(client, work), null)
})

test("missing current records never fall back to ticket emails", () => {
  assert.equal(resolve(null, work), null)
  assert.equal(resolve({}, work), null)
  assert.equal(resolve({ email: "client@example.com" }, null), null)
})

test("current address is normalized before sending", () => {
  assert.equal(resolve({ email: " Marf Admin <suport@marf.ro> " }, { ...work, locationId: undefined }), "suport@marf.ro")
})

test("contact ID distinguishes identical names and deleted IDs cannot choose another recipient", () => {
  const contacts = [{ id: "a", nume: "Admin", email: "first@example.ro" }, { id: "b", nume: "Admin", email: "second@example.ro" }]
  const client = { locatii: [{ ...location, persoaneContact: contacts }] }
  assert.equal(resolve(client, { ...work, persoanaContact: "Admin", contactId: "b" }), "second@example.ro")
  assert.equal(resolve(client, { ...work, persoanaContact: "Admin" }), null)
  assert.equal(resolve(client, { ...work, contactId: "deleted" }), null)
  assert.equal(resolve(client, { ...work, locationId: "deleted" }), null)
})

test("the discount is read as typed, with a comma or a dot; without a number there is none", () => {
  for (const [typed, percent] of [["10", 10], ["7,5", 7.5], ["7.5", 7.5], ["", 0], ["-", 0]] as const) {
    assert.equal(discountPercent(typed), percent, typed)
  }
})

test("saved rows without an id or a total get what the offer and deviz editors need", () => {
  const row = { name: "Cabluri", um: "buc", quantity: 2, price: 482 }
  assert.deepEqual(editorProducts([row, { ...row, id: "b", total: 900 }]), [
    { ...row, id: "product-0", total: 964 },
    { ...row, id: "b", total: 900 },
  ])
  assert.deepEqual(editorProducts(undefined), [])
})

test("a saved content is the same whatever the order of its keys, but not whatever the order of its rows", () => {
  const typed = { products: [{ id: "1", name: "Panou", um: "buc", quantity: 2, price: 100, total: 200 }, { id: "2", name: "Rolă" }], vatPercent: 19, terms: "Plata\nTermen: 30 zile" }
  const read = { terms: "Plata\nTermen: 30 zile", vatPercent: 19, products: [{ um: "buc", total: 200, quantity: 2, price: 100, name: "Panou", id: "1" }, { name: "Rolă", id: "2" }] }
  assert.equal(sameContent(typed, read), true)
  assert.equal(sameContent(typed, { ...read, products: [...read.products].reverse() }), false)
  for (const change of [{ price: 101 }, { price: "100" }, { name: "Panou nou" }, { note: "" }])
    assert.equal(sameContent(typed, { ...read, products: [{ ...read.products[0], ...change }, read.products[1]] }), false)
  // What is not set is not saved: the database never gives it back.
  assert.equal(sameContent({ ...typed, notes: undefined }, read), true)
  assert.equal(sameContent([], []), true)
  assert.equal(sameContent([], {}), false)
})
