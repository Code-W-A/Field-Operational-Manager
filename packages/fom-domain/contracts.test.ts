import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertCommand,
  checklistFromSettings,
  completeRevisionSections,
  emptyBundle,
  readBootstrap,
  FOM_CONTRACT_VERSION,
  interventionPatch,
  validateRevision,
  validateProducts,
  isPngSignature,
  requestCreateDraft,
  requestPeriod,
  timestampMillis,
  equipmentFor,
  assigned,
  readInstallation,
  type Command,
  type CanonicalCommand,
} from "./index";
import { fields, signatures, verifyQr } from "./installation-validation";
import { validateHrRequestCreateInput } from "./hr-validation";
import { validateHrRequestCreateInput as webHrValidation } from "../../lib/hr/request-validation";
import { fields as webInstallationFields } from "../../lib/installations/validation";
const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1UAAAAASUVORK5CYII=";
const command = (
  action: Command["action"],
  payload: Command["payload"],
): Command => ({
  mutationId: "contract_command",
  action,
  entityId: "work-1",
  occurredAt: "2026-10-07T10:00:00Z",
  baseVersion: null,
  payload,
});
const sections = [
  {
    id: "root__root",
    title: "Control",
    items: [{ id: "item-1", label: "Stare", state: "functional" as const }],
  },
];
test("all action payloads retain the Next.js contract and old unversioned queues", () => {
  const fixtures: CanonicalCommand[] = [
    { ...command("verify", {}), action: "verify", payload: { code: "QR-1" } },
    {
      ...command("intervention.save", {}),
      action: "intervention.save",
      payload: {
        constatareLaLocatie: "Constatare",
        statusEchipament: "Funcțional",
      },
    },
    {
      ...command("postpone", {}),
      action: "postpone",
      payload: { motivAmanare: "Piesa necesară lipsește" },
    },
    {
      ...command("revision.save", {}),
      action: "revision.save",
      payload: { equipmentId: "eq-1", sections },
    },
    {
      ...command("report.later", {}),
      action: "report.later",
      payload: { products: [] },
    },
    {
      ...command("report.finalize", {}),
      action: "report.finalize",
      payload: { semnaturaTehnician: png, semnaturaBeneficiar: png },
    },
    {
      ...command("attendance.start", {}),
      action: "attendance.start",
      payload: { specialDayConfirmed: true },
    },
    {
      ...command("attendance.stop", {}),
      action: "attendance.stop",
      payload: {},
    },
    {
      ...command("request.create", {}),
      action: "request.create",
      payload: {
        kind: "CO",
        sectorId: "department-1",
        payload: { kind: "CO", startDate: "2026-12-01", endDate: "2026-12-02" },
      },
    },
    {
      ...command("notification.read", {}),
      action: "notification.read",
      payload: {},
    },
    {
      ...command("installation", {}),
      action: "installation",
      payload: { action: "start", equipmentId: "eq-1", qrRaw: "QR-1" },
    },
  ];
  for (const fixture of fixtures) {
    assert.doesNotThrow(() =>
      assertCommand(JSON.parse(JSON.stringify(fixture))),
    );
    assert.doesNotThrow(() =>
      assertCommand({ ...fixture, contractVersion: FOM_CONTRACT_VERSION }),
    );
  }
});
test("reject malformed envelope, unsupported versions, and payloads before writing", () => {
  for (const change of [
    { contractVersion: 2 },
    { entityId: "" },
    { baseVersion: 1 },
    { payload: [] },
    { occurredAt: "never" },
    { predecessorId: "foreign/path" },
  ])
    assert.throws(() =>
      assertCommand({ ...command("verify", { code: "QR" }), ...change }),
    );
  assert.throws(() =>
    assertCommand(command("postpone", { motivAmanare: "scurt" })),
  );
  assert.throws(() =>
    assertCommand(command("notification.read", { tehnicieni: ["outsider"] })),
  );
  assert.throws(() =>
    assertCommand(
      command("revision.save", {
        equipmentId: "eq",
        sections: [{ id: "x", title: "X", items: null }],
      }),
    ),
  );
  assert.throws(() =>
    assertCommand(
      command("request.create", {
        kind: "CO",
        sectorId: "department",
        payload: { kind: "CM", startDate: "2026-12-01", endDate: "2026-12-02" },
      }),
    ),
  );
});
test("legacy fields and frozen snapshots roundtrip without migration or mutation", () => {
  const legacy = {
    id: "old",
    tipLucrare: "Intervenție",
    statusLucrare: "Finalizat",
    tehnicieni: ["Tehnician"],
    echipamentCod: "OLD-QR",
    anOldExtension: { keep: true },
    raportSnapshot: {
      dataGenerare: "2020-01-01T10:00:00Z",
      clientInfo: { nume: "Nume semnat" },
      numarRaport: "#000012",
      imaginiDefecte: [
        { url: "https://storage.test/legacy.jpg", fileName: "legacy.jpg" },
      ],
      products: [{ name: "Legacy", quantity: 0, price: 0, um: "buc" }],
    },
  };
  const bundle = { ...emptyBundle(), works: [legacy] };
  const before = JSON.stringify(bundle);
  assert.deepEqual(
    readBootstrap({ projectId: "demo-contract", bundle }, "demo-contract")
      .works[0],
    legacy,
  );
  assert.equal(JSON.stringify(bundle), before);
  assert(
    assigned(legacy, {
      uid: "tech",
      displayName: "Tehnician",
      role: "tehnician",
    }),
  );
  assert.equal(equipmentFor(legacy)[0].code, "OLD-QR");
  assert.throws(() =>
    readBootstrap({ projectId: "other", bundle }, "demo-contract"),
  );
  assert.throws(() =>
    readBootstrap(
      { projectId: "demo-contract", contractVersion: 2, bundle },
      "demo-contract",
    ),
  );
  assert.throws(() =>
    readBootstrap(
      { projectId: "demo-contract", bundle: { ...bundle, works: [{}] } },
      "demo-contract",
    ),
  );
});
test("warranty writes are whitelisted and preserve private note as a separate field", () => {
  const patch = interventionPatch(
    {
      constatareLaLocatie: "C",
      notaInternaTehnician: "Internă",
      tehnicianGarantieDecizie: "nu_intra",
      tehnicianGarantieNuIntraMotiv: " Uzură ",
      necesitaOferta: false,
      comentariiOferta: "old",
      raportGenerat: true,
      tehnicieni: [],
    },
    { tipLucrare: "Intervenție în garanție" },
  );
  assert.equal(patch.tehnicianGarantieNuIntraMotiv, "Uzură");
  assert.equal(patch.tehnicianConfirmaGarantie, false);
  assert.equal(patch.comentariiOferta, "");
  assert(!("raportGenerat" in patch));
  assert(!("tehnicieni" in patch));
  assert.throws(() =>
    interventionPatch(
      { tehnicianGarantieDecizie: "nu_intra" },
      { tipLucrare: "Intervenție în garanție" },
    ),
  );
});
test("revision identity and states must match the equipment's frozen checklist", () => {
  assert.deepEqual(
    validateRevision(sections, sections),
    sections.map((s) => ({
      ...s,
      items: s.items.map((i) => ({ ...i, obs: "" })),
    })),
  );
  assert.throws(() =>
    validateRevision([{ ...sections[0], id: "other" }], sections),
  );
  assert.throws(() =>
    validateRevision(
      [
        {
          ...sections[0],
          items: [{ ...sections[0].items[0], state: undefined }],
        },
      ],
      sections,
    ),
  );
});
test("portable PNG validation and products preserve the web formats", () => {
  assert(isPngSignature(png));
  assert(!isPngSignature("data:image/png;base64,SGVsbG8="));
  assert.deepEqual(
    validateProducts([
      { name: "Piesă", quantity: "2", price: "25", um: "buc", total: 999 },
    ]),
    [{ id: "", name: "Piesă", quantity: 2, price: 25, um: "buc", total: 50 }],
  );
  assert.throws(() =>
    validateProducts([{ name: "Piesă", quantity: -1, price: 25 }]),
  );
});
test("web import paths and mobile imports execute the same HR and installation validators", () => {
  assert.equal(webHrValidation, validateHrRequestCreateInput);
  assert.equal(webInstallationFields, fields);
  const input = {
    finding: "Constatare",
    operations: "Montaj",
    installationStatus: "blocked",
    blockReason: "Piese lipsă",
    internalNote: "Internă",
  };
  assert.deepEqual(fields(input, true), input);
  assert.throws(() => fields({ ...input, blockReason: "" }, true));
  const signed = signatures(
    {
      beneficiaryName: "Beneficiar",
      technicianSignature: png,
      beneficiarySignature: png,
      technicianName: "Spoof",
    },
    "Principal",
  );
  assert.equal(signed.technicianName, "Principal");
  verifyQr(
    '{"type":"equipment","id":"eq","code":"QR","client":"Client","location":"Loc"}',
    { id: "eq", code: "QR", name: "Eq", model: "" },
    "Client",
    "Loc",
  );
  assert.throws(() =>
    verifyQr(
      "other",
      { id: "eq", code: "QR", name: "Eq", model: "" },
      "Client",
      "Loc",
    ),
  );
});
test("offline medical draft is distinct from server-ready request", () => {
  const input = {
    kind: "CM",
    sectorId: "department",
    payload: { kind: "CM", startDate: "2026-12-01", endDate: "2026-12-02" },
  };
  assert.deepEqual(requestCreateDraft(input, true), input);
  assert.throws(() => assertCommand(command("request.create", input)));
  assert.throws(() => requestCreateDraft(input));
  assert.equal(
    requestPeriod({
      payload: {
        kind: "IN",
        date: "2026-12-01",
        startTime: "10:00",
        endTime: "11:00",
      },
    }).start,
    "2026-12-01",
  );
});
test("receipt (BON) requests: one validated request per receipt, photo resolved by the upload", () => {
  const receipt = {
    kind: "BON",
    sectorId: "department",
    payload: {
      kind: "BON",
      date: "2026-12-03",
      receiptNumber: "0045",
      amount: 45.5,
      reason: "Cabluri pentru instalare",
    },
  };
  // The phone validates the draft before the photo is uploaded…
  assert.deepEqual(requestCreateDraft(receipt, true), receipt);
  assert.throws(() => requestCreateDraft(receipt), /Fotografiază bonul/);
  // …and the server-ready command must carry the uploaded photo.
  assert.throws(() => assertCommand(command("request.create", receipt)));
  const ready = {
    ...receipt,
    payload: { ...receipt.payload, receiptPhotoUrl: "https://storage.example/bon.jpg" },
  };
  assert.doesNotThrow(() => assertCommand(command("request.create", ready)));
  assert.doesNotThrow(() =>
    assertCommand({ ...command("request.create", ready), contractVersion: FOM_CONTRACT_VERSION }),
  );
  for (const [patch, message] of [
    [{ amount: 45.505 }, /două zecimale/],
    [{ amount: "45,50" }, /două zecimale/],
    [{ amount: 0 }, /două zecimale/],
    [{ amount: 100000.01 }, /cel mult/],
    [{ receiptNumber: "  " }, /numărul bonului/],
    [{ reason: "" }, /motivul achiziției/],
    [{ date: "2026-02-30" }, /data bonului/],
    [{ date: "2999-01-01" }, /viitor/],
  ] as const) {
    assert.throws(
      () => assertCommand(command("request.create", { ...ready, payload: { ...ready.payload, ...patch } })),
      message,
    );
  }
  // A kind mismatch between request and payload is still refused.
  assert.throws(() =>
    assertCommand(command("request.create", { ...ready, kind: "CO" })),
  );
  // Lists (old and new) read the receipt date as the request period.
  assert.equal(requestPeriod({ payload: ready.payload as any }).start, "2026-12-03");
  assert.equal(requestPeriod({ payload: ready.payload as any }).end, "");
  // Reads are lenient: a bundle with a receipt request still loads.
  const bundle = { ...emptyBundle(), requests: [{ id: "r1", kind: "BON", status: "pending", payload: ready.payload }] };
  assert.doesNotThrow(() => readBootstrap({ projectId: "p", bundle }, "p"));
});
test("timestamp adapters support existing SDK/numeric/JSON values without changing stored fields", () => {
  const ms = Date.parse("2026-10-07T10:00:00Z");
  assert.equal(timestampMillis(ms), ms);
  assert.equal(timestampMillis(new Date(ms).toISOString()), ms);
  assert.equal(timestampMillis({ seconds: ms / 1000, nanoseconds: 0 }), ms);
  assert.equal(timestampMillis({ toMillis: () => ms }), ms);
  assert.equal(timestampMillis("invalid"), undefined);
});
test("installation reads reject unknown schema versions and malformed sessions", () => {
  const value = {
    work: { id: "work", installation: { schemaVersion: 1 } },
    canStart: true,
    sheets: [],
    currentSession: null,
  };
  assert.equal(readInstallation(value), value);
  assert.throws(() =>
    readInstallation({
      ...value,
      work: { ...value.work, installation: { schemaVersion: 2 } },
    }),
  );
  assert.throws(() =>
    readInstallation({ ...value, currentSession: { role: "principal" } }),
  );
});


test("revision includes direct points and nested categories at every level", () => {
  const settings = [
    { id: "root", name: "Fișă" },
    { id: "root-point", parentId: "root", type: "variable", name: "Rădăcină" },
    { id: "category", parentId: "root", name: "Categorie" },
    { id: "direct", parentId: "category", type: "variable", name: "Direct" },
    { id: "sub", parentId: "category", name: "Subcategorie" },
    { id: "nested", parentId: "sub", type: "variable", name: "Imbricat" },
    { id: "deep", parentId: "sub", name: "Nivel suplimentar" },
    { id: "deep-point", parentId: "deep", type: "variable", name: "Adânc" },
    { id: "other", parentId: "unrelated", type: "variable", name: "Altă fișă" },
  ];
  const checklist = checklistFromSettings(settings, "root");
  assert.deepEqual(checklist.map(s => s.id), ["root__root", "category", "sub", "deep"]);
  assert.deepEqual(checklist.flatMap(s => s.items.map(i => i.id)), ["root-point", "direct", "nested", "deep-point"]);
  assert.deepEqual(checklistFromSettings([{ id: "loop", parentId: "loop" }], "loop"), []);
});

test("unfinished revision recovery preserves answers and requires the missing points", () => {
  const saved = [{ id: "category", title: "Original", items: [
    { id: "a", label: "Original label", state: "nefunctional" as const, obs: "De reparat" },
    { id: "manual-1", label: "Manual", state: "na" as const, obs: "Păstrat" },
  ] }];
  const before = JSON.stringify(saved);
  const checklist = [
    { id: "category", title: "Actual", items: [{ id: "a", label: "Actual" }, { id: "b", label: "Lipsă" }] },
    { id: "sub", title: "Subcategorie", items: [{ id: "c", label: "Omisiune" }] },
  ];
  const recovered = completeRevisionSections(saved, checklist);
  assert.equal(JSON.stringify(saved), before);
  assert.deepEqual(recovered[0].items.slice(0, 2), saved[0].items);
  assert.equal(recovered[0].title, "Original");
  assert.deepEqual(recovered.map(s => s.items.length), [3, 1]);
  assert.deepEqual(completeRevisionSections(recovered, checklist), recovered);
  assert.throws(() => validateRevision(saved, recovered, { customItems: true }));
  assert.throws(() => validateRevision(recovered, recovered, { customItems: true }));
  assert.doesNotThrow(() => validateRevision(recovered, recovered, { customItems: true, draft: true }));
  const answered = recovered.map(s => ({ ...s, items: s.items.map(i => ({ ...i, state: i.state || "functional" as const })) }));
  assert.doesNotThrow(() => validateRevision(answered, recovered, { customItems: true }));
  // Removing a manual point from a local draft must not restore it from the server base.
  const draft = saved.map(s => ({ ...s, items: s.items.filter(i => !i.id.startsWith("manual-")) }));
  assert.deepEqual(completeRevisionSections(draft, saved), draft);
});
