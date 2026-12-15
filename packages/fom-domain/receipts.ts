/**
 * Bonuri de decontat: o cerere HR de tip "BON" pentru fiecare bon.
 * Reguli comune pentru telefon, server și web (validare, sume, lista lunară).
 */
import type { HrRequestPayload, HrRequestStatus } from "./hr";
import { crmDay } from "./crm-dates";

export const RECEIPT_KIND = "BON" as const;
export const RECEIPT_MAX_AMOUNT = 100_000;
export const RECEIPT_NUMBER_MAX_LENGTH = 40;
export const RECEIPT_REASON_MAX_LENGTH = 500;
/** Fotografie aleasă pe telefon, încă neîncărcată: valabilă doar la validarea ciornei. */
export const RECEIPT_PHOTO_PENDING = "pending-upload";

export type ReceiptPayload = Extract<HrRequestPayload, { kind: "BON" }>;

export type ReceiptDocumentType = "bon" | "factura";
/** Lipsa câmpului (documente vechi, aplicații vechi) înseamnă bon. */
export function receiptDocumentType(payload: unknown): ReceiptDocumentType {
  return object(payload) && payload.documentType === "factura" ? "factura" : "bon";
}
export function receiptDocumentLabel(payload: unknown): "Bon" | "Factură" {
  return receiptDocumentType(payload) === "factura" ? "Factură" : "Bon";
}

type ReceiptRequestLike = {
  id?: string;
  kind?: string;
  status?: string;
  documentSerial?: number;
  payload?: unknown;
};

export type ReceiptRow = {
  id: string;
  serial?: number;
  receiptNumber: string;
  /** yyyy-mm-dd */
  date: string;
  amount: number;
  reason: string;
  status: HrRequestStatus;
  photoUrl?: string;
  documentType: ReceiptDocumentType;
};

export type ReceiptTotals = {
  count: number;
  total: number;
  approved: number;
  pending: number;
  rejected: number;
  approvedCount: number;
  pendingCount: number;
  rejectedCount: number;
};

const MONTHS = [
  "Ianuarie",
  "Februarie",
  "Martie",
  "Aprilie",
  "Mai",
  "Iunie",
  "Iulie",
  "August",
  "Septembrie",
  "Octombrie",
  "Noiembrie",
  "Decembrie",
];

const object = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function isIsoDate(value: unknown): value is string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ""));
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/** Ziua de azi în România (yyyy-mm-dd), aceeași pe telefon și pe server. */
export function receiptToday(now: number | Date = Date.now()): string {
  return crmDay(now);
}

/** Bani întregi: toate sumele se adună așa, fără erori de virgulă mobilă. */
export function receiptBani(amount: number): number {
  return Math.round(amount * 100);
}

export function isValidReceiptAmount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= RECEIPT_MAX_AMOUNT &&
    Math.abs(value * 100 - Math.round(value * 100)) < 1e-6
  );
}

/**
 * Valoarea scrisă de salariat: „45,50”, „45.5”, „1234”, „1 234,5 lei”, „1.234,50”.
 * Virgula sau punctul sunt doar separator zecimal (cel mult două zecimale); punctul de mii
 * e acceptat numai împreună cu zecimale după virgulă. Orice formă ambiguă („1.234”,
 * „45,505”, „1,234.50”) întoarce null: o sumă greșită de 1000 de ori e mai rea decât o eroare.
 */
export function parseLeiAmount(value: unknown): number | null {
  if (typeof value === "number")
    return isValidReceiptAmount(value) ? receiptBani(value) / 100 : null;
  const text = String(value ?? "")
    .trim()
    .replace(/\s*(lei|ron)\.?$/i, "")
    .replace(/[\s  ]/g, "");
  let normalized: string | null = null;
  if (/^\d+$/.test(text)) normalized = text;
  else if (/^\d+[.,]\d{1,2}$/.test(text)) normalized = text.replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(text))
    normalized = text.replace(/\./g, "").replace(",", ".");
  if (normalized === null) return null;
  const amount = Number(normalized);
  return isValidReceiptAmount(amount) ? receiptBani(amount) / 100 : null;
}

/** 1234.5 → „1.234,50” (format românesc, identic pe Hermes, Node și browser). */
export function formatLeiNumber(amount: number): string {
  const bani = receiptBani(Number(amount) || 0);
  const sign = bani < 0 ? "-" : "";
  const abs = Math.abs(bani);
  const lei = Math.floor(abs / 100);
  const rest = abs % 100;
  const grouped = String(lei).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}${grouped},${String(rest).padStart(2, "0")}`;
}

export function formatLei(amount: number): string {
  return `${formatLeiNumber(amount)} lei`;
}

/** yyyy-mm-dd → dd.mm.yyyy */
export function formatReceiptDate(date: string): string {
  return isIsoDate(date)
    ? `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`
    : String(date || "—");
}

export function isReceiptMonthKey(value: unknown): value is string {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value ?? ""));
}

/** „2026-12” → „Decembrie 2026” */
export function formatReceiptMonth(monthKey: string): string {
  if (!isReceiptMonthKey(monthKey)) return String(monthKey || "—");
  return `${MONTHS[Number(monthKey.slice(5, 7)) - 1]} ${monthKey.slice(0, 4)}`;
}

/** Prima și ultima zi a lunii, pentru antetul listei. */
export function receiptMonthBounds(monthKey: string): { start: string; end: string } {
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: `${monthKey}-01`,
    end: `${monthKey}-${String(last).padStart(2, "0")}`,
  };
}

export function receiptStatusLabel(status: unknown): string {
  if (status === "approved") return "Aprobat";
  if (status === "rejected") return "Respins";
  return "În așteptare";
}

/** „Bon nr. 4567 · 45,50 lei” */
export function receiptSummary(payload: unknown): string {
  if (!object(payload)) return "";
  const parts: string[] = [];
  const number = String(payload.receiptNumber ?? "").trim();
  if (number) parts.push(`${receiptDocumentLabel(payload)} nr. ${number}`);
  if (isValidReceiptAmount(payload.amount)) parts.push(formatLei(payload.amount));
  return parts.join(" · ");
}

/** Detaliile bonului, rând cu rând (e-mailuri, documente). */
export function receiptDetailLines(payload: unknown): string[] {
  const p = object(payload) ? payload : {};
  return [
    `${receiptDocumentLabel(p)} nr.: ${String(p.receiptNumber ?? "").trim() || "—"}`,
    `Data ${receiptDocumentType(p) === "factura" ? "facturii" : "bonului"}: ${formatReceiptDate(String(p.date ?? ""))}`,
    `Valoare: ${isValidReceiptAmount(p.amount) ? formatLei(p.amount) : "—"}`,
    `Motivul achiziției: ${String(p.reason ?? "").trim() || "—"}`,
  ];
}

export function validateReceiptPayload(
  payload: Partial<ReceiptPayload> | null | undefined,
  today: string = receiptToday(),
): string | null {
  const p = payload ?? {};
  if (!isIsoDate(p.date)) return "Completează data bonului.";
  if (p.date > today) return "Data bonului nu poate fi în viitor.";
  const number = String(p.receiptNumber ?? "").trim();
  if (!number) return "Completează numărul bonului.";
  if (number.length > RECEIPT_NUMBER_MAX_LENGTH)
    return `Numărul bonului poate avea cel mult ${RECEIPT_NUMBER_MAX_LENGTH} de caractere.`;
  if (typeof p.amount === "number" && p.amount > RECEIPT_MAX_AMOUNT)
    return `Valoarea bonului poate fi de cel mult ${formatLei(RECEIPT_MAX_AMOUNT)}.`;
  if (!isValidReceiptAmount(p.amount))
    return "Valoarea bonului trebuie să fie mai mare decât zero, cu cel mult două zecimale (ex. 45,50).";
  const reason = String(p.reason ?? "").trim();
  if (!reason) return "Completează motivul achiziției.";
  if (reason.length > RECEIPT_REASON_MAX_LENGTH)
    return `Motivul achiziției poate avea cel mult ${RECEIPT_REASON_MAX_LENGTH} de caractere.`;
  if (!String(p.receiptPhotoUrl ?? "").trim()) return "Fotografiază bonul.";
  return null;
}

/** Numărul bonului pentru comparare: fără spații, majuscule, fără zerouri în față la numere. */
export function normalizeReceiptNumber(value: unknown): string {
  const text = String(value ?? "")
    .replace(/[\s  ]/g, "")
    .toUpperCase();
  return /^\d+$/.test(text) ? text.replace(/^0+(?=\d)/, "") : text;
}

/**
 * Același bon trimis de două ori: același număr, aceeași dată și aceeași valoare.
 * (Numerele bonurilor fiscale pornesc de la 1 în fiecare zi, deci numărul și data nu ajung.)
 */
export function sameReceipt(
  a: { receiptNumber?: unknown; date?: unknown; amount?: unknown },
  b: { receiptNumber?: unknown; date?: unknown; amount?: unknown },
): boolean {
  return (
    normalizeReceiptNumber(a.receiptNumber) !== "" &&
    normalizeReceiptNumber(a.receiptNumber) === normalizeReceiptNumber(b.receiptNumber) &&
    String(a.date ?? "") === String(b.date ?? "") &&
    typeof a.amount === "number" &&
    typeof b.amount === "number" &&
    receiptBani(a.amount) === receiptBani(b.amount)
  );
}

/** Bonul activ (în așteptare sau aprobat) identic cu cel nou; un bon respins se poate retrimite. */
export function findDuplicateReceipt<T extends ReceiptRequestLike>(
  requests: readonly T[],
  candidate: { receiptNumber?: unknown; date?: unknown; amount?: unknown },
  excludeId?: string,
): T | undefined {
  return requests.find(
    (request) =>
      request.kind === RECEIPT_KIND &&
      (request.status === "pending" || request.status === "approved") &&
      (!excludeId || request.id !== excludeId) &&
      object(request.payload) &&
      sameReceipt(request.payload, candidate),
  );
}

export function duplicateReceiptMessage(
  candidate: { receiptNumber?: unknown; date?: unknown; amount?: unknown },
  existing?: ReceiptRequestLike,
): string {
  const serial =
    typeof existing?.documentSerial === "number" && existing.documentSerial > 0
      ? ` (cererea #${String(Math.trunc(existing.documentSerial)).padStart(4, "0")})`
      : "";
  const amount = isValidReceiptAmount(candidate.amount)
    ? `, de ${formatLei(candidate.amount)},`
    : "";
  return `Bonul nr. ${String(candidate.receiptNumber ?? "").trim()} din ${formatReceiptDate(String(candidate.date ?? ""))}${amount} a fost deja trimis${serial}.`;
}

/** Rândurile valide de bon, din orice listă de cereri (celelalte tipuri sunt ignorate). */
export function receiptRows(requests: readonly ReceiptRequestLike[]): ReceiptRow[] {
  const rows: ReceiptRow[] = [];
  for (const request of requests || []) {
    if (request?.kind !== RECEIPT_KIND || !object(request.payload)) continue;
    const p = request.payload;
    if (!isIsoDate(p.date) || !isValidReceiptAmount(p.amount)) continue;
    rows.push({
      id: String(request.id ?? ""),
      serial:
        typeof request.documentSerial === "number" && Number.isFinite(request.documentSerial)
          ? request.documentSerial
          : undefined,
      receiptNumber: String(p.receiptNumber ?? "").trim(),
      date: p.date,
      amount: receiptBani(p.amount) / 100,
      reason: String(p.reason ?? "").trim(),
      status:
        request.status === "approved" || request.status === "rejected"
          ? request.status
          : "pending",
      photoUrl: typeof p.receiptPhotoUrl === "string" && p.receiptPhotoUrl ? p.receiptPhotoUrl : undefined,
      documentType: receiptDocumentType(p),
    });
  }
  return rows;
}

/** Lunile (yyyy-mm) care au bonuri, cea mai nouă prima. */
export function receiptMonths(requests: readonly ReceiptRequestLike[]): string[] {
  return [...new Set(receiptRows(requests).map((row) => row.date.slice(0, 7)))].sort().reverse();
}

export function receiptTotals(rows: readonly ReceiptRow[]): ReceiptTotals {
  const bani = { total: 0, approved: 0, pending: 0, rejected: 0 };
  const counts = { approved: 0, pending: 0, rejected: 0 };
  for (const row of rows) {
    const value = receiptBani(row.amount);
    bani.total += value;
    bani[row.status] += value;
    counts[row.status] += 1;
  }
  return {
    count: rows.length,
    total: bani.total / 100,
    approved: bani.approved / 100,
    pending: bani.pending / 100,
    rejected: bani.rejected / 100,
    approvedCount: counts.approved,
    pendingCount: counts.pending,
    rejectedCount: counts.rejected,
  };
}

/** Lista unei luni: după data bonului, apoi după numărul cererii. */
export function receiptListModel(
  requests: readonly ReceiptRequestLike[],
  monthKey: string,
): { monthKey: string; rows: ReceiptRow[]; totals: ReceiptTotals } {
  const rows = receiptRows(requests)
    .filter((row) => row.date.slice(0, 7) === monthKey)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (a.serial ?? Number.MAX_SAFE_INTEGER) - (b.serial ?? Number.MAX_SAFE_INTEGER) ||
        a.id.localeCompare(b.id),
    );
  return { monthKey, rows, totals: receiptTotals(rows) };
}

/** Luna arătată implicit: luna curentă dacă are bonuri, altfel cea mai nouă cu bonuri. */
export function defaultReceiptMonth(
  requests: readonly ReceiptRequestLike[],
  today: string = receiptToday(),
): string | null {
  const months = receiptMonths(requests);
  if (!months.length) return null;
  return months.includes(today.slice(0, 7)) ? today.slice(0, 7) : months[0]!;
}
