import test from "node:test"
import assert from "node:assert/strict"
import { revisionEquipmentIds, revisionEquipmentNames } from "./revision-equipment-names"

const client = {
  locatii: [
    { echipamente: [{ id: "temp-1", cod: "A1", nume: "Barieră" }, { id: "temp-2", cod: "A2" }] },
    { echipamente: [{ id: "temp-3", cod: "A3", model: "Ușă glisantă" }] },
  ],
}

test("names come from the client as it is now, in the order chosen", () => {
  assert.deepEqual(revisionEquipmentNames({ tipLucrare: "Revizie", equipmentIds: ["temp-3", "temp-1", "temp-2", "temp-1"] }, client),
    ["Ușă glisantă", "Barieră", "A2"])
})

test("the ticket's own copy is used while the client is loading or gone", () => {
  assert.deepEqual(revisionEquipmentNames({ tipLucrare: "Revizie", equipmentIds: ["temp-1"], clientInfo: client }), ["Barieră"])
})

test("an internal id is never shown: what has no name is counted", () => {
  const ids = ["temp-7", "temp-8", "temp-9"]
  assert.deepEqual(revisionEquipmentNames({ tipLucrare: "Revizie", equipmentIds: ids }, client), ["3 echipamente"])
  assert.deepEqual(revisionEquipmentNames({ tipLucrare: "Revizie", equipmentIds: ["temp-7"] }, null), ["1 echipament"])
  assert.deepEqual(revisionEquipmentNames({ tipLucrare: "Revizie", equipmentIds: ["temp-1", ...ids] }, client), ["Barieră", "încă 3"])
})

test("two pieces with the same name are both listed", () => {
  const twins = { locatii: [{ echipamente: [{ id: "a", nume: "Poartă" }, { id: "b", nume: "Poartă" }] }] }
  assert.deepEqual(revisionEquipmentNames({ tipLucrare: "revizie", equipmentIds: ["a", "b"] }, twins), ["Poartă", "Poartă"])
})

test("older tickets keep the list only in their progress; other tickets have none", () => {
  assert.deepEqual(revisionEquipmentIds({ tipLucrare: "Revizie", revision: { equipmentStatus: { "temp-1": "done" } } }), ["temp-1"])
  assert.deepEqual(revisionEquipmentNames({ tipLucrare: "Intervenție garanție", equipmentIds: ["temp-1"] }, client), [])
  assert.deepEqual(revisionEquipmentNames(null), [])
})

test("a finished ticket has its names from the sheets, also for equipment no longer at the client", () => {
  const work = { tipLucrare: "Revizie", equipmentIds: ["temp-1", "temp-8"] }
  assert.deepEqual(revisionEquipmentNames(work, null, [{ id: "temp-8", equipmentName: "Poartă veche" }, { id: "temp-1", equipmentName: "Barieră" }]),
    ["Barieră", "Poartă veche"])
  // Only one sheet started: the others are still counted, not left out.
  assert.deepEqual(revisionEquipmentNames(work, null, [{ id: "temp-1", equipmentName: "Barieră" }]), ["Barieră", "încă 1"])
  assert.deepEqual(revisionEquipmentNames(work, null, [{ id: "temp-1" }]), ["2 echipamente"])
})
