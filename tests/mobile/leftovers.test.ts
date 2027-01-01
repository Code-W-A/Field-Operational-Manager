// What stays on a phone when its ticket no longer takes it: its photos through the upload address
// (purpose «leftover»), then its texts, stored in the real database. Local emulators only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getFirestore as adminFirestore, Timestamp } from "firebase-admin/firestore";
import { getStorage as adminStorage } from "firebase-admin/storage";
import { initializeApp, deleteApp } from "firebase/app";
import { getAuth, connectAuthEmulator, signInAnonymously } from "firebase/auth";
import { getStorage, connectStorageEmulator, ref, uploadBytesResumable } from "firebase/storage";
import { NextRequest } from "next/server";
if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8189") throw Error("Local emulator required");
process.env.FIREBASE_STORAGE_EMULATOR_HOST = "127.0.0.1:9198";
process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9199";
process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS = "true";
const projectId = "demo-fom-mobile-auth";
process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = projectId;
process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = `${projectId}.appspot.com`;
const admin = initializeAdmin({ projectId, storageBucket: `${projectId}.appspot.com` });
const db = adminFirestore(admin), bucket = adminStorage(admin).bucket();
const app = initializeApp({ projectId, apiKey: "demo-key", storageBucket: bucket.name }, randomUUID());
const auth = getAuth(app), storage = getStorage(app);
connectAuthEmulator(auth, "http://127.0.0.1:9199", { disableWarnings: true });
connectStorageEmulator(storage, "127.0.0.1", 9198);

let uid: string, files: any, access: any, requireAccess: any;
let left: typeof import("../../lib/mobile/leftovers");
const works: string[] = [];
const JPEG = new Uint8Array([255, 216, 255, 224, 0, 0, 255, 217]);
before(async () => {
  uid = (await signInAnonymously(auth)).user.uid;
  await db.doc(`users/${uid}`).set({ role: "tehnician", displayName: "Tehnician unu" });
  access = (await import("../../lib/technician/http")).mobileAccess;
  requireAccess = access.requireAccess;
  access.requireAccess = async () => ({});
  files = await handler(true);
  left = await import("../../lib/mobile/leftovers");
});
const actor = () => ({ uid, displayName: "Tehnician unu", role: "tehnician" });
/** The upload address, for the phone or for the site. */
const handler = async (mobile: boolean) =>
  (await import("../../lib/technician/files-http")).fileHandlers(async () => actor() as any, mobile).POST;
after(async () => {
  if (access) access.requireAccess = requireAccess;
  for (const name of ["mobileFiles", "mobilePhotoUploads", "work_modifications", "logs"])
    for (const row of (await db.collection(name).get()).docs)
      if ([row.data().uid, row.data().ownerUid, row.data().modifiedBy, row.data().utilizatorId].includes(uid) || row.id.startsWith(`${uid}_`))
        await row.ref.delete();
  for (const id of works) await db.doc(`lucrari/${id}`).delete();
  await db.doc(`users/${uid}`).delete();
  await bucket.deleteFiles({ prefix: `mobile-uploads/${uid}/` });
  await bucket.deleteFiles({ prefix: `mobile/${uid}/` });
  await deleteApp(app);
  await deleteAdmin(admin);
});

/** A ticket no longer on the technician's list. */
async function withdrawn(patch = {}) {
  const id = `leftover-test-${randomUUID()}`;
  works.push(id);
  await db.doc(`lucrari/${id}`).set({
    nrLucrare: "000777", client: "Client test", locatie: "Sediu", tipLucrare: "Predare", statusLucrare: "Atribuită",
    technicianIds: [], tehnicieni: ["Alt tehnician"], updatedAt: Timestamp.fromMillis(1_700_000_000_000), ...patch,
  });
  return id;
}
const post = async (address: any, body: FormData) => {
  const response = await address(new NextRequest("http://localhost/api/mobile/files", { method: "POST", body }));
  return { status: response.status, data: await response.json() };
};
function form(workId: string, id: string, purpose = "leftover", extra: Record<string, string> = {}) {
  const f = new FormData();
  for (const [key, value] of Object.entries({ fileId: id, workId, purpose, ...extra })) f.set(key, value);
  return f;
}
const upload = (workId: string, id: string, purpose?: string, extra?: Record<string, string>, type = "image/jpeg", address = files) => {
  const f = form(workId, id, purpose, extra);
  f.set("file", new Blob([JPEG], { type }), "poza.jpg");
  return post(address, f);
};
/** As the leftovers address does, once the technician is known. */
const hand = (workId: string, photos: string[], text = "Motor ars, comandat altul.") =>
  left.storeLeftover(db, actor() as any, left.parseLeftoverBody(JSON.stringify({
    form: {
      key: workId, savedAt: "2026-12-30T07:01:00.000Z", reason: "gone",
      ticket: { number: "000777", client: "Client test", type: "Predare", equipment: "Barieră auto" },
      entries: [{ field: "descriereInterventie", label: "Descriere intervenție", value: text }],
      photos: photos.map((id) => ({ id })),
    },
  })));
const rowsOf = async (name: string, field: string, workId: string) =>
  (await db.collection(name).where(field, "==", workId).get()).docs.map((d) => d.data());

test("a photo its ticket refuses goes to the office apart, once, and the ticket's version stays", async () => {
  const workId = await withdrawn({ raportDataLocked: true, raportGenerat: true }), photo = `${randomUUID()}_rest`;
  assert.equal((await upload(workId, randomUUID(), "photo")).status, 403);
  const sent = await upload(workId, photo);
  assert.equal(sent.status, 200, JSON.stringify(sent));
  // The same photo once more, its answer lost.
  assert.equal((await upload(workId, photo)).data.path, sent.data.path);
  const before = (await db.doc(`lucrari/${workId}`).get()).data()!;
  assert.deepEqual([await hand(workId, [photo]), await hand(workId, [photo])], ["ticket", "ticket"]);
  const work = (await db.doc(`lucrari/${workId}`).get()).data()!;
  const held: any[] = Object.values(work.phoneLeftovers);
  assert.equal(held.length, 1);
  assert.deepEqual(
    [held[0].technicianName, held[0].reason, held[0].equipment, held[0].entries, held[0].photos.map((p: any) => p.id)],
    ["Tehnician unu", "gone", "Barieră auto", [{ label: "Descriere intervenție", value: "Motor ars, comandat altul." }], [photo]],
  );
  const { phoneLeftovers: _held, ...rest } = work;
  assert.deepEqual(rest, before);
  // The office opens the photo from the ticket page.
  assert.equal((await fetch(held[0].photos[0].url)).status, 200);
  const bell = await rowsOf("work_modifications", "lucrareId", workId);
  assert.deepEqual(bell.map((b) => [b.read, b.modifiedByName]), [[false, "Tehnician unu"]]);
});

test("a deleted ticket: the texts and the photo's address stay in «Loguri», once", async () => {
  const workId = `leftover-test-${randomUUID()}`, photo = `${randomUUID()}_rest`;
  assert.equal((await upload(workId, randomUUID(), "photo")).status, 403);
  assert.equal((await upload(workId, photo)).status, 200);
  assert.deepEqual([await hand(workId, [photo]), await hand(workId, [photo])], ["log", "log"]);
  const [log, ...others] = await rowsOf("logs", "lucrareId", workId);
  assert.equal(others.length, 0);
  assert.equal(log.nrLucrare, "000777");
  assert.match(log.detalii, /^Completat pe telefon de Tehnician unu, 30\.12\.2026, 09:01/);
  assert.match(log.detalii, /Descriere intervenție: Motor ars, comandat altul\./);
  assert.match(log.detalii, /Fotografii: https?:\/\/\S+$/);
  assert.equal((await db.doc(`lucrari/${workId}`).get()).exists, false);
});

test("a large photo goes straight to the storage, for a ticket that is not theirs any more", async () => {
  const workId = await withdrawn(), id = `${randomUUID()}_rest`, bytes = new Uint8Array(5_000_000);
  bytes.set(JPEG);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const permit = await post(files, form(workId, id, "leftover", {
    uploadMode: "authorize",
    photoUpload: JSON.stringify({ name: "poza.jpg", contentType: "image/jpeg", size: bytes.length, digest }),
  }));
  assert.equal(permit.status, 200, JSON.stringify(permit));
  await uploadBytesResumable(ref(storage, permit.data.path), bytes, {
    contentType: "image/jpeg", customMetadata: { ownerUid: uid, fileId: id, digest },
  });
  const done = await post(files, form(workId, id, "leftover", { directPhoto: permit.data.path }));
  assert.equal(done.status, 200, JSON.stringify(done));
  assert.equal(await hand(workId, [id]), "ticket");
  const [held]: any[] = Object.values((await db.doc(`lucrari/${workId}`).get()).data()!.phoneLeftovers);
  assert.equal((await (await fetch(held.photos[0].url)).arrayBuffer()).byteLength, bytes.length);
});

test("what is not a photo left on this phone is refused, and nothing is written", async () => {
  const workId = await withdrawn(), other = await withdrawn(), photo = `${randomUUID()}_rest`;
  assert.equal((await upload(workId, `${randomUUID()}_rest`, "leftover", {}, "application/pdf")).status, 400);
  assert.equal((await upload("../users", `${randomUUID()}_rest`)).status, 400);
  // Only from a phone: the site's own address does not know this purpose.
  assert.equal((await upload(workId, `${randomUUID()}_rest`, "leftover", {}, "image/jpeg", await handler(false))).status, 400);
  // A photo sent for another ticket, one never sent, an empty form.
  assert.equal((await upload(other, photo)).status, 200);
  await assert.rejects(() => hand(workId, [photo]), { status: 409 });
  await assert.rejects(() => hand(workId, [`${randomUUID()}_rest`]), { status: 409 });
  await assert.rejects(async () => hand(workId, [], ""), { status: 400 });
  assert.equal((await db.doc(`lucrari/${workId}`).get()).data()!.phoneLeftovers, undefined);
  assert.equal((await rowsOf("work_modifications", "lucrareId", workId)).length, 0);
});

test("without attendance no photo is received", async () => {
  const workId = await withdrawn(), { TechnicianError } = await import("../../lib/technician/errors");
  const allowed = access.requireAccess;
  access.requireAccess = async () => { throw new TechnicianError("Pontează-te pentru a continua.", 403); };
  try {
    assert.equal((await upload(workId, `${randomUUID()}_rest`)).status, 403);
  } finally {
    access.requireAccess = allowed;
  }
});
