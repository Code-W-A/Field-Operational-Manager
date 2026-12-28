import { test, expect, type Page } from "@playwright/test"

/** Public acceptance pages: what the client types before accepting. Every API call and Google service is simulated. */
const PO = "PO 4500123456\nCentru de cost: Întreținere <7>"
const EXPIRED = "Verificarea a expirat. Solicitați un cod nou."

const pages = [
  {
    name: "ticket",
    url: (action: string) => `/offer/e2e-ticket?t=token&action=${action}`,
    accept: "Acceptă oferta",
    reject: "Trimite refuzul",
    reasonPlaceholder: /Preț prea mare/,
    verify: async (page: Page) => {
      const email = page.getByPlaceholder("Email pentru validare")
      await expect(email).toBeVisible()
      if (!(await email.inputValue())) await email.fill("client@example.test")
      await page.getByRole("button", { name: "Trimite cod", exact: true }).click()
      await page.getByPlaceholder("Cod validare (6 caractere)").fill("abc123")
      await page.getByRole("button", { name: "Verifică codul", exact: true }).click()
    },
  },
  {
    name: "crm",
    url: (action: string) => `/offer/crm/e2e-offer?t=token&action=${action}`,
    accept: "Confirmă acceptarea",
    reject: "Confirmă refuzul",
    reasonPlaceholder: /Motiv refuz/,
    verify: async (page: Page) => {
      await page.getByRole("button", { name: "Trimite cod", exact: true }).click()
      await page.getByPlaceholder("Cod verificare").fill("abc123")
      await page.getByRole("button", { name: "Verifică cod", exact: true }).click()
    },
  },
]

/** The banner of the test mode covers the button on narrow screens; clients never have it. */
async function open(page: Page, url: string) {
  await page.goto(url)
  await page.addStyleTag({ content: '[data-testid="preview-mode-banner"]{display:none!important}' })
}

async function simulate(page: Page, answers: Array<{ status: number; json: Record<string, unknown> }>) {
  const sent: any[] = []
  await page.route(/googleapis\.com|firebaseio\.com|sentry\.io/, (route) => route.abort())
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url()).pathname
    if (url.endsWith("/send-code")) return route.fulfill({ json: { status: "sent" } })
    if (url.endsWith("/verify-code"))
      return route.fulfill({ json: { status: "verified", verificationProof: "proof", email: "client@example.test" } })
    if (url.endsWith("/respond")) {
      sent.push(route.request().postDataJSON())
      const answer = answers.shift() || { status: 200, json: { status: "success" } }
      return route.fulfill({ status: answer.status, json: answer.json })
    }
    if (url === "/api/offer") return route.fulfill({ json: { status: "ready", offerUrl: "", work: {} } })
    if (url === "/api/crm/offers/public")
      return route.fulfill({
        json: {
          status: "ready",
          offer: { subject: "Ofertă OP.36", version: 1, recipientEmail: "client@example.test", snapshot: { total: 2280 } },
        },
      })
    return route.fulfill({ json: {} })
  })
  return sent
}

for (const viewport of [{ width: 360, height: 740 }, { width: 1280, height: 900 }]) {
  for (const target of pages) {
    test(`${target.name} ${viewport.width}px: the text is asked after the code, survives an expired verification and is sent`, async ({ page }, info) => {
      await page.setViewportSize(viewport)
      const sent = await simulate(page, [{ status: 403, json: { status: "verification_required", message: EXPIRED } }])
      await open(page, target.url("accept"))
      const field = page.getByLabel("Informații suplimentare (opțional)")
      await expect(page.getByRole("button", { name: "Trimite cod", exact: true })).toBeVisible()
      await expect(field).toHaveCount(0)

      await target.verify(page)
      await field.fill(PO)
      const accept = page.getByRole("button", { name: target.accept, exact: true })
      const fieldBox = (await field.boundingBox())!
      const buttonBox = (await accept.boundingBox())!
      expect(fieldBox.y + fieldBox.height).toBeLessThanOrEqual(buttonBox.y)
      expect(fieldBox.x).toBeGreaterThanOrEqual(0)
      expect(fieldBox.x + fieldBox.width).toBeLessThanOrEqual(viewport.width)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width)
      await page.screenshot({ path: info.outputPath(`${target.name}-${viewport.width}.png`), fullPage: true })

      await accept.click()
      await expect(page.getByText(EXPIRED)).toBeVisible()
      await expect(field).toHaveCount(0)

      await target.verify(page)
      await expect(field).toHaveValue(PO)
      await accept.click()
      await expect.poll(() => sent.length).toBe(2)
      expect(sent.map((body) => body.additionalInfo)).toEqual([PO, PO])
    })
  }
}

for (const target of pages) {
  test(`${target.name}: left empty, nothing extra is sent`, async ({ page }) => {
    const sent = await simulate(page, [])
    await open(page, target.url("accept"))
    await target.verify(page)
    await page.getByRole("button", { name: target.accept, exact: true }).click()
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]).not.toHaveProperty("additionalInfo")
  })

  test(`${target.name}: a refusal asks only for the reason`, async ({ page }) => {
    const sent = await simulate(page, [])
    await open(page, target.url("reject"))
    await target.verify(page)
    await page.getByPlaceholder(target.reasonPlaceholder).fill("Prea scump")
    await expect(page.getByLabel("Informații suplimentare (opțional)")).toHaveCount(0)
    await page.getByRole("button", { name: target.reject, exact: true }).click()
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0].reason).toBe("Prea scump")
    expect(sent[0]).not.toHaveProperty("additionalInfo")
  })
}
