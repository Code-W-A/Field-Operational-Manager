import { getStorage } from "firebase-admin/storage";
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { Firestore } from "firebase-admin/firestore";
import {
  renderRevisionOperationsPDF,
  renderRevisionEquipmentPDF,
} from "@/lib/pdf/revision-render";
import { renderServiceReport } from "@/lib/pdf/service-report";
import { renderInstallationPdf } from "@/lib/pdf/installation-render";
import { installationService } from "@/lib/installations/service";
import { documentFileName } from "@/lib/work-documents/document-file-name";
import { ticketNumber } from "@/lib/work-documents/document-number";
import { technicianService, TechnicianError } from "./service";
import { assigned, revisionEquipmentIds, type Actor } from "@/packages/fom-domain";
import { withDocumentClientSnapshot } from "@/lib/work-documents/document-client-snapshot";
export const bucket = () => getStorage().bucket(process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET);
export async function servicePdf(db: Firestore, work: any) {
  const frozen = withDocumentClientSnapshot(
    { ...work, ...work.raportSnapshot },
    work.raportSnapshot?.clientSnapshot,
  );
  const doc = await renderServiceReport(frozen, {
    logo: `data:image/png;base64,${(await readFile(path.join(process.cwd(), "public/nrglogo.png"))).toString("base64")}`,
    readOnly: true,
    image: async (url) => {
      // Canonical images must resolve to this Firebase bucket; arbitrary URLs are never fetched server-side.
      const u = new URL(url),
        match = u.pathname.match(/\/o\/(.+)$/);
      if (
        u.hostname !== "firebasestorage.googleapis.com" &&
        !(
          process.env.FIREBASE_STORAGE_EMULATOR_HOST &&
          u.host === process.env.FIREBASE_STORAGE_EMULATOR_HOST
        )
      )
        throw new TechnicianError("Sursa fotografiei nu este permisă.");
      const filePath = match ? decodeURIComponent(match[1]) : "";
      if (!filePath) throw new TechnicianError("Fotografie invalidă.");
      const [bytes] = await bucket().file(filePath).download();
      return `data:image/jpeg;base64,${(await sharp(bytes).resize({ width: 1000, height: 1000, fit: "inside", withoutEnlargement: true }).jpeg().toBuffer()).toString("base64")}`;
    },
    revisions: async () =>
      work.mobileRevisionSnapshot ||
      work.raportSnapshot?.mobileRevisionSnapshot ||
      (
        await db
          .collection("lucrari")
          .doc(work.id)
          .collection("revisions")
          .get()
      ).docs.map((d) => ({ id: d.id, ...d.data() })),
  });
  return Buffer.from(doc.output("arraybuffer"));
}
/** A ticket's document, as downloaded on the phone, with the name it is found by. */
export async function workDocument(
  db: Firestore,
  a: Actor,
  workId: string,
  sheetId?: string,
  revision?: string,
  historyCode?: string,
): Promise<{ bytes: Buffer; filename: string }> {
  if (!/^[\w-]{1,160}$/.test(workId))
    throw new TechnicianError("Identificator invalid.");
  const snap = await db.collection("lucrari").doc(workId).get(),
    w = { ...snap.data(), id: snap.id } as any;
  if (
    !snap.exists ||
    !(
      assigned(w, a) ||
      (historyCode && w.echipamentCod === historyCode && w.raportGenerat)
    )
  )
    throw new TechnicianError("Document inaccesibil.", 403);
  const number = ticketNumber(w);
  if (w.installation?.schemaVersion === 1) {
    const list = await installationService(db).list(
      a,
      workId,
      undefined,
      sheetId,
    );
    const sheet = list.sheets.find((s: any) => s.id === sheetId);
    const snapshot = sheetId
      ? sheet?.documentSnapshot
      : list.completion?.documentSnapshot;
    if (!snapshot)
      throw new TechnicianError("Documentul nu este încă semnat.", 409);
    const doc = await renderInstallationPdf(
      snapshot,
      workId,
      sheetId,
      async (photo) =>
        new Uint8Array((await bucket().file(photo.path).download())[0]),
      {
        logoDataUrl: `data:image/png;base64,${(await readFile(path.join(process.cwd(), "public/nrglogo.png"))).toString("base64")}`,
      },
    );
    return {
      bytes: Buffer.from(doc.output("arraybuffer")),
      filename: sheetId
        ? documentFileName("Fisa montaj", number, sheet?.workDate)
        : documentFileName("Proces verbal instalare", number),
    };
  }
  if (revision && w.tipLucrare === "Revizie")
    return {
      bytes: await revisionPdf(db, w, revision === "all" ? undefined : revision, a.role === "tehnician"),
      filename: revision === "all"
        ? documentFileName("Fise operatiuni", number)
        : await revisionSheetFileName(db, w, number, revision),
    };
  if (!w.raportGenerat)
    throw new TechnicianError("Raportul nu este încă generat.", 409);
  return {
    bytes: await servicePdf(db, w),
    filename: documentFileName("Raport", number),
  };
}

/** One ticket has many sheets: each is found by its place in the ticket and by its equipment, as on the site. */
async function revisionSheetFileName(db: Firestore, work: any, number: string, equipmentId: string) {
  const place = revisionEquipmentIds(work).indexOf(equipmentId) + 1;
  const sheet = (await db.collection("lucrari").doc(work.id).collection("revisions").doc(equipmentId).get()).data();
  // The name travels in an HTTP header, which takes no diacritics.
  const equipment = String(sheet?.equipmentName || "").normalize("NFD").replace(/[^\x20-\x7e]/g, "");
  return documentFileName("Fisa revizie", place && number ? `${number}-${place}` : number, equipment);
}

export async function revisionPdf(
  db: Firestore,
  work: any,
  equipmentId?: string,
  hideEquipmentIdentity = false,
) {
  const frozen = withDocumentClientSnapshot(
    { ...work, ...work.raportSnapshot },
    work.raportSnapshot?.clientSnapshot,
  );
  const revisions =
    work.raportSnapshot?.mobileRevisionSnapshot ||
    work.mobileRevisionSnapshot ||
    (
      await db.collection("lucrari").doc(work.id).collection("revisions").get()
    ).docs.map((d) => ({ id: d.id, ...d.data() }));
  const logo = `data:image/png;base64,${(await readFile(path.join(process.cwd(), "public/nrglogo.png"))).toString("base64")}`;
  const blob = equipmentId
    ? await renderRevisionEquipmentPDF(
        work.id,
        equipmentId,
        frozen,
        revisions.find((r: any) => r.id === equipmentId),
        null,
        logo,
        { hideEquipmentIdentity },
      )
    : await renderRevisionOperationsPDF(work.id, frozen, revisions, null, logo, { hideEquipmentIdentity });
  return Buffer.from(await blob.arrayBuffer());
}
