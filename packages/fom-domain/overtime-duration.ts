/** Pure validation extracted from Next.js lib/hr/overtime-duration.ts. */
/** Minute permise pentru ore suplimentare (granularitate 30 min). */
export const OVERTIME_MINUTE_OPTIONS = [0, 30] as const;

export type OvertimeDurationParts = {
  hours: number;
  minutes: number;
};

export function snapOvertimeMinutes(
  minutes: number,
): (typeof OVERTIME_MINUTE_OPTIONS)[number] {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m <= 15) return 0;
  return 30;
}

export function overtimeHoursFromParts(hours: number, minutes: number): number {
  const h = Math.max(0, Math.floor(Number(hours) || 0));
  const m = snapOvertimeMinutes(minutes);
  const extraHour = m === 30 ? 0.5 : 0;
  return Math.round((h + extraHour) * 100) / 100;
}

export function overtimePartsFromHours(
  totalHours: unknown,
): OvertimeDurationParts {
  const normalized = normalizeOvertimeHoursValue(totalHours);
  if (normalized <= 0) return { hours: 0, minutes: 0 };

  const totalMinutes = Math.round(normalized * 60);
  const hours = Math.floor(totalMinutes / 60);
  const remainder = totalMinutes % 60;
  const minutes = remainder >= 15 ? 30 : 0;
  return { hours, minutes };
}

/**
 * Corecție pentru cereri vechi: 15/30/45 au fost introduse ca „minute” într-un câmp etichetat ore.
 */
export function normalizeOvertimeHoursValue(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (Number.isInteger(n) && (n === 15 || n === 30 || n === 45)) {
    return Math.round((n / 60) * 100) / 100;
  }
  return Math.round(n * 100) / 100;
}

export function isValidOvertimeDuration(totalHours: unknown): boolean {
  return normalizeOvertimeHoursValue(totalHours) > 0;
}

/** Oră pe grila de 30 de minute: 09:00, 16:30. `9:00` este acceptat. */
export function parseHalfHourTime(value: unknown): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || (minute !== 0 && minute !== 30)) return null;
  return hour * 60 + minute;
}

/** Ore zecimale din interval, sau null dacă orele nu sunt pe :00/:30 ori sfârșitul nu e după început. */
export function overtimeHoursFromInterval(startTime: unknown, endTime: unknown): number | null {
  const start = parseHalfHourTime(startTime);
  const end = parseHalfHourTime(endTime);
  if (start === null || end === null || end <= start) return null;
  return Math.round(((end - start) / 60) * 100) / 100;
}

/**
 * Cerere nouă: ambele ore, din 30 în 30, iar overtimeHours egal cu intervalul.
 * Cerere veche, fără startTime și endTime: null, validarea de durată rămâne neschimbată.
 */
export function overtimeIntervalError(payload: {
  startTime?: unknown;
  endTime?: unknown;
  overtimeHours?: unknown;
}): string | null {
  const startText = String(payload.startTime ?? "").trim();
  const endText = String(payload.endTime ?? "").trim();
  if (!startText && !endText) return null;
  if (!startText || !endText) return "Completează ora de început și ora de sfârșit.";
  const hours = overtimeHoursFromInterval(startText, endText);
  if (hours === null) return "Intervalul trebuie să fie din 30 în 30 de minute, cu sfârșitul după început.";
  const stored = typeof payload.overtimeHours === "number" ? payload.overtimeHours : Number(payload.overtimeHours);
  if (!Number.isFinite(stored) || Math.round(stored * 100) / 100 !== hours) {
    return "Durata nu corespunde intervalului.";
  }
  return null;
}

export function formatOvertimeDuration(totalHours: unknown): string {
  const n = normalizeOvertimeHoursValue(totalHours);
  if (n <= 0) return "—";

  const totalMinutes = Math.round(n * 60);
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }

  if (totalMinutes % 60 === 0) {
    const wholeHours = totalMinutes / 60;
    return `${new Intl.NumberFormat("ro-RO", { maximumFractionDigits: 0 }).format(wholeHours)} h`;
  }

  const formatted = new Intl.NumberFormat("ro-RO", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(n);
  return `${formatted} h`;
}
