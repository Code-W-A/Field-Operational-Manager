import test from "node:test"
import assert from "node:assert/strict"
import { documentFileName } from "./document-file-name"

test("the document carries the ticket's number, without «#»", () => {
  assert.equal(documentFileName("Raport_Interventie", "#002638"), "Raport_Interventie_002638.pdf")
  assert.equal(documentFileName("Fise_Operatiuni", "002638"), "Fise_Operatiuni_002638.pdf")
  assert.equal(documentFileName("Proces_verbal_instalare", 'a/b"\r\n1'), "Proces_verbal_instalare_ab1.pdf")
  assert.equal(documentFileName("Fisa_montaj", "#002640", "2026-12-30"), "Fisa_montaj_002640_2026-12-30.pdf")
  assert.equal(documentFileName("Fisa_montaj", "#002640", undefined), "Fisa_montaj_002640.pdf")
})
