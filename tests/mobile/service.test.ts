import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { mobileService } from "../../lib/mobile/service";
import {
  versionOf,
  checklistFromSettings,
  validateRevision,
} from "../../packages/fom-domain";
if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8189")
  throw new Error("Local Firestore Emulator is required.");
const app = initializeApp(
  { projectId: "demo-fom-mobile-auth" },
  "mobile-service-tests",
);
const db = getFirestore(app),
  svc = mobileService(db),
  uid = "mobile-test-tech";
let sequence = Date.now();
const now = () => new Date().toISOString();
const command = (
  action: any,
  entityId: string,
  payload: any = {},
  baseVersion: string | null = null,
  extra: any = {},
) => ({
  mutationId: `mobile_test_${++sequence}`,
  action,
  entityId,
  payload,
  occurredAt: now(),
  baseVersion,
  ...extra,
});
async function work(id: string, extra: any = {}) {
  await db.doc(`lucrari/${id}`).set({
    clientId: "mobile-test-client",
    client: "Client test",
    locationId: "loc1",
    locatie: "Sediu test",
    equipmentId: "eq1",
    echipamentCod: "EQ1",
    echipament: "Unitate test",
    tipLucrare: "Intervenție",
    statusLucrare: "Atribuită",
    tehnicieni: ["Mobile Test Technician"],
    updatedAt: Timestamp.now(),
    ...extra,
  });
  return versionOf((await db.doc(`lucrari/${id}`).get()).data()!)!;
}
before(async () => {
  await db.doc("hrEmployees/mobile-test-employee").delete();
  const oldRequests = await db
    .collection("hrRequests")
    .where("employeeId", "==", "mobile-test-employee")
    .get();
  for (const d of oldRequests.docs) await d.ref.delete();
  const previous = await db
    .collection("lucrari")
    .where("tehnicieni", "array-contains", "Mobile Test Technician")
    .get();
  for (const d of previous.docs) await d.ref.delete();
  await db.doc(`attendanceActiveSessions/${uid}`).delete();
  await db
    .doc(`users/${uid}`)
    .set({ uid, displayName: "Mobile Test Technician", role: "tehnician" });
  await db.doc("clienti/mobile-test-client").set({
    nume: "Client test",
    locatii: [
      {
        id: "loc1",
        nume: "Sediu test",
        adresa: "Adresă test",
        echipamente: [
          {
            id: "eq1",
            cod: "EQ1",
            denumire: "Unitate test",
            dynamicSettings: {
              "revision.checklistParentId": "mobile-test-root",
            },
          },
        ],
      },
    ],
  });
  await db.doc("settings/mobile-test-root").set({
    name: "Verificări",
    assignedTargets: ["revisions.checklist.sections"],
    type: "category",
  });
  await db.doc("settings/mobile-test-point").set({
    name: "Alimentare",
    type: "variable",
    parentId: "mobile-test-root",
  });
});
after(() => deleteApp(app));
test("same timestamp millisecond with different nanos has different versions", () => {
  assert.notEqual(
    versionOf({ updatedAt: new Timestamp(1, 100000) }),
    versionOf({ updatedAt: new Timestamp(1, 200000) }),
  );
});
test("configured checklist and exact item validation", () => {
  const s = checklistFromSettings([
    {
      id: "root",
      type: "category",
      name: "Test",
      assignedTargets: ["revisions.checklist.sections"],
    },
    { id: "point", parentId: "root", type: "variable", name: "Control" },
  ]);
  assert.equal(s[0].items[0].id, "point");
  assert.throws(() => validateRevision([{ ...s[0], items: [] }], s));
});
test("unauthorized actor rejected", async () => {
  await db.doc("users/mobile-test-admin").set({ role: "admin" });
  await assert.rejects(() => svc.bundle("mobile-test-admin"), /exclusiv/);
});
test("bootstrap resolves live equipment and filters assigned works", async () => {
  await work("mobile-test-visible");
  await work("mobile-test-hidden", { tehnicieni: ["Other technician"] });
  const b = await svc.bundle(uid);
  assert(b.works.some((w) => w.id === "mobile-test-visible"));
  assert(!b.works.some((w) => w.id === "mobile-test-hidden"));
  assert.equal(
    b.works.find((w) => w.id === "mobile-test-visible")!.mobileEquipment![0]
      .rootId,
    "mobile-test-root",
  );
});
test("ambiguous HR association preserves tickets and blocks attendance without choosing an employee", async () => {
  const refs = ["mobile-test-ambiguous-hr-a", "mobile-test-ambiguous-hr-b"].map(id => db.doc(`hrEmployees/${id}`));
  try {
    for (const ref of refs) await ref.set({ userUid: uid });
    await work("mobile-test-hr-visible");
    const b = await svc.bundle(uid);
    assert(b.works.some(w => w.id === "mobile-test-hr-visible"));
    assert.equal(b.employee, null);
    assert.match(b.employeeAssociationError!, /mai multor salariați/);
    await assert.rejects(() => svc.command(uid, command("attendance.start", "mobile-test-ambiguous-attendance", { specialDayConfirmed: true })), /Contul este asociat mai multor salariați HR/);
    assert.equal((await db.doc("attendance/mobile-test-ambiguous-attendance").get()).exists, false);
  } finally {
    for (const ref of refs) await ref.delete();
  }
});
let attendanceId = `mobile-test-attendance-${Date.now()}`;
test("attendance start idempotent and only one active session", async () => {
  const c = command("attendance.start", attendanceId, {}, null, {
    occurredAt: new Date(Date.now() - 120000).toISOString(),
  });
  const a = await svc.command(uid, c),
    b = await svc.command(uid, c);
  assert.equal(a.id, b.id);
  await assert.rejects(
    () =>
      svc.command(
        uid,
        command("attendance.start", "mobile-test-other-session"),
      ),
    /deja/,
  );
});
test("intervention needs QR and attendance, then persists canonical fields once", async () => {
  const v = await work("mobile-test-work");
  await assert.rejects(
    () =>
      svc.command(
        uid,
        command(
          "intervention.save",
          "mobile-test-work",
          { constatareLaLocatie: "Test" },
          v,
          { attendanceId },
        ),
      ),
    /Verifică/,
  );
  const q = await svc.command(
    uid,
    command(
      "verify",
      "mobile-test-work",
      { code: "EQ1", equipmentId: "eq1" },
      v,
      { attendanceId },
    ),
  );
  const c = command(
    "intervention.save",
    "mobile-test-work",
    {
      constatareLaLocatie: "Constatare",
      descriereInterventie: "Operațiuni",
      notaInternaTehnician: "Secret",
      necesitaOferta: true,
      statusEchipament: "Funcțional",
    },
    q.version,
    { attendanceId },
  );
  const saved = await svc.command(uid, c);
  assert.equal(saved.work.descriereInterventie, "Operațiuni");
  assert.deepEqual(await svc.command(uid, c), saved);
  assert.equal(
    (await db.doc("lucrari/mobile-test-work").get()).data()!.notificationRead,
    false,
  );
});
test("concurrent changes reject and preserve external values", async () => {
  const s = (await db.doc("lucrari/mobile-test-work").get()).data()!,
    v = versionOf(s);
  await db
    .doc("lucrari/mobile-test-work")
    .update({ updatedAt: Timestamp.now(), descriereInterventie: "Web edit" });
  await assert.rejects(
    () =>
      svc.command(
        uid,
        command(
          "intervention.save",
          "mobile-test-work",
          { descriereInterventie: "Stale mobile" },
          v,
          { attendanceId },
        ),
      ),
    /modificat/,
  );
  assert.equal(
    (await db.doc("lucrari/mobile-test-work").get()).data()!
      .descriereInterventie,
    "Web edit",
  );
});
test("later signing preserves official number and snapshot excludes internal note", async () => {
  await db.doc("lucrari/mobile-test-work").update({
    clientRating: 5,
    clientReview: "Feedback beneficiar prin email",
  });
  let v = versionOf((await db.doc("lucrari/mobile-test-work").get()).data()!);
  const later = await svc.command(
    uid,
    command(
      "report.later",
      "mobile-test-work",
      { cauzaPrincipalaDefectId: "uzura", products: [] },
      v,
      { attendanceId },
    ),
  );
  assert.equal(later.work.statusLucrare, "Fără semnătură");
  const c = command(
    "report.finalize",
    "mobile-test-work",
    {
      cauzaPrincipalaDefectId: "uzura",
      products: [{ id: "p", name: "Piesă", um: "buc", quantity: 2, price: 10 }],
      numeBeneficiar: "Beneficiar",
      clientRating: 99,
      clientReview: "Legacy technician feedback",
    },
    later.version,
    { attendanceId },
  );
  const report = await svc.command(uid, c);
  assert.equal(report.work.raportGenerat, true);
  assert.equal(report.work.clientRating, 5);
  assert.equal(report.work.clientReview, "Feedback beneficiar prin email");
  assert.equal(report.work.raportSnapshot.clientRating, 5);
  assert.equal(report.work.raportSnapshot.clientReview, "Feedback beneficiar prin email");
  assert.equal(report.work.raportSnapshot.products[0].total, 20);
  assert(!("notaInternaTehnician" in report.work.raportSnapshot));
  assert.deepEqual(await svc.command(uid, c), report);
  assert.equal(
    (await db.doc("lucrari/mobile-test-work").get()).data()!.numarRaport,
    report.work.numarRaport,
  );
});
test("postpone validates reason then deassigns without rescheduling", async () => {
  const v = await work("mobile-test-postpone", {
    dataInterventie: "2026-10-07",
  });
  await assert.rejects(
    () =>
      svc.command(
        uid,
        command(
          "postpone",
          "mobile-test-postpone",
          { motivAmanare: "scurt" },
          v,
        ),
      ),
    /minimum/,
  );
  await svc.command(
    uid,
    command(
      "postpone",
      "mobile-test-postpone",
      { motivAmanare: "Acces indisponibil la locație" },
      v,
    ),
  );
  const w = (await db.doc("lucrari/mobile-test-postpone").get()).data()!;
  assert.deepEqual(w.tehnicieni, []);
  assert.equal(w.dataInterventie, "2026-10-07");
});
test("revision persisted with states, timing and progress in canonical subcollection", async () => {
  const v = await work("mobile-test-revision", {
    tipLucrare: "Revizie",
    equipmentIds: ["eq1"],
    revision: {
      equipmentStatus: { eq1: "pending" },
      equipment: [
        {
          equipmentId: "eq1",
          equipmentCode: "EQ1",
          revisionChecklistTemplateId: "mobile-test-root",
        },
      ],
    },
  });
  const verified = await svc.command(
    uid,
    command(
      "verify",
      "mobile-test-revision",
      { equipmentId: "eq1", code: "EQ1" },
      v,
      { attendanceId },
    ),
  );
  const saved = await svc.command(
    uid,
    command(
      "revision.save",
      "mobile-test-revision",
      {
        equipmentId: "eq1",
        sections: [
          {
            id: "mobile-test-root__root",
            title: "Verificări",
            items: [
              {
                id: "mobile-test-point",
                label: "Alimentare",
                state: "na",
                obs: "Nu se aplică",
              },
            ],
          },
        ],
        finalObservations: "Verificare terminată",
        photos: [],
      },
      verified.version,
      { attendanceId },
    ),
  );
  const rev = (
    await db.doc("lucrari/mobile-test-revision/revisions/eq1").get()
  ).data()!;
  assert.equal(rev.sections[0].items[0].state, "na");
  assert.equal(
    (await db.doc("lucrari/mobile-test-revision").get()).data()!.revision
      .equipmentStatus.eq1,
    "done",
  );
  assert(rev.qrVerified);
  const revisionRef = db.doc("lucrari/mobile-test-revision");
  const endedAt = new Date(Date.now() - 60000).toISOString();
  await revisionRef.update({
    "revisionEquipmentTimes.eq1.startIso": new Date(Date.parse(endedAt) - 90000).toISOString(),
    "revisionEquipmentTimes.eq1.endIso": endedAt,
  });
  const later = await svc.command(uid, command("report.later", "mobile-test-revision",
    { cauzaPrincipalaDefectId: "uzura", products: [] }, saved.version, { attendanceId }));
  assert.equal(later.work.timpPlecare, endedAt);
  assert.equal(later.work.durataInterventie, "0h 2m");
});
test("reassignment and foreign photos rejected", async () => {
  let v = await work("mobile-test-foreign", { equipmentVerified: true });
  await assert.rejects(
    () =>
      svc.command(
        uid,
        command(
          "intervention.save",
          "mobile-test-foreign",
          {
            imaginiDefecte: [
              {
                id: "evil-photo",
                path: "other-secret",
                url: "http://localhost/secret",
              },
            ],
          },
          v,
          { attendanceId },
        ),
      ),
    /neautorizată/,
  );
  await db.doc("lucrari/mobile-test-foreign").update({ tehnicieni: ["Other"] });
  await assert.rejects(
    () =>
      svc.command(
        uid,
        command("intervention.save", "mobile-test-foreign", {}, v, {
          attendanceId,
        }),
      ),
    /atribuit/,
  );
});
test("offline ordered commands use predecessor version and closed attendance interval", async () => {
  const v = await work("mobile-test-offline");
  const at = new Date().toISOString(),
    verify = command(
      "verify",
      "mobile-test-offline",
      { code: "EQ1", equipmentId: "eq1" },
      v,
      { attendanceId, occurredAt: at },
    );
  await svc.command(uid, verify);
  const stop = command("attendance.stop", attendanceId);
  await svc.command(uid, stop);
  await svc.command(
    uid,
    command(
      "intervention.save",
      "mobile-test-offline",
      { descriereInterventie: "Offline saved" },
      v,
      { attendanceId, predecessorId: verify.mutationId, occurredAt: at },
    ),
  );
  assert.equal(
    (await db.doc("lucrari/mobile-test-offline").get()).data()!
      .descriereInterventie,
    "Offline saved",
  );
});

test("personal request preserves canonical HR identity and counter without duplicate creation", async () => {
  await db
    .doc("hrEmployees/mobile-test-employee")
    .set({
      userUid: uid,
      nume: "Mobile",
      prenume: "Test",
      sectorIds: ["mobile-test-sector"],
      managerUidBySector: { "mobile-test-sector": "mobile-test-manager" },
    });
  await db
    .doc("hrDepartments/mobile-test-sector")
    .set({ name: "Service test" });
  const c = command("request.create", "request_test", {
    kind: "CO",
    sectorId: "mobile-test-sector",
    payload: {
      kind: "CO",
      startDate: "2026-12-10",
      endDate: "2026-12-12",
      reason: "Test",
    },
  });
  const saved = await svc.command(uid, c);
  assert.equal(saved.request.status, "pending");
  assert.equal(saved.request.managerUid, "mobile-test-manager");
  assert.deepEqual(await svc.command(uid, c), saved);
  await assert.rejects(
    () =>
      svc.command(
        uid,
        command("request.create", "request_overlap", {
          kind: "CO",
          sectorId: "mobile-test-sector",
          payload: {
            kind: "CO",
            startDate: "2026-12-11",
            endDate: "2026-12-13",
          },
        }),
      ),
    /deja/,
  );
  await assert.rejects(
    () =>
      svc.command(
        uid,
        command("request.create", "request_medical", {
          kind: "CM",
          sectorId: "mobile-test-sector",
          payload: {
            kind: "CM",
            startDate: "2026-12-15",
            endDate: "2026-12-16",
            medicalDocumentUrl: "https://example.com/arbitrary.pdf",
          },
        }),
      ),
    /neautorizat/,
  );
});

test("receipt (BON) requests: one per receipt, routed to the manager, no duplicates, replay-safe", async () => {
  await db.doc("hrEmployees/mobile-test-employee").set({
    userUid: uid,
    nume: "Mobile",
    prenume: "Test",
    sectorIds: ["mobile-test-sector"],
    managerUidBySector: { "mobile-test-sector": "mobile-test-manager" },
  });
  await db.doc("hrDepartments/mobile-test-sector").set({ name: "Service test" });
  const photoId = `receipt-${++sequence}`;
  const photoUrl = `https://storage.example.test/${photoId}.jpg`;
  await db.doc(`mobileFiles/${uid}_${photoId}`).set({
    uploadedBy: uid,
    purpose: "receipt",
    url: photoUrl,
    status: "ready",
    name: "bon.jpg",
    path: `mobile/${uid}/receipts/${photoId}`,
  });
  const receipt = {
    kind: "BON",
    date: "2026-12-03",
    receiptNumber: " 0045 ",
    amount: 45.5,
    reason: " Motorină pentru deplasare ",
    receiptPhotoUrl: photoUrl,
    receiptPhotoName: "client-supplied-name.exe",
  };
  const create = (entityId: string, payload: any) =>
    command("request.create", entityId, { kind: "BON", sectorId: "mobile-test-sector", payload });
  const c = create("request_bon", receipt);
  const saved = await svc.command(uid, c);
  assert.equal(saved.request.kind, "BON");
  assert.equal(saved.request.status, "pending");
  assert.equal(saved.request.managerUid, "mobile-test-manager");
  // Stored normalized; the photo name/path come from the upload, not from the phone.
  assert.deepEqual(saved.request.payload, {
    kind: "BON",
    date: "2026-12-03",
    receiptNumber: "0045",
    amount: 45.5,
    reason: "Motorină pentru deplasare",
    receiptPhotoUrl: photoUrl,
    receiptPhotoName: "bon.jpg",
    receiptPhotoPath: `mobile/${uid}/receipts/${photoId}`,
  });
  // The same command retried (lost response) does not create a second receipt.
  assert.deepEqual(await svc.command(uid, c), saved);
  const receipts = async () =>
    (await db.collection("hrRequests").where("employeeId", "==", "mobile-test-employee").get()).docs.filter(
      (d) => d.data().kind === "BON",
    );
  assert.equal((await receipts()).length, 1);
  // The same receipt sent again (number written differently) is refused.
  await assert.rejects(
    () => svc.command(uid, create("request_bon_duplicate", { ...receipt, receiptNumber: "45" })),
    /Bonul nr\. 45 din 03\.12\.2026, de 45,50 lei, a fost deja trimis/,
  );
  // Same number on the same day but another amount is another receipt (numbers restart daily).
  const other = await svc.command(uid, create("request_bon_other", { ...receipt, amount: 12 }));
  assert.equal(other.request.status, "pending");
  // Only a photo uploaded by this technician as a receipt is accepted.
  await assert.rejects(
    () => svc.command(uid, create("request_bon_photo", { ...receipt, receiptNumber: "46", receiptPhotoUrl: "https://example.com/arbitrary.jpg" })),
    /Fotografia bonului nu este autorizată/,
  );
  await assert.rejects(
    () => svc.command(uid, create("request_bon_future", { ...receipt, receiptNumber: "47", date: "2999-01-01" })),
    /viitor/,
  );
  // A rejected receipt may be sent again.
  await (await receipts()).find((d) => d.data().payload.amount === 45.5)!.ref.update({ status: "rejected" });
  const again = await svc.command(uid, create("request_bon_again", receipt));
  assert.equal(again.request.status, "pending");
  assert.equal((await receipts()).length, 3);
});

test('QR arrival uses Romanian time, retains offline occurrence and first scan under retries/concurrency', async () => {
  const workId = 'mobile-test-timezone-revision';
  const initialVersion = await work(workId, {
    tipLucrare: 'Revizie', equipmentIds: ['eq1'],
    revision: { equipmentStatus: { eq1: 'pending' }, equipment: [{ equipmentId: 'eq1', equipmentCode: 'EQ1', revisionChecklistTemplateId: 'mobile-test-root' }] },
  });
  const { romanianWorkDate, romanianWorkTime } = await import('../../packages/fom-domain');
  const at = new Date(Date.now() - 3600000).toISOString();
  const first = command('verify', workId, { equipmentId: 'eq1', code: 'EQ1' }, initialVersion, { occurredAt: at });
  const duplicate = { ...first, mutationId: `mobile_test_${++sequence}` };
  const concurrent = await Promise.allSettled([svc.command(uid, first, 'web'), svc.command(uid, duplicate, 'web')]);
  assert(concurrent.some(r => r.status === 'fulfilled'));
  const stored = (await db.doc(`lucrari/${workId}`).get()).data()!;
  assert.equal(stored.timpSosire, at);
  assert.equal(stored.dataSosire, romanianWorkDate(at));
  assert.equal(stored.oraSosire, romanianWorkTime(at));
  const successful = concurrent[0].status === 'fulfilled' ? first : duplicate;
  await svc.command(uid, successful, 'web'); // receipt retry must not change the timestamp
  await svc.command(uid, command('verify', workId, { equipmentId: 'eq1', code: 'EQ1' }, versionOf(stored), { occurredAt: now() }), 'web');
  const repeated = (await db.doc(`lucrari/${workId}`).get()).data()!;
  assert.equal(repeated.timpSosire, at);
  assert.equal(repeated.revisionEquipmentTimes.eq1.startIso, at);
});


test('revision drafts stay in progress and saved manual points can be removed', async () => {
  const workId='mobile-test-revision-editor';
  let version=await work(workId,{tipLucrare:'Revizie',equipmentIds:['eq1'],revision:{equipmentStatus:{eq1:'pending'},equipment:[{equipmentId:'eq1',equipmentCode:'EQ1',revisionChecklistTemplateId:'mobile-test-root'}]}});
  const verified=await svc.command(uid,command('verify',workId,{equipmentId:'eq1',code:'EQ1'},version),'web');
  version=verified.version;
  const settings=(await db.collection('settings').get()).docs.map(d=>({id:d.id,...d.data()}));
  const sections=checklistFromSettings(settings as any,'mobile-test-root');
  const draft=await svc.command(uid,command('revision.save',workId,{equipmentId:'eq1',sections,draft:true,photos:[]},version),'web');
  assert.equal((await db.doc(`lucrari/${workId}`).get()).data()!.revision.equipmentStatus.eq1,'in_progress');
  const completed=sections.map(s=>({...s,items:s.items.map(i=>({...i,state:'functional' as const}))}));
  completed[0].items.push({id:'manual-test',label:'Punct manual',state:'functional'});
  const saved=await svc.command(uid,command('revision.save',workId,{equipmentId:'eq1',sections:completed,photos:[]},draft.version),'web');
  assert.equal((await db.doc(`lucrari/${workId}`).get()).data()!.revision.equipmentStatus.eq1,'done');
  completed[0].items=completed[0].items.filter(i=>i.id!=='manual-test');
  await svc.command(uid,command('revision.save',workId,{equipmentId:'eq1',sections:completed,photos:[]},saved.version),'web');
  const doc=(await db.doc(`lucrari/${workId}/revisions/eq1`).get()).data()!;
  assert(!doc.sections.some((s:any)=>s.items.some((i:any)=>i.id==='manual-test')));
});
