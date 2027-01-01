import test from "node:test"
import assert from "node:assert/strict"
import { ticketDeleteError, ticketDeleteQuestion } from "./delete-ticket"

test("the question says what goes with the ticket and what stays", () => {
  const plain = "Sigur doriți să ștergeți acest tichet?"
  assert.equal(ticketDeleteQuestion({ tipLucrare: "Predare" }), plain)
  assert.equal(ticketDeleteQuestion(undefined), plain)
  assert.equal(ticketDeleteQuestion({ tipLucrare: "Revizie" }), `${plain} Fișele lui de revizie se șterg odată cu el și nu mai pot fi recuperate.`)
  const installation = { tipLucrare: "Instalare", installation: { schemaVersion: 1 } }
  assert.match(ticketDeleteQuestion(installation), /Fișele și fișierele asociate rămân păstrate\.$/)
  // An old installation, without sheets, is an ordinary ticket.
  assert.equal(ticketDeleteQuestion({ tipLucrare: "Instalare" }), plain)
})

test("a ticket that was not deleted says why, never in English", () => {
  const firebase = (code: string) => Object.assign(new Error("Failed to get document because the client is offline."), { name: "FirebaseError", code })
  assert.equal(ticketDeleteError(new Error("Nu aveți dreptul să efectuați această acțiune.")), "Nu aveți dreptul să efectuați această acțiune.")
  assert.equal(ticketDeleteError(firebase("permission-denied")), "Nu aveți dreptul să ștergeți acest tichet.")
  const offline = "Nu există conexiune la internet. Tichetul nu a fost șters."
  for (const error of [firebase("unavailable"), new TypeError("Failed to fetch"), new TypeError("Load failed"), new TypeError("NetworkError when attempting to fetch resource.")])
    assert.equal(ticketDeleteError(error), offline)
  const again = "Tichetul nu a fost șters. Încercați din nou."
  for (const error of [firebase("internal"), new TypeError("x is not a function"), new SyntaxError("Unexpected token <"), new Error(""), undefined, null])
    assert.equal(ticketDeleteError(error), again)
})
