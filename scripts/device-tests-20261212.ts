/**
 * User-authorized ADB device test set (12.12.2026), one ticket per scenario of
 * expo-mobile-app/tests/device/SCENARII.md. Same client, technician and document model as
 * scripts/test-tichete-20261209.ts (which mirrors the CRM). Dry run by default.
 *   npx tsx scripts/device-tests-20261212.ts --inspect   read-only summary of the test client
 *   npx tsx scripts/device-tests-20261212.ts             dry run (plan + checks)
 *   npx tsx scripts/device-tests-20261212.ts --apply     create the tickets
 */
import assert from "node:assert/strict";
import { loadEnvConfig } from "@next/env";
import { mkdir, writeFile } from "node:fs/promises";
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { validateWorkEquipmentForCreation } from "../lib/utils/work-equipment-validation";

const run = "device-tests-20261212";
const uid = "h8QLAs0DI7a7qCUKd3BTv0ranfu1";
const clientId = "iqdwDWrk8eeyyZdv3Zn7";
const actorId = "RG9sLP8j00XkIjJ8ZMf63SAbXS32";
const locationId = "id_mj7dbe9g_j0f41tu5";
const contactId = "id_mj7dbe9g_xta4b05b";
const day = "2026-12-12";

const PAID = "Intervenție contra cost", WARRANTY = "Intervenție în garanție", CONTRACT = "Intervenție în contract";
const DELIVERY = "Predare", WORKSHOP = "Pregătire în atelier", REPEAT = "Re-Intervenție";
const REVISION = "Revizie", INSTALLATION = "Instalare";

// [scenario, type, batch]; batch "email" runs last (signing by e-mail).
const plan: [string, string, string][] = [
  ["I1", PAID, "1"], ["I5", CONTRACT, "1"], ["I7", DELIVERY, "1"], ["I9", WORKSHOP, "1"], ["I14", CONTRACT, "1"], ["T5", WARRANTY, "1"],
  ["I4", WARRANTY, "2"], ["I6", CONTRACT, "2"], ["I8", DELIVERY, "2"], ["I12", REPEAT, "2"], ["I13", PAID, "2"],
  ["R1", REVISION, "3"], ["R3A", REVISION, "3"], ["R3B", REVISION, "3"], ["R4", REVISION, "3"], ["R5", REVISION, "3"], ["R6", REVISION, "3"],
  ["N1", INSTALLATION, "4"], ["N3", INSTALLATION, "4"], ["N4", INSTALLATION, "4"], ["N5", INSTALLATION, "4"],
  ["I2", PAID, "email"], ["I3", WARRANTY, "email"], ["I10", WORKSHOP, "email"], ["I11", REPEAT, "email"],
  ["R2", REVISION, "email"], ["N2", INSTALLATION, "email"],
];
const specs = plan.map(([scenario, type, batch]) => ({
  scenario, type, batch,
  id: `${run}-${scenario.toLowerCase()}`,
  description: `TEST ADB ${scenario} — ${type} — 12.12.2026`,
}));
type Spec = (typeof specs)[number];

async function main() {
  loadEnvConfig(process.cwd());
  assert.equal(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, "field-operational-manager");
  assert(!process.env.FIRESTORE_EMULATOR_HOST && !process.env.FIREBASE_AUTH_EMULATOR_HOST);
  const app = initializeApp({ credential: cert({ projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL, privateKey: process.env.FIREBASE_ADMIN_PRIVATE_KEY!.replace(/\\n/g, "\n") }) });
  const db = getFirestore(app);
  try {
    const [cs, us, as] = await db.getAll(db.doc(`clienti/${clientId}`), db.doc(`users/${uid}`), db.doc(`users/${actorId}`));
    const client = cs.data()!, user = us.data()!, actor = as.data()!;
    assert.equal(client.nume, "Client test edit");
    assert.equal(user.email, "mobitoolsro@gmail.com"); assert.equal(user.displayName, "Tehnician"); assert.equal(user.role, "tehnician"); assert.notEqual(user.disabled, true);
    assert.equal(actor.role, "admin");
    const location = client.locatii.find((x: any) => x.id === locationId);
    const contact = location?.persoaneContact.find((x: any) => x.id === contactId);
    assert.equal(location?.nume, "Locatie de test 10"); assert(contact?.email);

    if (process.argv.includes("--status")) {
      // Read-only: what the server holds for the given scenarios (default: all).
      const wanted = process.argv.slice(process.argv.indexOf("--status") + 1).map((x) => x.toUpperCase());
      const chosen = specs.filter((s) => !wanted.length || wanted.includes(s.scenario));
      const snaps = await db.getAll(...chosen.map((s) => db.doc(`lucrari/${s.id}`)));
      const brief = (v: any) => (v === undefined || v === null || v === "" ? undefined : typeof v === "string" ? (v.length > 60 ? `${v.slice(0, 40)}…(${v.length})` : v) : Array.isArray(v) ? `[${v.length}]` : typeof v === "object" ? (v.toDate ? v.toDate().toISOString() : `{${Object.keys(v).slice(0, 8).join(",")}}`) : v);
      for (let i = 0; i < chosen.length; i++) {
        const d: any = snaps[i].data() || {};
        const keys = ["nrLucrare", "statusLucrare", "equipmentVerified", "timpSosire", "timpPlecare", "constatareLaLocatie", "descriereInterventie", "cauzaPrincipalaDefectId", "tehnicianGarantieDecizie", "tehnicianGarantieNuIntraMotiv", "products", "semnaturaTehnician", "semnaturaBeneficiar", "numeBeneficiar", "technicianPaths", "beneficiaryPaths", "beneficiarySignMode", "raportGenerat", "raportDataLocked", "emailSent", "imaginiDefecte", "files", "remoteSignature", "updatedAt"];
        const out: any = {};
        for (const k of keys) { const v = brief(d[k]); if (v !== undefined) out[k] = v; }
        const extra = Object.keys(d).filter((k) => /semn|sign|benef|report|raport|email|photo|imagin/i.test(k) && !keys.includes(k));
        console.log(chosen[i].scenario, JSON.stringify(out), extra.length ? "alte:" + extra.join(",") : "");
        {
          // Remote (e-mail) signing requests for this ticket: status and delivery per stage.
          const reqs = await db.collection("remoteSignatures").where("target.workId", "==", chosen[i].id).get();
          for (const q of reqs.docs) {
            const v: any = q.data();
            const del = Object.fromEntries(Object.entries(v.delivery || {}).map(([k, x]: any) => [k, x?.status]));
            console.log("   semnare e-mail", q.id.slice(0, 8), JSON.stringify({ kind: v.target?.kind, sheet: v.target?.sheetId ? String(v.target.sheetId).slice(0, 8) : undefined, status: v.status, email: v.email, beneficiaryName: v.beneficiaryName || undefined, delivery: del, signedAt: v.signedAt, createdAt: v.createdAt }));
          }
        }
        if (d.tipLucrare === "Instalare") {
          // Daily sheets, the final report and the audit trail, each briefly.
          const flat = (v: any) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, brief(x)]).filter(([, x]) => x !== undefined));
          console.log("   installation", JSON.stringify(flat(d.installation || {})).slice(0, 700));
          const [sheets, completion, audit] = await Promise.all([
            db.collection(`lucrari/${chosen[i].id}/installationSheets`).get(),
            db.doc(`lucrari/${chosen[i].id}/installationCompletion/final`).get(),
            db.collection(`lucrari/${chosen[i].id}/installationAudit`).get(),
          ]);
          for (const sh of sheets.docs) console.log("   fișă zilnică", sh.id, JSON.stringify(flat(sh.data())).slice(0, 900));
          console.log("   PV", completion.exists ? JSON.stringify(flat(completion.data())).slice(0, 900) : "—");
          if (completion.exists) { const snap: any = completion.data()!.documentSnapshot || {}; console.log("   PV conținut", JSON.stringify(Object.fromEntries(Object.entries(snap).map(([k, x]) => [k, typeof x === "string" && x.startsWith("data:") ? `semnătură(${x.length})` : brief(x)])))); }
          const kinds: Record<string, number> = {};
          for (const a of audit.docs) { const k = String(a.data().type || a.data().action || a.data().command || a.id.split("_")[0]); kinds[k] = (kinds[k] || 0) + 1; }
          console.log("   audit", JSON.stringify(kinds));
        }
        if (d.tipLucrare === "Revizie") {
          const revs = await db.collection(`lucrari/${chosen[i].id}/revisions`).get();
          for (const r of revs.docs) {
            const v: any = r.data();
            const answers = JSON.stringify(v).match(/"(Functional|Nefunctional|verified|checked|true)"/g)?.length || 0;
            const sizes = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, JSON.stringify(x ?? null).length]).filter(([, n]) => (n as number) > 2000));
            console.log("   mărimi >2KB", JSON.stringify(sizes), "ticket.checklistVersionId", String(d.revision?.checklistVersionId || "").length);
            console.log("   fișă", r.id, JSON.stringify({ keys: Object.keys(v).slice(0, 14), status: v.status || v.state, obs: v.finalObservations, more: Object.keys(v).slice(14), size: JSON.stringify(v).length, photos: (v.photos || []).length, answers }));
            // Checkpoint notes and ticks inside the sections, whatever their exact shape.
            const notes: string[] = []; const ticks: Record<string, number> = {};
            const walk = (x: any, key = "") => {
              if (Array.isArray(x)) x.forEach((y) => walk(y, key));
              else if (x && typeof x === "object") for (const [k, y] of Object.entries(x)) walk(y, k);
              else if (typeof x === "string" && x.trim() && /obs|observ|note|coment/i.test(key)) notes.push(`${key}=${x}`);
              else if (typeof x === "boolean" || /^(state|status|value|result)$/i.test(key)) ticks[`${key}:${x}`] = (ticks[`${key}:${x}`] || 0) + 1;
            };
            walk(v.sections);
            console.log("   secțiuni: note", JSON.stringify(notes), "valori", JSON.stringify(ticks));
          }
          console.log("   equipmentStatus", JSON.stringify(d.revision?.equipmentStatus), "doneCount", d.revision?.doneCount);
        }
      }
      return;
    }
    if (process.argv.includes("--bundle-size")) {
      // Read-only: how big is the technician's bootstrap bundle, and how much of it is checklistVersionId.
      const { technicianService } = await import("../lib/technician/service");
      const bundle: any = await technicianService(db).bundle(uid);
      const total = JSON.stringify(bundle).length;
      let versions = 0, n = 0;
      for (const w of bundle.works || []) { const v = w?.revision?.checklistVersionId; if (typeof v === "string") { versions += v.length; n++; } }
      const parts = Object.fromEntries(Object.entries(bundle).map(([k, v]) => [k, JSON.stringify(v ?? null).length]));
      console.log(JSON.stringify({ totalBytes: total, works: (bundle.works || []).length, revisionWorksWithVersion: n, checklistVersionIdBytes: versions, share: total ? +(versions / total).toFixed(3) : 0, parts }));
      return;
    }
    if (process.argv.includes("--reports")) {
      // Read-only: the technician's support reports received today (failed / recovered sends).
      const snap = await db.collection("mobileErrorReports").where("uid", "==", uid).get();
      const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))
        .map((r: any) => ({ ref: r.report?.reference, at: r.report?.at, received: r.receivedAt?.toDate?.().toISOString?.() || r.receivedAt, action: r.report?.action, code: r.report?.code, category: r.report?.category, phase: r.report?.phase, work: r.report?.details?.workNumber || r.report?.details?.workId, message: r.report?.message }))
        .filter((r: any) => String(r.received || r.at || "").startsWith(day))
        .sort((a: any, b: any) => String(a.received).localeCompare(String(b.received)));
      for (const r of rows) console.log(JSON.stringify(r));
      console.log(`total azi: ${rows.length}`);
      return;
    }
    if (process.argv.includes("--inspect")) {
      const active = await db.collection("lucrari").where("clientId", "==", clientId).get();
      console.log(JSON.stringify({
        locations: client.locatii.map((l: any) => ({ id: l.id, nume: l.nume, echipamente: (l.echipamente || []).map((e: any) => ({ id: e.id, nume: e.nume, cod: e.cod })), contacte: (l.persoaneContact || []).map((p: any) => ({ id: p.id, nume: p.nume, email: p.email })) })),
        tickets: active.docs.map((d) => ({ id: d.id, nr: d.data().nrLucrare, tip: d.data().tipLucrare, status: d.data().statusLucrare, raport: !!d.data().raportGenerat, eq: d.data().equipmentIds })).sort((a, b) => String(a.nr).localeCompare(String(b.nr))),
      }, null, 2));
      return;
    }

    const primary = location.echipamente.find((e: any) => e.id === "temp-1750700945326-sjco7peop");
    assert.equal(primary?.cod, "asda2123");
    // R1 needs several pieces of equipment: Locatie de test 12 has five.
    const multiLocation = client.locatii.find((x: any) => x.id === "id_mj7dbe9g_vsl70b9e");
    const multiContact = multiLocation?.persoaneContact.find((x: any) => x.id === "id_mj7dbe9g_ujbnb8sr");
    const multiEquipment = ["temp-1747164648789-varct35gq", "temp-1750097199832-8u7e6c2kp"].map((id) => multiLocation?.echipamente.find((e: any) => e.id === id));
    assert.equal(multiLocation?.nume, "Locatie de test 12"); assert(multiContact?.email);
    assert.deepEqual(multiEquipment.map((e: any) => e?.cod), ["abcsd12334", "ds12341412"]);
    const placeFor = (spec: Spec) => spec.scenario === "R1" ? { location: multiLocation, contact: multiContact, eqs: multiEquipment } : { location, contact, eqs: [primary] };
    const original = (await db.collection("lucrari").where("clientId", "==", clientId).where("nrLucrare", "==", "#002480").get()).docs[0];
    assert(original?.data().raportGenerat, "Tichetul original pentru re-intervenție (#002480) trebuie să fie finalizat");

    const sameFixture = (d: any, spec: Spec) => d?.clientId === clientId && d?.descriere === spec.description && d?.tipLucrare === spec.type && d?.createdBy === actorId && d?.tehnicieni?.join() === "Tehnician";
    const refs = specs.map((s) => db.doc(`lucrari/${s.id}`)), existing = await db.getAll(...refs);
    existing.forEach((snap, i) => { if (snap.exists) assert(sameFixture(snap.data(), specs[i]), `Occupied ID: ${snap.id}`); });
    console.log(JSON.stringify({ mode: process.argv.includes("--apply") ? "apply" : "dry-run", client: client.nume, user: user.email, plan: specs.map((s) => `${s.scenario}:${s.type}:${placeFor(s).location.nume}:${placeFor(s).eqs.map((e: any) => e.cod).join("+")}:batch ${s.batch}`), contactEmail: contact.email, original: original.id, existing: existing.filter((s) => s.exists).map((s) => s.id), requested: specs.length }));
    if (!process.argv.includes("--apply")) return;

    const now = new Date().toISOString();
    assert.equal(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Bucharest", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now)), day, "This dated fixture must not schedule a later day accidentally");
    const directory = `/Users/code-with-a/Dev/FOM/test-artifacts/${run}`;
    await mkdir(directory, { recursive: true });
    const counter = db.doc("numarRaport/document-numar-raport"), reservation = db.doc(`logs/${run}`);
    const beforeCounter = (await counter.get()).data();
    await writeFile(`${directory}/before.json`, JSON.stringify({ client: { id: clientId, name: client.nume, locationId }, user: { uid, email: user.email }, counter: beforeCounter, tickets: existing.map((s) => ({ id: s.id, exists: s.exists })) }, null, 2), { mode: 0o600, flag: "wx" }).catch((e: any) => { if (e.code !== "EEXIST") throw e; });
    const numbers = await db.runTransaction(async (tx) => {
      const previous = await tx.get(reservation);
      if (previous.exists) { assert.deepEqual(previous.data()!.workIds, specs.map((s) => s.id)); return previous.data()!.numbers as string[]; }
      const snap = await tx.get(counter), n = Number(snap.data()?.numarRaport || 1);
      assert(Number.isSafeInteger(n) && n > 0);
      const assigned = specs.map((_, i) => `#${String(n + i).padStart(6, "0")}`);
      tx.set(counter, { numarRaport: n + specs.length }, { merge: true });
      tx.create(reservation, { action: "User-authorized ADB device test set, one ticket per scenario", actorId, clientId, uid, numbers: assigned, workIds: specs.map((s) => s.id), createdAt: Timestamp.now() });
      return assigned;
    });
    const settings = (await db.collection("settings").get()).docs.map((d) => ({ ...d.data(), id: d.id }));
    const { installationService } = await import("../lib/installations/service");
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      if (existing[i].exists) { assert.equal(existing[i].data()?.nrLucrare, numbers[i]); continue; }
      const { location: place, contact: person, eqs } = placeFor(spec), eq = eqs[0];
      const common: any = { clientId, locationId: place.id, locationName: place.nume, client: client.nume, locatie: place.nume, contactId: person.id, persoanaContact: person.nume, persoanaContactEmail: person.email, telefon: person.telefon, equipmentIds: eqs.map((e: any) => e.id), tehnicieni: [user.displayName], technicianIds: [uid], tipLucrare: spec.type, statusLucrare: "Atribuită", statusFacturare: "Nefacturat", preluatDispecer: false, echipament: eq.nume, echipamentId: eq.id, echipamentCod: eq.cod, descriere: spec.description, defectReclamat: spec.description, nrLucrare: numbers[i], dataEmiterii: now, dataInterventie: now, createdBy: actorId, createdByName: actor.displayName };
      if (spec.type === REPEAT) Object.assign(common, { lucrareOriginala: original.id, mesajReatribuire: `Re-intervenție de la tichetul ${original.id}`, textReinterventie: `TEST ADB ${spec.scenario} — motiv re-intervenție`, defectReclamatHistory: [original.data().defectReclamat].filter(Boolean) });
      const validation = validateWorkEquipmentForCreation(common); assert(validation.valid, validation.valid ? "" : validation.message);
      if (spec.type === INSTALLATION) {
        await installationService(db).create({ uid: actorId, role: actor.role }, common, spec.id);
        await db.runTransaction(async (tx) => { const snap = await tx.get(refs[i]); assert(sameFixture(snap.data(), spec)); if (snap.data()?.technicianIds?.join() === uid) return; assert(!snap.data()?.installation?.startedEquipmentIds?.length); tx.update(refs[i], { technicianIds: [uid] }); });
      } else {
        if (spec.type === REVISION) Object.assign(common, { echipament: "", echipamentId: "", echipamentCod: "", revision: { checklistVersionId: JSON.stringify(settings), equipmentStatus: Object.fromEntries(eqs.map((e: any) => [e.id, "pending"])), doneCount: 0 } });
        try { await refs[i].create({ ...common, equipmentVerified: false, createdAt: Timestamp.now(), updatedAt: Timestamp.now() }); } catch (e: any) { if (e.code !== 6) throw e; assert(sameFixture((await refs[i].get()).data(), spec)); }
      }
    }
    const after = await db.getAll(...refs);
    after.forEach((snap, i) => { const d = snap.data()!, spec = specs[i]; assert(sameFixture(d, spec)); assert.equal(d.nrLucrare, numbers[i]); assert.equal(d.statusLucrare, "Atribuită"); assert.deepEqual(d.technicianIds, [uid]); assert.equal(d.locationId, placeFor(spec).location.id); assert.deepEqual(d.equipmentIds, placeFor(spec).eqs.map((e: any) => e.id)); assert(!d.timpSosire && !d.timpPlecare && !d.raportGenerat && !d.semnaturaTehnician && !d.semnaturaBeneficiar); if (spec.type === INSTALLATION) { assert.equal(d.installation.schemaVersion, 1); assert.equal(d.installation.startedEquipmentIds.length, 0); } if (spec.type === REVISION) assert(d.revision.checklistVersionId); });
    const { technicianService } = await import("../lib/technician/service");
    const bundle = await technicianService(db).bundle(uid);
    assert(specs.every((s) => bundle.works.find((w: any) => w.id === s.id)), "Toate tichetele trebuie să apară pe telefon");
    const manifest = after.map((snap, i) => ({ id: snap.id, scenario: specs[i].scenario, batch: specs[i].batch, number: snap.data()!.nrLucrare, type: specs[i].type, equipment: snap.data()!.equipmentIds }));
    await writeFile(`${directory}/manifest.json`, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ created: manifest, count: manifest.length, mobileVisible: true }, null, 2));
  } finally { await deleteApp(app); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
