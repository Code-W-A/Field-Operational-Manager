import test from "node:test";
import assert from "node:assert/strict";
import { Timestamp } from "firebase-admin/firestore";
import { NextRequest } from "next/server";
import PizZip from "pizzip";

test("HR document downloads normalize Firestore dates before generating documents", async (t) => {
  // Initialize an isolated demo project; all database reads below are stubbed.
  process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS = "true";
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "demo-fom-document-test";
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:9";
  process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9";
  const { adminDb } = require("../firebase/admin");
  const { documentHandlers } = require("./document-http");
  const createdAt = Timestamp.fromDate(new Date("2026-11-04T16:30:27.592Z"));
  let row: Record<string, any>;
  t.mock.method(adminDb, "collection", (collection: string) => ({
    doc: (id: string) => ({
      get: async () => ({
        id,
        exists: collection === "hrRequests",
        data: () => collection === "hrRequests" ? row : undefined,
      }),
    }),
  }));
  const { GET } = documentHandlers(async () => ({ uid: "test-user" }));
  const request = (id = "test-request") => new NextRequest(
    `https://example.invalid/api/mobile/document?requestId=${encodeURIComponent(id)}`,
  );
  const fixture = (kind: string) => ({
    kind,
    requesterUid: "test-user",
    employeeId: "test-employee",
    employeeName: "Angajat Test",
    sectorId: "test-sector",
    documentSerial: 57,
    status: "approved",
    createdAt,
    updatedAt: createdAt,
    payload: {
      kind,
      reason: "Document de test",
      startDate: "2026-11-04",
      endDate: "2026-11-05",
      clientName: "Client Test",
      date: "2026-11-04",
      overtimeHours: 1,
    },
  });
  try {
    for (const kind of ["DEL", "CO", "CFP"]) {
      await t.test(`${kind}: actual DOCX template renders with a Firestore Timestamp`, async () => {
        row = fixture(kind);
        const response = await GET(request());
        assert.equal(response.status, 200, await response.clone().text());
        assert.match(response.headers.get("Content-Type")!, /wordprocessingml/);
        assert.match(response.headers.get("Content-Disposition")!, /\.docx/);
        const zip = new PizZip(Buffer.from(await response.arrayBuffer()));
        const xml = zip.file("word/document.xml")!.asText();
        assert.match(xml, /04\.11\.2026/);
        if (kind === "DEL") assert.match(xml, /05\.11\.2026/);
        assert.doesNotMatch(xml, /Invalid Date|\{\{/);
        assert.equal(row.createdAt, createdAt, "source record is unchanged");
      });
    }
    await t.test("existing PDF requests still download as PDF", async () => {
      row = fixture("ADD_OVERTIME");
      const response = await GET(request());
      assert.equal(response.status, 200);
      assert.match(response.headers.get("Content-Type")!, /application\/pdf/);
      assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
    });
    await t.test("another employee cannot download the request", async () => {
      row = { ...fixture("DEL"), requesterUid: "another-user" };
      const response = await GET(request());
      assert.equal(response.status, 403);
    });
    await t.test("invalid identifiers are rejected", async () => {
      assert.equal((await GET(request("../invalid"))).status, 400);
    });
  } finally {
    t.mock.restoreAll();
    await adminDb.terminate();
  }
});

test("the monthly receipts list downloads as a PDF with only the account's own receipts", async (t) => {
  process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS = "true";
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "demo-fom-document-test";
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:9";
  process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9";
  const { jsPDF } = require("jspdf");
  const { adminDb } = require("../firebase/admin");
  const { documentHandlers } = require("./document-http");
  const bon = (id: string, employeeId: string, date: string, receiptNumber: string, amount: number, status: string) => ({
    id,
    data: {
      kind: "BON", employeeId, requesterUid: employeeId === "emp-1" ? "test-user" : "other-user", sectorId: "dep-1", status,
      payload: { kind: "BON", date, receiptNumber, amount, reason: `Motiv ${receiptNumber}`, receiptPhotoUrl: "https://example.invalid/bon.jpg" },
    },
  });
  let employees = [{ id: "emp-1", data: { userUid: "test-user", nume: "Popescu", prenume: "Ion", sectorIds: ["dep-1"] } }];
  const requests = [
    bon("r1", "emp-1", "2026-12-03", "45", 45.5, "approved"),
    bon("r2", "emp-1", "2026-12-05", "46", 10, "pending"),
    bon("r3", "emp-1", "2026-11-28", "NOIEMBRIE", 7, "approved"),
    bon("r4", "emp-2", "2026-12-04", "STRAIN", 999, "approved"),
    { id: "co", data: { kind: "CO", employeeId: "emp-1", status: "approved", payload: { kind: "CO", startDate: "2026-12-01", endDate: "2026-12-02" } } },
  ];
  const queried: string[] = [];
  t.mock.method(adminDb, "collection", (collection: string) => ({
    where: (field: string, _op: string, value: unknown) => ({
      get: async () => {
        queried.push(`${collection}.${field}=${value}`);
        const source = collection === "hrEmployees" ? employees : collection === "hrRequests" ? requests : [];
        const docs = source.filter((d) => (d.data as any)[field] === value).map((d) => ({ id: d.id, data: () => d.data }));
        return { size: docs.length, docs };
      },
    }),
    doc: (id: string) => ({
      get: async () => ({ id, exists: collection === "hrDepartments" && id === "dep-1", data: () => collection === "hrDepartments" && id === "dep-1" ? { name: "Tehnic" } : undefined }),
    }),
  }));
  const { GET } = documentHandlers(async () => ({ uid: "test-user", displayName: "Ion", role: "tehnician" }));
  const request = (month: string) => new NextRequest(`https://example.invalid/api/mobile/document?receiptMonth=${encodeURIComponent(month)}`);
  try {
    await t.test("own receipts of the month, with totals", async () => {
      const texts: string[] = [];
      const event = ["initialized", function (this: any) {
        const original = this.text;
        this.text = function (this: any, ...args: any[]) {
          texts.push(Array.isArray(args[0]) ? args[0].join(" ") : String(args[0]));
          return original.apply(this, args);
        };
      }];
      jsPDF.API.events.push(event);
      let response: Response;
      try {
        response = await GET(request("2026-12"));
      } finally {
        jsPDF.API.events.splice(jsPDF.API.events.indexOf(event), 1);
      }
      assert.equal(response.status, 200, await response.clone().text());
      assert.match(response.headers.get("Content-Type")!, /application\/pdf/);
      assert.equal(response.headers.get("Content-Disposition"), 'attachment; filename="Lista_bonuri_2026-12_Popescu_Ion.pdf"');
      assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
      assert.ok(queried.includes("hrRequests.employeeId=emp-1"), queried.join(", "));
      assert.ok(texts.includes("Salariat: Popescu Ion"));
      assert.ok(texts.includes("Departament: Tehnic"));
      assert.ok(texts.includes("Motiv 45") && texts.includes("Motiv 46"));
      assert.ok(!texts.some((text) => /STRAIN|NOIEMBRIE/.test(text)), "other employees and other months are excluded");
      assert.ok(texts.includes("Total bonuri (2):") && texts.includes("55,50 lei"));
      assert.ok(texts.includes("Total aprobat de decontat (1):") && texts.includes("45,50 lei"));
    });
    await t.test("invalid months are rejected", async () => {
      for (const month of ["2026-13", "2026-1", "../x", ""]) {
        assert.equal((await GET(request(month))).status, 400, month);
      }
    });
    await t.test("an account without exactly one HR employee gets no list", async () => {
      employees = [];
      assert.equal((await GET(request("2026-12"))).status, 409);
      employees = [
        { id: "emp-1", data: { userUid: "test-user", nume: "A", prenume: "B", sectorIds: [] } },
        { id: "emp-3", data: { userUid: "test-user", nume: "C", prenume: "D", sectorIds: [] } },
      ];
      assert.equal((await GET(request("2026-12"))).status, 409);
    });
  } finally {
    t.mock.restoreAll();
  }
});
