type NamedDocument =
  | "Raport" | "Oferta" | "Deviz" | "Fise operatiuni" | "Fisa revizie"
  | "Fisa montaj" | "Proces verbal instalare" | "Document"

// Also part of an HTTP header and of a path on the phone: only what is safe in both.
const clean = (part: unknown) => String(part ?? "").replace(/[^\p{L}\p{N}_. -]/gu, "").replace(/\s+/g, " ").trim()

/**
 * The name of a document, downloaded or attached to an e-mail: «Raport #002638.pdf», «Oferta #002638-OF1.pdf». People
 * find it by the number printed on it, so it is the same wherever the document leaves from.
 */
export function documentFileName(document: NamedDocument, number: unknown, ...details: unknown[]): string {
  const id = clean(number)
  return `${[document, id && `#${id}`, ...details.map(clean)].filter(Boolean).join(" ")}.pdf`
}
