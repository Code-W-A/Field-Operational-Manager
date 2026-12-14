import { test, expect } from "@playwright/test"
import { readFile } from "node:fs/promises"

// «Cererile mele» pe web, cu datele E2E: adminul mock este legat de fișa lui Mihai.
const PAGE_URL = "/dashboard/cereri"
// PNG 1×1 px: fotografia bonului aleasă din calculator.
const PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const style = document.createElement("style")
    style.textContent = '[data-testid="preview-mode-banner"] { display: none !important; }'
    document.addEventListener("DOMContentLoaded", () => document.head.appendChild(style))
  })
})

test.describe("HR — bonuri de decontat în «Cererile mele»", () => {
  test("lista lunii: totaluri, rândul bonului cu fotografia și PDF-ul de printat", async ({ page }) => {
    await page.goto(PAGE_URL)
    const panel = page.getByTestId("receipt-list-panel")
    await expect(panel).toBeVisible({ timeout: 60_000 })
    await expect(panel.locator("#receipt-list-month")).toContainText("August 2026")
    await expect(page.getByTestId("receipt-list-totals")).toContainText("1 bon • total 45,50 lei")

    await expect(page.getByText("22 aug 2026 • Bon 4567 • 45,50 lei")).toBeVisible()
    await expect(page.getByText("Motivul achiziției: Motorină pentru deplasarea la client")).toBeVisible()
    await expect(page.getByRole("link", { name: "Fotografia bonului" })).toBeVisible()

    const downloadPromise = page.waitForEvent("download")
    await panel.getByRole("button", { name: "Descarcă lista (PDF)" }).click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toBe("Lista_bonuri_2026-08_Sima_Mihai_Codrut.pdf")
    expect((await readFile((await download.path())!)).subarray(0, 5).toString()).toBe("%PDF-")
  })

  test("formularul de bon: câmpuri obligatorii, suma în lei și bonul deja trimis oprit înainte de încărcare", async ({ page }) => {
    await page.goto(PAGE_URL)
    await expect(page.getByTestId("receipt-list-panel")).toBeVisible({ timeout: 60_000 })
    await page.getByRole("button", { name: "Cerere", exact: true }).click()

    const dialog = page.getByRole("dialog", { name: "Cerere nouă" })
    await dialog.getByRole("combobox").filter({ hasText: "Concediu" }).click()
    await page.getByRole("option", { name: "Bon de decontat", exact: true }).click()

    const send = dialog.getByRole("button", { name: "Trimite cererea" })
    await expect(dialog.getByLabel("Nr. bon *")).toBeVisible()
    await expect(dialog.getByLabel("Data bonului *")).not.toHaveValue("")
    await expect(dialog.getByText("Motivul achiziției *")).toBeVisible()
    await expect(send).toBeDisabled()

    await dialog.getByLabel("Nr. bon *").fill("4567")
    await dialog.getByLabel("Data bonului *").fill("22.08.2026")
    await dialog.getByLabel("Data bonului *").press("Enter")
    await dialog.getByLabel("Valoare (lei) *").fill("45,505")
    await expect(dialog.getByText("Scrie suma cu virgulă și cel mult două zecimale, ex. 45,50.")).toBeVisible()
    await dialog.getByLabel("Valoare (lei) *").fill("45,5")
    await expect(dialog.getByText("45,50 lei", { exact: true })).toBeVisible()
    await dialog.getByLabel("Motivul achiziției *").fill("Motorină pentru deplasarea la client")
    await expect(send).toBeDisabled()

    await dialog.getByLabel("Fotografia bonului *").setInputFiles({ name: "bon.png", mimeType: "image/png", buffer: PHOTO })
    await expect(send).toBeEnabled()
    await send.click()
    await expect(
      page.getByText("Bonul nr. 4567 din 22.08.2026, de 45,50 lei, a fost deja trimis (cererea #0041).").first(),
    ).toBeVisible()
    // Cererea nu a plecat: formularul rămâne deschis, cu datele completate.
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel("Nr. bon *")).toHaveValue("4567")
  })
})
