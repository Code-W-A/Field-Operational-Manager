import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { NextRequest } from "next/server";
if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8189")
  throw Error("Local emulator required");
process.env.FIREBASE_STORAGE_EMULATOR_HOST = "127.0.0.1:9198";
process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS = "true";
process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "demo-fom-mobile-auth";
process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET =
  "demo-fom-mobile-auth.appspot.com";
const app = initializeApp({
  projectId: "demo-fom-mobile-auth",
  storageBucket: "demo-fom-mobile-auth.appspot.com",
});
const db = getFirestore(app),
  uid = `receipt-test-${Date.now()}`,
  employeeId = `${uid}-employee`,
  sector = `${uid}-sector`;
const JPEG = new Uint8Array([255, 216, 255, 224, 0, 0, 255, 217]);
const PDF = new TextEncoder().encode("%PDF-1.4\n%%EOF");
let post: (r: NextRequest) => Promise<Response>;
let sequence = 0;

before(async () => {
  const { fileHandlers } = await import("../../lib/technician/files-http");
  const { MOBILE_TERMS_VERSION } = await import("../../packages/fom-domain");
  // The phone route: mobile policy on (terms), but the technician is NOT clocked in.
  post = fileHandlers(
    async () => ({ uid, role: "tehnician", displayName: uid }),
    true,
  ).POST;
  await db
    .doc(`mobileTermsAcceptances/${uid}/versions/${MOBILE_TERMS_VERSION}`)
    .set({ uid, version: MOBILE_TERMS_VERSION, acceptedAt: new Date() });
  await db.doc(`users/${uid}`).set({ uid, displayName: uid, role: "tehnician" });
  await db.doc(`hrDepartments/${sector}`).set({ name: "Service test" });
  await db.doc(`hrEmployees/${employeeId}`).set({
    userUid: uid,
    nume: "Bon",
    prenume: "Test",
    sectorIds: [sector],
    managerUidBySector: { [sector]: `${uid}-manager` },
  });
});

async function upload(
  purpose: string,
  bytes: Uint8Array = JPEG,
  type = "image/jpeg",
  extra: Record<string, string> = {},
) {
  const body = new FormData();
  body.append("file", new Blob([bytes as BlobPart], { type }), type === "application/pdf" ? "bon.pdf" : "bon.jpg");
  body.append("fileId", `${uid}-file-${++sequence}`);
  body.append("purpose", purpose);
  for (const [key, value] of Object.entries(extra)) body.append(key, value);
  const response = await post(
    new NextRequest("http://localhost/api/mobile/files", { method: "POST", body }),
  );
  return { status: response.status, data: await response.json() };
}

test("a receipt photo uploads without attendance, into the owner's receipts folder", async () => {
  const first = await upload("receipt");
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.path, `mobile/${uid}/receipts/${uid}-file-${sequence}`);
  assert.equal(first.data.purpose, "receipt");
  const stored = (await db.doc(`mobileFiles/${uid}_${uid}-file-${sequence}`).get()).data()!;
  assert.equal(stored.status, "ready");
  assert.equal(stored.uploadedBy, uid);
  // A ticket photo from the same phone still requires attendance.
  assert.equal((await upload("photo", JPEG, "image/jpeg", { workId: "any-work" })).status, 403);
});

test("a receipt must be a JPEG/PNG image of the account's own HR employee", async () => {
  const pdf = await upload("receipt", PDF, "application/pdf");
  assert.equal(pdf.status, 400);
  assert.match(pdf.data.error, /JPEG sau PNG/);
  assert.equal((await upload("receipt", JPEG, "image/jpeg", { workId: "some-work" })).status, 400);
  assert.equal((await upload("receipt", new Uint8Array([1, 2, 3]))).status, 400);
  await db.doc(`hrEmployees/${employeeId}`).update({ userUid: `${uid}-other` });
  try {
    assert.equal((await upload("receipt")).status, 403);
  } finally {
    await db.doc(`hrEmployees/${employeeId}`).update({ userUid: uid });
  }
});

test("the uploaded photo turns into a pending receipt request for the manager", async () => {
  const { mobileService } = await import("../../lib/mobile/service");
  const svc = mobileService(db);
  const photo = await upload("receipt");
  assert.equal(photo.status, 200);
  const command = (mutationId: string, payload: Record<string, unknown>) => ({
    mutationId,
    action: "request.create" as const,
    entityId: `request_${mutationId}`,
    payload: { kind: "BON", sectorId: sector, payload },
    occurredAt: new Date().toISOString(),
    baseVersion: null,
  });
  const receipt = {
    kind: "BON",
    date: "2026-12-03",
    receiptNumber: "4567",
    amount: 45.5,
    reason: "Motorină pentru deplasare",
    receiptPhotoUrl: photo.data.url,
  };
  const saved = await svc.command(uid, command(`${uid}-m1`, receipt) as any);
  assert.equal(saved.request.status, "pending");
  assert.equal(saved.request.managerUid, `${uid}-manager`);
  assert.equal(saved.request.employeeId, employeeId);
  assert.equal(saved.request.payload.receiptPhotoPath, photo.data.path);
  // A photo uploaded as something else (or by someone else) is not a receipt photo.
  const ticketPhotoUrl = "https://storage.example.test/not-a-receipt.jpg";
  await db.doc(`mobileFiles/${uid}_foreign`).set({
    uploadedBy: uid, purpose: "medical", url: ticketPhotoUrl, status: "ready",
  });
  await assert.rejects(
    () => svc.command(uid, command(`${uid}-m2`, { ...receipt, receiptNumber: "4568", receiptPhotoUrl: ticketPhotoUrl }) as any),
    /Fotografia bonului nu este autorizată/,
  );
});

after(async () => {
  await getStorage(app).bucket().deleteFiles({ prefix: `mobile/${uid}/` });
  for (const collection of ["mobileFiles", "mobileEffects"]) {
    const docs = await db.collection(collection).get();
    for (const d of docs.docs) if (d.id.startsWith(`${uid}_`)) await d.ref.delete();
  }
  const requests = await db.collection("hrRequests").where("employeeId", "==", employeeId).get();
  for (const d of requests.docs) await d.ref.delete();
  await db.doc(`hrEmployees/${employeeId}`).delete();
  await db.doc(`hrDepartments/${sector}`).delete();
  await db.doc(`users/${uid}`).delete();
  await db.recursiveDelete(db.doc(`mobileTermsAcceptances/${uid}`));
  await deleteApp(app);
});
