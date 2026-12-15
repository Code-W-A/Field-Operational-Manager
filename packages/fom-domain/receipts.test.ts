import { test } from "node:test";
import assert from "node:assert/strict";
import {
  receiptDocumentType,
  defaultReceiptMonth,
  duplicateReceiptMessage,
  findDuplicateReceipt,
  formatLei,
  formatReceiptDate,
  formatReceiptMonth,
  normalizeReceiptNumber,
  parseLeiAmount,
  receiptDetailLines,
  receiptListModel,
  receiptMonthBounds,
  receiptMonths,
  receiptSummary,
  receiptToday,
  sameReceipt,
  validateReceiptPayload,
} from "./receipts";
import { HR_KINDS, HR_REQUEST_KINDS, validateHrRequestPayload } from "./index";

const receipt = (
  id: string,
  date: string,
  amount: number,
  status = "pending",
  extra: Record<string, unknown> = {},
) => ({
  id,
  kind: "BON",
  status,
  documentSerial: Number(id.replace(/\D/g, "")) || undefined,
  payload: {
    kind: "BON" as const,
    date,
    receiptNumber: `N${id}`,
    amount,
    reason: `Motiv ${id}`,
    receiptPhotoUrl: `https://storage.example/${id}.jpg`,
    ...extra,
  },
});

test("the receipt kind is registered for commands and labels", () => {
  assert.ok((HR_REQUEST_KINDS as readonly string[]).includes("BON"));
  assert.equal(HR_KINDS.BON, "Documente decont");
});

test("amounts typed on the phone or on the web are read as lei with two decimals", () => {
  const cases: Array<[unknown, number | null]> = [
    ["45,50", 45.5],
    ["45.5", 45.5],
    ["45", 45],
    [" 7,05 lei", 7.05],
    ["0,01", 0.01],
    ["1.234,50", 1234.5],
    ["1 234,5", 1234.5],
    ["100000", 100000],
    [45.5, 45.5],
    // Ambiguous forms are refused, never guessed (a ×1000 mistake is worse than an error).
    ["1.234", null],
    ["100.000", null],
    ["1,234.50", null],
    ["45,505", null],
    ["45.505", null],
    ["45,", null],
    [",5", null],
    ["", null],
    ["abc", null],
    ["0", null],
    ["-5", null],
    ["1,2,3", null],
    ["100000,01", null],
    [45.505, null],
    [Number.NaN, null],
    [undefined, null],
  ];
  for (const [input, expected] of cases)
    assert.equal(parseLeiAmount(input), expected, `parseLeiAmount(${JSON.stringify(input)})`);
});

test("lei are formatted the Romanian way, identically everywhere", () => {
  assert.equal(formatLei(1234.5), "1.234,50 lei");
  assert.equal(formatLei(0.1 + 0.2), "0,30 lei");
  assert.equal(formatLei(1000000), "1.000.000,00 lei");
  assert.equal(formatLei(7), "7,00 lei");
  assert.equal(formatReceiptDate("2026-12-03"), "03.12.2026");
  assert.equal(formatReceiptMonth("2026-12"), "Decembrie 2026");
  assert.equal(formatReceiptMonth("2027-01"), "Ianuarie 2027");
  assert.deepEqual(receiptMonthBounds("2026-02"), { start: "2026-02-01", end: "2026-02-28" });
  assert.deepEqual(receiptMonthBounds("2028-02"), { start: "2028-02-01", end: "2028-02-29" });
  assert.equal(
    receiptSummary({ receiptNumber: "4567", amount: 45.5 }),
    "Bon nr. 4567 · 45,50 lei",
  );
});

test("«today» is the Romanian day, so a receipt from this evening is not in the future", () => {
  // 13.12.2026 22:30 UTC is already 14.12.2026 in Bucharest (UTC+2).
  assert.equal(receiptToday(Date.UTC(2026, 11, 13, 22, 30)), "2026-12-14");
  const payload = receipt("r1", "2026-12-14", 10).payload;
  assert.equal(validateReceiptPayload(payload, "2026-12-14"), null);
  assert.match(String(validateReceiptPayload(payload, "2026-12-13")), /viitor/);
});

test("every field of a receipt is required and bounded", () => {
  const ok = receipt("r1", "2026-12-03", 45.5).payload;
  assert.equal(validateReceiptPayload(ok, "2026-12-14"), null);
  assert.equal(validateHrRequestPayload("BON", ok as any), null);
  const broken: Array<[Record<string, unknown>, RegExp]> = [
    [{ date: "" }, /data bonului/],
    [{ receiptNumber: "" }, /numărul bonului/],
    [{ receiptNumber: "x".repeat(41) }, /40 de caractere/],
    [{ amount: undefined }, /două zecimale/],
    [{ amount: 200000 }, /100\.000,00 lei/],
    [{ reason: "   " }, /motivul achiziției/],
    [{ reason: "x".repeat(501) }, /500 de caractere/],
    [{ receiptPhotoUrl: "" }, /Fotografiază bonul/],
  ];
  for (const [patch, message] of broken)
    assert.match(String(validateReceiptPayload({ ...ok, ...patch } as any, "2026-12-14")), message);
});

test("the same receipt sent twice is found; a rejected one may be sent again", () => {
  assert.equal(normalizeReceiptNumber(" 0045 "), "45");
  assert.equal(normalizeReceiptNumber("bf 0012"), "BF0012");
  const first = receipt("r12", "2026-12-03", 45.5, "pending", { receiptNumber: "0045" });
  const candidate = { receiptNumber: "45", date: "2026-12-03", amount: 45.5 };
  assert.ok(sameReceipt(first.payload, candidate));
  // Fiscal receipt numbers restart every day: another shop, same number and day, other amount.
  assert.equal(sameReceipt(first.payload, { ...candidate, amount: 12 }), false);
  assert.equal(sameReceipt(first.payload, { ...candidate, date: "2026-12-04" }), false);
  assert.equal(findDuplicateReceipt([first], candidate)?.id, "r12");
  assert.equal(findDuplicateReceipt([first], candidate, "r12"), undefined);
  assert.equal(findDuplicateReceipt([{ ...first, status: "rejected" }], candidate), undefined);
  assert.equal(findDuplicateReceipt([{ ...first, kind: "CO" }], candidate), undefined);
  assert.equal(
    duplicateReceiptMessage(candidate, first),
    "Bonul nr. 45 din 03.12.2026, de 45,50 lei, a fost deja trimis (cererea #0012).",
  );
});

test("the monthly list keeps only that month's receipts, in order, with exact totals", () => {
  const requests = [
    receipt("r5", "2026-12-10", 0.3, "rejected"),
    receipt("r3", "2026-12-02", 20.2, "approved"),
    receipt("r4", "2026-12-02", 10.1, "pending"),
    receipt("r1", "2026-11-30", 99, "approved"),
    receipt("r2", "2026-12-01", 0.1, "approved"),
    { id: "x1", kind: "CO", status: "approved", payload: { kind: "CO", startDate: "2026-12-01", endDate: "2026-12-02" } },
    { id: "x2", kind: "BON", status: "pending", payload: { kind: "BON", date: "2026-12-05", amount: "bad" } },
  ];
  const model = receiptListModel(requests, "2026-12");
  assert.deepEqual(model.rows.map((row) => row.id), ["r2", "r3", "r4", "r5"]);
  assert.deepEqual(model.totals, {
    count: 4,
    total: 30.7,
    approved: 20.3,
    pending: 10.1,
    rejected: 0.3,
    approvedCount: 2,
    pendingCount: 1,
    rejectedCount: 1,
  });
  assert.equal(model.rows[0]!.photoUrl, "https://storage.example/r2.jpg");
  assert.deepEqual(receiptMonths(requests), ["2026-12", "2026-11"]);
  assert.equal(defaultReceiptMonth(requests, "2026-12-14"), "2026-12");
  assert.equal(defaultReceiptMonth(requests, "2027-01-05"), "2026-12");
  assert.equal(defaultReceiptMonth([], "2027-01-05"), null);
  assert.deepEqual(receiptListModel(requests, "2026-10").totals.count, 0);
});

test("receipt details for e-mails and documents", () => {
  assert.deepEqual(
    receiptDetailLines({ receiptNumber: " 0045 ", date: "2026-12-03", amount: 1234.5, reason: " Motorină " }),
    [
      "Bon nr.: 0045",
      "Data bonului: 03.12.2026",
      "Valoare: 1.234,50 lei",
      "Motivul achiziției: Motorină",
    ],
  );
  assert.deepEqual(receiptDetailLines(null), [
    "Bon nr.: —",
    "Data bonului: —",
    "Valoare: —",
    "Motivul achiziției: —",
  ]);
});

test("factura: etichetă și rânduri; lipsa câmpului înseamnă bon", () => {
  assert.equal(receiptDocumentType({}), "bon");
  assert.equal(receiptDocumentType({ documentType: "factura" }), "factura");
  assert.equal(receiptDocumentType({ documentType: "altceva" }), "bon");
  assert.equal(
    receiptSummary({ receiptNumber: "F12", amount: 10, documentType: "factura" }),
    "Factură nr. F12 · 10,00 lei",
  );
  assert.equal(receiptSummary({ receiptNumber: "12", amount: 10 }), "Bon nr. 12 · 10,00 lei");
});
