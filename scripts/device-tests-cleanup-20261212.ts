/**
 * User-authorized cleanup (12.12.2026): deletes every ticket of the test client «Client test edit»
 * in production, with its subcollections and the records that exist only for it, so the staged
 * device tests start from an empty client. Inventory only by default.
 *   npx tsx scripts/device-tests-cleanup-20261212.ts           inventory (read-only)
 *   npx tsx scripts/device-tests-cleanup-20261212.ts --apply   local backup, then delete
 *   … --only id1 id2 …   only these tickets (13.12.2026: the W stage); an id whose ticket was already
 *                        deleted still has its subcollections and related records removed
 *
 * Deleted, only when it belongs to one of these tickets:
 *   lucrari/{id} and all its subcollections (revisions, installation sheets, PV, audit, …),
 *   remoteSignatures, mobileEffects, installationTechnicianSessions, scan_issue_requests,
 *   revisionPhotoDeletions, mobileFiles, mobileDrafts saves, the phone notifications
 *   (events, deliveries, heads, schedules) and the uploaded files in Storage.
 * Kept on purpose: logs (plus one «Ștergere lucrare» entry per ticket, as the web writes),
 *   emailEvents, mobileErrorReports, mobileCommands (receipts), attendance, tracking,
 *   invoices, the client with its locations and equipment.
 * Deleting a ticket makes the notification trigger emit «withdrawn» for the technician: those
 * events are removed while they appear (the push sender runs once a minute).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { loadEnvConfig } from "@next/env";
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import {
  getFirestore,
  FieldPath,
  FieldValue,
  Timestamp,
  type DocumentReference,
  type Firestore,
} from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

const clientId = "iqdwDWrk8eeyyZdv3Zn7";
const clientName = "Client test edit";
const techUid = "h8QLAs0DI7a7qCUKd3BTv0ranfu1";
const actorId = "RG9sLP8j00XkIjJ8ZMf63SAbXS32";
const apply = process.argv.includes("--apply");
const only = process.argv.includes("--only")
  ? process.argv.slice(process.argv.indexOf("--only") + 1).filter((x) => !x.startsWith("--"))
  : null;
const digest = (v: string) => createHash("sha256").update(v).digest("hex");
const chunks = <T>(xs: T[], n = 30) =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const plain = (v: any): any =>
  v instanceof Timestamp
    ? { __timestamp: v.toDate().toISOString() }
    : Array.isArray(v)
      ? v.map(plain)
      : v && typeof v === "object" && v.constructor === Object
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]))
        : v && typeof v === "object" && typeof v.path === "string" && v.firestore
          ? { __ref: v.path }
          : v;

type Row = { path: string; data: any };

async function tree(ref: DocumentReference, out: Row[]) {
  for (const sub of await ref.listCollections())
    for (const d of (await sub.get()).docs) {
      out.push({ path: d.ref.path, data: plain(d.data()) });
      await tree(d.ref, out);
    }
}

async function byField(db: Firestore, collection: string, field: string | FieldPath, ids: string[]) {
  const found = new Map<string, Row>();
  for (const part of chunks(ids))
    for (const d of (await db.collection(collection).where(field, "in", part).get()).docs)
      found.set(d.ref.path, { path: d.ref.path, data: plain(d.data()) });
  return [...found.values()];
}

async function main() {
  loadEnvConfig(process.cwd());
  assert.equal(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, "field-operational-manager");
  assert(!process.env.FIRESTORE_EMULATOR_HOST && !process.env.FIREBASE_AUTH_EMULATOR_HOST);
  const app = initializeApp({
    credential: cert({
      projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_ADMIN_PRIVATE_KEY!.replace(/\\n/g, "\n"),
    }),
  });
  const db = getFirestore(app);
  const bucket = getStorage(app).bucket(process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET);
  try {
    const [cs, us, as] = await db.getAll(db.doc(`clienti/${clientId}`), db.doc(`users/${techUid}`), db.doc(`users/${actorId}`));
    assert.equal(cs.data()?.nume, clientName);
    assert.equal(us.data()?.email, "mobitoolsro@gmail.com");
    assert.equal(as.data()?.role, "admin");

    // The tickets: by client id, and by name for any legacy ticket without the id.
    const works = new Map<string, any>();
    for (const q of [
      db.collection("lucrari").where("clientId", "==", clientId),
      db.collection("lucrari").where("client", "==", clientName),
    ])
      for (const d of (await q.get()).docs) works.set(d.id, d.data());
    for (const [id, w] of works)
      assert(w.clientId === clientId || (!w.clientId && w.client === clientName), `Alt client: ${id}`);
    if (only) {
      assert(only.length, "--only: niciun tichet");
      for (const id of [...works.keys()]) if (!only.includes(id)) works.delete(id);
      // Not a ticket of the test client: only acceptable when it no longer exists at all.
      for (const id of only)
        if (!works.has(id)) assert(!(await db.doc(`lucrari/${id}`).get()).exists, `Alt client: ${id}`);
    }
    const ids = only ? [...new Set(only)].sort() : [...works.keys()].sort();
    const idSet = new Set(ids);

    // Everything that will go, with its data, for the backup.
    const ticketRows: Row[] = [];
    for (const id of ids) {
      if (works.has(id)) ticketRows.push({ path: `lucrari/${id}`, data: plain(works.get(id)) });
      await tree(db.doc(`lucrari/${id}`), ticketRows);
    }
    const remote = await byField(db, "remoteSignatures", new FieldPath("target", "workId"), ids);
    const effects = [
      ...(await byField(db, "mobileEffects", "rootWorkId", ids)),
      ...(await byField(db, "mobileEffects", "workId", ids)),
    ];
    const sessions = await byField(db, "installationTechnicianSessions", "workId", ids);
    const scanIssues = [
      ...(await byField(db, "scan_issue_requests", "lucrareId", ids)),
      ...(await byField(db, "scan_issue_requests", "workId", ids)),
    ];
    const photoReceipts = await byField(db, "revisionPhotoDeletions", "workId", ids);
    const drafts = await byField(db, `mobileDrafts/${techUid}/saves`, "workId", ids);
    // Upload records: by ticket, and those of the technician whose path is under one of the tickets.
    const files = new Map<string, Row>();
    for (const r of await byField(db, "mobileFiles", "workId", ids)) files.set(r.path, r);
    for (const d of (
      await db
        .collection("mobileFiles")
        .where(FieldPath.documentId(), ">=", `${techUid}_`)
        .where(FieldPath.documentId(), "<", `${techUid}_`)
        .get()
    ).docs) {
      const p = String(d.data().path || "");
      if (ids.some((id) => p.startsWith(`mobile/${techUid}/${id}/`)))
        files.set(d.ref.path, { path: d.ref.path, data: plain(d.data()) });
    }
    const notificationsOf = async () => {
      const events = await byField(db, "mobileNotifications", "workId", ids);
      // Daily summaries count only when every ticket in them is one of these.
      for (const part of chunks(ids, 10))
        for (const d of (await db.collection("mobileNotifications").where("workIds", "array-contains-any", part).get()).docs) {
          const list: string[] = d.data().workIds || [];
          if (list.length && list.every((x) => idSet.has(x)) && !events.some((e) => e.path === d.ref.path))
            events.push({ path: d.ref.path, data: plain(d.data()) });
        }
      const eventIds = events.map((e) => e.path.split("/")[1]);
      const deliveries = await byField(db, "mobileNotificationDeliveries", "eventId", eventIds);
      const uids = [...new Set([techUid, ...events.map((e) => e.data.uid).filter(Boolean)])];
      const heads: Row[] = [];
      const headRefs = uids.flatMap((uid) => ids.map((id) => db.doc(`mobileNotificationHeads/${digest(`${uid}:${id}`)}`)));
      for (const part of chunks(headRefs, 300))
        for (const h of await db.getAll(...part)) if (h.exists) heads.push({ path: h.ref.path, data: plain(h.data()) });
      const schedules: Row[] = [];
      for (const part of chunks(ids.map((id) => db.doc(`mobileTicketNotificationSchedules/${id}`)), 300))
        for (const s of await db.getAll(...part)) if (s.exists) schedules.push({ path: s.ref.path, data: plain(s.data()) });
      return { events, deliveries, heads, schedules };
    };
    const notes = await notificationsOf();

    // Storage: the tickets' folders, plus files their records point to under the safe roots.
    const safe = (p: string) =>
      ids.some((id) => p.startsWith(`mobile/${techUid}/${id}/`) || p.startsWith(`revisions/${id}/`) || p.startsWith(`installations/${id}/`)) ||
      p.startsWith(`mobile-uploads/${techUid}/`);
    const storage = new Set<string>();
    for (const id of ids)
      for (const prefix of [`mobile/${techUid}/${id}/`, `revisions/${id}/`, `installations/${id}/`]) {
        const [list] = await bucket.getFiles({ prefix });
        for (const f of list) storage.add(f.name);
      }
    const referenced = new Set<string>(),
      unknown = new Set<string>();
    const walk = (v: any) => {
      if (typeof v === "string") {
        if (/^(mobile|mobile-uploads|revisions|installations|lucrari|rapoarte|reports|documents)\/[^\s]+$/.test(v)) (safe(v) ? referenced : unknown).add(v);
      } else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    for (const r of [...ticketRows, ...remote, ...files.values(), ...effects]) walk(r.data);
    for (const p of referenced) {
      const [exists] = await bucket.file(p).exists();
      if (exists) storage.add(p);
    }

    const related = { remote, effects, sessions, scanIssues, photoReceipts, drafts, files: [...files.values()], ...notes };
    const types: Record<string, number> = {};
    for (const w of works.values()) types[`${w.tipLucrare} | ${w.statusLucrare}`] = (types[`${w.tipLucrare} | ${w.statusLucrare}`] || 0) + 1;
    const subs: Record<string, number> = {};
    for (const r of ticketRows.slice(0)) {
      const parts = r.path.split("/");
      if (parts.length > 2) subs[parts.filter((_, i) => i % 2 === 0).slice(1).join("/")] = (subs[parts.filter((_, i) => i % 2 === 0).slice(1).join("/")] || 0) + 1;
    }
    console.log(JSON.stringify({
      mode: apply ? "apply" : "inventory",
      client: clientName,
      tickets: ids.length,
      numbers: [...works.values()].map((w) => w.nrLucrare).sort(),
      alreadyDeleted: ids.filter((id) => !works.has(id)),
      types,
      subcollections: subs,
      related: Object.fromEntries(Object.entries(related).map(([k, v]) => [k, v.length])),
      storageFiles: storage.size,
      unknownStoragePaths: [...unknown],
    }, null, 1));
    if (!apply) return;

    // 1. Backup on this computer (owner-only), before anything is deleted.
    const dir = "/Users/code-with-a/Dev/FOM/test-artifacts/cleanup-20261212";
    await mkdir(dir, { recursive: true });
    const file = `${dir}/backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    await writeFile(file, JSON.stringify({ at: new Date().toISOString(), client: { id: clientId, name: clientName }, ids, tickets: ticketRows, related, storage: [...storage] }, null, 1), { mode: 0o600, flag: "wx" });
    console.log("backup", file);

    // 2. Notifications: removed now and again while the deletions make the trigger emit «withdrawn».
    let removedNotifications = 0;
    const sweep = async () => {
      const n = await notificationsOf();
      const rows = [...n.deliveries, ...n.events, ...n.heads, ...n.schedules];
      for (const part of chunks(rows, 400)) {
        const batch = db.batch();
        for (const r of part) batch.delete(db.doc(r.path));
        await batch.commit();
      }
      removedNotifications += n.events.length;
      return rows.length;
    };
    await sweep();
    let sweeping = true;
    const sweeper = (async () => {
      while (sweeping) {
        await sweep().catch((e) => console.error("sweep", e.message));
        await new Promise((r) => setTimeout(r, 2000));
      }
    })();

    // 3. Records that exist only for these tickets.
    const others = [...remote, ...effects, ...sessions, ...scanIssues, ...photoReceipts, ...drafts, ...files.values()];
    for (const part of chunks(others, 400)) {
      const batch = db.batch();
      for (const r of part) batch.delete(db.doc(r.path));
      await batch.commit();
    }

    // 4. The tickets, each with all its subcollections, and the log entry the web writes.
    const actor = (await db.doc(`users/${actorId}`).get()).data()!;
    for (const id of ids) {
      const w = works.get(id);
      await db.recursiveDelete(db.doc(`lucrari/${id}`));
      // Already deleted earlier (and logged then): only what was left under it went now.
      if (!w) continue;
      await db.collection("logs").add({
        timestamp: FieldValue.serverTimestamp(),
        utilizator: actor.displayName || actor.email || "Administrator",
        utilizatorId: actorId,
        actiune: "Ștergere lucrare",
        detalii: `ID: ${id} — curățare tichete de test (${clientName}), la cererea utilizatorului`,
        tip: "Avertisment",
        categorie: "Lucrări",
        lucrareId: id,
        nrLucrare: w.nrLucrare || "",
        client: w.client || clientName,
        locatie: w.locatie || "",
        entityType: "Lucrare",
        entityId: id,
        actionOutcome: "success",
        before: { tipLucrare: w.tipLucrare || "", statusLucrare: w.statusLucrare || "", client: w.client || "", locatie: w.locatie || "", tehnicieni: w.tehnicieni || [] },
      });
    }

    // 5. Files in Storage.
    let deletedFiles = 0;
    for (const p of storage) {
      await bucket.file(p).delete({ ignoreNotFound: true });
      deletedFiles++;
    }

    // 6. The trigger runs after each deletion: keep sweeping for a while, then once more.
    await new Promise((r) => setTimeout(r, 150000));
    sweeping = false;
    await sweeper;
    await sweep();

    // By id and by name: the same ticket is counted once.
    const leftIds = new Set<string>();
    for (const q of [db.collection("lucrari").where("clientId", "==", clientId), db.collection("lucrari").where("client", "==", clientName)])
      for (const d of (await q.get()).docs) leftIds.add(d.id);
    const left = leftIds.size;
    const { technicianService } = await import("../lib/technician/service");
    const bundle: any = await technicianService(db).bundle(techUid);
    const visible = (bundle.works || []).filter((x: any) => idSet.has(x.id)).length;
    const remaining = (await db.getAll(...ids.map((id) => db.doc(`lucrari/${id}`)))).filter((d) => d.exists).length;
    console.log(JSON.stringify({ deletedTickets: works.size, alreadyDeleted: ids.length - works.size, deletedRecords: others.length, removedNotifications, deletedFiles, ticketsLeft: left, deletedStillThere: remaining, stillOnPhoneBundle: visible }, null, 1));
  } finally {
    await deleteApp(app);
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
