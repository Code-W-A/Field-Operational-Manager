/**
 * Etapa Revizie a testelor ADB (12.12.2026), autorizată de utilizator: doar „Client test edit”
 * și „Tehnician” (producție). Tichetele se creează ca din dialogul web „Adaugă tichet” (fără
 * metadate `revision`, date „dd.MM.yyyy HH:mm”, status „Atribuită”, jurnal „Creare lucrare”).
 * Variante: `page` = vechea pagină /lucrari/new (versiunea checklistului ~400 KB), `auto` =
 * generarea programată („auto”, Listată), atribuită apoi de dispecer.
 *   --create RV01 RV02 ...         creează tichetele lipsă (idempotent)
 *   --status [RV01 ...]            serverul: tichet, fișe, comenzi pe acțiune (dubluri), efecte, erori
 *   --emails show|backup|empty|restore   D1: e-mailurile clientului de test, golite pe durata etapei
 *   --dispatch RVxx add|remove|unassign|reassign|cancel|delete|partial|touch   ca web-ul
 *   --other-phone RVxx [equipmentId]     aceeași fișă trimisă „de pe alt telefon” (același tehnician)
 *   --attendance                   doar citire: pontajul activ al tehnicianului
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { loadEnvConfig } from "@next/env";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import { getFirestore, FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";

const run = "device-tests-rv-20261212";
const uid = "h8QLAs0DI7a7qCUKd3BTv0ranfu1";
const clientId = "iqdwDWrk8eeyyZdv3Zn7";
const actorId = "RG9sLP8j00XkIjJ8ZMf63SAbXS32";
const L10 = "id_mj7dbe9g_j0f41tu5", C10 = "id_mj7dbe9g_xta4b05b";
const L12 = "id_mj7dbe9g_vsl70b9e", C12 = "id_mj7dbe9g_ujbnb8sr";
const ASDA = "temp-1750700945326-sjco7peop";
const dir = `/Users/code-with-a/Dev/FOM/test-artifacts/${run}`;

type Spec = { loc: string; contact: string; eqs: string[] | "all" | number; variant?: "dialog" | "page" | "auto"; what: string };
const specs: Record<string, Spec> = {
  RV01: { loc: L10, contact: C10, eqs: [ASDA], what: "ON flux complet, semnez acum" },
  RV02: { loc: L12, contact: C12, eqs: "all", what: "ON 5 echipamente, ordine, parțial, Mai târziu, finalizare" },
  RV03: { loc: L10, contact: C10, eqs: [ASDA], what: "OFFLINE de la A la Z, oprire forțată, pornire la rece" },
  RV04: { loc: L12, contact: C12, eqs: 2, what: "Trimite fișele (N), raport mai târziu" },
  RV05: { loc: L12, contact: C12, eqs: 3, what: "rețeaua cade între fișe" },
  RV06: { loc: L10, contact: C10, eqs: [ASDA], what: "rețeaua cade la raport" },
  RV07: { loc: L10, contact: C10, eqs: [ASDA], what: "modific fișa după semnare" },
  RV08: { loc: L10, contact: C10, eqs: [ASDA], what: "validări" },
  RV09: { loc: L10, contact: C10, eqs: [ASDA], what: "QR greșit / altă locație / gol" },
  RV11: { loc: L12, contact: C12, eqs: 2, what: "dispecerul adaugă/scoate echipament" },
  RV12: { loc: L10, contact: C10, eqs: [ASDA], what: "dispecerul scoate tehnicianul cu fișe locale" },
  RV12B: { loc: L10, contact: C10, eqs: [ASDA], what: "dispecerul anulează cu fișe locale" },
  RV13: { loc: L10, contact: C10, eqs: [ASDA], what: "ștearsă pe server cu fișe locale" },
  RV14: { loc: L10, contact: C10, eqs: [ASDA], what: "aceeași fișă de pe alt telefon" },
  RV15: { loc: L10, contact: C10, eqs: [ASDA], variant: "page", what: "checklistVersionId mare (pagina veche)" },
  RV16: { loc: L10, contact: C10, eqs: [ASDA], what: "Mai târziu, repornire, semnare ulterioară" },
  RV17: { loc: L10, contact: C10, eqs: [ASDA], variant: "auto", what: "generată automat (auto), atribuită" },
  RV18: { loc: L12, contact: C12, eqs: 2, what: "finalizare parțială din web cu fișă locală" },
  // 13.12.2026: tichete retrase/anulate/șterse de dispecer → datele de pe telefon se șterg la prima listă descărcată.
  W1: { loc: L10, contact: C10, eqs: [ASDA], what: "anulat de dispecer cu fișă locală (ștergere de pe telefon)" },
  W2: { loc: L10, contact: C10, eqs: [ASDA], what: "tehnician scos cu fișă locală, apoi dat înapoi" },
  W3: { loc: L10, contact: C10, eqs: [ASDA], what: "șters pe server cu fișă locală" },
  W4: { loc: L10, contact: C10, eqs: [ASDA], what: "martor: rămâne pe listă cu fișa locală" },
  W5: { loc: L12, contact: C12, eqs: 2, what: "fișe trimise cu Trimite fișele; alt tichet retras în paralel" },
  W6: { loc: L10, contact: C10, eqs: [ASDA], what: "anulat cât ecranul fișei e deschis" },
  W7: { loc: L10, contact: C10, eqs: [ASDA], what: "anulat, apoi „Trimite fișele” (mesaj clar)" },
  W8: { loc: L10, contact: C10, eqs: [ASDA], what: "tehnician scos, apoi raport semnat „Finalizează” (mesaj clar)" },
};
const idOf = (k: string) => `${run}-${k.toLowerCase()}`;
const pad = (n: number) => String(n).padStart(2, "0");
const roDate = (d: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Bucharest", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
};

function brief(v: any): any {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "string") return v.startsWith("data:") ? `img(${v.length})` : v.length > 70 ? `${v.slice(0, 50)}…(${v.length})` : v;
  if (Array.isArray(v)) return `[${v.length}]`;
  if (typeof v === "object") return v.toDate ? v.toDate().toISOString() : `{${Object.keys(v).slice(0, 8).join(",")}}`;
  return v;
}

async function activeSession(db: Firestore) {
  const s = await db.collection("attendance").where("userId", "==", uid).get();
  const a = s.docs.find((d) => d.data().status === "active" && !d.data().sessionEnd);
  return a ? { id: a.id, start: a.data().sessionStart } : null;
}

async function main() {
  loadEnvConfig(process.cwd());
  assert.equal(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, "field-operational-manager");
  assert(!process.env.FIRESTORE_EMULATOR_HOST && !process.env.FIREBASE_AUTH_EMULATOR_HOST);
  const app = initializeApp({ credential: cert({ projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL, privateKey: process.env.FIREBASE_ADMIN_PRIVATE_KEY!.replace(/\\n/g, "\n") }) });
  const db = getFirestore(app);
  const argv = process.argv.slice(2);
  const after = (flag: string) => argv.slice(argv.indexOf(flag) + 1).filter((x) => !x.startsWith("--"));
  try {
    const [cs, us, as] = await db.getAll(db.doc(`clienti/${clientId}`), db.doc(`users/${uid}`), db.doc(`users/${actorId}`));
    const client = cs.data()!, user = us.data()!, actor = as.data()!;
    assert.equal(client.nume, "Client test edit");
    assert.equal(user.email, "mobitoolsro@gmail.com"); assert.equal(user.displayName, "Tehnician"); assert.equal(user.role, "tehnician");
    assert.equal(actor.role, "admin");
    await mkdir(dir, { recursive: true });

    if (argv.includes("--attendance")) {
      // Read-only: is the technician's attendance active (needed for the list download)?
      console.log(JSON.stringify({ active: await activeSession(db) }));
      return;
    }

    if (argv.includes("--emails")) {
      // D1: no report e-mail may leave during the stage. Only the e-mail fields change; restored from the backup.
      const mode = after("--emails")[0] || "show";
      const file = `${dir}/client-emails-backup.json`;
      const pick = (c: any) => ({
        email: c.email ?? null,
        persoaneContact: (c.persoaneContact || []).map((p: any) => ({ id: p.id ?? null, email: p.email ?? null })),
        locatii: (c.locatii || []).map((l: any) => ({ id: l.id, email: l.email ?? null, persoaneContact: (l.persoaneContact || []).map((p: any) => ({ id: p.id ?? null, email: p.email ?? null })) })),
      });
      const mask = (e: any) => (e ? String(e).replace(/^(.{3}).*(@.*)$/, "$1…$2") : e);
      const count = (c: any) => { const p = pick(c); return [p.email, ...p.persoaneContact.map((x: any) => x.email), ...p.locatii.flatMap((l: any) => [l.email, ...l.persoaneContact.map((x: any) => x.email)])].filter(Boolean); };
      if (mode === "show") { console.log(JSON.stringify({ nonEmpty: count(client).length, sample: count(client).slice(0, 4).map(mask) })); return; }
      if (mode === "backup" || mode === "empty") {
        const existing = await readFile(file, "utf8").catch(() => "");
        if (!existing) await writeFile(file, JSON.stringify({ at: new Date().toISOString(), clientId, emails: pick(client) }, null, 2), { mode: 0o600, flag: "wx" });
        const saved = JSON.parse(await readFile(file, "utf8"));
        assert.equal(saved.clientId, clientId);
        console.log(JSON.stringify({ backup: file, nonEmptyInBackup: count(saved.emails).length }));
        if (mode === "backup") return;
        await db.runTransaction(async (tx) => {
          const c = (await tx.get(db.doc(`clienti/${clientId}`))).data()!;
          tx.update(db.doc(`clienti/${clientId}`), {
            email: "",
            persoaneContact: (c.persoaneContact || []).map((p: any) => ({ ...p, email: "" })),
            locatii: (c.locatii || []).map((l: any) => ({ ...l, email: "", persoaneContact: (l.persoaneContact || []).map((p: any) => ({ ...p, email: "" })) })),
          });
        });
        const now = (await db.doc(`clienti/${clientId}`).get()).data()!;
        console.log(JSON.stringify({ emptied: true, nonEmptyNow: count(now).length }));
        return;
      }
      if (mode === "restore") {
        const saved = JSON.parse(await readFile(file, "utf8"));
        assert.equal(saved.clientId, clientId);
        const b = saved.emails;
        await db.runTransaction(async (tx) => {
          const c = (await tx.get(db.doc(`clienti/${clientId}`))).data()!;
          // An e-mail absent before the stage (null in the backup) is removed again, not left as "".
          const withEmail = (value: any, email: any) => {
            const { email: _emptied, ...rest } = value;
            return email === null ? rest : { ...rest, email };
          };
          const contacts = (list: any[], old: any[]) => (list || []).map((p: any, i: number) => {
            const o = old.find((x: any) => x.id && x.id === p.id) ?? old[i];
            return o ? withEmail(p, o.email) : p;
          });
          tx.update(db.doc(`clienti/${clientId}`), {
            email: b.email !== null ? b.email : FieldValue.delete(),
            persoaneContact: contacts(c.persoaneContact, b.persoaneContact),
            locatii: (c.locatii || []).map((l: any) => {
              const o = b.locatii.find((x: any) => x.id === l.id);
              if (!o) return l;
              return { ...withEmail(l, o.email), persoaneContact: contacts(l.persoaneContact, o.persoaneContact) };
            }),
          });
        });
        const now = (await db.doc(`clienti/${clientId}`).get()).data()!;
        assert.deepEqual(pick(now), b, "E-mailurile refăcute trebuie să fie identice cu backupul");
        console.log(JSON.stringify({ restored: true, nonEmptyNow: count(now).length }));
        return;
      }
      throw new Error(`--emails ${mode}?`);
    }

    const locOf = (id: string) => client.locatii.find((l: any) => l.id === id);
    const eqsOf = (s: Spec) => {
      const all = (locOf(s.loc)?.echipamente || []) as any[];
      if (s.eqs === "all") return all;
      if (typeof s.eqs === "number") return all.slice(0, s.eqs);
      return s.eqs.map((id) => all.find((e) => e.id === id));
    };

    if (argv.includes("--create")) {
      const wanted = after("--create").map((x) => x.toUpperCase());
      assert(wanted.length && wanted.every((k) => specs[k]), "Scenarii necunoscute");
      const settings = (await db.collection("settings").get()).docs.map((d) => ({ ...d.data(), id: d.id }));
      const counter = db.doc("numarRaport/document-numar-raport");
      for (const k of wanted) {
        const s = specs[k], ref = db.doc(`lucrari/${idOf(k)}`);
        const loc = locOf(s.loc), person = (loc?.persoaneContact || []).find((p: any) => p.id === s.contact), eqs = eqsOf(s);
        assert(loc && person && eqs.length && eqs.every(Boolean), `${k}: locație/contact/echipamente`);
        const now = new Date();
        const variant = s.variant || "dialog";
        const work: any = {
          dataEmiterii: variant === "page" ? now.toISOString() : roDate(now),
          dataInterventie: variant === "page" ? now.toISOString() : roDate(now),
          tipLucrare: "Revizie", tehnicieni: variant === "auto" ? [] : [user.displayName],
          client: client.nume, clientId, locatie: loc.nume, locationId: loc.id, locationName: loc.nume,
          contactId: person.id, persoanaContact: person.nume, persoanaContactEmail: person.email || "", telefon: person.telefon || "",
          descriere: `TEST ADB ${k} — Revizie — ${s.what}`, defectReclamat: "",
          statusLucrare: variant === "auto" ? "Listată" : "Atribuită", statusFacturare: "Nefacturat",
          contract: "", contractNumber: "", contractType: "",
          equipmentIds: eqs.map((e: any) => e.id),
          createdBy: actorId, createdByName: actor.displayName || actor.email,
          createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        };
        if (variant === "page") work.revision = { checklistVersionId: JSON.stringify(settings), equipmentStatus: Object.fromEntries(eqs.map((e: any) => [e.id, "pending"])), doneCount: 0 };
        if (variant === "auto") work.revision = { checklistVersionId: "auto", equipmentStatus: Object.fromEntries(eqs.map((e: any) => [e.id, "pending"])), doneCount: 0 };
        const nr = await db.runTransaction(async (tx) => {
          const [existing, c] = await Promise.all([tx.get(ref), tx.get(counter)]);
          if (existing.exists) { assert.equal(existing.data()!.clientId, clientId); return existing.data()!.nrLucrare as string; }
          const n = Number(c.data()?.numarRaport || 1); assert(Number.isSafeInteger(n) && n > 0);
          tx.update(counter, { numarRaport: n + 1 });
          const nrLucrare = `#${String(n).padStart(6, "0")}`;
          tx.create(ref, { ...work, nrLucrare });
          tx.create(db.collection("logs").doc(), {
            timestamp: FieldValue.serverTimestamp(), utilizator: work.createdByName, utilizatorId: actorId, actiune: "Creare lucrare",
            detalii: `ID: ${ref.id}; client: ${client.nume}; tip: Revizie; dataInterventie: ${work.dataInterventie}`, tip: "Informație", categorie: "Lucrări",
            lucrareId: ref.id, nrLucrare, client: client.nume, locatie: loc.nume, entityType: "Lucrare", entityId: ref.id, actionOutcome: "success",
            after: { tipLucrare: "Revizie", statusLucrare: work.statusLucrare, statusFacturare: "Nefacturat", tehnicieni: work.tehnicieni, dataInterventie: work.dataInterventie, client: client.nume, locatie: loc.nume },
          });
          return nrLucrare;
        });
        if (variant === "auto") {
          // The dispatcher assigns the generated revision (web edit: technicians → „Atribuită”).
          await ref.update({ tehnicieni: [user.displayName], statusLucrare: "Atribuită", updatedAt: FieldValue.serverTimestamp(), notificationRead: false, notificationReadBy: [] });
        }
        console.log(`${k} ${nr} ${ref.id} ${loc.nume} ${eqs.map((e: any) => `${e.cod}`).join(",")} ${variant}`);
      }
      return;
    }

    if (argv.includes("--dispatch")) {
      const [k, op] = after("--dispatch"); const s = specs[k?.toUpperCase()]; assert(s && op, "--dispatch RVxx op");
      const ref = db.doc(`lucrari/${idOf(k)}`), w = (await ref.get()).data()!; assert.equal(w.clientId, clientId);
      const { remoteSignatureContentChanged } = await import("../packages/fom-domain/remote-signatures");
      const by = actor.displayName || "Dispecer";
      // updateLucrare: updatedAt + unread notification, epoch when signed content changes; handleUpdate recomputes the status.
      const webUpdate = async (patch: any) => {
        if (remoteSignatureContentChanged(w, patch)) patch.remoteSignatureEpoch = FieldValue.increment(1);
        await ref.update({ ...patch, updatedAt: FieldValue.serverTimestamp(), notificationRead: false, notificationReadBy: [] });
      };
      const status = (tech: string[]) => ["Finalizat", "Arhivată", "Fără semnătură", "Anulat"].includes(w.statusLucrare) ? w.statusLucrare : tech.length ? "Atribuită" : "Listată";
      const all = (locOf(s.loc)?.echipamente || []).map((e: any) => e.id);
      if (op === "add") { const extra = all.find((id: string) => !w.equipmentIds.includes(id)); assert(extra); await webUpdate({ equipmentIds: [...w.equipmentIds, extra], statusLucrare: status(w.tehnicieni) }); console.log("adăugat", extra); }
      else if (op === "remove") { const ids = after("--dispatch").slice(2); const drop = ids[0] || w.equipmentIds[w.equipmentIds.length - 1]; await webUpdate({ equipmentIds: w.equipmentIds.filter((x: string) => x !== drop), statusLucrare: status(w.tehnicieni) }); console.log("scos", drop); }
      else if (op === "unassign") await webUpdate({ tehnicieni: [], statusLucrare: status([]) });
      else if (op === "reassign") await webUpdate({ tehnicieni: [user.displayName], statusLucrare: status([user.displayName]) });
      else if (op === "touch") await webUpdate({ descriere: `${w.descriere} (modificat de dispecer)`, statusLucrare: status(w.tehnicieni) });
      else if (op === "cancel") await webUpdate({ statusLucrare: "Arhivată", archivedAt: FieldValue.serverTimestamp(), archivedBy: by, anulat: true, motivAnulare: "TEST ADB anulare de dispecer", anulatAt: FieldValue.serverTimestamp(), anulatDe: by, anulatDeId: actorId });
      else if (op === "partial") {
        const st = w.revision?.equipmentStatus || {}, done = w.equipmentIds.filter((id: string) => st[id] === "done"), rest = w.equipmentIds.filter((id: string) => st[id] !== "done");
        assert(done.length && rest.length, "finalizare parțială: cel puțin una gata și una rămasă");
        await webUpdate({ statusLucrare: "Finalizat", equipmentIds: done, "revision.equipmentStatus": Object.fromEntries(done.map((id: string) => [id, "done"])), mesajReatribuire: "Revizie finalizată parțial – echipamentele rămase vor fi replanificate" });
        const created = await db.collection("lucrari").add({ client: w.client, clientId: w.clientId, persoanaContact: w.persoanaContact, telefon: w.telefon, dataEmiterii: w.dataEmiterii, dataInterventie: w.dataInterventie, tipLucrare: "Revizie", locatie: w.locatie, locationId: w.locationId, descriere: w.descriere, statusLucrare: "Amânată", statusFacturare: "Nefacturat", tehnicieni: [], equipmentIds: rest, revision: { equipmentStatus: {} }, lucrareOriginala: ref.id, mesajReatribuire: `Replanificare echipamente rămase (${rest.length}) din revizie parțială`, createdBy: actorId, createdByName: by, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
        console.log("tichet nou pentru rest", created.id, rest);
      } else if (op === "delete") {
        await ref.delete();
        await db.collection("logs").add({ timestamp: FieldValue.serverTimestamp(), utilizator: "Sistem", utilizatorId: "system", actiune: "Ștergere lucrare", detalii: `ID: ${ref.id}`, tip: "Avertisment", categorie: "Lucrări", lucrareId: ref.id, nrLucrare: w.nrLucrare, client: w.client, locatie: w.locatie, entityType: "Lucrare", entityId: ref.id, actionOutcome: "success", before: { tipLucrare: w.tipLucrare, statusLucrare: w.statusLucrare, statusFacturare: w.statusFacturare, client: w.client, locatie: w.locatie, tehnicieni: w.tehnicieni } });
      } else throw new Error(`op ${op}?`);
      const now = (await ref.get()).data();
      console.log(JSON.stringify({ op, exists: !!now, status: now?.statusLucrare, tehnicieni: now?.tehnicieni, equipmentIds: now?.equipmentIds }));
      return;
    }

    if (argv.includes("--other-phone")) {
      // The same technician on a second phone: `verify` when the server has no scan yet, then a final sheet.
      const [k, eqArg] = after("--other-phone"); const s = specs[k?.toUpperCase()]; assert(s);
      const workId = idOf(k), session = await activeSession(db); assert(session, "Pontaj activ necesar");
      const { technicianService } = await import("../lib/technician/service");
      const { checklistFromSettings } = await import("../packages/fom-domain");
      const svc = technicianService(db);
      const bundle: any = await svc.bundle(uid);
      const w = bundle.works.find((x: any) => x.id === workId); assert(w, "tichetul nu e în pachetul tehnicianului");
      const eq = (w.mobileEquipment || []).find((e: any) => e.id === (eqArg || w.equipmentIds[0])); assert(eq?.rootId, "echipament/rootId");
      const settings = (await db.collection("settings").get()).docs.map((d) => ({ ...d.data(), id: d.id }));
      const existing = (await db.doc(`lucrari/${workId}/revisions/${eq.id}`).get()).data();
      const base = existing?.sections?.length ? existing.sections : checklistFromSettings(settings, eq.rootId);
      const sections = base.map((sec: any, si: number) => ({ ...sec, items: sec.items.map((it: any, ii: number) => ({ ...it, state: si === 0 && ii === 0 ? "nefunctional" : "functional", obs: si === 0 && ii === 0 ? "ALT TELEFON: defect găsit" : it.obs || "" })) }));
      const at = new Date().toISOString();
      // Same optimistic version as the phone: the ticket's current version.
      let version = w.mobileVersion;
      const envelope = { entityId: workId, occurredAt: at, attendanceId: session.id };
      const times = (await db.doc(`lucrari/${workId}`).get()).data()?.revisionEquipmentTimes?.[eq.id];
      if (!times?.verifiedAt && !times?.startIso) {
        const v: any = await svc.command(uid, { ...envelope, baseVersion: version, mutationId: randomUUID(), action: "verify", payload: { equipmentId: eq.id, code: eq.code || eq.cod, qrRaw: eq.code || eq.cod } } as any, "mobile");
        version = v.version; console.log("verify alt telefon", JSON.stringify({ version }));
      }
      const res: any = await svc.command(uid, { ...envelope, baseVersion: version, occurredAt: new Date().toISOString(), mutationId: randomUUID(), action: "revision.save", payload: { equipmentId: eq.id, draft: false, sections, finalObservations: "ALT TELEFON: observații generale", photos: [] } } as any, "mobile");
      console.log("revision.save alt telefon", JSON.stringify({ status: res?.work?.revision?.equipmentStatus, version: res?.version }));
      return;
    }

    // --status (default)
    const wanted = (argv.includes("--status") ? after("--status") : []).map((x) => x.toUpperCase());
    const keys = (wanted.length ? wanted : Object.keys(specs)).filter((k) => specs[k]);
    const snaps = await db.getAll(...keys.map((k) => db.doc(`lucrari/${idOf(k)}`)));
    const receipts = (await db.collection("mobileCommands").where("uid", "==", uid).get()).docs
      .filter((d) => (d.data().createdAt?.toDate?.() || new Date(0)) >= new Date("2026-12-12T15:00:00Z"));
    const logs = new Map((await db.getAll(...(receipts.length ? receipts.map((r) => db.doc(`logs/mobile_${r.id}`)) : [db.doc("logs/__none")]))).map((l) => [l.id.replace(/^mobile_/, ""), l.data()?.actiune]));
    const effects = (await db.collection("mobileEffects").where("uid", "==", uid).get()).docs.map((d) => d.data());
    const reports = (await db.collection("mobileErrorReports").where("uid", "==", uid).get()).docs.map((d) => d.data() as any)
      .filter((r) => String(r.receivedAt?.toDate?.().toISOString?.() || r.report?.at || "") >= "2026-12-12T15:00");
    for (let i = 0; i < keys.length; i++) {
      const d: any = snaps[i].data();
      if (!d) { console.log(keys[i], "— nu există pe server"); continue; }
      const out: any = {};
      for (const f of ["nrLucrare", "statusLucrare", "tehnicieni", "equipmentIds", "timpSosire", "timpPlecare", "durataInterventie", "cauzaPrincipalaDefect", "products", "semnaturaTehnician", "semnaturaBeneficiar", "numeTehnician", "numeBeneficiar", "raportGenerat", "raportDataLocked", "statusFinalizareInterventie", "mobileRevisionSnapshot", "remoteSignatureEpoch", "anulat"]) { const v = brief(d[f]); if (v !== undefined) out[f] = v; }
      out.eqStatus = d.revision?.equipmentStatus; out.cv = d.revision?.checklistVersionId ? String(d.revision.checklistVersionId).length : undefined;
      out.times = Object.fromEntries(Object.entries(d.revisionEquipmentTimes || {}).map(([k, t]: any) => [k.slice(-6), [t.verifiedAt || t.startIso, t.endIso, t.durationText].map((x) => (x ? String(x).slice(11, 19) : "-")).join("→")]));
      console.log(keys[i], JSON.stringify(out));
      const revs = await db.collection(`lucrari/${idOf(keys[i])}/revisions`).get();
      for (const r of revs.docs) {
        const v: any = r.data();
        const items = (v.sections || []).flatMap((s: any) => s.items || []);
        console.log("   fișă", r.id.slice(-6), JSON.stringify({ state: v.overallState, completedAt: brief(v.completedAt), items: items.length, nefunc: items.filter((x: any) => x.state === "nefunctional").length, unset: items.filter((x: any) => !x.state).length, manual: items.filter((x: any) => String(x.id).startsWith("manual-")).length, notes: items.filter((x: any) => x.obs).map((x: any) => String(x.obs).slice(0, 30)), obs: brief(v.finalObservations), photos: (v.photos || []).length, epoch: v.remoteSignatureEpoch, dur: v.durationText }));
      }
      const mine = receipts.filter((r) => r.data().result?.id === idOf(keys[i]) || r.data().result?.work?.id === idOf(keys[i]));
      const byAction: Record<string, number> = {};
      for (const r of mine) { const a = logs.get(r.id) || "?"; byAction[a] = (byAction[a] || 0) + 1; }
      const eff = effects.filter((e) => e.workId === idOf(keys[i])).map((e) => `${e.action}:${e.status}${e.error ? `(${String(e.error).slice(0, 60)})` : ""}`);
      const err = reports.filter((r) => JSON.stringify(r.report?.details || {}).includes(idOf(keys[i])) || (d.nrLucrare && JSON.stringify(r.report || {}).includes(d.nrLucrare))).map((r) => `${r.report?.action}:${r.report?.code || r.report?.category}:${String(r.report?.message || "").slice(0, 60)}`);
      console.log("   comenzi", JSON.stringify(byAction), "efecte", JSON.stringify(eff), err.length ? `erori ${JSON.stringify(err)}` : "");
    }
  } finally { await deleteApp(app); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
