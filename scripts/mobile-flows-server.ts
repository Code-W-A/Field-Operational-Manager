/**
 * TEST ONLY. The mobile API (/api/mobile/*) of FOM Teren served by the REAL services
 * (technicianService, installationService, mobileAccessService) on the Firestore emulator,
 * with the same error mapping as lib/technician/http.ts. Started by the Expo app's
 * scripts/verify-revision-installation.cjs; never deployed, and it refuses to start
 * without FIRESTORE_EMULATOR_HOST.
 *
 * Differences from the deployed routes, on purpose:
 * - identity comes from the `x-test-uid` header (no Firebase ID token);
 * - photo bytes are not written to Storage (the mobileFiles receipt and attachPhoto are real);
 * - delivery effects (e-mails, PDF) are not sent.
 * `/__test/*` seeds data and acts as the dispatcher (web edits, cancel, comments…).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, FieldValue, Timestamp } from "firebase-admin/firestore";
import { technicianService, TechnicianError, serial } from "@/lib/technician/service";
import { installationService } from "@/lib/installations/service";
import { InstallationError } from "@/lib/installations/validation";
import { mobileAccessService, MobileAccessError } from "@/lib/mobile/access";
import { attendanceReceipt } from "@/lib/technician/command-receipt";
import { parseLeftoverBody, storeLeftover } from "@/lib/mobile/leftovers";
import {
  FOM_CONTRACT_VERSION,
  DomainError,
  assertCommand,
  attendanceFreeAction,
  assigned,
} from "@/packages/fom-domain";
import { fileSizeLimit, LEGACY_FILE_BYTES, PHOTO_TOO_LARGE_MESSAGE } from "@/packages/fom-domain/photo-limits";
import { mobileErrorCode } from "@/packages/fom-domain/error-codes";

const host = process.env.FIRESTORE_EMULATOR_HOST || "";
if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host))
  throw new Error("mobile-flows-server rulează doar pe emulatorul Firestore (FIRESTORE_EMULATOR_HOST).");
const projectId = process.env.FOM_TEST_PROJECT || "demo-fom-mobile-flows";
if (!projectId.startsWith("demo-")) throw new Error("Proiectul de test trebuie să înceapă cu demo-.");
const app = initializeApp({ projectId }, "mobile-flows");
const db = getFirestore(app);
const service = technicianService(db);
const installations = installationService(db);
const access = mobileAccessService(db);
const manager = { uid: "dispatcher", role: "dispecer" };

type Logged = { at: number; method: string; path: string; uid: string; action?: string; sub?: string; status: number; error?: string };
let requests: Logged[] = [];

class HttpFailure extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}
/** The same mapping as failure() in lib/technician/http.ts. */
function failure(e: unknown) {
  const status =
    e instanceof TechnicianError || e instanceof InstallationError || e instanceof HttpFailure
      ? (e as any).status
      : e instanceof DomainError || e instanceof SyntaxError
        ? 400
        : 500;
  if (status === 500) console.error("[mobile-flows] 500", e);
  return {
    status,
    body: {
      code: e instanceof MobileAccessError ? e.code : mobileErrorCode((e as Error).message, status),
      error: status === 500 ? "Operația nu a putut fi procesată. Reîncearcă." : (e as Error).message,
      kind: status === 409 ? "conflict" : status === 401 || status === 403 ? "blocked" : status >= 500 ? "retryable" : "validation",
    },
  };
}

/** JSON with markers: {$ts: iso} → Timestamp, {$now: true} → server time, {$delete: true}. */
function revive(value: any): any {
  if (Array.isArray(value)) return value.map(revive);
  if (value && typeof value === "object") {
    if (typeof value.$ts === "string") return Timestamp.fromDate(new Date(value.$ts));
    if (value.$now === true) return FieldValue.serverTimestamp();
    if (value.$delete === true) return FieldValue.delete();
    if (Array.isArray(value.$union)) return FieldValue.arrayUnion(...value.$union.map(revive));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, revive(v)]));
  }
  return value;
}

async function identity(req: IncomingMessage) {
  const uid = String(req.headers["x-test-uid"] || "");
  if (!uid) throw new TechnicianError("Autentificare necesară.", 401);
  // As technicianActor(): role, disabled account and unique display name.
  return service.actor(uid);
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** POST /api/mobile/files as lib/technician/files-http.ts (mobile), without Storage. */
async function upload(req: IncomingMessage, raw: Buffer) {
  const a = await identity(req);
  const form = await new Request("http://local/api/mobile/files", {
    method: "POST",
    headers: { "content-type": String(req.headers["content-type"] || "") },
    body: new Uint8Array(raw),
  }).formData();
  const fileId = String(form.get("fileId")),
    workId = String(form.get("workId") || ""),
    purpose = String(form.get("purpose"));
  const file = form.get("file");
  if (form.has("offlineStopCommand") || form.has("privateDraft") || form.has("directPhoto") || form.get("uploadMode") === "authorize")
    throw new TechnicianError("Mod de încărcare neacoperit de serverul de test.", 400);
  await access.requireAccess(a.uid, purpose !== "attendance-selfie" && purpose !== "medical");
  const sizeLimit = ["photo", "installation", "leftover"].includes(purpose) && file instanceof File ? fileSizeLimit(file.type) : LEGACY_FILE_BYTES;
  if (
    !/^[\w-]{8,120}$/.test(fileId) ||
    !(file instanceof File) ||
    !file.size ||
    file.size > sizeLimit ||
    !["image/png", "image/jpeg", "application/pdf"].includes(file.type)
  )
    throw new TechnicianError(
      sizeLimit > LEGACY_FILE_BYTES && file instanceof File && file.size > sizeLimit
        ? PHOTO_TOO_LARGE_MESSAGE
        : "Fișier invalid; limita este 3 MB (JPEG, PNG sau PDF).",
    );
  const bytes = Buffer.from(await file.arrayBuffer());
  const signatureOk =
    file.type === "image/png"
      ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : file.type === "image/jpeg"
        ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        : bytes.subarray(0, 5).toString() === "%PDF-";
  if (!signatureOk) throw new TechnicianError("Conținutul fișierului nu corespunde formatului.");
  if (!["photo", "installation", "leftover"].includes(purpose)) throw new TechnicianError("Scop de fișier invalid.");
  if (!/^[\w-]{1,160}$/.test(workId) || file.type === "application/pdf") throw new TechnicianError("Fotografie invalidă.");
  if (purpose !== "leftover") {
    const w = await db.collection("lucrari").doc(workId).get();
    if (!assigned(w.data() || {}, a) || w.data()?.raportDataLocked) throw new TechnicianError("Tichet inaccesibil.", 403);
  }
  const path = `mobile/${a.uid}/${workId}/${fileId}`,
    ref = db.collection("mobileFiles").doc(`${a.uid}_${fileId}`),
    digest = createHash("sha256").update(bytes).digest("hex"),
    sheetId = String(form.get("sheetId") || "");
  const allocation = await db.runTransaction(async (tx) => {
    const prior = await tx.get(ref);
    if (prior.exists) {
      if (prior.data()?.path !== path || prior.data()?.digest !== digest || prior.data()?.purpose !== purpose || prior.data()?.sheetId !== sheetId)
        throw new TechnicianError("Identificator reutilizat.", 409);
      return prior.data()!;
    }
    const value = { path, digest, purpose, sheetId, token: randomUUID(), status: "uploading" };
    tx.set(ref, value);
    return value;
  });
  if (allocation.status === "ready") {
    const { token: _t, digest: _d, status: _s, ...result } = allocation as any;
    return result;
  }
  const meta = {
    id: fileId,
    path,
    url: `https://storage.test/${encodeURIComponent(path)}?alt=media&token=${allocation.token}`,
    name: file.name,
    fileName: file.name,
    contentType: file.type,
    size: file.size,
    createdAt: new Date().toISOString(),
    uploadedAt: new Date().toISOString(),
    compressed: false,
    uploadedBy: a.uid,
    workId,
    purpose,
  };
  let result: any = meta;
  if (purpose === "installation") {
    const attached = await installations.attachPhoto(
      a,
      workId,
      sheetId,
      { id: fileId, path, name: file.name, contentType: file.type },
      false,
      form.has("sheetRevision") ? Number(form.get("sheetRevision")) : undefined,
    );
    result = { ...meta, sheet: attached.sheet };
  }
  await ref.set({ ...allocation, ...result, status: "ready" });
  return result;
}

async function api(req: IncomingMessage, url: URL, raw: Buffer, log: Logged) {
  const q = url.searchParams;
  if (url.pathname === "/api/mobile/terms") {
    const a = await identity(req);
    return {
      contractVersion: FOM_CONTRACT_VERSION,
      access: req.method === "POST" ? await access.accept(a.uid, JSON.parse(raw.toString("utf8"))) : await access.status(a.uid),
    };
  }
  if (url.pathname === "/api/mobile/bootstrap") {
    const a = await identity(req);
    const status = await access.requireAccess(a.uid, false);
    const code = q.get("code");
    const workId = q.get("installation");
    if (code || workId) await access.requireAccess(a.uid);
    if (workId) return installations.list(a, workId, q.get("cursor") || undefined);
    const attendanceOnly = q.get("attendance") === "1";
    const bundle = code
      ? undefined
      : status.activeSessionId && !attendanceOnly
        ? await service.bundle(a.uid)
        : await access.attendanceBundle(a.uid, !attendanceOnly);
    return {
      contractVersion: FOM_CONTRACT_VERSION,
      projectId,
      access: status,
      bundle,
      history: code ? await service.history(a.uid, code) : undefined,
    };
  }
  if (url.pathname === "/api/mobile/commands" && req.method === "GET") {
    const a = await identity(req);
    const context = q.has("attendanceId") || q.has("action") ? { action: q.get("action") || "", attendanceId: q.get("attendanceId") || "" } : undefined;
    return attendanceReceipt(db, a.uid, q.get("mutationId") || "", context);
  }
  if (url.pathname === "/api/mobile/commands" && req.method === "POST") {
    const a = await identity(req);
    const text = raw.toString("utf8");
    if (text.length > 900000) throw new HttpFailure("Comanda este prea mare.", 413);
    const command = JSON.parse(text);
    log.action = command?.action;
    log.sub = command?.payload?.action;
    assertCommand(command);
    await access.requireAccess(a.uid, !attendanceFreeAction(command.action) && !command.offlineWork && !command.offlineStop);
    const result = await service.command(a.uid, command, "mobile");
    return { ...result, contractVersion: FOM_CONTRACT_VERSION };
  }
  if (url.pathname === "/api/mobile/files" && req.method === "POST") return upload(req, raw);
  if (url.pathname === "/api/mobile/leftovers" && req.method === "POST") {
    const a = await identity(req);
    await access.requireAccess(a.uid);
    const form = parseLeftoverBody(raw.toString("utf8"));
    log.action = "leftover";
    log.sub = form.key;
    return { ok: true, stored: await storeLeftover(db, a, form) };
  }
  if (url.pathname === "/api/mobile/support-reports" && req.method === "POST") {
    await identity(req);
    const id = randomUUID();
    await db.collection("mobileErrorReports").doc(id).set({ ...JSON.parse(raw.toString("utf8") || "{}"), receivedAt: FieldValue.serverTimestamp() });
    return { ok: true, id };
  }
  throw new HttpFailure("Rută necunoscută în serverul de test.", 404);
}

async function control(url: URL, raw: Buffer) {
  const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
  switch (url.pathname) {
    case "/__test/reset": {
      const r = await fetch(`http://${host}/emulator/v1/projects/${projectId}/databases/(default)/documents`, { method: "DELETE" });
      if (!r.ok) throw new Error(`Resetarea emulatorului a eșuat: ${r.status}`);
      requests = [];
      return { ok: true };
    }
    case "/__test/set": {
      // {docs: {path: data}}: plain writes (users, clients, settings, tickets, attendance…).
      const batch = db.batch();
      for (const [path, data] of Object.entries(body.docs || {})) batch.set(db.doc(path), revive(data), { merge: !!body.merge });
      await batch.commit();
      return { ok: true };
    }
    case "/__test/update": {
      // A web edit (dispatcher): the ticket version moves like updateLucrare does.
      await db.doc(body.path).update(revive({ ...body.data, ...(body.touch === false ? {} : { updatedAt: { $now: true } }) }));
      return serial((await db.doc(body.path).get()).data());
    }
    case "/__test/delete": {
      await db.doc(body.path).delete();
      return { ok: true };
    }
    case "/__test/installation": {
      // Dispatcher operations of the installation service: create, edit, cancel, addComment, continueWork, manage, archive.
      const op = body.op as keyof typeof installations;
      const fn = installations[op] as any;
      if (typeof fn !== "function") throw new HttpFailure(`Operație necunoscută: ${String(op)}`, 400);
      return serial(await fn(body.actor || manager, ...(body.args || [])));
    }
    case "/__test/command": {
      // Another phone (or an older app) sending a command directly.
      return serial(await service.command(body.uid, body.command, body.channel || "mobile"));
    }
    case "/__test/doc": {
      const snap = await db.doc(body.path).get();
      return snap.exists ? serial({ ...snap.data(), id: snap.id }) : null;
    }
    case "/__test/collection": {
      const snap = await db.collection(body.path).get();
      return serial(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    }
    case "/__test/requests":
      return requests;
    default:
      throw new HttpFailure("Control necunoscut.", 404);
  }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body ?? null));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://local");
  const raw = await readBody(req);
  if (url.pathname.startsWith("/__test/")) {
    try {
      send(res, 200, await control(url, raw));
    } catch (e) {
      const { status, body } = failure(e);
      send(res, status, body);
    }
    return;
  }
  const log: Logged = { at: Date.now(), method: req.method || "GET", path: url.pathname + url.search, uid: String(req.headers["x-test-uid"] || ""), status: 200 };
  requests.push(log);
  try {
    send(res, 200, await api(req, url, raw, log));
  } catch (e) {
    const { status, body } = failure(e);
    log.status = status;
    log.error = body.error;
    send(res, status, body);
  }
});
server.listen(Number(process.env.PORT || 0), "127.0.0.1", () => {
  const address = server.address();
  console.log(`MOBILE_FLOWS_SERVER_READY ${typeof address === "object" && address ? address.port : ""}`);
});
