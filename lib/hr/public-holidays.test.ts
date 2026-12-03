import test from "node:test"
import assert from "node:assert/strict"

import { mapPublicHolidays, mergeImportedHolidays, resolveOfficialHolidayImport } from "@/lib/hr/public-holidays"

const JUNE_FIRST = [
  {
    date: "2026-06-01",
    localName: "Ziua Copilului",
    name: "Children's Day",
    types: ["Public"],
  },
  {
    date: "2026-06-01",
    localName: "Rusaliile",
    name: "Whit Monday",
    types: ["Public"],
  },
]

test("mapPublicHolidays — 1 iunie 2026 unește Ziua Copilului și Rusaliile", () => {
  assert.deepEqual(mapPublicHolidays(JUNE_FIRST, 2026), [
    { date: "2026-06-01", label: "Ziua Copilului / Rusaliile" },
  ])
})

test("mapPublicHolidays — ignoră alt an și tipurile care nu sunt Public", () => {
  const payload = [
    { date: "2025-01-01", localName: "Anul Nou", types: ["Public"] },
    { date: "2026-01-01", localName: "Anul Nou", types: ["Public"] },
    { date: "2026-03-08", localName: "Ziua Femeii", types: ["Observance"] },
    { date: "2026-12-01", localName: "Ziua Națională", types: ["Public"] },
    { date: "not-a-date", localName: "Invalid", types: ["Public"] },
  ]

  assert.deepEqual(mapPublicHolidays(payload, 2026), [
    { date: "2026-01-01", label: "Anul Nou" },
    { date: "2026-12-01", label: "Ziua Națională" },
  ])
})

test("mapPublicHolidays — payload care nu e listă întoarce gol", () => {
  assert.deepEqual(mapPublicHolidays(null, 2026), [])
  assert.deepEqual(mapPublicHolidays({ date: "2026-01-01" }, 2026), [])
})

test("mapPublicHolidays — sortează, taie spațiile și nu dublează aceeași denumire", () => {
  const payload = [
    { date: "2026-12-25", localName: "  Crăciunul  ", types: ["Public"] },
    { date: "2026-01-06", localName: "Bobotează", types: ["Public", "Bank"] },
    { date: "2026-01-01", localName: "Anul Nou", types: ["Public"] },
    { date: "2026-01-01", localName: "Anul Nou", types: ["Public"] },
    null,
    "2026-05-01",
    { date: 20260501, localName: "Ziua Muncii", types: ["Public"] },
    { date: "2026-05-01", localName: "   ", types: ["Public"] },
  ]

  assert.deepEqual(mapPublicHolidays(payload, 2026), [
    { date: "2026-01-01", label: "Anul Nou" },
    { date: "2026-01-06", label: "Bobotează" },
    { date: "2026-05-01", label: undefined },
    { date: "2026-12-25", label: "Crăciunul" },
  ])
})

test("mergeImportedHolidays — păstrează denumirea existentă și adaugă zilele noi", () => {
  const existing = [{ date: "2026-12-01", label: "ziua noastră" }, { date: "2026-01-01", label: "an nou" }]
  const imported = [
    { date: "2026-01-01", label: "Anul Nou" },
    { date: "2026-06-01", label: "  Ziua Copilului / Rusaliile  " },
    { date: "2026-06-01", label: "dublură" },
    { date: "nu-e-data", label: "invalid" },
    { date: "2026-08-15", label: "   " },
  ]

  const result = mergeImportedHolidays(existing, imported as never)
  assert.deepEqual(existing, [
    { date: "2026-12-01", label: "ziua noastră" },
    { date: "2026-01-01", label: "an nou" },
  ])
  assert.deepEqual(result, {
    items: [
      { date: "2026-01-01", label: "an nou" },
      { date: "2026-06-01", label: "Ziua Copilului / Rusaliile" },
      { date: "2026-08-15", label: undefined },
      { date: "2026-12-01", label: "ziua noastră" },
    ],
    added: 2,
  })
})

test("resolveOfficialHolidayImport — nu înlocuiește draftul și nu descrie o salvare", () => {
  const draft = [{ date: "2026-01-01", label: "an nou" }]
  const failed = resolveOfficialHolidayImport({
    ok: false,
    body: { error: "An invalid." },
    open: true,
    draft,
    year: 2026,
  })
  assert.deepEqual(failed, { status: "error", description: "An invalid." })

  const closed = resolveOfficialHolidayImport({
    ok: true,
    body: { items: [{ date: "2026-12-01", label: "Ziua Națională" }] },
    open: false,
    draft,
    year: 2026,
  })
  assert.deepEqual(closed, { status: "closed" })
  assert.equal("items" in closed, false)

  const empty = resolveOfficialHolidayImport({
    ok: true,
    body: { items: [{ date: "2026-01-01", label: "Anul Nou" }, { date: "gresit" }] },
    open: true,
    draft,
    year: 2026,
  })
  assert.equal(empty.status, "empty")
  if (empty.status === "empty") {
    assert.deepEqual(empty.items, draft)
    assert.match(empty.description, /2026/)
    assert.doesNotMatch(empty.description, /salvat/i)
  }

  const imported = resolveOfficialHolidayImport({
    ok: true,
    body: { items: [{ date: "2026-05-01", label: "Ziua Muncii" }] },
    open: true,
    draft,
    year: 2026,
  })
  assert.deepEqual(imported, {
    status: "imported",
    added: 1,
    items: [
      { date: "2026-01-01", label: "an nou" },
      { date: "2026-05-01", label: "Ziua Muncii" },
    ],
    description: "Am adăugat 1 zi pentru 2026. Verifică lista, apoi salvează.",
  })
  assert.deepEqual(draft, [{ date: "2026-01-01", label: "an nou" }])
})

test("resolveOfficialHolidayImport — răspuns stricat sau gol nu aruncă", () => {
  for (const body of [null, {}, { items: null }, { items: {} }, { error: "  " }]) {
    const result = resolveOfficialHolidayImport({ ok: body === null ? false : true, body, open: true, draft: [], year: 2026 })
    assert.equal(result.status, "error")
    if (result.status === "error") assert.match(result.description, /calendarul oficial/)
  }

  const many = resolveOfficialHolidayImport({
    ok: true,
    body: {
      items: [
        { date: "2026-01-01", label: "Anul Nou" },
        { date: "2026-01-02", label: "Anul Nou" },
      ],
    },
    open: true,
    draft: [],
    year: 2026,
  })
  assert.equal(many.status, "imported")
  if (many.status === "imported") assert.match(many.description, /2 zile/)
})
