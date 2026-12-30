type EmailedDocument = "Raport_Interventie" | "Fise_Operatiuni" | "Proces_verbal_instalare" | "Document"

/**
 * The name of a document attached to an e-mail. The client finds it in their mailbox by the ticket's number, and it is
 * the same whether the report leaves from the phone or from the site («Raport_Interventie_002638.pdf»).
 */
export function emailedFileName(document: EmailedDocument, number: unknown): string {
  return `${document}_${String(number ?? "").replace(/[^\w-]/g, "")}.pdf`
}
