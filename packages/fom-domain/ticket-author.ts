/**
 * A simple ticket holds a single set of texts for the whole team. They belong to the technician
 * who scanned the equipment; the colleague counts only in the team (head-count, worked time).
 * Revisions and installations are filled in on separate equipment sheets, so any technician of
 * the team may still write there.
 */
import type { Actor, RecordData } from "./index";

export const singleAuthorWork = (work: RecordData): boolean =>
  work.tipLucrare !== "Revizie" && !work.installation?.schemaVersion;

/** The stored scanner (a uid from the app, a name from the old web) unless it is this technician. */
export function otherScanner(
  work: RecordData,
  actor: Pick<Actor, "uid" | "displayName">,
): string | null {
  const scanner =
    typeof work.equipmentVerifiedBy === "string"
      ? work.equipmentVerifiedBy.trim()
      : "";
  if (!singleAuthorWork(work) || !work.equipmentVerified || !scanner)
    return null;
  return scanner === actor.uid || scanner === actor.displayName
    ? null
    : scanner;
}

/** Trimmed as compared by people; a text hidden by its own switch is not on the ticket. */
const interventionTexts = (work: RecordData): string[] =>
  [
    work.constatareLaLocatie,
    work.descriereInterventie,
    work.notaInternaTehnician,
    work.necesitaOferta === false ? "" : work.comentariiOferta,
    work.tehnicianGarantieDecizie === "nu_intra"
      ? work.tehnicianGarantieNuIntraMotiv
      : "",
  ].map((value) => (typeof value === "string" ? value.trim() : ""));

export function sameInterventionTexts(
  before: RecordData,
  after: RecordData,
): boolean {
  const next = interventionTexts(after);
  return interventionTexts(before).every((text, index) => text === next[index]);
}

export const ticketAuthorMessage = (name: string): string =>
  `Tichetul este completat de ${name}, care a scanat echipamentul.`;
