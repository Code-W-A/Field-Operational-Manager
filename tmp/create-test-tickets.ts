/**
 * Tichete de test pentru "Client test edit" + tehnicianul mobitoolsro@gmail.com:
 * 2 Instalare, 2 Revizie, 1 din fiecare alt tip. Fără --apply doar citește și arată planul.
 * Nu trimite e-mailuri. Modelat după scripts/manual-mobile-fixtures-20261105.ts.
 *
 *   npx tsx tmp/create-test-tickets.ts
 *   npx tsx tmp/create-test-tickets.ts --apply
 */
import assert from "node:assert/strict";
import { loadEnvConfig } from "@next/env";
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { validateWorkEquipmentForCreation } from "../lib/utils/work-equipment-validation";

const clientId = "iqdwDWrk8eeyyZdv3Zn7";
const uid = "h8QLAs0DI7a7qCUKd3BTv0ranfu1";
const actorId = "RG9sLP8j00XkIjJ8ZMf63SAbXS32";

async function main() {
  loadEnvConfig(process.cwd());
  assert.equal(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, "field-operational-manager");
  assert(!process.env.FIRESTORE_EMULATOR_HOST, "Emulator activ");
  const apply = process.argv.includes("--apply");
  const app = initializeApp({
    credential: cert({
      projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_ADMIN_PRIVATE_KEY!.replace(/\\n/g, "\n"),
    }),
  });
  const db = getFirestore(app);
  try {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Bucharest" }).format(new Date());
    const run = `test-manual-mobile-${day.replaceAll("-", "")}`;
    const [cs, us, as] = await db.getAll(db.doc(`clienti/${clientId}`), db.doc(`users/${uid}`), db.doc(`users/${actorId}`));
    const client = cs.data()!, user = us.data()!, actor = as.data()!;
    assert.equal(client.nume, "Client test edit");
    assert.equal(user.email, "mobitoolsro@gmail.com");
    assert.equal(user.role, "tehnician");
    assert.notEqual(user.disabled, true);
    assert.equal(actor.role, "admin");

    const works = (await db.collection("lucrari").where("clientId", "==", clientId).get()).docs.map((d) => ({ id: d.id, ...d.data() }) as any);
    const open = works.filter((w) => !w.id.startsWith(run) && !["Finalizat", "Arhivată", "Anulată"].includes(w.statusLucrare));
    const isBusy = (e: any) => open.some((w) => w.echipamentId === e.id || (w.equipmentIds || []).includes(e.id));

    const contracts = (await db.collection("contracts").where("clientId", "==", clientId).get()).docs.map((d) => ({ id: d.id, ...d.data() }) as any);
    const contract = contracts.find((c) => !["suspendat", "suspended"].includes(String(c.status || "").toLowerCase()));

    // Locația cu cele mai multe echipamente fără tichete deschise.
    const usable = (client.locatii || []).filter((l: any) => l.echipamente?.some((e: any) => e.id && e.cod) && l.persoaneContact?.length);
    usable.sort((a: any, b: any) => b.echipamente.filter((e: any) => !isBusy(e)).length - a.echipamente.filter((e: any) => !isBusy(e)).length);
    const contractLocation = contract && usable.find((l: any) => [contract.locationId, contract.locationName, contract.locatie].some((v) => v && (v === l.id || v === l.nume)));
    const location = contractLocation || usable[0];
    assert(location, "Nicio locație cu echipamente și persoană de contact");
    const contact = location.persoaneContact[0];
    const pool = location.echipamente.filter((e: any) => e.id && e.cod).sort((a: any, b: any) => Number(isBusy(a)) - Number(isBusy(b)));
    let cursor = 0;
    const take = (count: number) => Array.from({ length: Math.min(count, pool.length) }, () => pool[cursor++ % pool.length]);

    const specs = [
      { key: "installation-1", type: "Instalare", count: 1 },
      { key: "installation-2", type: "Instalare", count: 2 },
      { key: "revision-1", type: "Revizie", count: 2 },
      { key: "revision-2", type: "Revizie", count: 3 },
      { key: "delivery", type: "Predare", count: 1 },
      { key: "warranty", type: "Intervenție în garanție", count: 1 },
      { key: "paid", type: "Intervenție contra cost", count: 1 },
      { key: "contract", type: "Intervenție în contract", count: 1 },
      { key: "workshop", type: "Pregătire în atelier", count: 1 },
      { key: "repeat", type: "Re-Intervenție", count: 1 },
    ].map((s, i) => ({ ...s, id: `${run}-${s.key}`, equipment: take(s.count), description: `TEST MOBIL — ${s.type} ${i + 1} — ${day}` }));

    const original = works.find((w) => w.statusLucrare === "Finalizat" && w.tipLucrare !== "Instalare" && w.tipLucrare !== "Revizie");
    console.log(`MOD: ${apply ? "CREARE" : "doar citire"} | locație: ${location.nume} | contact: ${contact.nume}`);
    console.log(`Contract: ${contract ? `${contract.number || contract.name} (${contract.id})` : "NU EXISTĂ — tichetul în contract va fi fără contract"}`);
    console.log(`Re-Intervenție din: ${original ? original.nrLucrare : "niciun tichet finalizat (fără legătură)"}`);
    for (const s of specs) console.log(`  ${s.type.padEnd(26)} ${s.equipment.map((e: any) => `${e.nume} [${e.cod}]${isBusy(e) ? " (are deja tichet deschis)" : ""}`).join(", ")}`);
    if (!apply) return console.log("\nNimic scris. Pentru creare: npx tsx tmp/create-test-tickets.ts --apply");

    const refs = specs.map((s) => db.doc(`lucrari/${s.id}`));
    const existing = await db.getAll(...refs);
    const counter = db.doc("numarRaport/document-numar-raport"), reservation = db.doc(`logs/${run}`);
    const numbers = await db.runTransaction(async (tx) => {
      const previous = await tx.get(reservation);
      if (previous.exists) {
        assert.deepEqual(previous.data()!.workIds, specs.map((s) => s.id));
        return previous.data()!.numbers as string[];
      }
      const n = Number((await tx.get(counter)).data()?.numarRaport || 1);
      assert(Number.isSafeInteger(n) && n > 0);
      const assigned = specs.map((_, i) => `#${String(n + i).padStart(6, "0")}`);
      tx.set(counter, { numarRaport: n + specs.length }, { merge: true });
      tx.create(reservation, { action: "Set de test, tichete manuale", actorId, clientId, uid, numbers: assigned, workIds: specs.map((s) => s.id), createdAt: Timestamp.now() });
      return assigned;
    });
    const settings = (await db.collection("settings").get()).docs.map((d) => ({ ...d.data(), id: d.id }));
    const { installationService } = await import("../lib/installations/service");
    const now = new Date().toISOString();

    for (const [i, spec] of specs.entries()) {
      if (existing[i].exists) { console.log(`există deja ${numbers[i]} ${spec.type}`); continue; }
      const first = spec.equipment[0];
      const equipmentIds = spec.equipment.map((e: any) => e.id);
      const common: any = {
        clientId, locationId: location.id, locationName: location.nume, client: client.nume, locatie: location.nume,
        contactId: contact.id, persoanaContact: contact.nume, persoanaContactEmail: contact.email || "", telefon: contact.telefon || "",
        persoaneContact: location.persoaneContact,
        equipmentIds, tehnicieni: [user.displayName], technicianIds: [uid],
        tipLucrare: spec.type, statusLucrare: "Atribuită", statusFacturare: "Nefacturat", preluatDispecer: false,
        echipament: first.nume, echipamentId: first.id, echipamentCod: first.cod,
        descriere: spec.description, defectReclamat: spec.description,
        nrLucrare: numbers[i], dataEmiterii: now, dataInterventie: now,
        createdBy: actorId, createdByName: actor.displayName,
      };
      if (spec.type === "Intervenție în contract" && contract) Object.assign(common, { contract: contract.id, contractNumber: contract.number || "" });
      if (spec.type === "Re-Intervenție" && original) Object.assign(common, { lucrareOriginala: original.id, mesajReatribuire: `Re-intervenție de la tichetul ${original.id}` });
      const validation = validateWorkEquipmentForCreation(common);
      assert(validation.valid, validation.valid ? "" : validation.message);

      if (spec.type === "Instalare") {
        await installationService(db).create({ uid: actorId, role: actor.role }, common, spec.id);
        await refs[i].update({ technicianIds: [uid] });
      } else {
        if (spec.type === "Revizie")
          Object.assign(common, {
            echipament: "", echipamentId: "", echipamentCod: "",
            revision: { checklistVersionId: JSON.stringify(settings), equipmentStatus: Object.fromEntries(equipmentIds.map((id: string) => [id, "pending"])), doneCount: 0 },
          });
        await refs[i].create({ ...common, equipmentVerified: false, createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
      }
      console.log(`creat ${numbers[i]} ${spec.type}`);
    }

    console.log("\nCoduri QR de scanat:");
    for (const [i, s] of specs.entries()) console.log(`  ${numbers[i]} ${s.type}: ${s.equipment.map((e: any) => e.cod).join(", ")}`);
  } finally {
    await deleteApp(app);
  }
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; });
