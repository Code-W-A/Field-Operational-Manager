import test from "node:test"
import assert from "node:assert/strict"
import { formatOfferResponseProofText, generateOfferPdf } from "@/lib/utils/offer-pdf"

test("formatOfferResponseProofText formats accepted offer proof", () => {
  const text = formatOfferResponseProofText({
    action: "accept",
    actedAt: new Date("2026-07-02T09:05:00"),
    verifiedEmail: "client@example.com",
  })

  assert.equal(text, "Oferta acceptata la data de 02.07.2026 ora 09:05 de pe email client@example.com")
})

test("formatOfferResponseProofText formats rejected offer proof", () => {
  const text = formatOfferResponseProofText({
    action: "reject",
    actedAt: new Date("2026-07-02T18:45:00"),
    verifiedEmail: "client@example.com",
  })

  assert.equal(text, "Oferta refuzata la data de 02.07.2026 ora 18:45 de pe email client@example.com")
})

test("the proof frame, with the client's text, ends above the line „Întocmit de” for any size of the offer", async () => {
  for (const additionalInfo of [undefined, "PO 4500123456", "Centru de cost: Întreținere. ".repeat(34)]) {
    for (let count = 1; count <= 14; count++) {
      const pdf = await generateOfferPdf({
        id: "t", client: "Client", conditions: ["Plata: avans", "Livrare: 2 zile", "Instalare: 1 zi"],
        products: Array.from({ length: count }, (_, index) => ({ name: `Produs ${index + 1}`, quantity: 1, price: 10 })),
        responseProof: { action: "accept", actedAt: "2026-12-28T10:00:00Z", verifiedEmail: "client@example.com", additionalInfo },
      })
      const raw = Buffer.from(await pdf.arrayBuffer()).toString("latin1")
      const start = raw.indexOf("0.09 0.64 0.29 RG")
      assert.ok(start > 0, "the frame is drawn")
      const heights = [...raw.slice(start, raw.indexOf("\nB", start)).matchAll(/-?[\d.]+ (-?[\d.]+) [mlc]\b/g)].map((row) => Number(row[1]) * 25.4 / 72)
      assert.ok(heights.length > 4)
      assert.ok(Math.min(...heights) >= 35.9 && Math.max(...heights) <= 287, `${count} products, ${additionalInfo?.length || 0} characters`)
    }
  }
})
