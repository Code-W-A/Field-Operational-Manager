import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { jsPDF } from "jspdf";
import { mobileService } from "../../lib/mobile/service";
import { servicePdf } from "../../lib/technician/documents";
import { versionOf } from "../../packages/fom-domain";

/** A revision has no defect: its report needs no cause. Every other ticket type still does. */
if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8189")
  throw new Error("Local Firestore Emulator is required.");
const app = initializeApp({ projectId: "demo-fom-revision-cause" }, "revision-cause-tests");
const db = getFirestore(app),
  svc = mobileService(db);
const TECH = "cause-tech", NAME = "Tehnician Test";
const CAUSE_REQUIRED = "Selectează cauza principală a defectului.";
let attendanceId = "", sequence = Date.now();

const ref = (id: string) => db.doc(`lucrari/${id}`);
const stored = async (id: string) => (await ref(id).get()).data()!;
/** Sends with the live version, as a phone that has just downloaded its list. */
const send = async (action: any, id: string, payload: any = {}, channel?: "web") => {
  const command: any = {
    mutationId: `cause_test_${++sequence}`,
    action,
    entityId: id,
    payload,
    occurredAt: new Date().toISOString(),
    baseVersion: versionOf(await stored(id)),
    attendanceId,
  };
  return channel ? svc.command(TECH, command, channel) : svc.command(TECH, command);
};
async function ticket(id: string, extra: any = {}) {
  await ref(id).set({
    clientId: "cause-client",
    client: "Client test",
    locationId: "loc1",
    locatie: "Sediu test",
    equipmentId: "eq1",
    echipamentCod: "EQ1",
    echipament: "Unitate test",
    tipLucrare: "Intervenție contra cost",
    statusLucrare: "Atribuită",
    tehnicieni: [NAME],
    updatedAt: Timestamp.now(),
    ...extra,
  });
}
const sections = [{ id: "cause-root__root", title: "Verificări", items: [{ id: "cause-point", label: "Alimentare", state: "functional" }] }];
/** A revision with its only sheet finished, ready for the report. */
async function revision(id: string, extra: any = {}) {
  await ticket(id, { tipLucrare: "Revizie", equipmentIds: ["eq1"], ...extra });
  await send("verify", id, { code: "EQ1", equipmentId: "eq1" });
  await send("revision.save", id, { equipmentId: "eq1", sections, finalObservations: "Fără probleme", photos: [] });
}
/** The cause as kept on the ticket and in the signed copy: [id, name, id, name]. */
const causes = (work: any) =>
  [work, work.raportSnapshot || {}].flatMap((d) => [d.cauzaPrincipalaDefectId || "", d.cauzaPrincipalaDefect || ""]);
/** Every line of text in the PDF the client receives. */
async function pdfLines(id: string) {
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
    await servicePdf(db, { ...(await stored(id)), id });
  } finally {
    const events = jsPDF.API.events as any;
    events.splice(events.indexOf(event), 1);
  }
  assert(lines.includes("Defect reclamat:"), "The PDF was not read");
  return lines;
}

// A technician has one active intervention at a time, so no test may leave one behind for the next.
beforeEach(async () => {
  for (const doc of (await db.collection("lucrari").get()).docs) await db.recursiveDelete(doc.ref);
});
before(async () => {
  await db.doc(`users/${TECH}`).set({ uid: TECH, displayName: NAME, role: "tehnician" });
  await db.doc("clienti/cause-client").set({
    nume: "Client test",
    locatii: [{
      id: "loc1", nume: "Sediu test", adresa: "Adresă test",
      echipamente: [
        { id: "eq1", cod: "EQ1", denumire: "Unitate test", dynamicSettings: { "revision.checklistParentId": "cause-root" } },
        { id: "eq2", cod: "EQ2", denumire: "Unitate doi", dynamicSettings: { "revision.checklistParentId": "cause-root" } },
      ],
    }],
  });
  await db.doc("settings/cause-root").set({ name: "Verificări", assignedTargets: ["revisions.checklist.sections"], type: "category" });
  await db.doc("settings/cause-point").set({ name: "Alimentare", type: "variable", parentId: "cause-root" });
  await db.doc(`attendanceActiveSessions/${TECH}`).delete();
  for (const doc of (await db.collection("attendance").where("userId", "==", TECH).get()).docs) await doc.ref.delete();
  attendanceId = `cause-attendance-${Date.now()}`;
  await svc.command(TECH, {
    mutationId: `cause_test_${++sequence}`, action: "attendance.start", entityId: attendanceId,
    payload: { specialDayConfirmed: true }, baseVersion: null,
    occurredAt: new Date(Date.now() - 120000).toISOString(),
  } as any);
});
after(() => deleteApp(app));

test("a revision is saved for later, then finalized, without a defect cause: phone and web", async () => {
  // The web page sends its empty fields; the phone sends nothing.
  for (const [channel, none] of [[undefined, {}], ["web", { cauzaPrincipalaDefectId: "", cauzaPrincipalaDefect: "" }]] as const) {
    const id = `cause-none-${channel || "phone"}`;
    await revision(id, { defectReclamat: "Revizie periodică" });
    const later = await send("report.later", id, { ...none, products: [] }, channel);
    assert.equal(later.work.statusLucrare, "Fără semnătură", id);
    const products = [{ id: "p1", name: "Filtru", um: "buc", quantity: 2, price: 10, total: 20 }];
    const done = await send("report.finalize", id, { ...none, products, numeBeneficiar: "Beneficiar" }, channel);
    assert.deepEqual([done.work.raportGenerat, done.work.statusLucrare], [true, "Finalizat"], id);
    const work = await stored(id);
    assert.deepEqual(causes(work), ["", "", "", ""], id);
    assert.equal(work.raportSnapshot.mobileRevisionSnapshot.length, 1, id);
    assert.deepEqual(work.raportSnapshot.products.map((p: any) => p.name), ["Filtru"], id);
    const lines = await pdfLines(id);
    assert.deepEqual(lines.filter((line) => /cauz/i.test(line)), [], id);
    assert(lines.includes("Filtru"), id);
  }
});

test("finalized directly, without «Mai târziu» first", async () => {
  await revision("cause-direct", { defectReclamat: "Revizie periodică" });
  const done = await send("report.finalize", "cause-direct", { products: [], numeBeneficiar: "Beneficiar" });
  assert.equal(done.work.raportGenerat, true);
  assert.deepEqual(Object.keys(await stored("cause-direct")).filter((key) => /cauza/i.test(key)), []);
});

test("an app not updated yet still sends a cause: accepted, kept and printed as before", async () => {
  await revision("cause-old-app", { defectReclamat: "Revizie periodică" });
  const old = { cauzaPrincipalaDefectId: "uzura", cauzaPrincipalaDefect: "Uzură", products: [] };
  await send("report.later", "cause-old-app", old);
  assert.deepEqual(causes(await stored("cause-old-app")), ["uzura", "Uzură", "", ""]);
  await send("report.finalize", "cause-old-app", { ...old, numeBeneficiar: "Beneficiar" });
  assert.deepEqual(causes(await stored("cause-old-app")), ["uzura", "Uzură", "uzura", "Uzură"]);
  const lines = await pdfLines("cause-old-app");
  assert.equal(lines[lines.indexOf("Cauza principala defect:") + 1], "Uzură");
});

test("saved with a cause by the old app, signed with the new one: the document stays whole", async () => {
  await revision("cause-mixed", { defectReclamat: "Revizie periodică" });
  await send("report.later", "cause-mixed", { cauzaPrincipalaDefectId: "uzura", products: [] });
  await send("report.finalize", "cause-mixed", { products: [], numeBeneficiar: "Beneficiar" });
  assert.deepEqual(causes(await stored("cause-mixed")), ["uzura", "Uzură", "uzura", "Uzură"]);
});

test("every other ticket type still needs the cause, and the refusal changes nothing", async () => {
  const texts = {
    constatareLaLocatie: "Constatare", descriereInterventie: "Descriere", statusEchipament: "Funcțional",
    tehnicianGarantieDecizie: "confirma", products: [],
  };
  for (const tipLucrare of ["Intervenție contra cost", "Intervenție în garanție", "Predare", "Pregătire în atelier"]) {
    const id = `cause-asked-${tipLucrare.length}`;
    await ticket(id, { tipLucrare });
    await send("verify", id, { code: "EQ1", equipmentId: "eq1" });
    const before = await stored(id);
    for (const action of ["report.later", "report.finalize"])
      for (const channel of [undefined, "web"] as const)
        await assert.rejects(() => send(action, id, texts, channel), (error: any) => {
          assert.equal(error.message, CAUSE_REQUIRED, `${tipLucrare} ${action} ${channel || "phone"}`);
          return true;
        });
    assert.deepEqual(await stored(id), before, tipLucrare);
    const done = await send("report.finalize", id, { ...texts, cauzaPrincipalaDefectId: "uzura" });
    assert.deepEqual([done.work.raportGenerat, done.work.cauzaPrincipalaDefect], [true, "Uzură"], tipLucrare);
  }
});

test("a revision report still needs every sheet finished", async () => {
  await ticket("cause-sheets", { tipLucrare: "Revizie", equipmentIds: ["eq1", "eq2"] });
  await send("verify", "cause-sheets", { code: "EQ1", equipmentId: "eq1" });
  await send("revision.save", "cause-sheets", { equipmentId: "eq1", sections, finalObservations: "", photos: [] });
  for (const action of ["report.later", "report.finalize"])
    await assert.rejects(() => send(action, "cause-sheets", { products: [] }), /Completează toate fișele de revizie/);
  assert.equal((await stored("cause-sheets")).raportGenerat, undefined);
});
