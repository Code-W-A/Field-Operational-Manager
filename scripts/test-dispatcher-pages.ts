/** The dispatcher's pages in a real browser, on a local site with local emulators (never on the live one).
 * Setup: see test-ticket-live-updates.ts. Usage: npx tsx scripts/test-dispatcher-pages.ts [part of a name] */
import { initializeApp } from "firebase-admin/app"
import { getAuth } from "firebase-admin/auth"
import { FieldValue, getFirestore, Timestamp } from "firebase-admin/firestore"
import { chromium, expect, type Page } from "@playwright/test"

const local = /^(127\.0\.0\.1|localhost):\d+$/
const project = process.env.GCLOUD_PROJECT || "", site = process.env.FOM_TEST_SITE || ""
if (!local.test(process.env.FIRESTORE_EMULATOR_HOST || "") || !local.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "") ||
  !project.startsWith("demo-") || !site.startsWith("http://127.0.0.1:")) throw new Error("Local emulators only")

initializeApp({ projectId: project })
const db = getFirestore(), auth = getAuth()
const counter = db.doc("numarRaport/document-numar-raport")
const contact = { id: "pages-contact", nume: "Ana Pop", telefon: "0711", email: "ana@example.test" }
const client = { nume: "Client Pagini", locatii: [{ id: "pages-loc", nume: "Sediu Pagini", adresa: "Str. 2", persoaneContact: [contact],
  echipamente: [{ id: "pages-e1", nume: "Ușă pagini", cod: "PAG-1" }] }] }
const ticket = (nrLucrare: string, more: object) => ({
  client: client.nume, clientId: "pages-client", locationId: "pages-loc", locatie: "Sediu Pagini", contactId: contact.id, persoanaContact: contact.nume,
  telefon: contact.telefon, persoanaContactEmail: contact.email, tehnicieni: ["Tehnician Pagini"], dataEmiterii: "29.12.2026 08:00", dataInterventie: "29.12.2026 09:00",
  nrLucrare, statusLucrare: "Atribuită", statusFacturare: "Nefacturat", defectReclamat: "", createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), ...more,
})

async function seed() {
  for (const [uid, displayName, role] of [["pages-admin", "Admin Pagini", "admin"], ["pages-t1", "Tehnician Pagini", "tehnician"]]) {
    const email = `${uid}@example.test`
    await auth.deleteUser(uid).catch(() => {})
    await auth.createUser({ uid, email, password: "parola123", displayName })
    await db.doc(`users/${uid}`).set({ uid, email, displayName, role })
  }
  await db.doc("clienti/pages-client").set(client)
  for (const work of (await db.collection("lucrari").where("clientId", "==", "pages-client").get()).docs) await db.recursiveDelete(work.ref)
  const closed = { statusLucrare: "Arhivată", raportGenerat: true, archivedAt: Timestamp.now(), archivedBy: "Admin Pagini" }
  await db.doc("lucrari/pages-archived").set(ticket("#000951", { ...closed, tipLucrare: "Predare" }))
  await db.doc("lucrari/pages-canceled").set(ticket("#000952", { ...closed, tipLucrare: "Predare", raportGenerat: false, anulat: true, motivAnulare: "Renunțat" }))
  await db.doc("lucrari/pages-offer").set(ticket("#000953", { tipLucrare: "Intervenție contra cost", statusLucrare: "Finalizat", raportGenerat: true, preluatDispecer: true,
    constatareLaLocatie: "Constatare", descriereInterventie: "Lucrări", necesitaOferta: true, statusOferta: "DA" }))
  for (const [id, tipLucrare] of [["pages-revision", "Revizie"], ["pages-simple", "Intervenție contra cost"]])
    await db.doc(`lucrari/${id}`).set(ticket(id === "pages-revision" ? "#000954" : "#000955", { tipLucrare, statusLucrare: "Finalizat", raportGenerat: true, equipmentIds: ["pages-e1"],
      numeTehnician: "Tehnician Pagini", numeBeneficiar: "Ana Pop", timpSosire: "2026-12-29T07:00:00.000Z", timpPlecare: "2026-12-29T08:00:00.000Z" }))
  for (const old of (await db.collection("scan_issue_requests").get()).docs) await old.ref.delete()
  await db.collection("scan_issue_requests").add({ lucrareId: "pages-offer", status: "pending", createdAt: new Date(), createdBy: "pages-t1", context: {}, lastScan: {} })
}

const slow = { timeout: 45_000 }
const errors: string[] = [], asked: string[] = []
// What is answered to the application's own questions.
let accepted = false
async function login(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 950 }, baseURL: site })).newPage()
  await page.route((url) => !["127.0.0.1", "localhost"].includes(url.hostname), (route) => route.abort())
  // No e-mail is attempted for the tickets created here.
  await page.route("**/api/notifications/work-order", (route) => route.fulfill({ json: { success: true } }))
  page.on("pageerror", (error) => errors.push(String(error.message)))
  // Leaving a page with something unsaved is allowed; a question of the application is counted and refused.
  page.on("dialog", (dialog) => { if (dialog.type() === "beforeunload") return dialog.accept(); asked.push(dialog.message()); return accepted ? dialog.accept() : dialog.dismiss() })
  await page.goto("/login")
  await page.fill("#email", "pages-admin@example.test"); await page.fill("#password", "parola123")
  await page.click("button[type=submit]"); await page.waitForURL(/dashboard/, slow)
  return page
}
const pick = async (page: Page, trigger: string, option: string | RegExp) => {
  await page.locator(trigger).click()
  await page.getByRole("option", { name: option }).first().click()
}
async function fillTicket(page: Page, type: string) {
  await page.goto("/dashboard/lucrari")
  await page.getByRole("button", { name: /Adaugă\s+Tichet/ }).first().click(slow)
  await expect(page.locator("#tipLucrare")).toBeVisible(slow)
  await page.getByRole("button", { name: /Selectați data/ }).click()
  await page.locator("[data-radix-popper-content-wrapper]").getByText("15", { exact: true }).click()
  await page.keyboard.press("Escape")
  await pick(page, "#tipLucrare", type)
  await page.getByRole("combobox").filter({ hasText: "Selectați clientul" }).click()
  await page.getByPlaceholder("Căutare client...").fill("Client Pagini")
  await page.getByText("Client Pagini", { exact: true }).last().click()
  await pick(page, "#locatie", "Sediu Pagini")
  if (await page.locator("#ticket-contact").filter({ hasText: "Ana Pop" }).count() === 0) await pick(page, "#ticket-contact", /Ana Pop/)
}
const technician = async (page: Page) => {
  await page.locator("#tehnicieni").click()
  await page.getByRole("option", { name: /Tehnician Pagini/ }).first().click()
  await page.keyboard.press("Escape")
}
const numbers = async () => [(await counter.get()).data()!.numarRaport, (await db.collection("lucrari").where("clientId", "==", "pages-client").get()).size]

/** Tickets to be deleted: a revision with two sheets, an installation being worked on, a simple one. */
async function ticketsToDelete() {
  const revision = db.doc("lucrari/pages-del-revision"), installation = db.doc("lucrari/pages-del-installation"), simple = db.doc("lucrari/pages-del-simple")
  for (const ref of [revision, installation, simple]) await db.recursiveDelete(ref)
  await revision.set(ticket("#000961", { tipLucrare: "Revizie", equipmentIds: ["pages-e1"] }))
  for (const id of ["pages-e1", "pages-e2"]) await revision.collection("revisions").doc(id).set({ equipmentId: id, sections: [] })
  await installation.set(ticket("#000962", { tipLucrare: "Instalare", statusLucrare: "În lucru", equipmentIds: ["pages-e1"], installation: {
    schemaVersion: 1, rootWorkId: installation.id, equipment: [{ id: "pages-e1", name: "Ușă pagini", code: "PAG-1" }],
    equipmentStatus: { "pages-e1": "pending" }, activeSheetByEquipment: { "pages-e1": "pages-sheet" }, startedEquipmentIds: ["pages-e1"] } }))
  await installation.collection("installationSheets").doc("pages-sheet").set({ id: "pages-sheet", workId: installation.id, equipmentId: "pages-e1", state: "draft", revision: 1,
    participants: [{ uid: "pages-t1", name: "Tehnician Pagini", role: "principal", active: true }], photos: [], finding: "Gol pregătit" })
  await db.doc("installationTechnicianSessions/pages-t1").set({ workId: installation.id, sheetId: "pages-sheet" })
  await simple.set(ticket("#000963", { tipLucrare: "Predare" }))
  asked.length = 0
  return { revision, installation, simple, session: db.doc("installationTechnicianSessions/pages-t1") }
}
const exists = async (ref: FirebaseFirestore.DocumentReference) => (await ref.get()).exists
const under = async (ref: FirebaseFirestore.DocumentReference, name: string) => (await ref.collection(name).get()).size
const row = (page: Page, number: string) => page.locator("tr").filter({ hasText: number })
async function list(page: Page) {
  await page.goto("/dashboard/lucrari")
  await expect(row(page, "#000963")).toBeVisible(slow)
}
const remove = (page: Page, number: string) => row(page, number).getByRole("button", { name: "Șterge tichetul" }).click()

const scenarios: [string, (page: Page) => Promise<void>][] = [
  ["Delete from the list: a revision goes with its sheets, only after a yes", async (page) => {
    const { revision, simple } = await ticketsToDelete()
    await list(page)
    accepted = false
    await remove(page, "#000961")
    await expect.poll(() => asked).toEqual(["Sigur doriți să ștergeți acest tichet? Fișele lui de revizie se șterg odată cu el și nu mai pot fi recuperate."])
    await page.waitForTimeout(800)
    expect([await exists(revision), await under(revision, "revisions")]).toEqual([true, 2])
    accepted = true
    await remove(page, "#000961")
    await expect(row(page, "#000961")).toHaveCount(0, slow)
    await expect.poll(() => exists(revision)).toBe(false)
    expect([await under(revision, "revisions"), await exists(simple)]).toEqual([0, true])
    // The entry in «Loguri» is still written.
    await expect.poll(async () => (await db.collection("logs").where("entityId", "==", revision.id).where("actiune", "==", "Ștergere lucrare").get()).size).toBeGreaterThan(0)
  }],
  ["Delete from the list: an installation goes through the server, which frees the technician and keeps the sheets", async (page) => {
    const { installation, session } = await ticketsToDelete()
    await list(page)
    accepted = true
    await remove(page, "#000962")
    await expect(row(page, "#000962")).toHaveCount(0, slow)
    expect(asked).toEqual(["Sigur doriți să ștergeți acest tichet? Sesiunile active vor fi eliberate. Fișele și fișierele asociate rămân păstrate."])
    expect([await exists(installation), await exists(session), await under(installation, "installationSheets")]).toEqual([false, false, 1])
  }],
  ["Delete refused: the reason is shown, the ticket stays whole", async (page) => {
    const { installation, revision } = await ticketsToDelete()
    await list(page)
    accepted = true
    await page.route("**/api/lucrari/*/installation", (route) => route.fulfill({ status: 403, json: { error: "Nu aveți dreptul să efectuați această acțiune." } }))
    await remove(page, "#000962")
    await expect(page.getByText("Nu aveți dreptul să efectuați această acțiune.").first()).toBeVisible(slow)
    await page.unrouteAll()
    // One question, no second window with the error.
    expect(asked.length).toBe(1)
    await page.context().setOffline(true)
    try {
      await remove(page, "#000961")
      await expect(page.getByText("Nu există conexiune la internet. Tichetul nu a fost șters.").first()).toBeVisible(slow)
    } finally { await page.context().setOffline(false) }
    await page.waitForTimeout(1500)
    expect([await exists(installation), await exists(revision), await under(revision, "revisions")]).toEqual([true, true, 2])
  }],
  ["Delete several at once: revision, installation and a simple ticket", async (page) => {
    const { revision, installation, simple } = await ticketsToDelete()
    await list(page)
    await page.getByRole("button", { name: "Selectare multiplă" }).click()
    for (const number of ["#000961", "#000962", "#000963"]) await row(page, number).getByRole("checkbox").click()
    await page.getByRole("button", { name: "Șterge selectate" }).click()
    const dialog = page.getByRole("alertdialog")
    await expect(dialog.getByText("La Revizie se șterg și fișele.")).toBeVisible()
    await dialog.getByRole("button", { name: "Șterge" }).click()
    await expect(page.getByText("3 tichete au fost șterse cu succes.").first()).toBeVisible(slow)
    expect([await exists(revision), await exists(installation), await exists(simple), await under(revision, "revisions")]).toEqual([false, false, false, 0])
  }],
  ["Delete from the ticket's page: the sheets go too, then back to the list", async (page) => {
    const { revision } = await ticketsToDelete()
    await page.goto("/dashboard/lucrari/pages-del-revision")
    await expect(page.getByText("#000961").first()).toBeVisible(slow)
    accepted = true
    await page.locator('button.bg-destructive:has(svg[class*="trash"])').first().click(slow)
    await page.waitForURL(/\/dashboard\/lucrari(\?|$)/, slow)
    expect(asked[0]).toContain("Fișele lui de revizie se șterg")
    expect([await exists(revision), await under(revision, "revisions")]).toEqual([false, 0])
  }],
  ["New ticket: a refused one uses up no number, the saved one gets the next", async (page) => {
    await counter.set({ numarRaport: 2670 })
    const [, before] = await numbers()
    await fillTicket(page, "Intervenție contra cost")
    await page.getByRole("combobox").filter({ hasText: "Selectați echipamentul" }).click()
    await page.getByText("Ușă pagini").last().click()
    await page.fill("#defectReclamat", "Nu pornește")
    await technician(page)
    const save = page.getByRole("button", { name: /^(Adaugă|Salvează|Creează)/ }).last()
    // Meanwhile somebody takes the location off the client.
    await db.doc("clienti/pages-client").update({ locatii: [] })
    await save.click()
    await page.waitForTimeout(2500)
    expect(await numbers()).toEqual([2670, before])
    await db.doc("clienti/pages-client").set(client)
    await page.waitForTimeout(1500)
    await save.click()
    await expect.poll(numbers, slow).toEqual([2671, before + 1])
    expect((await db.collection("lucrari").where("nrLucrare", "==", "#002670").get()).size).toBe(1)
  }],
  ["A revision's report does not ask for the texts a revision does not have; a simple ticket's still does", async (page) => {
    await page.goto("/raport/pages-revision")
    await expect(page.getByText("Client Pagini").first()).toBeVisible(slow)
    await expect(page.getByText("Raport Finalizat #000954")).toBeVisible()
    await page.waitForTimeout(1000)
    for (const text of [/Date incomplete/, /Defect reclamat/i, /Constatare la locație/i]) await expect(page.getByText(text)).toHaveCount(0)
    await page.goto("/raport/pages-simple")
    await expect(page.getByText(/Date incomplete/).first()).toBeVisible(slow)
  }],
  ["«Dezarhivează» is offered on a closed ticket, not on a canceled one", async (page) => {
    for (const base of ["/dashboard/lucrari", "/dashboard/arhivate"]) {
      await page.goto(`${base}/pages-archived`)
      await expect(page.getByRole("button", { name: /Dezarhiv/ }).first(), base).toBeVisible(slow)
      await page.goto(`${base}/pages-canceled`)
      await expect(page.getByText("Client Pagini").first(), base).toBeVisible(slow)
      await page.waitForTimeout(1000)
      await expect(page.getByRole("button", { name: /Dezarhiv/ }), base).toHaveCount(0)
    }
  }],
  ["«Necesită ofertă» switched off and on again: «Ofertare» never shows an internal value", async (page) => {
    await page.goto("/dashboard/lucrari/pages-offer")
    const toggle = page.locator("#necesitaOfertaSwitch")
    await expect(toggle).toBeVisible(slow)
    errors.length = 0
    // Even for a moment, until the server's answer arrives.
    await page.evaluate(() => {
      const seen = ((window as any).seen = [] as string[])
      new MutationObserver(() => { if (document.body.innerText.includes("[object")) seen.push("[object Object]") }).observe(document.body, { childList: true, characterData: true, subtree: true })
    })
    await toggle.click()
    await expect.poll(async () => { const work = (await db.doc("lucrari/pages-offer").get()).data()!; return [work.necesitaOferta, "statusOferta" in work] }, slow).toEqual([false, false])
    await page.waitForTimeout(1500)
    await expect(toggle).toHaveAttribute("data-state", "unchecked")
    await toggle.click()
    await expect(toggle).toHaveAttribute("data-state", "checked", slow)
    expect([errors, await page.evaluate(() => (window as any).seen)]).toEqual([[], []])
  }],
  ["The client window asks before closing only when something was written", async (page) => {
    await page.goto("/dashboard/clienti")
    const open = async () => {
      await page.getByRole("row").filter({ hasText: "Client Pagini" }).getByRole("button").first().click(slow)
      await expect(page.getByRole("dialog").getByRole("heading", { name: /Editează Client/ })).toBeVisible(slow)
      await page.waitForTimeout(800)
    }
    const close = () => page.getByRole("dialog").getByRole("button", { name: /^(Close|Închide|Anulează)/ }).first().click()
    asked.length = 0
    await open(); await close()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    expect(asked).toEqual([])
    await open()
    await page.getByRole("dialog").locator("input").first().fill("Client Pagini schimbat")
    await close()
    await expect.poll(async () => asked.length + (await page.getByRole("alertdialog").count())).toBe(1)
  }],
  ["The scan problems list names the ticket", async (page) => {
    await page.goto("/dashboard/admin/scan-issues")
    await expect(page.getByText("#000953")).toBeVisible(slow)
    await expect(page.getByText("pages-offer")).toHaveCount(0)
  }],
  ["Opened on a weak connection: says so, keeps the session and opens by itself", async (page) => {
    let blocked = true
    const profile = new URL(`http://${process.env.FIRESTORE_EMULATOR_HOST}`).port
    await page.route((url) => url.port === profile, (route) => (blocked ? route.abort() : route.continue()))
    await page.goto("/dashboard/lucrari/pages-offer")
    await expect(page.getByText("Conexiune slabă. Reîncercăm...")).toBeVisible(slow)
    expect(page.url()).toContain("pages-offer")
    blocked = false
    await expect(page.getByText("#000953").first()).toBeVisible(slow)
    await page.unrouteAll()
  }],
]

async function main() {
  await seed()
  const browser = await chromium.launch({ channel: "chrome" })
  const page = await login(browser)
  let failed = 0
  for (const [name, run] of scenarios.filter(([name]) => name.includes(process.argv[2] || ""))) {
    const from = Date.now()
    accepted = false
    try { await run(page); console.log(`PASS ${name} (${Date.now() - from} ms)`) }
    catch (error) {
      failed++
      console.log(`FAIL ${name}\n${String((error as Error).message).slice(0, 900)}`)
      if (process.env.FOM_TEST_SHOTS) await page.screenshot({ path: `${process.env.FOM_TEST_SHOTS}/fail-${failed}.png` })
      await page.goto("about:blank")
    }
  }
  // Chrome sometimes does not quit on close().
  process.exit(failed ? 1 : 0)
}
void main()
