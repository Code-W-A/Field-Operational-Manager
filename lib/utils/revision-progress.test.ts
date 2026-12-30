import { test } from "node:test"
import assert from "node:assert/strict"
import { revisionProgress } from "./revision-progress"

test("counts the finished equipments of a revision, only among those still on the ticket", () => {
  const revision = { equipmentStatus: { a: "done", b: "in_progress", removed: "done" } }
  assert.deepEqual(revisionProgress({ tipLucrare: "Revizie", equipmentIds: ["a", "b", "c"], revision }), { done: 1, total: 3 })
  assert.deepEqual(revisionProgress({ tipLucrare: "Revizie", equipmentIds: ["b"], revision }), { done: 0, total: 1 })
  assert.deepEqual(revisionProgress({ tipLucrare: "revizie", revision }), { done: 2, total: 3 })
})

test("says nothing before the first sheet or for other tickets", () => {
  assert.equal(revisionProgress({ tipLucrare: "Revizie", equipmentIds: ["a"] }), null)
  assert.equal(revisionProgress({ tipLucrare: "Revizie", equipmentIds: ["a"], revision: { equipmentStatus: { a: "pending" } } }), null)
  assert.equal(revisionProgress({ tipLucrare: "Instalare", equipmentIds: ["a"], revision: { equipmentStatus: { a: "done" } } }), null)
  assert.equal(revisionProgress(null), null)
})
