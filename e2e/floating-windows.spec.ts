import { test, expect, type Locator, type Page } from "@playwright/test"

// Ferestrele de lucru plutesc pe calculator; pe telefon rămân ferestre obișnuite.
const windowOf = (page: Page, title: string) =>
  page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: title, exact: true }) })
const row = (page: Page, name: string) => page.locator("tr").filter({ hasText: name }).first()
const isOnTop = (dialog: Locator) =>
  dialog.evaluate((element) => {
    const { x, y, width } = element.getBoundingClientRect()
    return document.elementFromPoint(x + width / 2, y + 20)?.closest("[role=dialog]") === element
  })

async function openContracts(page: Page) {
  await page.goto("/dashboard/contracte")
  await expect(row(page, "MNT-2026-001")).toBeVisible()
  await page.addStyleTag({ content: '[data-testid="preview-mode-banner"] { display: none !important }' })
}

test("fereastra se mută de titlu, iar pagina din spate se folosește", async ({ page }) => {
  await openContracts(page)
  await row(page, "MNT-2026-001").getByRole("button").first().click()
  const contract = windowOf(page, "Editează Contract")
  await expect(contract).toBeVisible()
  await expect(page.locator("[data-state=open].fixed.inset-0")).toHaveCount(0)

  // Întâi se termină animația de deschidere.
  await contract.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
  const before = (await contract.boundingBox())!
  await page.mouse.move(before.x + 200, before.y + 15)
  await page.mouse.down()
  await page.mouse.move(before.x + 120, before.y + 45, { steps: 4 })
  const during = (await contract.boundingBox())!
  await page.mouse.up()
  expect(during.x).toBeCloseTo(before.x - 80, 0)
  expect(during.y).toBeCloseTo(before.y + 30, 0)

  const search = page.getByPlaceholder(/Căutare contracte/)
  await search.fill("Beta")
  await search.press("Escape")
  await expect(contract).toBeVisible()
  await page.locator("#editContractName").press("Escape")
  await expect(contract).toBeHidden()
})

test("de la un contract la altul: întreabă doar dacă ceva e nesalvat, iar datele nu se amestecă", async ({ page }) => {
  await openContracts(page)
  const asked: string[] = []
  let answer = false
  page.on("dialog", (dialog) => { asked.push(dialog.message()); return answer ? dialog.accept() : dialog.dismiss() })
  const name = page.locator("#editContractName")

  await row(page, "MNT-2026-001").getByRole("button").first().click()
  await expect(name).toHaveValue("Mentenanță centrală Acme")
  await row(page, "MNT-2026-002").getByRole("button").first().click()
  await expect(name).toHaveValue("Contract provizoriu Acme")
  expect(asked).toEqual([])

  await name.fill("Scris și nesalvat")
  await row(page, "MNT-2026-001").getByRole("button").first().click()
  await expect.poll(() => asked.length).toBe(1)
  await expect(name).toHaveValue("Scris și nesalvat")

  answer = true
  await page.getByRole("button", { name: "Adaugă Contract" }).click()
  await expect(windowOf(page, "Adaugă Contract Nou")).toBeVisible()
  await expect(windowOf(page, "Editează Contract")).toHaveCount(0)
  await expect(page.locator("#contractName")).toHaveValue("")
  await expect(page.locator("#contractNumber")).toHaveValue("")
  await expect(page.locator("#addContractObservatii")).toHaveValue("")
})

test("fereastra deschisă din alta rămâne deasupra ei și se închide singură cu Esc", async ({ page }) => {
  await openContracts(page)
  await row(page, "MNT-2026-001").getByRole("button").first().click()
  const contract = windowOf(page, "Editează Contract")
  await contract.getByRole("button", { name: /Adauga pret/ }).click()
  const prices = windowOf(page, "Prețuri Contract")
  await expect(prices).toBeVisible()
  await expect(contract.getByRole("button", { name: "Salvează" })).toBeDisabled()

  await page.locator("#editContractName").click()
  expect(await isOnTop(prices)).toBe(true)
  await prices.getByRole("button", { name: "Anulează" }).press("Escape")
  await expect(prices).toBeHidden()
  await expect(contract).toBeVisible()
})

test("editorul de ofertă din CRM plutește și întreabă înainte de altă ofertă", async ({ page }) => {
  await page.goto("/crm/opportunities/e2e-opp-offers/offers")
  await page.addStyleTag({ content: '[data-testid="preview-mode-banner"] { display: none !important }' })
  const asked: string[] = []
  page.on("dialog", (dialog) => { asked.push(dialog.message()); return dialog.dismiss() })
  await page.getByTestId("offer-load-draft-e2e-offer-draft").click()
  const editor = windowOf(page, "Editor ofertă")
  await expect(editor).toBeVisible()
  await expect(page.locator("[data-state=open].fixed.inset-0")).toHaveCount(0)
  await editor.locator("#name-p1").fill("Scris și nesalvat")
  // Rândul e sub fereastră: se apasă direct butonul lui.
  await page.getByTestId("offer-load-draft-e2e-offer-legacy").evaluate((button: HTMLButtonElement) => button.click())
  await expect.poll(() => asked.length).toBe(1)
  await expect(editor.locator("#name-p1")).toHaveValue("Scris și nesalvat")
})

test.describe("telefon", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true })
  test("fereastra acoperă pagina, ca înainte", async ({ page }) => {
    await openContracts(page)
    await page.getByRole("button", { name: "Adaugă Contract" }).click()
    await expect(windowOf(page, "Adaugă Contract Nou")).toBeVisible()
    await expect(page.locator("[data-state=open].fixed.inset-0")).toHaveCount(1)
  })
})
