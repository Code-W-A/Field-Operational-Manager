import { test } from "node:test"
import assert from "node:assert/strict"
import { statusAfterEdit } from "./ticket-edit-status"

test("a started ticket stays started while one of its technicians is still on it", () => {
  const started = { statusLucrare: "În lucru", tehnicieni: ["Alex", "Bob"] }
  assert.equal(statusAfterEdit(started, ["Alex", "Bob"]), "În lucru")
  assert.equal(statusAfterEdit(started, ["Bob"]), "În lucru")
  assert.equal(statusAfterEdit(started, ["Bob", "Carla"]), "În lucru")
})

test("a started ticket given to another team, or to nobody, starts over", () => {
  const started = { statusLucrare: "În lucru", tehnicieni: ["Alex"] }
  assert.equal(statusAfterEdit(started, ["Carla"]), "Atribuită")
  assert.equal(statusAfterEdit(started, []), "Listată")
  assert.equal(statusAfterEdit({ statusLucrare: "În lucru" }, ["Carla"]), "Atribuită")
})

test("closed tickets and those waiting for a signature keep their status, whoever is on them", () => {
  for (const statusLucrare of ["Finalizat", "Arhivată", "Anulat", "Fără semnătură"])
    for (const technicians of [["Alex"], ["Carla"], []])
      assert.equal(statusAfterEdit({ statusLucrare, tehnicieni: ["Alex"] }, technicians), statusLucrare)
})

test("the rest follows the technicians, as before; a postponed ticket is planned again", () => {
  for (const statusLucrare of ["Listată", "Atribuită", "Amânată", "În așteptare", undefined]) {
    assert.equal(statusAfterEdit({ statusLucrare, tehnicieni: ["Alex"] }, ["Alex"]), "Atribuită")
    assert.equal(statusAfterEdit({ statusLucrare, tehnicieni: ["Alex"] }, undefined), "Listată")
  }
})
