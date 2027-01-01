/**
 * Real ticket pages while a technician's phone works on the same tickets: the open page follows by itself,
 * nothing typed is lost, and an edit does not take started work back to „Atribuită”.
 *
 * Needs the site running against local emulators only (Firestore, Auth), with their variables set:
 *   FOM_TEST_SITE=http://127.0.0.1:3377 GCLOUD_PROJECT=demo-… npx tsx scripts/test-ticket-live-updates.ts [part of a name]
 * It writes its own tickets, client and accounts; production is refused.
 */
import { initializeApp } from "firebase-admin/app"
import { getAuth } from "firebase-admin/auth"
import { FieldValue, getFirestore, Timestamp } from "firebase-admin/firestore"
import { chromium, expect, type Page } from "@playwright/test"
import { technicianService } from "@/lib/technician/service"
import { installationService } from "@/lib/installations/service"
import { checklistFromSettings, FOM_CONTRACT_VERSION, MOBILE_TERMS_VERSION, versionOf } from "@/packages/fom-domain"

const local = /^(127\.0\.0\.1|localhost):\d+$/
const project = process.env.GCLOUD_PROJECT || "", site = process.env.FOM_TEST_SITE || ""
if (!local.test(process.env.FIRESTORE_EMULATOR_HOST || "") || !local.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "") ||
  !project.startsWith("demo-") || !site.startsWith("http://127.0.0.1:")) throw new Error("Local emulators only")

initializeApp({ projectId: project })
const db = getFirestore(), auth = getAuth(), service = technicianService(db), installations = installationService(db)
const ids = { revision: "live-revision", started: "live-started", listed: "live-listed", installation: "live-installation" }
const equipment = [["live-e1", "Ușă intrare"], ["live-e2", "Ușă depozit"], ["live-e3", "Barieră"]]
  .map(([id, nume]) => ({ id, nume, cod: `QR-${id}`, dynamicSettings: { "revision.checklistParentId": "live-check" } }))
const read = async (id: string) => (await db.doc(`lucrari/${id}`).get()).data()!

async function seed() {
  for (const [uid, displayName, role] of [["live-disp", "Dispecer Live", "dispecer"], ["live-t1", "Tehnician Live", "tehnician"], ["live-t2", "Coleg Live", "tehnician"]]) {
    const email = `${uid}@example.test`
    await auth.deleteUser(uid).catch(() => {})
    await auth.createUser({ uid, email, password: "parola123", displayName })
    await db.doc(`users/${uid}`).set({ uid, email, displayName, role })
  }
  await db.doc(`mobileTermsAcceptances/live-t1/versions/${MOBILE_TERMS_VERSION}`).set({ uid: "live-t1", version: MOBILE_TERMS_VERSION })
  await db.doc("attendance/live-attendance").set({ userId: "live-t1", status: "active", mode: "field", sessionStart: Timestamp.fromMillis(Date.now() - 3_600_000) })
  await db.doc("settings/live-check").set({ name: "Ușă", order: 1 })
  await db.doc("settings/live-point").set({ parentId: "live-check", type: "variable", name: "Verificare senzori", order: 1 })
  const contact = { id: "live-contact", nume: "Ion Pop", telefon: "0700", email: "ion@example.test" }
  await db.doc("clienti/live-client").set({ nume: "Client Live", locatii: [{ id: "live-loc", nume: "Sediu Live", adresa: "Str. 1", persoaneContact: [contact], echipamente: equipment }] })
  const place = { client: "Client Live", clientId: "live-client", locationId: "live-loc", locatie: "Sediu Live", contactId: contact.id, persoanaContact: contact.nume,
    telefon: contact.telefon, persoanaContactEmail: contact.email, tehnicieni: ["Tehnician Live"], dataEmiterii: "29.12.2026 08:00", dataInterventie: "29.12.2026 09:00" }
  const ticket = (nrLucrare: string, tipLucrare: string, more: object) => ({ ...place, nrLucrare, tipLucrare, statusLucrare: "Atribuită", statusFacturare: "Nefacturat",
    defectReclamat: "Nu pornește", createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), ...more })
  const single = { equipmentId: "live-e3", echipamentCod: "QR-live-e3", echipament: "Barieră" }
  await db.recursiveDelete(db.doc(`lucrari/${ids.revision}`))
  await db.recursiveDelete(db.doc(`lucrari/${ids.installation}`))
  await db.doc(`lucrari/${ids.revision}`).set(ticket("#000901", "Revizie", { equipmentIds: equipment.map((e) => e.id), revision: { equipmentStatus: {} } }))
  await db.doc(`lucrari/${ids.started}`).set(ticket("#000902", "Intervenție contra cost", single))
  await db.doc(`lucrari/${ids.listed}`).set(ticket("#000903", "Predare", single))
  await installations.create({ uid: "live-disp", role: "dispecer" } as any, { ...place, equipmentIds: ["live-e1", "live-e2"], nrLucrare: "#000904" } as any, ids.installation)
}

let sent = 0
/** What the technician's phone sends. */
const phone = async (action: string, entityId: string, payload: object) => service.command("live-t1", {
  contractVersion: FOM_CONTRACT_VERSION, mutationId: `live-${Date.now()}-${sent++}`, action, entityId, attendanceId: "live-attendance",
  baseVersion: versionOf(await read(entityId)), occurredAt: new Date().toISOString(), payload } as any, "mobile")
const scan = (work: string, id: string) => phone("verify", work, { equipmentId: id, code: `QR-${id}` })
async function finishSheet(id: string) {
  await scan(ids.revision, id)
  const settings = (await db.collection("settings").get()).docs.map((d) => ({ id: d.id, ...d.data() })) as any
  const sections = checklistFromSettings(settings, "live-check").map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, state: "functional" })) }))
  await phone("revision.save", ids.revision, { equipmentId: id, sections, finalObservations: `Observație ${id}`, draft: false, photos: [] })
}

const slow = { timeout: 45_000 }, bySelf = { timeout: 6_000 }
const announced: string[] = []
async function login(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 950 }, baseURL: site })).newPage()
  await page.route((url) => !["127.0.0.1", "localhost"].includes(url.hostname), (route) => route.abort())
  // The announcement is only counted: no e-mail is attempted.
  await page.route("**/api/notifications/work-order", (route) => { announced.push(route.request().url()); return route.fulfill({ json: { success: true } }) })
  await page.goto("/login")
  await page.fill("#email", "live-disp@example.test"); await page.fill("#password", "parola123")
  await page.click("button[type=submit]"); await page.waitForURL(/dashboard/, slow)
  // From here on the page may not be helped by returning to its window.
  await page.addInitScript(() => { for (const type of ["focus", "visibilitychange", "pageshow"]) window.addEventListener(type, (e) => e.stopImmediatePropagation(), true) })
  return page
}
const note = (page: Page) => page.locator("#descriere").last()
async function openEdit(page: Page, id: string) {
  await page.goto(`/dashboard/lucrari/${id}`)
  await expect(page.getByText("Informații client")).toBeVisible(slow)
  await page.locator("button:has(svg.lucide-pencil)").first().click()
  await expect(note(page)).toBeVisible(slow)
  await page.waitForTimeout(1000)
}
async function saveEdit(page: Page) {
  announced.length = 0
  await page.getByRole("button", { name: "Actualizează", exact: true }).last().click()
  await expect(page.locator("#descriere")).toHaveCount(0, slow)
  await page.waitForTimeout(1500)
}

const scenarios: [string, (page: Page) => Promise<void>][] = [
  ["Revizie: the sheet sent by the phone appears on the open page, and in the list", async (page) => {
    await page.goto(`/dashboard/lucrari/${ids.revision}`)
    await expect(page.getByText("0 / 3 completate")).toBeVisible(slow)
    await finishSheet("live-e1")
    await expect(page.getByText("1 / 3 completate")).toBeVisible(bySelf)
    await expect(page.getByText("Observație live-e1")).toBeVisible(bySelf)
    await page.goto("/dashboard/lucrari")
    await expect(page.getByRole("row").filter({ hasText: "#000901" })).toContainText("1 / 3 revizuite", slow)
  }],
  ["Revizie: the open edit form keeps what is typed, and saving it keeps the sheets", async (page) => {
    await openEdit(page, ids.revision)
    await note(page).fill("Scris în timp ce tehnicianul lucrează")
    await finishSheet("live-e2")
    await expect(page.getByText("2 / 3 completate")).toBeVisible(bySelf)
    await expect(note(page)).toHaveValue("Scris în timp ce tehnicianul lucrează")
    await saveEdit(page)
    const work = await read(ids.revision)
    expect(work.descriere).toBe("Scris în timp ce tehnicianul lucrează")
    expect([work.revision.equipmentStatus["live-e1"], work.revision.equipmentStatus["live-e2"]]).toEqual(["done", "done"])
  }],
  ["Started while the form is open: stays „În lucru”, nobody is announced again", async (page) => {
    await openEdit(page, ids.started)
    await note(page).fill("Instrucțiune nouă")
    await scan(ids.started, "live-e3")
    await page.waitForTimeout(1500)
    await expect(note(page)).toHaveValue("Instrucțiune nouă")
    await saveEdit(page)
    const work = await read(ids.started)
    expect([work.statusLucrare, work.descriere, work.equipmentVerified]).toEqual(["În lucru", "Instrucțiune nouă", true])
    expect(announced).toEqual([])
    await db.doc(`lucrari/${ids.started}`).update({ timpPlecare: new Date().toISOString() })
  }],
  ["From the list too; given to somebody else it becomes „Atribuită” and is announced once", async (page) => {
    await page.goto(`/dashboard/lucrari?edit=${ids.listed}`)
    await expect(note(page)).toBeVisible(slow); await page.waitForTimeout(1000)
    await note(page).fill("Din listă")
    await scan(ids.listed, "live-e3")
    await saveEdit(page)
    expect((await read(ids.listed)).statusLucrare).toBe("În lucru"); expect(announced).toEqual([])

    await openEdit(page, ids.listed)
    await page.locator("#tehnicieni").click()
    await page.getByText("Coleg Live").last().click(); await page.waitForTimeout(300)
    await page.getByText("Tehnician Live").last().click(); await page.keyboard.press("Escape")
    await saveEdit(page)
    const work = await read(ids.listed)
    expect([work.statusLucrare, work.tehnicieni]).toEqual(["Atribuită", ["Coleg Live"]]); expect(announced).toHaveLength(1)
  }],
  ["Instalare: the sheet started on the phone appears by itself, the comment being typed stays", async (page) => {
    await page.goto(`/dashboard/lucrari/${ids.installation}`)
    await expect(page.getByText("Detalii instalare")).toBeVisible(slow)
    const comment = page.getByRole("textbox", { name: "Comentariu pentru următoarea fișă" }), status = page.getByRole("heading", { name: /Instalare #/ }).locator("..")
    await expect(status).toContainText("Atribuită")
    await comment.fill("Început, neterminat")
    await phone("installation", ids.installation, { action: "start", equipmentId: "live-e1", qrRaw: "QR-live-e1" })
    await expect(status).toContainText("În lucru", bySelf)
    await expect(comment).toHaveValue("Început, neterminat")
  }],
  ["Bell: what was read stays read, also past 100 marks; a new change appears by itself", async (page) => {
    for (const name of ["work_modifications", "work_modifications_read"]) await db.recursiveDelete(db.collection(name))
    const batch = db.batch(), at = (minutes: number) => Timestamp.fromMillis(Date.now() - minutes * 60_000)
    const mark = (id: string) => batch.set(db.doc(`work_modifications_read/live-disp_${id}`), { userId: "live-disp", modificationId: id, readAt: at(1) })
    const change = (id: string, minutes: number) => ({ lucrareId: ids.started, lucrareTitle: "Client Live - Sediu Live", modificationType: "details", description: `Modificare ${id}`,
      modifiedBy: "live-t1", modifiedByName: "Tehnician Live", priority: "medium", read: false, modifiedAt: at(minutes), createdAt: at(minutes) })
    for (let i = 100; i < 220; i++) mark(`a-older-${i}`)
    for (let i = 10; i < 45; i++) { batch.set(db.doc(`work_modifications/live-${i}`), change(`live-${i}`, i)); mark(`live-${i}`) }
    batch.set(db.doc("work_modifications/live-new"), change("live-new", 5))
    await batch.commit()

    const bell = page.locator("button:has(svg.lucide-bell)").first(), window = page.getByRole("dialog").filter({ hasText: "Modificări Tichete" })
    const cards = window.locator("[class*=aspect-square]"), unread = cards.filter({ hasText: "Nou" }).filter({ hasText: "de către Tehnician Live" })
    const open = async () => { await page.goto("/dashboard/lucrari"); await expect(bell).toBeVisible(slow); await bell.click(); await expect(cards.filter({ hasText: "Modificare live-44" })).toHaveCount(1, slow) }
    await open()
    await expect(unread).toHaveCount(1, bySelf); await expect(unread).toContainText("Modificare live-new de către Tehnician Live")
    await unread.getByRole("link").click(); await page.waitForURL(`**/dashboard/lucrari/${ids.started}`, slow)
    await open()
    await expect(unread).toHaveCount(0, bySelf)
    await db.doc("work_modifications/live-last").set(change("live-last", 0))
    await expect(unread).toHaveCount(1, bySelf); await expect(unread).toContainText("Modificare live-last")
  }],
]

async function main() {
  await seed()
  const browser = await chromium.launch({ channel: "chrome" })
  const page = await login(browser)
  let failed = 0
  for (const [name, run] of scenarios.filter(([name]) => name.includes(process.argv[2] || ""))) {
    const from = Date.now()
    try { await run(page); console.log(`PASS ${name} (${Date.now() - from} ms)`) }
    catch (error) { failed++; console.log(`FAIL ${name}\n${String((error as Error).message).slice(0, 900)}`) }
  }
  // Chrome sometimes does not quit on close().
  process.exit(failed ? 1 : 0)
}
void main()
