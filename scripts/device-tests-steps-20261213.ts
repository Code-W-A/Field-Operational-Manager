/**
 * ADB stage «Flux în pași comuni» (13.12.2026), authorized by the user: only «Client test edit» and
 * «Tehnician» (production). Tickets as the web «Adaugă tichet» dialog, status «Atribuită».
 *   --apply                          create the missing stage tickets (idempotent)
 *   --reintervention KEY ORIGINAL    re-intervention from a finalized ticket, with the web's fields (D3)
 *   --dispatch DOCID touch|unassign|reassign|cancel|delete   dispatcher actions, as the web writes them
 *   --status DOCID…                  server state: fields, commands per action (duplicates), effects, errors
 */
import assert from "node:assert/strict";
import { loadEnvConfig } from "@next/env";
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const run = "device-tests-steps-20261213";
const uid = "h8QLAs0DI7a7qCUKd3BTv0ranfu1";
const clientId = "iqdwDWrk8eeyyZdv3Zn7";
const actorId = "RG9sLP8j00XkIjJ8ZMf63SAbXS32";
const L10 = "id_mj7dbe9g_j0f41tu5", C10 = "id_mj7dbe9g_xta4b05b", ASDA = "temp-1750700945326-sjco7peop";
const PAID = "Intervenție contra cost", WARRANTY = "Intervenție în garanție", WORKSHOP = "Pregătire în atelier", REPEAT = "Re-Intervenție";
const specs: Record<string, { type: string; what: string }> = {
  CC1: { type: PAID, what: "ON flux complet, validări, produse, poze, semnez acum" },
  CC2: { type: PAID, what: "OFFLINE după QR, oprire forțată, pornire la rece offline" },
  CC3: { type: PAID, what: "QR greșit/gol/offline, a doua intervenție în lucru" },
  GA1: { type: WARRANTY, what: "nu intră fără motiv, Mai târziu, repornire, semnare" },
  GA2: { type: WARRANTY, what: "rețeaua cade de două ori, decizia după oprire forțată, schimb decizia după semnare" },
  AT1: { type: WORKSHOP, what: "dublu-tap, navigare, revenire în pas după repornire" },
  AT2: { type: WORKSHOP, what: "rețea instabilă cu poze și produse" },
  AT3: { type: WORKSHOP, what: "dispecerul anulează tichetul deschis" },
  CT1: { type: "Intervenție în contract", what: "rețeaua cade exact la Finalizează" },
  CT2: { type: "Intervenție în contract", what: "dispecerul modifică tichetul cât lucrez offline cu semnături locale" },
  PR4: { type: "Predare", what: "dispecerul retrage tichetul cu ciornă locală, apoi îl dă înapoi" },
  CT3: { type: "Intervenție în contract", what: "dispecerul schimbă defectul reclamat (conținut semnat) cât semnăturile sunt doar locale" },
  PR5: { type: "Predare", what: "rețeaua cade exact la Mai târziu" },
  CC4: { type: PAID, what: "mod avion exact la Finalizează (cădere reală, nu firewall)" },
  // Verificarea corecturilor (OTA 01a270ce): căutare, semnături, tichet închis, semnal blocat.
  V1: { type: PAID, what: "regresie: Mai târziu păstrează semnăturile, schimbare nesemnată de dispecer, Finalizează" },
  V2: { type: "Intervenție în contract", what: "dispecerul schimbă defectul după semnare: semnăturile se șterg cu mesaj" },
  V3: { type: WORKSHOP, what: "dispecerul anulează: Tichet închis, fără Încearcă din nou" },
  V4: { type: "Predare", what: "dispecerul șterge: Tichet indisponibil, fără Încearcă din nou" },
  V5: { type: WARRANTY, what: "conexiune blocată la Finalizează: dialogul în ~40 s" },
  V6: { type: WORKSHOP, what: "dispecerul anulează (refacut cu capturi): ce vede tehnicianul" },
  V7: { type: PAID, what: "conexiune blocată la Finalizează după OTA 01a270ed: Semnal prea slab" },
};
const idOf = (k: string) => `${run}-${k.toLowerCase()}`;
const roDate = (d: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Bucharest", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
};
const brief = (v: any): any => {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "string") return v.startsWith("data:") ? `img(${v.length})` : v.length > 80 ? `${v.slice(0, 60)}…(${v.length})` : v;
  if (Array.isArray(v)) return v.length && v.length <= 4 && v.every((x) => typeof x !== "object") ? v : `[${v.length}]`;
  if (typeof v === "object") return v.toDate ? v.toDate().toISOString() : `{${Object.keys(v).slice(0, 10).join(",")}}`;
  return v;
};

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
    const loc = client.locatii.find((l: any) => l.id === L10), person = loc.persoaneContact.find((p: any) => p.id === C10), eq = loc.echipamente.find((e: any) => e.id === ASDA);
    assert(loc && person && eq?.cod === "asda2123");
    const counter = db.doc("numarRaport/document-numar-raport");
    const ours = (w: any, id: string) => { assert(w, `${id}: nu există`); assert.equal(w.clientId, clientId); assert(id.startsWith("device-tests-"), "doar tichete de test"); };

    const create = async (id: string, work: any) => {
      const ref = db.doc(`lucrari/${id}`);
      return db.runTransaction(async (tx) => {
        const [existing, c] = await Promise.all([tx.get(ref), tx.get(counter)]);
        if (existing.exists) { assert.equal(existing.data()!.clientId, clientId); return existing.data()!.nrLucrare as string; }
        const n = Number(c.data()?.numarRaport || 1); assert(Number.isSafeInteger(n) && n > 0);
        tx.update(counter, { numarRaport: n + 1 });
        const nrLucrare = `#${String(n).padStart(6, "0")}`;
        tx.create(ref, { ...work, nrLucrare });
        tx.create(db.collection("logs").doc(), {
          timestamp: FieldValue.serverTimestamp(), utilizator: work.createdByName, utilizatorId: actorId, actiune: "Creare lucrare",
          detalii: `ID: ${id}; client: ${client.nume}; tip: ${work.tipLucrare}; dataInterventie: ${work.dataInterventie}`, tip: "Informație", categorie: "Lucrări",
          lucrareId: id, nrLucrare, client: client.nume, locatie: loc.nume, entityType: "Lucrare", entityId: id, actionOutcome: "success",
          after: { tipLucrare: work.tipLucrare, statusLucrare: work.statusLucrare, statusFacturare: "Nefacturat", tehnicieni: work.tehnicieni, dataInterventie: work.dataInterventie, client: client.nume, locatie: loc.nume },
        });
        return nrLucrare;
      });
    };
    const base = (type: string, descriere: string) => {
      const now = roDate(new Date());
      return {
        dataEmiterii: now, dataInterventie: now, tipLucrare: type, tehnicieni: [user.displayName], technicianIds: [uid],
        client: client.nume, clientId, locatie: loc.nume, locationId: loc.id, locationName: loc.nume,
        contactId: person.id, persoanaContact: person.nume, persoanaContactEmail: person.email || "", telefon: person.telefon || "",
        echipament: eq.nume, echipamentId: eq.id, echipamentCod: eq.cod, equipmentIds: [eq.id], equipmentVerified: false,
        descriere, defectReclamat: descriere, statusLucrare: "Atribuită", statusFacturare: "Nefacturat", preluatDispecer: false,
        contract: "", contractNumber: "", contractType: "",
        createdBy: actorId, createdByName: actor.displayName || actor.email,
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      };
    };

    if (argv.includes("--apply")) {
      // --only CT3 PR5: create just these (a ticket deleted by a test must not come back).
      const only = argv.includes("--only") ? after("--only").map((k) => k.toUpperCase()) : null;
      for (const [k, s] of Object.entries(specs)) {
        if (only && !only.includes(k)) continue;
        const nr = await create(idOf(k), base(s.type, `TEST ADB ${k} — ${s.type} — ${s.what}`));
        console.log(k, nr, idOf(k), s.type);
      }
      const { technicianService } = await import("../lib/technician/service");
      const bundle: any = await technicianService(db).bundle(uid);
      console.log("pe telefon:", Object.keys(specs).filter((k) => !only || only.includes(k)).every((k) => bundle.works.some((w: any) => w.id === idOf(k))));
      return;
    }

    if (argv.includes("--reintervention")) {
      // The web prefills from the original (no defect copied, history appended) and the dispatcher assigns.
      const [key, originalId] = after("--reintervention");
      assert(/^RI\d+$/i.test(key || "") && originalId, "--reintervention RIn ORIGINAL_DOCID");
      const o = (await db.doc(`lucrari/${originalId}`).get()).data()!; ours(o, originalId);
      assert(o.raportGenerat || o.statusLucrare === "Finalizat", "originalul trebuie finalizat");
      const defect = `TEST ADB ${key.toUpperCase()} — defect nou la re-intervenție`;
      const work = {
        ...base(REPEAT, `TEST ADB ${key.toUpperCase()} — Re-Intervenție din ${o.nrLucrare}`), defectReclamat: defect,
        lucrareOriginala: originalId, mesajReatribuire: `Re-intervenție pentru: ${o.nrLucrare} (${o.tipLucrare})`,
        textReinterventie: `TEST ADB ${key.toUpperCase()}: motivul re-intervenției`,
        defectReclamatHistory: [...(Array.isArray(o.defectReclamatHistory) ? o.defectReclamatHistory : []).filter(Boolean), ...(o.defectReclamat ? [String(o.defectReclamat)] : [])],
      };
      const id = `${run}-${key.toLowerCase()}`;
      console.log(key.toUpperCase(), await create(id, work), id, "din", o.nrLucrare);
      return;
    }

    if (argv.includes("--dispatch")) {
      const [id, op] = after("--dispatch");
      const ref = db.doc(`lucrari/${id}`), w = (await ref.get()).data()!; ours(w, id);
      const { remoteSignatureContentChanged } = await import("../packages/fom-domain/remote-signatures");
      const by = actor.displayName || "Dispecer";
      const webUpdate = async (patch: any) => {
        if (remoteSignatureContentChanged(w, patch)) patch.remoteSignatureEpoch = FieldValue.increment(1);
        await ref.update({ ...patch, updatedAt: FieldValue.serverTimestamp(), notificationRead: false, notificationReadBy: [] });
      };
      const status = (tech: string[]) => ["Finalizat", "Arhivată", "Fără semnătură", "Anulat", "În lucru"].includes(w.statusLucrare) ? w.statusLucrare : tech.length ? "Atribuită" : "Listată";
      if (op === "touch") await webUpdate({ descriere: `${w.descriere} (modificat de dispecer)`, statusLucrare: status(w.tehnicieni) });
      else if (op === "defect") await webUpdate({ defectReclamat: `${w.defectReclamat} (modificat de dispecer)`, statusLucrare: status(w.tehnicieni) });
      else if (op === "unassign") await webUpdate({ tehnicieni: [], technicianIds: [], statusLucrare: status([]) === "În lucru" ? "Listată" : status([]) });
      else if (op === "reassign") await webUpdate({ tehnicieni: [user.displayName], technicianIds: [uid], statusLucrare: status([user.displayName]) });
      else if (op === "cancel") await webUpdate({ statusLucrare: "Arhivată", archivedAt: FieldValue.serverTimestamp(), archivedBy: by, anulat: true, motivAnulare: "TEST ADB anulare de dispecer", anulatAt: FieldValue.serverTimestamp(), anulatDe: by, anulatDeId: actorId });
      else if (op === "delete") {
        await ref.delete();
        await db.collection("logs").add({ timestamp: FieldValue.serverTimestamp(), utilizator: "Sistem", utilizatorId: "system", actiune: "Ștergere lucrare", detalii: `ID: ${ref.id}`, tip: "Avertisment", categorie: "Lucrări", lucrareId: ref.id, nrLucrare: w.nrLucrare, client: w.client, locatie: w.locatie, entityType: "Lucrare", entityId: ref.id, actionOutcome: "success", before: { tipLucrare: w.tipLucrare, statusLucrare: w.statusLucrare, statusFacturare: w.statusFacturare, client: w.client, locatie: w.locatie, tehnicieni: w.tehnicieni } });
      } else throw new Error(`op ${op}?`);
      const now = (await ref.get()).data();
      console.log(JSON.stringify({ op, exists: !!now, status: now?.statusLucrare, tehnicieni: now?.tehnicieni }));
      return;
    }

    // --status DOCID… (read-only)
    const ids = after("--status");
    assert(ids.length, "--status DOCID…");
    const since = new Date("2026-12-13T14:00:00Z");
    const receipts = (await db.collection("mobileCommands").where("uid", "==", uid).get()).docs.filter((d) => (d.data().createdAt?.toDate?.() || new Date(0)) >= since);
    const logs = new Map((await db.getAll(...(receipts.length ? receipts.map((r) => db.doc(`logs/mobile_${r.id}`)) : [db.doc("logs/__none")]))).map((l) => [l.id.replace(/^mobile_/, ""), l.data()?.actiune]));
    const effects = (await db.collection("mobileEffects").where("uid", "==", uid).get()).docs.map((d) => d.data());
    const reports = (await db.collection("mobileErrorReports").where("uid", "==", uid).get()).docs.map((d) => d.data() as any).filter((r) => String(r.receivedAt?.toDate?.().toISOString?.() || r.report?.at || "") >= since.toISOString());
    const skip = new Set(["client", "clientId", "locatie", "locationId", "locationName", "contactId", "persoanaContact", "persoanaContactEmail", "telefon", "echipament", "echipamentId", "echipamentCod", "createdBy", "createdByName", "createdAt", "dataEmiterii", "contract", "contractNumber", "contractType", "preluatDispecer", "statusFacturare", "notificationRead", "notificationReadBy", "technicianIds"]);
    for (const id of ids) {
      const snap = await db.doc(`lucrari/${id}`).get();
      if (!snap.exists) { console.log(id, "— nu există pe server"); continue; }
      const d: any = snap.data();
      const out: any = {};
      for (const [k, v] of Object.entries(d).sort()) if (!skip.has(k)) { const b = brief(v); if (b !== undefined) out[k] = b; }
      console.log(id, JSON.stringify(out));
      if (Array.isArray(d.products) && d.products.length) console.log("   produse", JSON.stringify(d.products.map((p: any) => ({ n: p.name ?? p.denumire, q: p.quantity ?? p.cantitate, pr: p.price ?? p.pret, t: p.total }))));
      const mine = receipts.filter((r) => [r.data().result?.id, r.data().result?.work?.id, r.data().entityId, r.data().workId].includes(id));
      const byAction: Record<string, number> = {};
      for (const r of mine) { const a = logs.get(r.id) || r.data().action || "?"; byAction[a] = (byAction[a] || 0) + 1; }
      const eff = effects.filter((e) => e.workId === id || e.rootWorkId === id).map((e) => `${e.action || e.kind}:${e.status}${e.error ? `(${String(e.error).slice(0, 60)})` : ""}`);
      const err = reports.filter((r) => JSON.stringify(r.report || {}).includes(id) || (d.nrLucrare && JSON.stringify(r.report || {}).includes(d.nrLucrare))).map((r) => `${r.report?.action}:${r.report?.code || r.report?.category}:${String(r.report?.message || "").slice(0, 70)}`);
      console.log("   comenzi", JSON.stringify(byAction), "efecte", JSON.stringify(eff), err.length ? `erori ${JSON.stringify(err)}` : "");
    }
  } finally { await deleteApp(app); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
