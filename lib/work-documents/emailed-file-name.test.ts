import test from "node:test"
import assert from "node:assert/strict"
import { emailedFileName } from "./emailed-file-name"

test("the attachment carries the ticket's number, without «#»", () => {
  assert.equal(emailedFileName("Raport_Interventie", "#002638"), "Raport_Interventie_002638.pdf")
  assert.equal(emailedFileName("Fise_Operatiuni", "002638"), "Fise_Operatiuni_002638.pdf")
  assert.equal(emailedFileName("Proces_verbal_instalare", 'a/b"\r\n1'), "Proces_verbal_instalare_ab1.pdf")
})
