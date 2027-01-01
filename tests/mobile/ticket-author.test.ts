import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { jsPDF } from "jspdf";
import { buildAutoDevizProducts } from "../../lib/deviz/auto-deviz";
import { sumTechnicianReportHours } from "../../lib/hr/report-worked-hours";
import { mobileService } from "../../lib/mobile/service";
import { workDocument } from "../../lib/technician/documents";
import { renderServiceReport } from "../../lib/pdf/service-report";
import { mobileErrorCode } from "../../packages/fom-domain/error-codes";
import { versionOf } from "../../packages/fom-domain";

/** Two technicians on one simple ticket: only the one who scanned it writes. */
if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8189")
  throw new Error("Local Firestore Emulator is required.");
const app = initializeApp({ projectId: "demo-fom-ticket-author" }, "ticket-author-tests");
const db = getFirestore(app),
  svc = mobileService(db);
const ONE = "author-tech-1", TWO = "author-tech-2";
const NAME_ONE = "Tehnician Autor Unu", NAME_TWO = "Tehnician Autor Doi";
const TEAM = [NAME_ONE, NAME_TWO];
const attendance: Record<string, string> = {};
let sequence = Date.now();

const ref = (id: string) => db.doc(`lucrari/${id}`);
const stored = async (id: string) => (await ref(id).get()).data()!;
const version = async (id: string) => versionOf(await stored(id))!;
const command = (uid: string, action: any, entityId: string, payload: any, baseVersion: string | null, extra: any = {}) => ({
  mutationId: `author_test_${++sequence}`,
  action,
  entityId,
  payload,
  occurredAt: new Date().toISOString(),
  baseVersion,
  attendanceId: attendance[uid],
  ...extra,
});
/** Sends with the live version, as a phone that has just downloaded its list. */
const send = async (uid: string, action: any, id: string, payload: any = {}, extra: any = {}) =>
  svc.command(uid, command(uid, action, id, payload, await version(id), extra) as any);
const scan = (uid: string, id: string, code = "EQ1") => send(uid, "verify", id, { code, equipmentId: "eq1" });
const texts = (value: string) => ({
  constatareLaLocatie: `Constatare ${value}`,
  descriereInterventie: `Descriere ${value}`,
  notaInternaTehnician: `Notă ${value}`,
  statusEchipament: "Funcțional",
  necesitaOferta: false,
});
const report = (value: string) => ({ ...texts(value), cauzaPrincipalaDefectId: "uzura", products: [] });
async function ticket(id: string, extra: any = {}) {
  await ref(id).set({
    clientId: "author-client",
    client: "Client test",
    locationId: "loc1",
    locatie: "Sediu test",
    equipmentId: "eq1",
    echipamentCod: "EQ1",
    echipament: "Unitate test",
    tipLucrare: "Intervenție contra cost",
    statusLucrare: "Atribuită",
    tehnicieni: TEAM,
    updatedAt: Timestamp.now(),
    ...extra,
  });
}
/** The refusal must say who fills in the ticket and must not touch it. */
async function refused(id: string, action: () => Promise<unknown>, name = NAME_ONE) {
  const before = await stored(id);
  await assert.rejects(action, (error: any) => {
    assert.equal(error.message, `Tichetul este completat de ${name}, care a scanat echipamentul.`);
    assert.equal(error.status, 403);
    assert.equal(mobileErrorCode(error.message, error.status), "TICKET_FILLED_BY_COLLEAGUE");
    return true;
  });
  assert.deepEqual(await stored(id), before);
}

// A technician has one active intervention at a time, so no test may leave one behind for the next.
beforeEach(async () => {
  for (const doc of (await db.collection("lucrari").get()).docs) await db.recursiveDelete(doc.ref);
});
before(async () => {
  await db.doc(`users/${ONE}`).set({ uid: ONE, displayName: NAME_ONE, role: "tehnician" });
  await db.doc(`users/${TWO}`).set({ uid: TWO, displayName: NAME_TWO, role: "tehnician" });
  await db.doc("clienti/author-client").set({
    nume: "Client test",
    locatii: [{
      id: "loc1", nume: "Sediu test", adresa: "Adresă test",
      echipamente: [
        { id: "eq1", cod: "EQ1", denumire: "Unitate test", dynamicSettings: { "revision.checklistParentId": "author-root" } },
        { id: "eq2", cod: "EQ2", denumire: "Unitate doi", dynamicSettings: { "revision.checklistParentId": "author-root" } },
      ],
    }],
  });
  await db.doc("settings/author-root").set({ name: "Verificări", assignedTargets: ["revisions.checklist.sections"], type: "category" });
  await db.doc("settings/author-point").set({ name: "Alimentare", type: "variable", parentId: "author-root" });
  for (const uid of [ONE, TWO]) {
    await db.doc(`attendanceActiveSessions/${uid}`).delete();
    for (const doc of (await db.collection("attendance").where("userId", "==", uid).get()).docs) await doc.ref.delete();
    attendance[uid] = `author-attendance-${uid}-${Date.now()}`;
    await svc.command(uid, {
      mutationId: `author_test_${++sequence}`, action: "attendance.start", entityId: attendance[uid],
      payload: { specialDayConfirmed: true }, baseVersion: null,
      occurredAt: new Date(Date.now() - 120000).toISOString(),
    } as any);
  }
});
after(() => deleteApp(app));

test("only the technician who scanned can write, on every action and channel", async () => {
  await ticket("author-write");
  const first = await scan(ONE, "author-write");
  assert.equal(first.work.equipmentVerifiedBy, ONE);
  assert.equal(first.work.mobileFilledBy, null, "The scanner fills in the ticket");

  await refused("author-write", () => send(TWO, "intervention.save", "author-write", texts("doi")));
  await refused("author-write", () => send(TWO, "report.later", "author-write", report("doi")));
  await refused("author-write", () => send(TWO, "report.finalize", "author-write", report("doi")));
  await refused("author-write", () => send(TWO, "postpone", "author-write", { motivAmanare: "Acces indisponibil la locație" }));
  await refused("author-write", () => send(TWO, "work.stop", "author-write", { equipmentId: "eq1" }));
  await refused("author-write", async () =>
    svc.command(TWO, command(TWO, "intervention.save", "author-write", texts("web"), await version("author-write")) as any, "web"));

  const saved = await send(ONE, "intervention.save", "author-write", texts("unu"));
  assert.equal(saved.work.constatareLaLocatie, "Constatare unu");
  // The version the colleague's phone knows is old by now: it must hear who writes, not "changed meanwhile".
  await refused("author-write", () =>
    svc.command(TWO, command(TWO, "intervention.save", "author-write", texts("doi"), first.version) as any));
  assert.equal((await stored("author-write")).constatareLaLocatie, "Constatare unu");
});

test("the colleague's scan opens the ticket and changes nothing on it", async () => {
  await ticket("author-scan");
  const opened = await version("author-scan");
  await scan(ONE, "author-scan");
  const before = await stored("author-scan");

  await assert.rejects(
    () => svc.command(TWO, command(TWO, "verify", "author-scan", { code: "EQ1", equipmentId: "eq1" }, opened) as any),
    /Tichetul a fost modificat/, "An old list is refreshed first, as for any scan");
  await assert.rejects(() => scan(TWO, "author-scan", "EQ2"), /Codul QR nu corespunde/);
  await assert.rejects(
    async () => svc.command(TWO, command(TWO, "verify", "author-scan", { code: "EQ1", equipmentId: "eq1" }, await version("author-scan"), { attendanceId: undefined }) as any),
    /Pornește pontajul/);

  const c = command(TWO, "verify", "author-scan", { code: "EQ1", equipmentId: "eq1" }, await version("author-scan"));
  const joined = await svc.command(TWO, c as any);
  assert.equal(joined.version, versionOf(before), "No new version: the scanner's phone keeps its base");
  assert.equal(joined.work.mobileVersion, versionOf(before));
  assert.equal(joined.work.mobileFilledBy, NAME_ONE);
  assert.equal(joined.work.equipmentVerifiedBy, ONE);
  assert.deepEqual(await stored("author-scan"), before);
  assert.deepEqual(await svc.command(TWO, c as any), joined, "The same scan sent again gets the same answer");
  assert.equal((await db.doc(`logs/mobile_${TWO}_${c.mutationId}`).get()).data()!.actiune, "verify");

  // The scanner can still save on the version received before the colleague's scan.
  const saved = await svc.command(ONE, command(ONE, "intervention.save", "author-scan", texts("unu"), versionOf(before)) as any);
  assert.equal(saved.work.descriereInterventie, "Descriere unu");
});

test("two phones scanning at once: one writes, the other joins", async () => {
  await ticket("author-race");
  const base = await version("author-race");
  const results = await Promise.allSettled([ONE, TWO].map((uid) =>
    svc.command(uid, command(uid, "verify", "author-race", { code: "EQ1", equipmentId: "eq1" }, base) as any)));
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  const winner = (await stored("author-race")).equipmentVerifiedBy;
  const other = winner === ONE ? TWO : ONE;
  // Under load the emulator may close the loser's transaction instead of repeating it as
  // Firestore does; either way the phone sends the scan again, as below.
  assert.match(
    (results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.message,
    /Tichetul a fost modificat|Transaction is invalid or closed/,
  );
  const joined = await scan(other, "author-race");
  assert.equal(joined.work.mobileFilledBy, winner === ONE ? NAME_ONE : NAME_TWO);
  assert.equal((await stored("author-race")).equipmentVerifiedBy, winner);
});

test("21 December: a colleague's ticket in progress no longer blocks the next scan", async () => {
  await ticket("author-dec-1");
  await ticket("author-dec-2");
  await ticket("author-dec-3");
  await scan(ONE, "author-dec-1");
  // Before: „Ai deja o intervenție în lucru”, because the colleague's ticket names both technicians.
  const second = await scan(TWO, "author-dec-2");
  assert.equal(second.work.equipmentVerifiedBy, TWO);
  assert.equal(second.work.statusLucrare, "În lucru");
  // Each has one intervention of their own, so neither may start a third.
  await assert.rejects(
    () => scan(ONE, "author-dec-3"),
    /^TechnicianError: Ai deja o intervenție în lucru: Client test\. Revino la ea înainte de a începe alta\.$|Ai deja o intervenție în lucru: Client test\. Revino/,
  );
  await ref("author-dec-1").update({ nrLucrare: "#002638" });
  await assert.rejects(() => scan(ONE, "author-dec-3"), (error: any) => {
    assert.equal(error.message, "Ai deja o intervenție în lucru: tichetul #002638, Client test. Revino la ea înainte de a începe alta.");
    assert.equal(mobileErrorCode(error.message, 409), "ACTIVE_WORK_EXISTS");
    return true;
  });
  await assert.rejects(() => scan(TWO, "author-dec-3"), /Ai deja o intervenție în lucru/);
  // Opening the colleague's ticket is not starting another one.
  assert.equal((await scan(TWO, "author-dec-1")).work.mobileFilledBy, NAME_ONE);
  await send(ONE, "report.later", "author-dec-1", report("unu"));
  assert.equal((await scan(ONE, "author-dec-3")).work.equipmentVerifiedBy, ONE);
});

test("the list says who fills in each ticket, only to the colleague", async () => {
  await ticket("author-list");
  await ticket("author-list-free");
  await ticket("author-list-revision", { tipLucrare: "Revizie", equipmentIds: ["eq1", "eq2"] });
  await scan(ONE, "author-list");
  const find = async (uid: string, id: string) => (await svc.bundle(uid)).works.find((w) => w.id === id)!;
  assert.equal((await find(TWO, "author-list")).mobileFilledBy, NAME_ONE);
  assert(!("mobileFilledBy" in (await find(ONE, "author-list"))));
  for (const id of ["author-list-free", "author-list-revision"])
    assert(!("mobileFilledBy" in (await find(TWO, id))), id);
  assert(!("mobileFilledBy" in (await stored("author-list"))), "Presentation only, never stored");
});

test("once saved, the colleague may collect signatures but not change the texts", async () => {
  await ticket("author-sign");
  await scan(ONE, "author-sign");
  await send(ONE, "report.later", "author-sign", report("unu"));
  await refused("author-sign", () => send(TWO, "report.later", "author-sign", report("doi")));
  await refused("author-sign", () => send(TWO, "report.finalize", "author-sign", { ...report("unu"), descriereInterventie: "Altă descriere" }));
  await refused("author-sign", () => send(TWO, "postpone", "author-sign", { motivAmanare: "Acces indisponibil la locație" }));

  const again = await send(TWO, "report.later", "author-sign", report("unu"));
  assert.equal(again.work.statusLucrare, "Fără semnătură");
  const signed = await send(TWO, "report.finalize", "author-sign", { ...report("unu"), numeBeneficiar: "Beneficiar" });
  assert.equal(signed.work.raportGenerat, true);
  assert.equal(signed.work.constatareLaLocatie, "Constatare unu");
  assert.equal(signed.work.raportSnapshot.descriereInterventie, "Descriere unu");
  assert.deepEqual(signed.work.tehnicieni, TEAM, "Both stay on the ticket for head-count and time");
});

/** Every line of text written in the report the client receives. */
async function reportLines(work: any) {
  const lines: string[] = [];
  const event: [string, (this: jsPDF) => void] = ["initialized", function () {
    const original = this.text;
    this.text = function (this: jsPDF, ...args: any[]) {
      lines.push(...[args[0]].flat().map(String));
      return (original as any).apply(this, args);
    } as typeof original;
  }];
  (jsPDF.API.events as any).push(event);
  try {
    await renderServiceReport(work, { readOnly: true, image: async () => null, revisions: async () => [] });
  } finally {
    const events = jsPDF.API.events as any;
    events.splice(events.indexOf(event), 1);
  }
  return lines;
}

test("the colleague who does not write still counts: worked hours, automatic quote, participants on the report", async () => {
  const ways: Record<string, (id: string) => Promise<unknown>> = {
    "never opens the ticket": (id) => send(ONE, "report.finalize", id, report("unu")),
    "scans it too": async (id) => {
      await scan(TWO, id);
      await send(ONE, "report.finalize", id, report("unu"));
    },
    "collects the signatures later": async (id) => {
      await send(ONE, "report.later", id, report("unu"));
      await send(TWO, "report.finalize", id, report("unu"));
    },
  };
  for (const [way, finish] of Object.entries(ways)) {
    const id = `author-count-${Object.keys(ways).indexOf(way)}`;
    await ticket(id);
    await scan(ONE, id);
    // They arrived two and a half hours ago.
    const arrived = new Date(Date.now() - 150 * 60000);
    await ref(id).update({ timpSosire: arrived.toISOString(), updatedAt: Timestamp.now() });
    await finish(id);

    const monthKey = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Bucharest" }).format(arrived).slice(0, 7);
    for (const name of TEAM) {
      // The timesheet reads the tickets of each technician by name.
      const found = await db.collection("lucrari").where("tehnicieni", "array-contains", name).get();
      const reports = found.docs.filter((doc) => doc.id === id).map((doc) => ({ ...doc.data(), id: doc.id }));
      assert.equal(sumTechnicianReportHours({ monthKey, names: [name], reports }).hours, 2.5, `${way}: ${name}`);
    }
    const work = await stored(id);
    const quote = buildAutoDevizProducts({
      durationText: work.raportSnapshot.durataInterventie,
      techniciansCount: work.tehnicieni.length,
    });
    // Half an hour is included in the visit; the other two hours count for both people.
    assert.deepEqual(quote.breakdown, { totalMinutes: 150, extraMinutes: 120, techCount: 2, billableHours: 4 }, way);

    const lines = await reportLines({ ...work, id });
    assert(lines.includes(TEAM.join(", ")), `${way}: both on the report`);
    assert(lines.some((line) => line.includes("Descriere unu")), `${way}: the scanner's text`);
    assert.equal(work.constatareLaLocatie, "Constatare unu", way);
  }
});

test("the dispatcher hands the ticket over by taking the scanner off it", async () => {
  await ticket("author-handover");
  await scan(ONE, "author-handover");
  await refused("author-handover", () => send(TWO, "report.later", "author-handover", report("doi")));
  // The dispatcher's edit also sets the status back to „Atribuită”; the scan stays.
  await ref("author-handover").update({ tehnicieni: [NAME_TWO], statusLucrare: "Atribuită", updatedAt: Timestamp.now() });
  assert(!("mobileFilledBy" in (await svc.bundle(TWO)).works.find((w) => w.id === "author-handover")!));
  const saved = await send(TWO, "report.later", "author-handover", report("doi"));
  assert.equal(saved.work.constatareLaLocatie, "Constatare doi");
  assert.equal(saved.work.mobileFilledBy, null);
  // Back on the team for the head-count: the saved texts can still be signed by the one who wrote them.
  await ref("author-handover").update({ tehnicieni: TEAM, updatedAt: Timestamp.now() });
  const signed = await send(TWO, "report.finalize", "author-handover", report("doi"));
  assert.equal(signed.work.raportGenerat, true);
  assert.equal(signed.work.raportSnapshot.constatareLaLocatie, "Constatare doi");
});

test("a scan that points to nobody on the team does not lock the ticket", async () => {
  for (const equipmentVerifiedBy of ["Admin approval", "Tehnician Plecat", "author-missing-user", ""]) {
    await ticket("author-open", { equipmentVerified: true, equipmentVerifiedBy, statusLucrare: "În lucru" });
    assert.equal((await send(TWO, "intervention.save", "author-open", texts("doi"))).work.constatareLaLocatie, "Constatare doi", equipmentVerifiedBy);
  }
  // The old web stored the scanner's name.
  await ticket("author-open", { equipmentVerified: true, equipmentVerifiedBy: NAME_ONE, statusLucrare: "În lucru" });
  await refused("author-open", () => send(TWO, "intervention.save", "author-open", texts("doi")));
  assert.equal((await send(ONE, "intervention.save", "author-open", texts("unu"))).work.constatareLaLocatie, "Constatare unu");
});

test("a scanner who can no longer work in the app does not lock the ticket", async () => {
  try {
    for (const change of [{ disabled: true }, { role: "dispecer" }]) {
      await db.doc(`users/${ONE}`).set({ uid: ONE, displayName: NAME_ONE, role: "tehnician", ...change });
      await ticket("author-disabled", { equipmentVerified: true, equipmentVerifiedBy: ONE, statusLucrare: "În lucru" });
      assert.equal((await send(TWO, "intervention.save", "author-disabled", texts("doi"))).work.constatareLaLocatie, "Constatare doi");
    }
  } finally {
    await db.doc(`users/${ONE}`).set({ uid: ONE, displayName: NAME_ONE, role: "tehnician" });
  }
});

test("a revision is still split between technicians, sheet by sheet", async () => {
  await ticket("author-revision", { tipLucrare: "Revizie", equipmentIds: ["eq1", "eq2"], equipmentVerifiedBy: ONE, equipmentVerified: true });
  const sections = [{ id: "author-root__root", title: "Verificări", items: [{ id: "author-point", label: "Alimentare", state: "functional" }] }];
  for (const [uid, equipmentId, code] of [[ONE, "eq1", "EQ1"], [TWO, "eq2", "EQ2"]]) {
    const verified = await send(uid, "verify", "author-revision", { code, equipmentId });
    assert.equal(verified.work.mobileFilledBy, null);
    await send(uid, "revision.save", "author-revision", { equipmentId, sections, finalObservations: `Observații ${uid}` });
  }
  const sheets = await ref("author-revision").collection("revisions").get();
  assert.deepEqual(sheets.docs.map((d) => [d.id, d.data().finalObservations]), [["eq1", `Observații ${ONE}`], ["eq2", `Observații ${TWO}`]]);

  // Downloaded on the phone, each sheet has its own name: place in the ticket and equipment, no code.
  await ref("author-revision").update({ nrLucrare: "#002638" });
  await ref("author-revision").collection("revisions").doc("eq2").update({ equipmentName: "Barieră ieșire" });
  const actor: any = { uid: ONE, role: "tehnician", displayName: NAME_ONE };
  const names = [];
  for (const sheet of ["eq1", "eq2", "all"]) names.push((await workDocument(db, actor, "author-revision", undefined, sheet)).filename);
  const first = (await ref("author-revision").collection("revisions").doc("eq1").get()).data()!.equipmentName || "";
  assert.deepEqual(names, [`Fisa revizie #002638-1${first && ` ${first}`}.pdf`, "Fisa revizie #002638-2 Bariera iesire.pdf", "Fise operatiuni #002638.pdf"]);
  assert(names.every((name) => /^[\x20-\x7e]+$/.test(name) && !/EQ[12]/.test(name)), names.join());
});
