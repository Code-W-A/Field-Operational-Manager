/**
 * One-time backfill (18.12.2026): installation tickets picked up by a dispatcher before
 * `installation.releasedTechnicians` existed have `tehnicieni: []`, so the intervention history
 * shows no technician. The names are in the pickup audit (`releasedTechnicians`); this copies
 * their union onto the ticket. Only adds the field; never touches tehnicieni or anything else.
 *   npx tsx scripts/backfill-installation-released-technicians.ts           dry run (read-only)
 *   npx tsx scripts/backfill-installation-released-technicians.ts --apply   write
 */
import assert from "node:assert/strict";
import { loadEnvConfig } from "@next/env";
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const apply = process.argv.includes("--apply");

async function main() {
  loadEnvConfig(process.cwd());
  assert.equal(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, "field-operational-manager");
  assert(!process.env.FIRESTORE_EMULATOR_HOST);
  const app = initializeApp({
    credential: cert({
      projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_ADMIN_PRIVATE_KEY!.replace(/\\n/g, "\n"),
    }),
  });
  const db = getFirestore(app);
  try {
    const works = await db.collection("lucrari").where("installation.schemaVersion", "==", 1).get();
    const plan: Array<{ id: string; nr: string; status: string; names: string[] }> = [];
    for (const doc of works.docs) {
      const w = doc.data();
      const pickups = await doc.ref.collection("installationAudit").where("action", "==", "pickup").get();
      const names = [
        ...new Set(
          pickups.docs.flatMap((a) =>
            (Array.isArray(a.data().releasedTechnicians) ? a.data().releasedTechnicians : [])
              .map((n: unknown) => String(n || "").trim())
              .filter(Boolean),
          ),
        ),
      ];
      const existing: string[] = Array.isArray(w.installation?.releasedTechnicians) ? w.installation.releasedTechnicians : [];
      const missing = names.filter((n) => !existing.includes(n));
      if (missing.length) plan.push({ id: doc.id, nr: String(w.nrLucrare || ""), status: String(w.statusLucrare || ""), names: missing });
    }
    console.log(JSON.stringify({ installations: works.size, toUpdate: plan.length, plan }, null, 1));
    if (!apply) return;
    for (const p of plan)
      await db.doc(`lucrari/${p.id}`).update({ "installation.releasedTechnicians": FieldValue.arrayUnion(...p.names) });
    console.log(JSON.stringify({ updated: plan.length }));
  } finally {
    await deleteApp(app);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
