type TicketDocument =
  | "Raport_Interventie" | "Fise_Operatiuni" | "Fisa_revizie"
  | "Fisa_montaj" | "Proces_verbal_instalare" | "Document"

/**
 * The name of a document attached to an e-mail or downloaded on the phone. People find it by the ticket's number, and
 * it is the same whether the report leaves from the phone or from the site («Raport_Interventie_002638.pdf»).
 */
export function documentFileName(document: TicketDocument, ...parts: unknown[]): string {
  const cleaned = parts.map((part) => String(part ?? "").replace(/[^\w-]/g, "")).filter(Boolean)
  return `${[document, ...cleaned].join("_")}.pdf`
}
