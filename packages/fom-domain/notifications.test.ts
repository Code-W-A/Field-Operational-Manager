import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectTicketNotifications,
  notificationRecipients,
  dueReminder,
  scheduleInstant,
  notificationDestination,
  overdueReminder,
  scheduleKey,
  notificationCopy,
} from "./notifications";
const users = [
  { uid: "a", role: "tehnician", displayName: "Alex" },
  { uid: "b", role: "tehnician", displayName: "Bob" },
  { uid: "off", role: "tehnician", displayName: "Off", disabled: true },
];
const work = {
  tehnicieni: ["Alex"],
  dataInterventie: "12.10.2026 10:00",
  statusLucrare: "Atribuită",
  descriere: "Notă",
  locatie: "Sediu",
};
test("assignment, withdrawal, reassignment and simultaneous edits produce one event per recipient", () => {
  assert.deepEqual(
    detectTicketNotifications(null, work, users).map((x) => [x.uid, x.kind]),
    [["a", "assigned"]],
  );
  assert.deepEqual(
    detectTicketNotifications(
      work,
      { ...work, tehnicieni: ["Bob"], descriere: "Nouă", locatie: "Alta" },
      users,
    ).map((x) => [x.uid, x.kind]),
    [
      ["a", "withdrawn"],
      ["b", "assigned"],
    ],
  );
  assert.deepEqual(
    detectTicketNotifications(work, null, users).map((x) => x.kind),
    ["withdrawn"],
  );
  const event = detectTicketNotifications(
    work,
    {
      ...work,
      dataInterventie: "13.10.2026 11:00",
      locatie: "Altă",
      descriere: "Instrucțiune",
    },
    users,
  );
  assert.equal(event.length, 1);
  assert.deepEqual(event[0].changes, ["schedule", "location", "instructions"]);
});
test("UID and legacy names are deduplicated and ambiguous or disabled recipients are excluded", () => {
  assert.deepEqual(
    notificationRecipients(
      { tehnicieni: ["Alex", "Off"], technicianIds: ["a", "b", "off"] },
      users,
    ),
    ["a", "b"],
  );
  const ambiguous = [
    ...users,
    { uid: "c", role: "tehnician", displayName: "Alex" },
  ];
  assert.deepEqual(notificationRecipients(work, ambiguous), []);
  assert.deepEqual(
    notificationRecipients({ ...work, technicianIds: ["a"] }, ambiguous),
    ["a"],
  );
});
test("technical updates, technician notes, erased or formatting-only instructions do not notify", () => {
  for (const patch of [
    { updatedAt: "new" },
    { notificationReadBy: ["a"] },
    { notaInternaTehnician: "nouă" },
    { descriere: "  Notă  " },
    { descriere: "" },
  ])
    assert.equal(
      detectTicketNotifications(work, { ...work, ...patch }, users).length,
      0,
    );
  assert.equal(
    detectTicketNotifications(
      work,
      { ...work, dataInterventie: "2026-10-12T10:00:00", descriere: "Notă" },
      users,
    ).length,
    0,
  );
});
test("a new phone, contact, reported defect or equipment on the ticket reaches the technician", () => {
  const ticket = {
    ...work,
    persoanaContact: "Ana",
    telefon: "0700",
    defectReclamat: "Nu pornește",
    echipament: "Ușă",
    echipamentCod: "A1",
    updatedAt: { _seconds: 1, _nanoseconds: 0 },
  };
  const saved = { updatedAt: { _seconds: 2, _nanoseconds: 0 } };
  const changes = (patch: object, before: object = ticket) =>
    detectTicketNotifications(before, { ...before, ...patch }, users).flatMap(
      (event) => event.changes,
    );
  assert.deepEqual(changes({ ...saved, telefon: "0711" }), ["contact"]);
  assert.deepEqual(changes({ ...saved, persoanaContact: "Ion" }), ["contact"]);
  assert.deepEqual(changes({ ...saved, defectReclamat: "Fum" }), ["defect"]);
  assert.deepEqual(changes({ ...saved, echipamentCod: "B2" }), ["equipment"]);
  assert.deepEqual(
    changes({ ...saved, statusLucrare: "În lucru", telefon: "0711" }),
    ["contact"],
  );
  const revision = { ...ticket, tipLucrare: "Revizie", equipmentIds: ["1", "2"] };
  assert.deepEqual(changes({ ...saved, equipmentIds: ["2", "1"] }, revision), []);
  assert.deepEqual(changes({ ...saved, equipmentIds: ["1", "2", "3"] }, revision), ["equipment"]);
  // The client's card: every ticket of the client is corrected at once, `updatedAt` stays.
  assert.deepEqual(changes({ telefon: "0711", persoanaContact: "Ion" }), []);
  // Nothing new to act on: only spaces, emptied, or the ticket is already done.
  assert.deepEqual(changes({ ...saved, telefon: " 0700 ", defectReclamat: "" }), []);
  assert.deepEqual(
    changes({ ...saved, statusLucrare: "Finalizat", telefon: "0711" }),
    [],
  );
  assert.equal(
    notificationCopy("changed", ["contact", "defect", "equipment"]).body,
    "Au fost actualizate: contactul, defectul reclamat, echipamentele. Verifică tichetul în FOM.",
  );
});
test("30 minute boundary, zero hour, missing dates, completion and confirmed scan", () => {
  assert.equal(dueReminder(work, new Date("2026-10-12T06:29:59Z")), false);
  assert.equal(dueReminder(work, new Date("2026-10-12T06:30:00Z")), true);
  assert.equal(dueReminder(work, new Date("2026-10-12T06:32:00Z")), false);
  for (const patch of [
    { dataInterventie: "12.10.2026 00:00" },
    { dataInterventie: "bad" },
    { raportGenerat: true },
    { anulat: true },
    { archivedAt: "yes" },
    { statusLucrare: "Finalizat" },
    { preluatDispecer: true, raportGenerat: true },
  ])
    assert.equal(
      dueReminder({ ...work, ...patch }, new Date("2026-10-12T06:30Z")),
      false,
    );
  const past = { ...work, dataInterventie: "11.10.2026 00:00" };
  assert.equal(overdueReminder(past, {}, new Date("2026-10-12T05:00Z")), true);
  assert.equal(
    overdueReminder(
      { ...past, equipmentVerified: true },
      {},
      new Date("2026-10-12T05:00Z"),
    ),
    false,
  );
  assert.equal(
    overdueReminder(
      { ...past, preluatDispecer: true },
      {},
      new Date("2026-10-12T05:00Z"),
    ),
    false,
  );
  assert.equal(
    overdueReminder(
      past,
      { intarziateEnabled: false },
      new Date("2026-10-12T05:00Z"),
    ),
    false,
  );
});
test("Romanian timezone handles summer, winter and nonexistent DST times", () => {
  assert.equal(
    new Date(
      scheduleInstant({ dataInterventie: "12.10.2026 10:00" })!,
    ).toISOString(),
    "2026-10-12T07:00:00.000Z",
  );
  assert.equal(
    new Date(
      scheduleInstant({ dataInterventie: "12.12.2026 10:00" })!,
    ).toISOString(),
    "2026-12-12T08:00:00.000Z",
  );
  assert.equal(scheduleInstant({ dataInterventie: "29.03.2026 03:30" }), null);
  assert.equal(
    scheduleKey({ dataInterventie: "2026-10-12T07:00:00Z" }),
    scheduleKey(work),
  );
});
test("navigation never exposes a withdrawn ticket and respects attendance", () => {
  assert.equal(
    notificationDestination({ kind: "withdrawn", workId: "w" }, false, false),
    "withdrawn",
  );
  assert.equal(
    notificationDestination({ kind: "assigned", workId: "w" }, false, true),
    "attendance",
  );
  assert.equal(
    notificationDestination({ kind: "assigned", workId: "w" }, true, false),
    "withdrawn",
  );
  assert.equal(
    notificationDestination({ kind: "assigned", workId: "w" }, true, true),
    "ticket",
  );
  assert.equal(
    notificationDestination({ kind: "daily_today" }, true, false),
    "dashboard",
  );
});

test("started installation cannot produce an overdue reminder before dispatcher pickup", () => {
  const ticket = {
    ...work,
    dataInterventie: "13.11.2026 00:00",
    preluatDispecer: false,
    installation: {
      schemaVersion: 1,
      startedEquipmentIds: ["equipment"],
      closedReason: "completed",
      completionDocumentId: "final",
    },
  };
  const at = new Date("2026-11-16T18:00:00Z");
  assert.equal(overdueReminder(ticket, {}, at), false);
  assert.equal(
    overdueReminder({ ...ticket, installation: { schemaVersion: 1 } }, {}, at),
    true,
  );
});

test("modern installation overdue reminders ignore finalization and legacy scan flags until work starts", () => {
  const ticket = {
    ...work,
    dataInterventie: "13.11.2026 00:00",
    statusLucrare: "Finalizat",
    raportGenerat: true,
    equipmentVerified: true,
    preluatDispecer: false,
    installation: { schemaVersion: 1, startedEquipmentIds: [] },
  };
  const at = new Date("2026-11-16T18:00:00Z");
  assert.equal(overdueReminder(ticket, {}, at), true);
  assert.equal(
    overdueReminder(
      {
        ...ticket,
        installation: {
          ...ticket.installation,
          startedEquipmentIds: ["equipment"],
        },
      },
      {},
      at,
    ),
    false,
  );
});
