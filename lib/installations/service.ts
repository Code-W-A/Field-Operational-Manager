import { remoteSignatureContentChanged } from "@/packages/fom-domain/remote-signatures";
import { prepareLocationEvent, locationEventReceipt, locationCommandFingerprint } from "../tracking/location-event";
import { validateOfflineStop } from "@/lib/mobile/offline-stop";
import { prepareOfflineWork } from "@/lib/mobile/offline-work";
import { versionOf, type Command } from "@/packages/fom-domain";
import { startInstallationTime, stopInstallationTime } from "@/packages/fom-domain/installation";
import {
  FieldValue,
  Timestamp,
  type Firestore,
  type Transaction,
  type DocumentReference,
  type QuerySnapshot,
} from "firebase-admin/firestore";
import { resolveTicketLocation } from "@/firebase-functions/src/client-ticket-sync";
import { installationDeliveryId, installationDeliveryResult } from "./delivery";
import { resolveDocumentClientSnapshot } from "@/lib/work-documents/document-client-snapshot";
import { installationManagementKeys, type InstallationManagementInput } from "./management";
import { installationArchiveReasons, installationArchiveSettings } from "./archive";
import { installationPickupReason, installationPickupState } from "./pickup";
import {
  listInstallationComments,
  prepareInstallationComment,
  prepareInstallationCommentAssignment,
  readInstallationSheetComments,
} from "./comments";
import type { ArchiveRulesConfig } from "@/lib/utils/archive-validation";
import {
  isInstallationV1,
  installationCommentMaxLength,
  type InstallationEquipment,
  type InstallationSheet,
  type InstallationDocument,
} from "@/types/installation";
import {
  pendingSignatureMessage,
  sheetParticipants,
  visibleSheet,
} from "./team";
import {
  check,
  fields,
  identifier,
  signatures,
  text,
  verifyQr,
  workDate,
} from "./validation";

export type InstallationActor = { uid: string; role: string };
type RecordData = Record<string, any>;
const managers = ["admin", "dispecer"];
const closedStatuses = ["Finalizat", "Arhivată", "Anulat"];
const editableKeys = [
  "client",
  "clientId",
  "locationId",
  "locationName",
  "contactId",
  "clientInfo",
  "locatie",
  "persoanaContact",
  "persoanaContactEmail",
  "telefon",
  "dataEmiterii",
  "dataInterventie",
  "tehnicieni",
  "descriere",
  "defectReclamat",
  "contract",
  "contractNumber",
  "contractType",
  "statusFacturare",
  "customFields",
];
const copyKeys = (input: RecordData, keys: string[]) =>
  Object.fromEntries(
    keys.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]),
  );

/** All business transitions use a single Firestore transaction; injected DB permits isolated emulator tests. */
export function installationService(db: Firestore) {
  const workRef = (id: string) => db.collection("lucrari").doc(identifier(id));
  const sheetsRef = (id: string) =>
    workRef(id).collection("installationSheets");
  const sessionRef = (uid: string) =>
    db.collection("installationTechnicianSessions").doc(identifier(uid));
  const completionRef = (root: string) =>
    workRef(root).collection("installationCompletion").doc("final");

  async function withSheetComments(actor: InstallationActor, workId: string, sheet: InstallationSheet, rootId?: string) {
    if (actor.role !== "tehnician" || !sheet.hasInstallationComments || sheet.state !== "draft" ||
        !sheetParticipants(sheet).some((member) => member.uid === actor.uid && member.active)) return sheet;
    try {
      const root = rootId || (await workRef(workId).get()).data()?.installation?.rootWorkId;
      if (!root) return sheet;
      const installationComments = await readInstallationSheetComments(workRef(root), sheetsRef(workId).doc(sheet.id));
      return { ...sheet, installationComments };
    } catch (error) {
      console.warn("Nu s-au putut încărca cerințele fișei de instalare.", { workId, sheetId: sheet.id, error });
      return sheet;
    }
  }

  async function pickupState(workId: string, work: RecordData, tx?: Transaction, existingSheets?: QuerySnapshot) {
    const reason = installationPickupReason(work as any);
    if (reason) return { eligible: false, reason };
    if (work.installation.closedReason === "completed") {
      const ref = completionRef(work.installation.rootWorkId);
      const completion = await (tx ? tx.get(ref) : ref.get());
      if (!completion.exists) return { eligible: false, reason: "Procesul-verbal de terminare nu este disponibil." };
    }
    const snapshot = existingSheets || await (tx ? tx.get(sheetsRef(workId)) : sheetsRef(workId).get());
    const sheets = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }) as InstallationSheet);
    const needsAudit = work.installation.closedReason !== "completed"
      && !sheets.some(s => s.signedAssignmentVersion === (work.installation.assignmentVersion || 0))
      && sheets.some(s => s.signedAssignmentVersion === undefined);
    const audits = needsAudit
      ? await (tx ? tx.get(workRef(workId).collection("installationAudit")) : workRef(workId).collection("installationAudit").get())
      : null;
    return installationPickupState(work as any, sheets, audits?.docs.map(doc => doc.data()) || []);
  }

  async function archiveReasons(workId: string, work: RecordData, tx?: Transaction) {
    const settingKeys = Object.keys(installationArchiveSettings) as (keyof ArchiveRulesConfig)[];
    const refs = settingKeys.map(key => db.collection("predefinedSettings").doc(installationArchiveSettings[key]));
    const openQuery = sheetsRef(workId).where("state", "in", ["draft", "awaiting_signature"]).limit(1);
    const sessionQuery = db.collection("installationTechnicianSessions").where("workId", "==", workId).limit(1);
    const completion = completionRef(work.installation.rootWorkId);
    const [settings, document, sheets, sessions] = await Promise.all([
      tx ? tx.getAll(...refs) : db.getAll(...refs),
      tx ? tx.get(completion) : completion.get(),
      tx ? tx.get(openQuery) : openQuery.get(),
      tx ? tx.get(sessionQuery) : sessionQuery.get(),
    ]);
    const config: Partial<ArchiveRulesConfig> = {};
    settings.forEach((setting, index) => {
      const value = setting.data()?.value;
      config[settingKeys[index]] = typeof value === "boolean" ? value : true;
    });
    return installationArchiveReasons(work, {
      completionExists: document.exists && Boolean(document.data()?.documentSnapshot),
      openSheets: !sheets.empty,
      sessions: !sessions.empty,
    }, config);
  }

  async function archive(actor: InstallationActor, workId: string) {
    check(managers.includes(actor.role), "Doar dispecerul/adminul poate arhiva tichetul.", 403);
    return db.runTransaction(async tx => {
      const user = await actorData(tx, actor);
      check(user.disabled !== true, "Acces neautorizat.", 403);
      const ref = workRef(workId);
      const work = (await tx.get(ref)).data();
      assertWork(work);
      if (!work.anulat && work.statusLucrare === "Arhivată" && work.archivedAt) return { id: workId };
      const reasons = await archiveReasons(workId, work, tx);
      check(reasons.length === 0, reasons.join(" "), 409);
      tx.update(ref, {
        statusLucrare: "Arhivată",
        archivedAt: FieldValue.serverTimestamp(),
        archivedBy: String(user.displayName || user.email || "Dispecer"),
        updatedAt: FieldValue.serverTimestamp(),
      });
      audit(tx, workId, actor, "archive");
      return { id: workId };
    });
  }

  // A deleted Firestore parent can leave its sheets and session document behind.
  // Reading ignores these stale locks; a successful start replaces them atomically.
  async function activeSession(uid: string, tx?: Transaction) {
    const read = (ref: DocumentReference) => (tx ? tx.get(ref) : ref.get());
    const stored = (await read(sessionRef(uid))).data();
    if (
      !stored ||
      ![stored.workId, stored.sheetId, stored.equipmentId].every(
        (value) =>
          typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value),
      )
    )
      return null;
    const sourceWork = (await read(workRef(stored.workId))).data();
    if (
      !isInstallationV1(sourceWork) ||
      sourceWork!.anulat ||
      sourceWork!.archivedAt ||
      sourceWork!.installation.closedReason ||
      closedStatuses.includes(sourceWork!.statusLucrare)
    )
      return null;
    const original = await read(sheetsRef(stored.workId).doc(stored.sheetId));
    if (!original.exists) return null;
    const sheet = { ...original.data(), id: original.id } as InstallationSheet;
    const participant = sheetParticipants(sheet).find(
      (p) => p.uid === uid && p.active,
    );
    if (
      sheet.state !== "draft" ||
      !participant ||
      sheet.equipmentId !== stored.equipmentId ||
      sourceWork!.installation.activeSheetByEquipment?.[stored.equipmentId] !==
        stored.sheetId
    )
      return null;
    return {
      sheet,
      session: {
        workId: String(stored.workId),
        sheetId: String(stored.sheetId),
        equipmentId: String(stored.equipmentId),
        role: participant.role,
      },
    };
  }

  async function actorData(tx: Transaction, actor: InstallationActor) {
    const doc = await tx.get(db.collection("users").doc(identifier(actor.uid)));
    const user = doc.data();
    check(
      user &&
        user.role === actor.role &&
        [...managers, "tehnician"].includes(actor.role),
      "Acces neautorizat.",
      403,
    );
    return { ...user, uid: actor.uid } as RecordData;
  }
  function assigned(work: RecordData, user: RecordData) {
    // Existing tickets store technician display names. Reject ambiguous names at authorization boundary.
    return Boolean(
      user.displayName &&
      Array.isArray(work.tehnicieni) &&
      work.tehnicieni.includes(user.displayName),
    );
  }
  async function assertAssigned(
    tx: Transaction,
    work: RecordData,
    user: RecordData,
  ) {
    check(
      user.role === "tehnician" && assigned(work, user),
      "Doar un tehnician atribuit tichetului poate efectua această acțiune.",
      403,
    );
    const matches = await tx.get(
      db.collection("users").where("displayName", "==", user.displayName),
    );
    check(
      matches.docs.filter((d) => d.data().role === "tehnician").length === 1,
      "Numele tehnicianului este ambiguu. Corectați utilizatorii înainte de pornire.",
      409,
    );
  }
  function assertWork(
    work: RecordData | undefined,
    active = false,
  ): asserts work is RecordData {
    check(
      work && isInstallationV1(work),
      "Tichetul nu folosește noul flux de instalare.",
      404,
    );
    if (active)
      check(
        !work.installation.closedReason &&
          !closedStatuses.includes(work.statusLucrare) &&
          !work.anulat &&
          !work.archivedAt,
        "Tichetul este închis sau anulat.",
        409,
      );
  }
  function assertPrincipal(
    sheet: InstallationSheet | undefined,
    uid: string,
  ): asserts sheet is InstallationSheet {
    check(
      sheet && sheet.principalUid === uid,
      "Doar principalul poate modifica fișa.",
      403,
    );
    check(
      sheet.state === "draft" || sheet.state === "awaiting_signature",
      "Fișa semnată nu mai poate fi modificată.",
      409,
    );
  }
  function editedFrozenDocument(sheet: InstallationSheet, content: ReturnType<typeof fields>) {
    check(sheet.frozenDocument, "Datele fișei oprite lipsesc.", 409);
    const { internalNote: _internalNote, ...publicContent } = content;
    return { ...sheet.frozenDocument, ...publicContent, photos: sheet.photos };
  }
  async function resolveEquipment(
    tx: Transaction,
    work: RecordData,
    ids: unknown,
  ) {
    check(
      Array.isArray(ids) &&
        ids.length > 0 &&
        ids.every((id) => typeof id === "string"),
      "Selectați cel puțin un echipament.",
    );
    const equipmentIds = Array.from(new Set(ids.map(identifier)));
    const clientId = identifier(work.clientId || work.clientInfo?.id);
    const clientDoc = await tx.get(db.collection("clienti").doc(clientId));
    check(clientDoc.exists, "Clientul nu mai există.");
    const client: RecordData = { ...clientDoc.data(), id: clientDoc.id };
    const location = resolveTicketLocation(client, work);
    check(location.id, "Locația trebuie să aibă un ID stabil.");
    const equipment: InstallationEquipment[] = equipmentIds.map((id) => {
      const found = (location.echipamente || []).filter(
        (e: any) => e.id === id,
      );
      check(
        found.length === 1,
        "Un echipament nu aparține locației selectate.",
      );
      const e = found[0];
      return {
        id,
        name: String(e.nume || id),
        code: String(e.cod || ""),
        model: String(e.model || ""),
        producator: String(e.producator || ""),
      };
    });
    return { equipmentIds, equipment, client, location };
  }
  function audit(
    tx: Transaction,
    workId: string,
    actor: InstallationActor,
    action: string,
    details: RecordData = {},
  ) {
    tx.set(workRef(workId).collection("installationAudit").doc(), {
      uid: actor.uid,
      action,
      ...details,
      at: FieldValue.serverTimestamp(),
    });
  }

  async function create(
    actor: InstallationActor,
    input: RecordData,
    requestId: string,
    initialComment?: unknown,
  ) {
    check(
      managers.includes(actor.role),
      "Doar dispecerul/adminul poate crea instalarea.",
      403,
    );
    const ref = workRef(identifier(requestId));
    return db.runTransaction(async (tx) => {
      const user = await actorData(tx, actor);
      const existing = await tx.get(ref);
      if (existing.exists) {
        check(
          existing.data()?.createdBy === actor.uid &&
            isInstallationV1(existing.data()),
          "Identificator deja utilizat.",
          409,
        );
        return { id: ref.id, ...existing.data() };
      }
      const safe = copyKeys(input, [...editableKeys, "nrLucrare"]);
      // Without a number from the form it gets the next one here, together with the ticket.
      const counterRef = db.collection("numarRaport").doc("document-numar-raport");
      const number = safe.nrLucrare ? 0 : Number((await tx.get(counterRef)).data()?.numarRaport || 1);
      const commentText = text(initialComment, installationCommentMaxLength);
      const resolved = await resolveEquipment(tx, safe, input.equipmentIds);
      if (safe.contract) {
        const contract = await tx.get(
          db.collection("contracts").doc(identifier(safe.contract)),
        );
        check(
          !contract.exists ||
            !["suspendat", "suspended"].includes(
              String(contract.data()?.status || "").toLowerCase(),
            ),
          "Contractul este suspendat.",
        );
      }
      const data = {
        ...safe,
        nrLucrare: safe.nrLucrare || `#${String(number).padStart(6, "0")}`,
        clientId: resolved.client.id,
        locationId: resolved.location.id,
        client: String(resolved.client.nume),
        locatie: String(resolved.location.nume),
        locationName: String(resolved.location.nume),
        tipLucrare: "Instalare",
        echipament: "",
        echipamentId: "",
        echipamentCod: "",
        equipmentIds: resolved.equipmentIds,
        tehnicieni: Array.isArray(input.tehnicieni) ? input.tehnicieni : [],
        statusLucrare: input.tehnicieni?.length ? "Atribuită" : "Listată",
        statusFacturare: input.statusFacturare || "Nefacturat",
        preluatDispecer: false,
        installation: {
          schemaVersion: 1,
          rootWorkId: ref.id,
          equipment: resolved.equipment,
          equipmentStatus: Object.fromEntries(
            resolved.equipmentIds.map((id) => [id, "pending"]),
          ),
          activeSheetByEquipment: {},
          startedEquipmentIds: [],
        },
        createdBy: actor.uid,
        createdByName: user.displayName || "Dispecer",
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      const initial = commentText ? await prepareInstallationComment(tx, ref, "initial", {
        text: commentText,
        authorName: data.createdByName,
        authorUid: actor.uid,
      }) : null;
      if (number) tx.set(counterRef, { numarRaport: number + 1 }, { merge: true });
      tx.create(ref, data);
      initial?.commit?.();
      audit(tx, ref.id, actor, "create");
      return { id: ref.id, ...data };
    });
  }

  async function addComment(actor: InstallationActor, workId: string, input: RecordData) {
    check(managers.includes(actor.role), "Doar dispecerul/adminul poate adăuga comentarii.", 403);
    const commentText = text(input.text, installationCommentMaxLength);
    check(commentText, "Introduceți un comentariu.");
    const id = `comment_${identifier(input.requestId)}`;
    return db.runTransaction(async (tx) => {
      const user = await actorData(tx, actor);
      check(user.disabled !== true, "Acces neautorizat.", 403);
      const work = (await tx.get(workRef(workId))).data();
      assertWork(work);
      const prepared = await prepareInstallationComment(tx, workRef(work.installation.rootWorkId), id, {
        text: commentText,
        authorUid: actor.uid,
        authorName: user.displayName || user.email || "Dispecer",
      });
      if (prepared.commit) {
        assertWork(work, true);
        prepared.commit();
      }
      return prepared.comment;
    });
  }

  async function comments(actor: InstallationActor, workId: string, cursor?: number) {
    check(managers.includes(actor.role), "Acces neautorizat.", 403);
    const user = (await db.collection("users").doc(actor.uid).get()).data();
    check(user?.role === actor.role && user.disabled !== true, "Acces neautorizat.", 403);
    check(cursor === undefined || (Number.isSafeInteger(cursor) && cursor > 0), "Cursor de comentarii invalid.");
    const work = (await workRef(workId).get()).data();
    assertWork(work);
    return listInstallationComments(workRef(work.installation.rootWorkId), cursor);
  }

  async function edit(
    actor: InstallationActor,
    workId: string,
    input: RecordData,
  ) {
    check(
      managers.includes(actor.role),
      "Doar dispecerul/adminul poate edita tichetul.",
      403,
    );
    return db.runTransaction(async (tx) => {
      await actorData(tx, actor);
      const ref = workRef(workId);
      const snap = await tx.get(ref);
      const work = snap.data();
      assertWork(work, true);
      check(
        input.tipLucrare === undefined || input.tipLucrare === "Instalare",
        "Tipul instalării nu poate fi schimbat.",
      );
      const patch = copyKeys(input, editableKeys);
      if (patch.tehnicieni !== undefined)
        check(Array.isArray(patch.tehnicieni) && patch.tehnicieni.every((name: unknown) => typeof name === "string" && name.trim()), "Lista tehnicienilor este invalidă.");
      const started: string[] = work.installation.startedEquipmentIds || [];
      // Association locks apply to the whole installation, including continuation tickets.
      const history = await tx.get(
        db
          .collection("lucrari")
          .where("installation.rootWorkId", "==", work.installation.rootWorkId),
      );
      const historicallyStarted = new Set(
        history.docs.flatMap(
          (d) => d.data().installation.startedEquipmentIds || [],
        ),
      );
      if (historicallyStarted.size) {
        for (const key of ["clientId", "locationId", "client", "locatie"])
          check(
            patch[key] === undefined || patch[key] === work[key],
            "Clientul și locația sunt blocate după prima fișă.",
          );
        if (patch.clientInfo)
          check(
            (patch.clientInfo.id || work.clientId) === work.clientId &&
              (patch.clientInfo.locationId ||
                patch.clientInfo.locatieId ||
                work.locationId) === work.locationId,
            "Asocierea locației este blocată.",
          );
      }
      const resolved = await resolveEquipment(
        tx,
        { ...work, ...patch },
        input.equipmentIds ?? work.equipmentIds,
      );
      // A continuation inherits equipment with earlier daily sheets too.
      check(
        work.equipmentIds
          .filter((id: string) => historicallyStarted.has(id))
          .every((id: string) => resolved.equipmentIds.includes(id)),
        "Echipamentele cu fișe începute nu pot fi eliminate.",
      );
      if (
        Object.keys(work.installation.activeSheetByEquipment).length &&
        patch.tehnicieni
      ) {
        check(
          (work.tehnicieni || []).every((name: string) =>
            patch.tehnicieni.includes(name),
          ),
          "Nu eliminați tehnicienii cât timp există fișe active.",
        );
      }
      const meta = {
        ...work.installation,
        equipment: resolved.equipment,
        equipmentStatus: Object.fromEntries(
          resolved.equipmentIds.map((id) => [
            id,
            work.installation.equipmentStatus[id] || "pending",
          ]),
        ),
      };
      const teamChanged = patch.tehnicieni !== undefined &&
        JSON.stringify([...new Set(patch.tehnicieni)].sort()) !==
          JSON.stringify([...new Set(work.tehnicieni || [])].sort());
      if (teamChanged) meta.assignmentVersion = (work.installation.assignmentVersion || 0) + 1;
      const statusLucrare =
        Object.keys(meta.activeSheetByEquipment).length ||
        Object.keys(meta.awaitingSheetByEquipment || {}).length ||
        (!teamChanged && started.length)
          ? work.statusLucrare
          : (patch.tehnicieni ?? work.tehnicieni).length
            ? "Atribuită"
            : "Listată";
      const update = {
        ...patch,
        ...(teamChanged && work.technicianIds ? { technicianIds: [] } : {}),
        clientId: resolved.client.id,
        locationId: resolved.location.id,
        client: String(resolved.client.nume),
        locatie: String(resolved.location.nume),
        locationName: String(resolved.location.nume),
        equipmentIds: resolved.equipmentIds,
        installation: meta,
        statusLucrare,
        updatedAt: FieldValue.serverTimestamp(),
        notificationRead: false,
        notificationReadBy: [],
      };
      if (remoteSignatureContentChanged(work, update)) Object.assign(update, { remoteSignatureEpoch: Number(work.remoteSignatureEpoch || 0) + 1 });
      tx.update(ref, update);
      audit(tx, workId, actor, "edit", { teamChanged, assignmentVersion: meta.assignmentVersion || 0 });
      return { id: workId, ...work, ...update };
    });
  }

  async function manage(actor: InstallationActor, workId: string, input: InstallationManagementInput) {
    check(managers.includes(actor.role), "Doar dispecerul/adminul poate gestiona ofertarea și facturarea.", 403);
    check(input.work && typeof input.work === "object" && !Array.isArray(input.work), "Actualizare invalidă.");
    const remove = input.remove ?? [];
    const serverTime = input.serverTime ?? [];
    const append = input.append ?? {};
    check(Array.isArray(remove) && Array.isArray(serverTime) && append && typeof append === "object" && !Array.isArray(append), "Actualizare invalidă.");
    const keys = [...Object.keys(input.work), ...remove, ...serverTime, ...Object.keys(append)];
    check(keys.length > 0 && keys.every(key => (installationManagementKeys as readonly string[]).includes(key)), "Câmp administrativ nepermis.");
    check(new Set(keys).size === keys.length, "Câmp administrativ repetat.");
    check(remove.every(key => ["facturaDocument", "ofertaDocument", "statusOferta"].includes(key)), "Câmpul nu poate fi șters.");
    check(serverTime.every(key => ["offerPreparedAt", "devizPreparedAt"].includes(key)), "Dată administrativă invalidă.");
    check(Object.entries(append).every(([key, values]) => ["offerVersions", "devizVersions"].includes(key) && Array.isArray(values) && values.length > 0 && values.length <= 20), "Versiuni comerciale invalide.");
    check(!("offerVersions" in input.work) && !("devizVersions" in input.work), "Istoricul comercial poate fi doar completat.");
    return db.runTransaction(async tx => {
      const user = await actorData(tx, actor);
      check(user.disabled !== true, "Acces neautorizat.", 403);
      const ref = workRef(workId);
      const work = (await tx.get(ref)).data();
      assertWork(work);
      check(!work.anulat && !work.archivedAt && !["Arhivată", "Anulat", "Anulată"].includes(work.statusLucrare) && work.installation.closedReason !== "cancelled", "Tichetul este arhivat sau anulat.", 409);
      const patch: RecordData = { ...input.work };
      for (const key of remove) patch[key] = FieldValue.delete();
      for (const key of serverTime) patch[key] = FieldValue.serverTimestamp();
      for (const [key, values] of Object.entries(append)) patch[key] = FieldValue.arrayUnion(...values);
      if ("preluatDispecer" in patch || "preluatDe" in patch) {
        check(patch.preluatDispecer === true, "Preluarea nu poate fi retrasă.");
        check(keys.every(key => ["preluatDispecer", "preluatDe"].includes(key)), "Preluarea se execută separat de modificările comerciale.");
        const version = work.installation.assignmentVersion || 0;
        const expected = input.expectedAssignmentVersion;
        if (expected !== undefined) {
          check(Number.isSafeInteger(expected) && expected >= 0, "Versiune de atribuire invalidă.");
          if (work.installation.lastPickupVersion === expected) return { id: workId };
          check(version === expected, "Echipa a fost modificată. Reîncarcă tichetul înainte de preluare.", 409);
        } else {
          // Older clients only supported terminal pickup. Never let them release a later team.
          check(work.installation.closedReason === "completed", "Finalizează instalarea sau reîncarcă pagina pentru preluarea între echipe.", 409);
          if (work.preluatDispecer) return { id: workId };
        }
        const reason = installationPickupReason(work as any);
        check(!reason, reason, 409);
        const completed = work.installation.closedReason === "completed";
        const [sheets, sessions, completion] = await Promise.all([
          tx.get(sheetsRef(workId)),
          tx.get(db.collection("installationTechnicianSessions").where("workId", "==", workId)),
          completed ? tx.get(completionRef(work.installation.rootWorkId)) : Promise.resolve(null),
        ]);
        check(!completed || completion?.exists, "Procesul-verbal de terminare nu este disponibil.", 409);
        check(completed || !sheets.empty, "Preluarea necesită cel puțin o fișă închisă și semnată.", 409);
        check(sheets.docs.every(doc => {
          const sheet = doc.data();
          return sheet.state === "closed" && sheet.documentSnapshot?.technicianSignature && sheet.documentSnapshot?.beneficiarySignature;
        }), "Închide și semnează toate fișele înainte de preluare.", 409);
        const pickup = await pickupState(workId, work, tx, sheets);
        check(pickup.eligible, pickup.reason, 409);
        patch.preluatDe = work.preluatDe || String(user.displayName || user.email || "Dispecer");
        patch.tehnicieni = [];
        if (work.technicianIds) patch.technicianIds = [];
        // Păstrăm cine a lucrat: istoricul afișează echipa chiar după eliberarea telefonului.
        const released = (work.tehnicieni || []).filter((name: unknown) => typeof name === "string" && name.trim());
        if (released.length) patch["installation.releasedTechnicians"] = FieldValue.arrayUnion(...released);
        if (!completed) patch.statusLucrare = "Listată";
        patch["installation.assignmentVersion"] = version + 1;
        patch["installation.lastPickupVersion"] = version;
        // All sheets are closed; remove only stale sessions owned by this ticket.
        for (const session of sessions.docs) tx.delete(session.ref);
        audit(tx, workId, actor, "pickup", { assignmentVersion: version, releasedTechnicians: work.tehnicieni || [] });
      }
      const pickedUp = work.preluatDispecer === true || patch.preluatDispecer === true;
      const invoiceKeys = ["facturaDocument", "statusFacturare", "motivNefacturare"];
      if (keys.some(key => invoiceKeys.includes(key))) {
        check(pickedUp, "Preia tichetul înainte de facturare.", 409);
        const status = input.work.statusFacturare ?? work.statusFacturare;
        check(["Nefacturat", "Facturat", "Nu se facturează"].includes(status), "Status de facturare invalid.");
        const invoice = remove.includes("facturaDocument") ? null : input.work.facturaDocument ?? work.facturaDocument;
        if (status === "Facturat") check(invoice?.url, "Încarcă factura înainte de marcarea ca facturat.");
        if (status === "Nu se facturează") check(String(input.work.motivNefacturare ?? work.motivNefacturare ?? "").trim(), "Completează motivul pentru care nu se facturează.");
      }
      if ("necesitaOferta" in patch) {
        check(typeof patch.necesitaOferta === "boolean", "Setare de ofertare invalidă.");
        check(patch.necesitaOferta || !(Number(work.offerSendCount) > 0), "Oferta a fost deja transmisă și nu poate fi dezactivată.", 409);
      }
      if (keys.some(key => key.startsWith("deviz"))) check(pickedUp, "Preia tichetul înainte de pregătirea devizului.", 409);
      for (const key of ["facturaDocument", "ofertaDocument"]) {
        if (key in input.work) {
          const document = input.work[key] as RecordData;
          check(document && typeof document.url === "string" && /^https:\/\//.test(document.url) && typeof document.fileName === "string", "Document comercial invalid.");
        }
      }
      tx.update(ref, { ...patch, updatedAt: FieldValue.serverTimestamp(), notificationRead: false, notificationReadBy: [] });
      audit(tx, workId, actor, "manage", { fields: keys });
      return { id: workId };
    });
  }

  async function start(
    actor: InstallationActor,
    workId: string,
    input: RecordData,
    offlineCommand?: Command,
    locationCommand?: Command,
  ) {
    const equipmentId = identifier(input.equipmentId);
    const requestId = identifier(input.requestId);
    const { rootId, ...result } = await db.runTransaction(async (tx) => {
      const user = await actorData(tx, actor);
      const ref = workRef(workId);
      const work = (await tx.get(ref)).data();
      assertWork(work);
      const rootId: string = work.installation.rootWorkId;
      await assertAssigned(tx, work, user);
      const resolved = await resolveEquipment(tx, work, [equipmentId]);
      check(
        work.equipmentIds.includes(equipmentId),
        "Echipamentul nu este selectat pe tichet.",
      );
      verifyQr(input.qrRaw, resolved.equipment[0], work.client, work.locatie);
      const receiptRef = ref
        .collection("installationAudit")
        .doc(`scan_${requestId}`);
      const receipt = await tx.get(receiptRef);
      if (receipt.exists) {
        const previous = receipt.data()!;
        check(
          previous.uid === actor.uid && previous.equipmentId === equipmentId && (!offlineCommand || previous.offlineFingerprint === JSON.stringify(offlineCommand)) && (!locationCommand?.payload.locationCapture || previous.locationFingerprint === locationCommandFingerprint(locationCommand)),
          "Cerere deja utilizată.",
          409,
        );
        const saved = await tx.get(sheetsRef(workId).doc(previous.sheetId));
        check(saved.exists, "Fișa scanării nu mai există.", 409);
        return {
          rootId,
          ...(previous.version ? { id: workId, version: previous.version } : {}),
          ...(previous.locationEvent ? {locationEvent: previous.locationEvent} : {}),
          sheet: visibleSheet(
            { ...saved.data(), id: saved.id } as InstallationSheet,
            actor.uid,
          ),
        };
      }
      const legacyRequest = await tx.get(sheetsRef(workId).doc(requestId));
      if (legacyRequest.exists) {
        check(
          legacyRequest.data()?.principalUid === actor.uid &&
            legacyRequest.data()?.equipmentId === equipmentId,
          "Cerere deja utilizată.",
          409,
        );
        return {
          rootId,
          sheet: visibleSheet(
            {
              ...legacyRequest.data(),
              id: legacyRequest.id,
            } as InstallationSheet,
            actor.uid,
          ),
        };
      }
      let locationEvent: Awaited<ReturnType<typeof prepareLocationEvent>>;
      if (locationCommand?.payload.locationCapture) {
        const sid = identifier(locationCommand.attendanceId);
        const attendance = (await tx.get(db.doc(`attendance/${sid}`))).data();
        check(attendance?.userId === actor.uid && attendance.status === "active" && !attendance.sessionEnd, "Pontajul nu mai este activ.", 409);
        locationEvent = await prepareLocationEvent(db, tx, {
          uid: actor.uid, mutationId: requestId, sessionId: sid, kind: "qr_verified",
          occurredAt: Date.parse(locationCommand.occurredAt), capture: locationCommand.payload.locationCapture,
          workId, equipmentId,
        });
      }
      const offlineCommit = offlineCommand ? await prepareOfflineWork(db, tx, actor.uid, user.displayName, work, offlineCommand) : undefined;
      const offlineUpdatedAt = offlineCommand ? Timestamp.now() : undefined;
      assertWork(work, true);
      check(
        !work.installation.awaitingSheetByEquipment?.[equipmentId],
        pendingSignatureMessage,
        409,
      );
      check(
        work.installation.equipmentStatus[equipmentId] !== "done",
        "Echipamentul este deja finalizat.",
        409,
      );
      const current = await activeSession(actor.uid, tx);
      const currentSession = current?.session;
      const source = current?.sheet;
      if (currentSession && source) {
        if (
          currentSession.workId === workId &&
          currentSession.equipmentId === equipmentId
        ) {
          locationEvent?.commit();
          if (locationEvent) tx.create(receiptRef, {uid: actor.uid, equipmentId, sheetId: source.id, action: "verify", locationFingerprint: locationCommandFingerprint(locationCommand), locationEvent: locationEventReceipt(locationEvent.event), at: FieldValue.serverTimestamp()});
          return { rootId, sheet: visibleSheet(source, actor.uid), ...(locationEvent ? { locationEvent: locationEventReceipt(locationEvent.event) } : {}) };
        }
        check(
          source.principalUid !== actor.uid,
          "Aveți deja o fișă activă ca principal. Opriți lucrul înainte de a începe alta.",
          409,
        );
      }
      const targetId =
        work.installation.activeSheetByEquipment[equipmentId] || requestId;
      const targetRef = sheetsRef(workId).doc(targetId);
      const targetDoc = await tx.get(targetRef);
      // Return the exact transaction version for an online start as well. The
      // client may go offline immediately, before a full bootstrap can refresh it.
      const onlineUpdatedAt = Timestamp.now();
      const confirmedVersion = offlineUpdatedAt
        ? versionOf({updatedAt: offlineUpdatedAt})
        : targetDoc.exists ? versionOf(work) : versionOf({updatedAt: onlineUpdatedAt});
      check(
        !work.installation.activeSheetByEquipment[equipmentId] ||
          (targetDoc.exists && targetDoc.data()?.state === "draft"),
        "Fișa activă a echipamentului este inconsistentă.",
        409,
      );
      const now = offlineCommand?.occurredAt || new Date().toISOString();
      const target: InstallationSheet = targetDoc.exists
        ? ({ ...targetDoc.data(), id: targetId } as InstallationSheet)
        : {
            id: targetId,
            equipmentId,
            principalUid: actor.uid,
            principalName: user.displayName,
            workDate: workDate(new Date(now)),
            state: "draft",
            finding: "",
            operations: "",
            installationStatus: "in_progress",
            blockReason: "",
            internalNote: "",
            photos: [],
            revision: 0,
            createdAt: now,
            updatedAt: now,
            timeIntervals: [],
          };
      const participants = sheetParticipants(target).map((p) => ({ ...p }));
      const role =
        target.principalUid === actor.uid
          ? ("principal" as const)
          : ("secondary" as const);
      const existingActor = participants.find((p) => p.uid === actor.uid);
      if (existingActor) {
        existingActor.active = true;
        existingActor.moved = false;
      } else
        participants.push({
          uid: actor.uid,
          name: user.displayName,
          role,
          active: true,
        });
      const warnings: string[] = [];
      const additions: { uid: string; role: "principal" | "secondary" }[] = [
        { uid: actor.uid, role },
      ];
      // Every read (including candidate sessions) precedes the first transactional write.
      if (!currentSession && !offlineCommand) {
        for (const name of [...new Set<string>(work.tehnicieni || [])]) {
          if (name === user.displayName) continue;
          const matches = await tx.get(
            db.collection("users").where("displayName", "==", name),
          );
          const technicians = matches.docs.filter(
            (d) => d.data().role === "tehnician",
          );
          if (technicians.length !== 1) {
            warnings.push(
              `${name}: nu a putut fi alocat automat; asocierea utilizatorului este ${technicians.length ? "ambiguă" : "lipsă"}.`,
            );
            continue;
          }
          const candidate = technicians[0];
          const active = await activeSession(candidate.id, tx);
          if (active) {
            if (
              active.session.workId !== workId ||
              active.session.sheetId !== targetId
            )
              warnings.push(
                `${name} lucrează deja pe altă fișă și nu a fost mutat.`,
              );
            continue;
          }
          const member = participants.find((p) => p.uid === candidate.id);
          if (member) {
            member.active = true;
            member.moved = false;
          } else
            participants.push({
              uid: candidate.id,
              name,
              role: "secondary",
              active: true,
            });
          additions.push({ uid: candidate.id, role: "secondary" });
        }
      }
      const assignComments = targetDoc.exists ? null : await prepareInstallationCommentAssignment(
        tx, workRef(rootId), targetRef, offlineCommand?.occurredAt,
      );
      locationEvent?.commit();
      offlineCommit?.(targetId);
      if (source && currentSession) {
        const sourceParticipants = sheetParticipants(source).map((p) =>
          p.uid === actor.uid ? { ...p, active: false, moved: true } : p,
        );
        // Team changes do not change the revision of editable content.
        tx.update(
          sheetsRef(currentSession.workId).doc(currentSession.sheetId),
          {
            ...(source.timeIntervals ? { timeIntervals: stopInstallationTime(source.timeIntervals, now, actor.uid) } : {}),
            participants: sourceParticipants,
            participantUids: sourceParticipants.map((p) => p.uid),
            updatedAt: now,
          },
        );
        audit(tx, currentSession.workId, actor, "leave", {
          sheetId: source.id,
          destinationWorkId: workId,
          destinationSheetId: targetId,
        });
      }
      const timing = target.timeIntervals ? { timeIntervals: startInstallationTime(target.timeIntervals, additions.map(p => p.uid), now) } : {};
      const updated = {
        ...target,
        ...(assignComments ? { hasInstallationComments: true } : {}),
        ...timing,
        participants,
        participantUids: participants.map((p) => p.uid),
        allocationWarnings: warnings,
        updatedAt: now,
      };
      if (targetDoc.exists)
        tx.update(targetRef, {
          ...timing,
          participants,
          participantUids: updated.participantUids,
          allocationWarnings: warnings,
          updatedAt: now,
        });
      else {
        assignComments?.();
        tx.create(targetRef, {
          ...updated,
          qrVerifiedAt: now,
          qrVerifiedBy: actor.uid,
        });
        tx.update(ref, {
          [`installation.activeSheetByEquipment.${equipmentId}`]: targetId,
          [`installation.equipmentStatus.${equipmentId}`]: "in_progress",
          "installation.startedEquipmentIds":
            FieldValue.arrayUnion(equipmentId),
          statusLucrare: "În lucru",
          updatedAt: offlineUpdatedAt || onlineUpdatedAt,
        });
      }
      for (const member of additions)
        tx.set(sessionRef(member.uid), {
          workId,
          sheetId: targetId,
          equipmentId,
          role: member.role,
        });
      tx.create(receiptRef, {
        ...(locationEvent ? { locationEvent: locationEventReceipt(locationEvent.event), locationFingerprint: locationCommandFingerprint(locationCommand) } : {}),
        uid: actor.uid,
        action: source ? "transfer" : targetDoc.exists ? "join" : "start",
        sheetId: targetId,
        equipmentId,
        allocatedUids: additions.map((p) => p.uid),
        ...(offlineCommand ? { offlineFingerprint: JSON.stringify(offlineCommand) } : {}),
        version: confirmedVersion,
        at: FieldValue.serverTimestamp(),
      });
      return { rootId, sheet: visibleSheet(updated, actor.uid), ...(locationEvent ? { locationEvent: locationEventReceipt(locationEvent.event) } : {}), id: workId, version: confirmedVersion };
    });
    return { ...result, sheet: await withSheetComments(actor, workId, result.sheet, rootId) };
  }

  async function finish(
    actor: InstallationActor,
    workId: string,
    input: RecordData,
    mode: "save" | "close" | "stop",
    offlineCommand?: Command,
  ) {
    const sheetId = identifier(input.sheetId);
    const deferred = input.deferFields === true && mode === "stop" && !!offlineCommand?.offlineStop;
    check(input.deferFields === undefined || deferred, "Oprire locală invalidă.");
    const suppliedContent = deferred ? undefined : fields(input.fields, mode !== "save");
    return db.runTransaction(async (tx) => {
      const user = await actorData(tx, actor);
      const receipt = input.requestId
        ? db
            .collection("installationCommands")
            .doc(`${actor.uid}_${identifier(input.requestId)}`)
        : null;
      const previous = receipt ? await tx.get(receipt) : null;
      if (previous?.exists) {
        check(
          previous.data()?.fingerprint ===
            JSON.stringify({ workId, input, mode, offlineCommand }),
          "Identificator reutilizat.",
          409,
        );
        return previous.data()!.result;
      }
      const ref = workRef(workId);
      const work = (await tx.get(ref)).data();
      assertWork(work);
      const sr = sheetsRef(workId).doc(sheetId);
      const sheet = (await tx.get(sr)).data() as InstallationSheet | undefined;
      const content = suppliedContent || fields(sheet, false);
      if (
        mode !== "save" && !offlineCommand?.offlineStop &&
        sheet?.principalUid === actor.uid &&
        (sheet.state === "closed" ||
          (mode === "stop" && sheet.state === "awaiting_signature"))
      )
        return { sheet: visibleSheet({ ...sheet, id: sheetId }, actor.uid) };
      assertWork(work, true);
      assertPrincipal(sheet, actor.uid);
      await assertAssigned(tx, work, user);
      check(
        input.revision === sheet.revision,
        "Fișa s-a modificat în altă fereastră. Reîncărcați datele înainte de salvare.",
        409,
      );
      const stopped = sheet.state === "awaiting_signature";
      if (stopped) {
        check(mode === "save" && work.installation.awaitingSheetByEquipment?.[sheet.equipmentId] === sheetId,
          "Fișa nu mai așteaptă semnăturile.", 409);
      } else {
        const principalSession = await tx.get(sessionRef(actor.uid));
        check(
          principalSession.data()?.workId === workId &&
            principalSession.data()?.sheetId === sheetId &&
            work.installation.activeSheetByEquipment[sheet.equipmentId] === sheetId,
          "Fișa nu mai este activă.", 409,
        );
      }
      if (offlineCommand?.offlineStop) await validateOfflineStop(db, tx, actor.uid, user.displayName, work, offlineCommand, sheet);
      const offlineCommit = offlineCommand?.offlineWork ? await prepareOfflineWork(db, tx, actor.uid, user.displayName, work, offlineCommand) : undefined;
      const offlineUpdatedAt = offlineCommand ? Timestamp.now() : undefined;
      const now = offlineCommand?.occurredAt || new Date().toISOString();
      const timing = sheet.timeIntervals ? { timeIntervals: stopInstallationTime(sheet.timeIntervals, now) } : {};
      const participants = sheetParticipants(sheet);
      const release: string[] = [];
      let frozenDocument: InstallationSheet["frozenDocument"];
      let documentSnapshot: InstallationDocument | undefined;
      if (mode !== "save") {
        const resolved = await resolveEquipment(tx, work, [sheet.equipmentId]);
        for (const member of participants.filter((p) => p.active)) {
          const session = await tx.get(sessionRef(member.uid));
          if (
            session.data()?.workId === workId &&
            session.data()?.sheetId === sheetId
          )
            release.push(member.uid);
        }
        frozenDocument = {
          ...timing,
          client: resolveDocumentClientSnapshot(work, resolved.client),
          workNumber: String(work.nrLucrare || workId),
          workDate: sheet.workDate,
          equipment: resolved.equipment,
          finding: content.finding,
          operations: content.operations,
          installationStatus: content.installationStatus,
          blockReason: content.blockReason,
          photos: sheet.photos,
          principalName: sheet.principalName,
          participants: participants.map((p) => ({ ...p, active: false })),
        };
        if (mode === "close")
          documentSnapshot = {
            ...frozenDocument,
            ...signatures(input.signatures, user.displayName),
            signedByUid: actor.uid,
          };
      }
      const update = {
        ...content,
        updatedAt: now,
        revision: sheet.revision + 1,
        ...(stopped ? { frozenDocument: editedFrozenDocument(sheet, content) } : {}),
        ...(mode !== "save"
          ? {
              state:
                mode === "close"
                  ? ("closed" as const)
                  : ("awaiting_signature" as const),
              ...timing,
              stoppedAt: now,
              participants: participants.map((p) => ({ ...p, active: false })),
              participantUids: participants.map((p) => p.uid),
              frozenDocument,
              ...(documentSnapshot
                ? { closedAt: now, documentSnapshot, signedByUid: actor.uid,
                    signedAssignmentVersion: assigned(work, user) ? work.installation.assignmentVersion || 0 : -1 }
                : {}),
            }
          : {}),
      };
      if (remoteSignatureContentChanged(sheet, update)) Object.assign(update, { remoteSignatureEpoch: Number((sheet as any).remoteSignatureEpoch || 0) + 1 });
      offlineCommit?.();
      tx.update(sr, update);
      if (mode !== "save") {
        for (const uid of release) tx.delete(sessionRef(uid));
        tx.update(ref, {
          [`installation.activeSheetByEquipment.${sheet.equipmentId}`]:
            FieldValue.delete(),
          ...(mode === "stop"
            ? {
                [`installation.awaitingSheetByEquipment.${sheet.equipmentId}`]:
                  sheetId,
              }
            : {}),
          [`installation.equipmentStatus.${sheet.equipmentId}`]:
            mode === "close" && content.installationStatus === "completed"
              ? "done"
              : content.installationStatus === "completed"
                ? "in_progress"
                : content.installationStatus,
          updatedAt: offlineUpdatedAt || FieldValue.serverTimestamp(),
        });
      }
      audit(tx, workId, actor, mode, { sheetId, releasedUids: release });
      const result = {
        sheet: visibleSheet({ ...sheet, ...update, id: sheetId }, actor.uid),
        ...(offlineUpdatedAt ? { id: workId, version: versionOf({ updatedAt: offlineUpdatedAt }) } : {}),
      };
      if (receipt)
        tx.set(receipt, {
          fingerprint: JSON.stringify({ workId, input, mode, offlineCommand }),
          result,
          createdAt: FieldValue.serverTimestamp(),
        });
      return result;
    });
  }
  const save = async (
    actor: InstallationActor,
    workId: string,
    input: RecordData,
    close = false,
  ) => {
    const result = await finish(actor, workId, input, close ? "close" : "save");
    return close ? result : { ...result, sheet: await withSheetComments(actor, workId, result.sheet) };
  };
  const stop = (actor: InstallationActor, workId: string, input: RecordData, offlineCommand?: Command) =>
    finish(actor, workId, input, "stop", offlineCommand);

  async function sign(
    actor: InstallationActor,
    workId: string,
    input: RecordData,
  ) {
    const sheetId = identifier(input.sheetId);
    const requestId = identifier(input.requestId);
    return db.runTransaction(async (tx) => {
      const user = await actorData(tx, actor);
      check(
        actor.role === "tehnician",
        "Doar un tehnician participant poate semna fișa.",
        403,
      );
      const ref = workRef(workId);
      const work = (await tx.get(ref)).data();
      assertWork(work);
      const sr = sheetsRef(workId).doc(sheetId);
      const sheet = (await tx.get(sr)).data() as InstallationSheet | undefined;
      check(
        sheet && sheetParticipants(sheet).some((p) => p.uid === actor.uid),
        "Doar un tehnician participant poate semna fișa.",
        403,
      );
      if (
        sheet.state === "closed" &&
        sheet.signedByUid === actor.uid &&
        sheet.signRequestId === requestId
      )
        return { sheet: visibleSheet({ ...sheet, id: sheetId }, actor.uid) };
      assertWork(work, true);
      check(
        sheet.state === "awaiting_signature" &&
          sheet.frozenDocument &&
          work.installation.awaitingSheetByEquipment?.[sheet.equipmentId] ===
            sheetId,
        "Fișa nu mai așteaptă semnăturile.",
        409,
      );
      check(
        input.revision === sheet.revision,
        "Fișa s-a modificat în altă fereastră. Reîncărcați datele înainte de semnare.",
        409,
      );
      // Older clients sign stored content; current principals may sign their
      // latest edits atomically, guarded by the sheet revision.
      const content = fields(
        sheet.principalUid === actor.uid ? input.fields ?? sheet : sheet,
        true,
      );
      const frozenDocument = editedFrozenDocument(sheet, content);
      const documentSnapshot: InstallationDocument = {
        ...frozenDocument,
        ...signatures(input.signatures, user.displayName),
        signedByUid: actor.uid,
      };
      const now = new Date().toISOString();
      const update = {
        ...content,
        state: "closed" as const,
        closedAt: now,
        updatedAt: now,
        revision: sheet.revision + 1,
        frozenDocument,
        documentSnapshot,
        signedByUid: actor.uid,
        signRequestId: requestId,
        signedAssignmentVersion: assigned(work, user) ? work.installation.assignmentVersion || 0 : -1,
      };
      tx.update(sr, update);
      tx.update(ref, {
        [`installation.awaitingSheetByEquipment.${sheet.equipmentId}`]:
          FieldValue.delete(),
        [`installation.equipmentStatus.${sheet.equipmentId}`]:
          content.installationStatus === "completed"
            ? "done"
            : content.installationStatus,
        updatedAt: FieldValue.serverTimestamp(),
      });
      audit(tx, workId, actor, "sign", { sheetId, requestId });
      return {
        sheet: visibleSheet({ ...sheet, ...update, id: sheetId }, actor.uid),
      };
    });
  }

  async function continueWork(actor: InstallationActor, workId: string) {
    check(
      managers.includes(actor.role),
      "Doar dispecerul/adminul poate replanifica.",
      403,
    );
    const newRef = db.collection("lucrari").doc();
    return db.runTransaction(async (tx) => {
      await actorData(tx, actor);
      const ref = workRef(workId);
      const work = (await tx.get(ref)).data();
      assertWork(work);
      if (work.installation.continuationWorkId)
        return { workId: work.installation.continuationWorkId };
      assertWork(work, true);
      check(
        !Object.keys(work.installation.activeSheetByEquipment).length,
        "Închideți toate fișele active înainte de replanificare.",
        409,
      );
      check(
        !Object.keys(work.installation.awaitingSheetByEquipment || {}).length,
        pendingSignatureMessage,
        409,
      );
      check(
        work.installation.startedEquipmentIds.length,
        "Replanificarea necesită cel puțin o fișă închisă.",
      );
      const remaining: string[] = work.equipmentIds.filter(
        (id: string) => work.installation.equipmentStatus[id] !== "done",
      );
      check(remaining.length, "Nu există echipamente rămase.");
      const counterRef = db
        .collection("numarRaport")
        .doc("document-numar-raport");
      const counter = await tx.get(counterRef);
      const number = Number(counter.data()?.numarRaport || 1);
      const safe = copyKeys(work, editableKeys);
      const next = {
        ...safe,
        tipLucrare: "Instalare",
        equipmentIds: remaining,
        tehnicieni: [],
        statusLucrare: "Listată",
        statusFacturare: "Nefacturat",
        nrLucrare: `#${String(number).padStart(6, "0")}`,
        lucrareOriginala: workId,
        createdBy: actor.uid,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        installation: {
          schemaVersion: 1,
          rootWorkId: work.installation.rootWorkId,
          equipment: work.installation.equipment.filter(
            (e: InstallationEquipment) => remaining.includes(e.id),
          ),
          equipmentStatus: Object.fromEntries(
            remaining.map((id) => [id, "pending"]),
          ),
          activeSheetByEquipment: {},
          startedEquipmentIds: [],
          inheritedStartedEquipmentIds: [
            ...new Set<string>([
              ...(work.installation.inheritedStartedEquipmentIds || []),
              ...work.installation.startedEquipmentIds,
            ]),
          ].filter((id) => remaining.includes(id)),
        },
      };
      tx.set(counterRef, { numarRaport: number + 1 }, { merge: true });
      tx.create(newRef, next);
      tx.update(ref, {
        "installation.continuationWorkId": newRef.id,
        "installation.closedReason": "continuation",
        statusLucrare: "Finalizat",
        updatedAt: FieldValue.serverTimestamp(),
      });
      audit(tx, workId, actor, "continue", { continuationWorkId: newRef.id });
      return { workId: newRef.id };
    });
  }

  async function complete(
    actor: InstallationActor,
    workId: string,
    input: RecordData,
  ) {
    return db.runTransaction(async (tx) => {
      const user = await actorData(tx, actor);
      const terminal = (await tx.get(workRef(workId))).data();
      assertWork(terminal);
      await assertAssigned(tx, terminal, user);
      const root = terminal.installation.rootWorkId;
      const cr = completionRef(root);
      const issued = await tx.get(cr);
      if (issued.exists) return { document: issued.data() };
      if (input.expectedWorkVersion !== undefined) check(versionOf(terminal) === input.expectedWorkVersion, "Instalarea s-a modificat. Verifică documentul înainte de semnare.", 409);
      assertWork(terminal, true);
      check(
        !terminal.installation.continuationWorkId,
        "Procesul-verbal se emite din ultimul tichet.",
      );
      const chain = await tx.get(
        db.collection("lucrari").where("installation.rootWorkId", "==", root),
      );
      const byId = new Map(chain.docs.map((d) => [d.id, d.data()]));
      const equipment = new Map<string, InstallationEquipment>();
      const status = new Map<string, string>();
      const sheetReferences: NonNullable<
        InstallationDocument["sheetReferences"]
      > = [];
      let cursor: string | undefined = root;
      const visited = new Set<string>();
      while (cursor) {
        check(!visited.has(cursor), "Lanț de continuare invalid.", 409);
        visited.add(cursor);
        const w = byId.get(cursor);
        check(w, "Istoricul lucrării este incomplet.", 409);
        check(
          !Object.keys(w.installation.activeSheetByEquipment).length,
          "Există fișe active.",
          409,
        );
        check(
          !Object.keys(w.installation.awaitingSheetByEquipment || {}).length,
          pendingSignatureMessage,
          409,
        );
        for (const e of w.installation.equipment) {
          // Earlier tickets contribute finished equipment; the terminal ticket defines the remaining scope.
          if (
            !w.installation.continuationWorkId ||
            w.installation.equipmentStatus[e.id] === "done"
          ) {
            equipment.set(e.id, e);
            status.set(e.id, w.installation.equipmentStatus[e.id]);
          }
        }
        const sheets = await tx.get(sheetsRef(cursor));
        for (const d of sheets.docs) {
          const s = d.data();
          check(
            s.state === "closed" &&
              s.documentSnapshot?.technicianSignature &&
              s.documentSnapshot?.beneficiarySignature,
            "Există fișe nesemnate.",
            409,
          );
          sheetReferences.push({
            workId: cursor,
            sheetId: d.id,
            workDate: s.workDate,
            equipmentName: s.documentSnapshot.equipment[0].name,
          });
        }
        if (!w.installation.continuationWorkId)
          check(cursor === workId, "Acesta nu este tichetul terminal.", 409);
        cursor = w.installation.continuationWorkId;
      }
      check(
        equipment.size && [...status.values()].every((s) => s === "done"),
        "Toate echipamentele trebuie finalizate înainte de procesul-verbal.",
        409,
      );
      const resolved = await resolveEquipment(
        tx,
        terminal,
        terminal.equipmentIds,
      );
      const document: InstallationDocument = {
        ...signatures(input.signatures, user.displayName),
        client: resolveDocumentClientSnapshot(terminal, resolved.client),
        workNumber: String(terminal.nrLucrare || workId),
        workDate: workDate(new Date()),
        equipment: [...equipment.values()],
        photos: [],
        observations: text(input.observations),
        sheetReferences,
      };
      check(
        Buffer.byteLength(JSON.stringify(document)) < 800000,
        "Documentul final depășește limita de stocare; contactați administratorul.",
      );
      tx.create(cr, {
        id: "final",
        terminalWorkId: workId,
        signedBy: actor.uid,
        createdAt: new Date().toISOString(),
        documentSnapshot: document,
        deliveryEffectId: installationDeliveryId(root),
      });
      tx.create(
        db.collection("mobileEffects").doc(installationDeliveryId(root)),
        {
          action: "installation.complete",
          uid: actor.uid,
          workId,
          rootWorkId: root,
          status: "pending",
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
      );
      tx.update(workRef(workId), {
        "installation.closedReason": "completed",
        "installation.completionDocumentId": "final",
        statusLucrare: "Finalizat",
        preluatDispecer: false,
        preluatDe: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      audit(tx, workId, actor, "complete");
      return {
        document: {
          id: "final",
          documentSnapshot: document,
          deliveryEffectId: installationDeliveryId(root),
        },
      };
    });
  }

  async function list(
    actor: InstallationActor,
    workId: string,
    cursor?: string,
    sheetId?: string,
  ) {
    const userDoc = await db.collection("users").doc(actor.uid).get();
    const user = userDoc.data();
    check(
      [...managers, "tehnician"].includes(actor.role) &&
        user?.role === actor.role,
      "Acces neautorizat.",
      403,
    );
    const work = (await workRef(workId).get()).data();
    assertWork(work);
    const inactive = Boolean(
      work.anulat ||
      work.archivedAt ||
      work.installation.closedReason ||
      closedStatuses.includes(work.statusLucrare),
    );
    const manager = managers.includes(actor.role);
    // Technicians can read public signed history across a continuation chain; internal notes remain private.
    let allowed = manager || assigned(work, user!);
    if (!allowed && actor.role === "tehnician") {
      const chain = await db
        .collection("lucrari")
        .where("installation.rootWorkId", "==", work.installation.rootWorkId)
        .get();
      allowed = chain.docs.some((d) => assigned(d.data(), user!));
      if (!allowed) {
        for (const item of chain.docs) {
          const participation = await sheetsRef(item.id)
            .where("participantUids", "array-contains", actor.uid)
            .limit(1)
            .get();
          const legacy = participation.empty
            ? await sheetsRef(item.id)
                .where("principalUid", "==", actor.uid)
                .limit(1)
                .get()
            : null;
          if (!participation.empty || (legacy && !legacy.empty)) {
            allowed = true;
            break;
          }
        }
      }
    }
    check(allowed, "Nu aveți acces la această instalare.", 403);
    const currentSession =
      actor.role === "tehnician"
        ? (await activeSession(actor.uid))?.session || null
        : null;
    const completion = await completionRef(work.installation.rootWorkId).get();
    const completionData = completion.data() as
      | (RecordData & {
          id: string;
          documentSnapshot: InstallationDocument;
        })
      | undefined;
    const deliveryEffect = completionData?.deliveryEffectId
      ? (
          await db
            .collection("mobileEffects")
            .doc(completionData.deliveryEffectId)
            .get()
        ).data()
      : undefined;
    let query = sheetsRef(workId)
      .orderBy("createdAt", "desc")
      .orderBy("__name__", "desc")
      .limit(26);
    if (cursor) {
      const previous = await sheetsRef(workId).doc(identifier(cursor)).get();
      check(previous.exists, "Cursor de istoric invalid.");
      query = query.startAfter(previous);
    }
    const snapshots = sheetId
      ? [await sheetsRef(workId).doc(identifier(sheetId)).get()]
      : (await query.get()).docs;
    const sanitize = (doc: any) => {
      if (!doc.exists) return null;
      const sheet = visibleSheet(
        { ...doc.data(), id: doc.id } as InstallationSheet,
        actor.uid,
        manager,
      );
      return inactive ? { ...sheet, canSign: false } : sheet;
    };
    const visible = snapshots
      .slice(0, 25)
      .map(sanitize)
      .filter((sheet): sheet is InstallationSheet => sheet !== null);
    const sheets = inactive ? visible : await Promise.all(visible.map(
      (sheet) => withSheetComments(actor, workId, sheet, work.installation.rootWorkId),
    ));
    const management = manager ? await Promise.all([archiveReasons(workId, work), pickupState(workId, work)]) : null;
    return {
      ...(management ? { managementActions: {
        archiveReasons: management[0],
        pickup: management[1],
      } } : {}),
      work: {
        id: workId,
        mobileVersion: versionOf(work),
        client: work.client,
        locatie: work.locatie,
        nrLucrare: work.nrLucrare,
        statusLucrare: work.statusLucrare,
        preluatDispecer: work.preluatDispecer === true,
        anulat: Boolean(work.anulat || work.statusLucrare === "Anulat"),
        motivAnulare: work.motivAnulare || "",
        anulatDe: work.anulatDe || "",
        installation: work.installation,
        equipmentIds: work.equipmentIds,
        tehnicieni: work.tehnicieni || [],
        dataEmiterii: work.dataEmiterii || "",
        dataInterventie: work.dataInterventie || "",
      },
      currentSession,
      canStart:
        !inactive && actor.role === "tehnician" && assigned(work, user!),
      sheets,
      nextCursor: snapshots.length > 25 ? snapshots[24].id : null,
      completion: completionData
        ? {
            ...completionData,
            ...(deliveryEffect
              ? { delivery: installationDeliveryResult(deliveryEffect) }
              : {}),
          }
        : null,
    };
  }

  /** Release only sessions owned by this work, including legacy/stale sessions. */
  async function terminate(
    actor: InstallationActor,
    workId: string,
    mode: "cancel" | "delete",
    reason?: unknown,
  ) {
    check(
      mode === "delete"
        ? actor.role === "admin"
        : managers.includes(actor.role),
      "Nu aveți dreptul să efectuați această acțiune.",
      403,
    );
    const cancelReason = mode === "cancel" ? text(reason, 10000) : "";
    if (mode === "cancel")
      check(cancelReason.length > 0, "Motivul anulării este obligatoriu.");
    return db.runTransaction(async (tx) => {
      const user = await actorData(tx, actor);
      const ref = workRef(workId);
      const snapshot = await tx.get(ref);
      if (!snapshot.exists && mode === "delete") return { id: workId };
      const work = snapshot.data();
      assertWork(work);
      if (mode === "cancel" && (work.anulat || work.statusLucrare === "Anulat"))
        return { id: workId };
      const sessions = await tx.get(
        db
          .collection("installationTechnicianSessions")
          .where("workId", "==", workId),
      );
      const drafts = await tx.get(
        sheetsRef(workId).where("state", "==", "draft"),
      );
      const now = new Date().toISOString();
      const actorName = user.displayName || user.email || "Dispecer";
      for (const sheet of drafts.docs) {
        const data = sheet.data() as InstallationSheet;
        tx.update(sheet.ref, {
          ...(data.timeIntervals ? { timeIntervals: stopInstallationTime(data.timeIntervals, now) } : {}),
          participants: sheetParticipants(data).map((member) => ({
            ...member,
            active: false,
          })),
          stoppedAt: data.stoppedAt || now,
          updatedAt: now,
          revision: data.revision + 1,
        });
      }
      for (const session of sessions.docs) tx.delete(session.ref);
      const update = {
        statusLucrare: "Arhivată",
        archivedAt: FieldValue.serverTimestamp(),
        archivedBy: actorName,
        anulat: true,
        motivAnulare: cancelReason,
        anulatAt: FieldValue.serverTimestamp(),
        anulatDe: actorName,
        anulatDeId: actor.uid,
        updatedAt: FieldValue.serverTimestamp(),
        notificationRead: false,
        notificationReadBy: [],
        "installation.activeSheetByEquipment": {},
        "installation.awaitingSheetByEquipment": {},
      };
      if (mode === "cancel") tx.update(ref, update);
      else tx.delete(ref);
      audit(tx, workId, actor, mode, {
        releasedUids: sessions.docs.map((doc) => doc.id),
        ...(mode === "cancel" ? { reason: cancelReason } : {}),
      });
      tx.set(db.collection("logs").doc(), {
        timestamp: FieldValue.serverTimestamp(),
        utilizator: actorName,
        utilizatorId: actor.uid,
        actiune: mode === "cancel" ? "Anulare lucrare" : "Ștergere lucrare",
        detalii: mode === "cancel" ? cancelReason : `ID: ${workId}`,
        tip: "Avertisment",
        categorie: "Lucrări",
        lucrareId: workId,
        nrLucrare: work.nrLucrare || "",
        client: work.client || "",
        locatie: work.locatie || "",
        entityType: "Lucrare",
        entityId: workId,
        actionOutcome: "success",
        before: copyKeys(work, [
          "tipLucrare",
          "statusLucrare",
          "statusFacturare",
          "client",
          "locatie",
          "tehnicieni",
        ]),
        ...(mode === "cancel"
          ? {
              after: {
                statusLucrare: "Arhivată",
                anulat: true,
                motivAnulare: cancelReason,
              },
            }
          : {}),
      });
      return { id: workId };
    });
  }

  /** Upload is server-only. A file uploaded before a concurrent close is never added to the signed snapshot. */
  async function photoUploadTarget(
    tx: Transaction, actor: InstallationActor, workId: string, sheetId: string,
    offlineStopCommand?: Command,
  ) {
    const user = await actorData(tx, actor);
    const work = (await tx.get(workRef(workId))).data();
    assertWork(work, true);
    await assertAssigned(tx, work, user);
    const ref = sheetsRef(workId).doc(identifier(sheetId));
    const sheet = (await tx.get(ref)).data() as InstallationSheet | undefined;
    assertPrincipal(sheet, actor.uid);
    if (offlineStopCommand) await validateOfflineStop(db, tx, actor.uid, user.displayName, work, offlineStopCommand, sheet);
    return {ref, sheet};
  }
  async function checkPhotoUpload(
    actor: InstallationActor, workId: string, sheetId: string, fileId: string,
    expectedRevision?: number, offlineStopCommand?: Command,
  ) {
    return db.runTransaction(async tx => {
      const {sheet} = await photoUploadTarget(tx, actor, workId, sheetId, offlineStopCommand);
      if (!sheet.photos.some(p => p.id === fileId)) {
        if (expectedRevision !== undefined)
          check(sheet.revision === expectedRevision, "Fișa a fost modificată. Ciorna este păstrată.", 409);
        check(sheet.photos.length < 4, "Fișa permite maximum 4 fotografii.");
      }
    });
  }
  async function attachPhoto(
    actor: InstallationActor,
    workId: string,
    sheetId: string,
    photo: any,
    remove = false,
    expectedRevision?: number,
    offlineStopCommand?: Command,
  ) {
    return db.runTransaction(async (tx) => {
      const {ref, sheet} = await photoUploadTarget(tx, actor, workId, sheetId, offlineStopCommand);
      if (remove && !sheet.photos.some((p) => p.id === photo.id))
        return { sheet };
      if (!remove && sheet.photos.some((p) => p.id === photo.id)) {
        check(
          sheet.photos.some((p) => p.id === photo.id && p.path === photo.path),
          "Identificator de fotografie reutilizat.",
          409,
        );
        return { sheet };
      }
      if (expectedRevision !== undefined)
        check(sheet.revision === expectedRevision, "Fișa a fost modificată. Ciorna este păstrată.", 409);
      const photos = remove
        ? sheet.photos.filter((p) => p.id !== photo.id)
        : [...sheet.photos, photo];
      check(photos.length <= 4, "Fișa permite maximum 4 fotografii.");
      const frozen = sheet.state === "awaiting_signature"
        ? { frozenDocument: { ...editedFrozenDocument(sheet, fields(sheet)), photos } }
        : {};
      tx.update(ref, {
        photos,
        ...frozen,
        remoteSignatureEpoch: Number((sheet as any).remoteSignatureEpoch || 0) + 1,
        revision: sheet.revision + 1,
        updatedAt: new Date().toISOString(),
      });
      return { sheet: { ...sheet, ...frozen, photos, revision: sheet.revision + 1 } };
    });
  }
  return {
    create,
    addComment,
    comments,
    edit,
    manage,
    archive,
    start,
    save,
    stop,
    sign,
    continueWork,
    complete,
    list,
    cancel: (actor: InstallationActor, workId: string, reason: unknown) =>
      terminate(actor, workId, "cancel", reason),
    delete: (actor: InstallationActor, workId: string) =>
      terminate(actor, workId, "delete"),
    attachPhoto,
    checkPhotoUpload,
  };
}
