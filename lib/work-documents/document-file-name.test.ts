import test from "node:test"
import assert from "node:assert/strict"
import { documentFileName } from "./document-file-name"

test("the document is named by its number", () => {
  assert.equal(documentFileName("Raport", "#002638"), "Raport #002638.pdf")
  assert.equal(documentFileName("Fise operatiuni", "002638"), "Fise operatiuni #002638.pdf")
  assert.equal(documentFileName("Fisa montaj", "#002640", "2026-12-30"), "Fisa montaj #002640 2026-12-30.pdf")
  assert.equal(documentFileName("Fisa montaj", "#002640", undefined), "Fisa montaj #002640.pdf")
  assert.equal(documentFileName("Fisa revizie", "#002640-2", "Ușă  glisantă <DORMA>/1"), "Fisa revizie #002640-2 Ușă glisantă DORMA1.pdf")
  assert.equal(documentFileName("Raport", ""), "Raport.pdf")
})

test("nothing in the name can break the header or the path it goes through", () => {
  assert.equal(documentFileName("Proces verbal instalare", 'a/b"\r\n1'), "Proces verbal instalare #ab1.pdf")
  assert.equal(documentFileName("Oferta", "OP.26-OF1", "../x"), "Oferta #OP.26-OF1 ..x.pdf")
})
