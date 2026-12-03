import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync, createWriteStream } from "node:fs";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import {
  chromium,
  expect,
  type Page,
  type BrowserContext,
} from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QRCodeSVG } from "qrcode.react";
import { installationService } from "../lib/installations/service";

async function main() {
  const projectId = "demo-fom-installation";
  assert.match(
    process.env.FIRESTORE_EMULATOR_HOST || "",
    /^(127\.0\.0\.1|localhost):\d+$/,
  );
  assert.match(
    process.env.FIREBASE_AUTH_EMULATOR_HOST || "",
    /^(127\.0\.0\.1|localhost):\d+$/,
  );
  const app = initializeApp(
    { projectId, storageBucket: `${projectId}.appspot.com` },
    "installation-browser",
  );
  const db = getFirestore(app);
  const auth = getAuth(app);
  const password = "InstallationDemo123!";
  for (const [uid, role, displayName] of [
    ["browser-tech", "tehnician", "Tehnician browser"],
    ["browser-admin", "admin", "Admin browser"],
    ["browser-other-tech", "tehnician", "Alt tehnician browser"],
    ["browser-dispatcher", "dispecer", "Dispecer browser"],
  ]) {
    await auth.createUser({
      uid,
      email: `${uid}@example.invalid`,
      password,
      displayName,
    });
    await db
      .collection("users")
      .doc(uid)
      .set({ uid, email: `${uid}@example.invalid`, displayName, role });
  }
  await db
    .collection("clienti")
    .doc("browser-client")
    .set({
      nume: "Client browser",
      cui: "ROTEST",
      telefon: "0711111111",
      email: "firma@example.invalid",
      reprezentantFirma: "Reprezentant browser",
      regCom: "J23/123/2026",
      adresa: "Adresă test",
      persoaneContact: [],
      locatii: [
        {
          id: "browser-location",
          nume: "Locație browser",
          adresa: "Adresă locație",
          persoaneContact: [
            {
              id: "browser-contact",
              nume: "Beneficiar browser",
              telefon: "0700000000",
              email: "beneficiar@example.invalid",
            },
          ],
          echipamente: [
            {
              id: "browser-equipment",
              nume: "Server browser",
              cod: "BROWSER1",
              model: "Test",
            },
            {
              id: "browser-equipment2",
              nume: "Cameră browser",
              cod: "BROWSER2",
              model: "Test",
            },
          ],
        },
      ],
    });
  const manager = { uid: "browser-admin", role: "admin" };
  const tech = { uid: "browser-tech", role: "tehnician" };
  const service = installationService(db);
  const input = {
    clientId: "browser-client",
    locationId: "browser-location",
    contactId: "browser-contact",
    client: "Client browser",
    locatie: "Locație browser",
    persoanaContact: "Beneficiar browser",
    telefon: "0700000000",
    persoanaContactEmail: "beneficiar@example.invalid",
    equipmentIds: ["browser-equipment"],
    tehnicieni: ["Tehnician browser"],
    nrLucrare: "#000999",
    dataEmiterii: "03.10.2026 10:00",
    dataInterventie: "03.10.2026 10:00",
    descriere: "Instalare test",
    defectReclamat: "Montaj server și configurare rețea.",
  };
  const work = await service.create(manager, input, "browser-installation");
  let started!: Awaited<ReturnType<typeof service.start>>;
  const qrSvg = (value: string) =>
    renderToStaticMarkup(
      createElement(QRCodeSVG, {
        value,
        size: 640,
        marginSize: 4,
        level: "H",
        xmlns: "http://www.w3.org/2000/svg",
      }),
    );
  const env = {
    ...process.env,
    FOM_TEST_DIST_DIR: ".next/installation-ui-test",
    NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "true",
    NEXT_PUBLIC_E2E_TEST_MODE: "false",
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
    NEXT_PUBLIC_FIREBASE_API_KEY: "demo-api-key",
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: `${projectId}.firebaseapp.com`,
    NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: `${projectId}.appspot.com`,
    NEXT_PUBLIC_FIREBASE_APP_ID: "demo-app",
    SENTRY_DISABLE_AUTO_UPLOAD: "true",
    SENTRY_AUTH_TOKEN: "",
    SENTRY_DSN: "",
    NEXT_PUBLIC_SENTRY_DSN: "",
  };
  const log = createWriteStream("/private/tmp/fom-installation-dev.log");
  const server = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "dev", "-p", "3100"],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  server.stdout.pipe(log);
  server.stderr.pipe(log);
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const origin = "http://127.0.0.1:3100";
    let ready = false;
    for (let i = 0; i < 90; i++) {
      try {
        if ((await fetch(`${origin}/login`)).ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert.ok(ready, "Dev server did not start");
    // Mandatory dev-server gut check before functional browser work.
    for (const args of [
      ["open", `${origin}/login`],
      ["snapshot", "-i"],
      ["screenshot", "/private/tmp/fom-installation-login.png"],
      [
        "eval",
        'document.querySelector("[data-nextjs-dialog]") ? "ERROR_OVERLAY" : document.body.innerText.trim().length ? "HAS_CONTENT" : "BLANK"',
      ],
    ]) {
      const result = spawnSync(
        "agent-browser",
        ["--session", "fom-installation", ...args],
        { encoding: "utf8", timeout: 45000 },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.ok(!result.stdout.includes("ERROR_OVERLAY"));
      console.log(result.stdout.trim().slice(0, 1000));
    }
    browser = await chromium.launch({ headless: true, channel: process.env.FOM_TEST_BROWSER_CHANNEL });
    const context = await browser.newContext({ acceptDownloads: true });
    async function attachCamera(target: BrowserContext) {
      await target.addInitScript(
        ({ initialSvg }) => {
          // tsx keeps function names using this helper, including serialized nested functions.
          Object.defineProperty(window, "__name", {
            value: Function("fn", "return fn"),
            configurable: true,
          });
          const state = window as typeof window & {
            installationTestQr?: string;
          };
          state.installationTestQr = initialSvg;
          // Virtual camera: exercises the scanner with actual QR pixels, without a physical camera.
          navigator.mediaDevices.getUserMedia = async () => {
            const canvas = document.createElement("canvas");
            canvas.width = 720;
            canvas.height = 720;
            const ctx = canvas.getContext("2d")!;
            let lastSvg = "";
            const image = new Image();
            const draw = async () => {
              if (state.installationTestQr !== lastSvg) {
                lastSvg = state.installationTestQr || "";
                image.src =
                  "data:image/svg+xml;charset=utf-8," +
                  encodeURIComponent(lastSvg);
                await image.decode();
              }
              ctx.fillStyle = "white";
              ctx.fillRect(0, 0, 720, 720);
              ctx.drawImage(image, 40, 40, 640, 640);
            };
            await draw();
            const stream = canvas.captureStream(10);
            const timer = setInterval(() => void draw(), 100);
            stream
              .getTracks()[0]
              .addEventListener("ended", () => clearInterval(timer));
            return stream;
          };
        },
        { initialSvg: qrSvg("WRONG-QR") },
      );
    }
    await attachCamera(context);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (message) => {
      if (message.type() === "error" && message.text().startsWith("error "))
        console.log("SCANNER DIAGNOSTIC", message.text());
    });
    async function login(p: Page, uid: string) {
      await p.goto(`${origin}/login`);
      await p
        .getByLabel("Email", { exact: true })
        .fill(`${uid}@example.invalid`);
      await p.getByLabel("Parolă", { exact: true }).fill(password);
      await p
        .getByRole("button", { name: "Autentificare", exact: true })
        .click();
      await p.waitForURL(/dashboard/, { timeout: 90000 });
    }
    const adminContext = await browser.newContext();
    const adminPage = await adminContext.newPage();
    await adminPage.route("**/api/notifications/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: '{"success":true}',
      }),
    );
    adminPage.on("pageerror", (e) => errors.push(e.message));
    await login(adminPage, "browser-admin");
    if (process.env.INSTALLATION_COMMENTS_UI_ONLY === "1") {
      await adminPage.goto(`${origin}/dashboard/lucrari`);
      await adminPage.getByRole("button", { name: /Adaugă Tichet/ }).click();
      const dialog = adminPage.getByRole("dialog", { name: "Adaugă Tichet Nou" });
      await dialog.locator("#tipLucrare").click();
      await adminPage.getByRole("option", { name: "Instalare", exact: true }).click();
      const initialComment = dialog.getByLabel("Cerințe de instalare / Comentarii");
      await initialComment.fill("Instrucțiune introdusă la lansare");
      await expect(initialComment).toHaveValue("Instrucțiune introdusă la lansare");
      await expect(dialog.getByLabel("Defect reclamat", { exact: true })).toHaveCount(0);

      await dialog.getByRole("button", { name: "Selectați data", exact: true }).click();
      const localDate = await adminPage.evaluate(() => new Date().toLocaleDateString("sv-SE"));
      await adminPage.locator(`time[datetime="${localDate}"]`).click();
      await dialog.locator("button").filter({ hasText: "Selectați clientul" }).click();
      await adminPage.getByText("Client browser", { exact: true }).last().click();
      await dialog.locator("#locatie").click();
      await adminPage.getByRole("option", { name: "Locație browser", exact: true }).click();
      await dialog.getByRole("checkbox", { name: /Cameră browser/ }).click();
      await dialog.locator("#tehnicieni").click();
      await adminPage.getByText("Tehnician browser", { exact: true }).last().click();
      await initialComment.click();
      const creation = adminPage.waitForResponse((response) =>
        new URL(response.url()).pathname === "/api/installation" && response.request().method() === "POST");
      await dialog.getByRole("button", { name: "Salvează", exact: true }).click();
      const created = await creation;
      assert.equal(created.status(), 200, await created.text());
      const createdWork = await created.json();
      assert.equal(createdWork.installationComment, undefined);
      const detailUrl = `${origin}/dashboard/lucrari/${createdWork.id}`;
      await adminPage.goto(detailUrl);
      const commentField = adminPage.getByLabel("Comentariu pentru următoarea fișă");
      const commentText = "Verifică alimentarea înainte de montaj.";
      await commentField.fill(commentText);
      const addComment = adminPage.getByRole("button", { name: "Adaugă comentariu", exact: true });
      const commentEndpoint = `**/api/lucrari/${createdWork.id}/installation`;
      const sentRequests: string[] = [];
      await adminPage.route(commentEndpoint, async (route) => {
        const request = route.request();
        if (request.method() !== "POST" || request.postDataJSON()?.action !== "add_comment") {
          await route.continue();
          return;
        }
        sentRequests.push(request.postDataJSON().requestId);
        const response = await route.fetch();
        if (sentRequests.length === 1 && response.ok()) {
          await route.abort("failed");
        } else {
          await route.fulfill({ response });
        }
      });
      await addComment.click();
      await expect(adminPage.getByRole("alert").filter({ hasText: /fetch|comentariul/i })).toBeVisible();
      await expect(commentField).toHaveValue(commentText);
      await addComment.click();
      const timeline = adminPage.getByRole("list", { name: "Istoric cerințe de instalare" });
      await expect(timeline.getByText(commentText, { exact: true })).toBeVisible();
      assert.equal(sentRequests.length, 2);
      assert.equal(sentRequests[0], sentRequests[1]);
      await adminPage.unroute(commentEndpoint);
      await expect(timeline.getByText("Instrucțiune introdusă la lansare", { exact: true })).toBeVisible();
      await expect(timeline.getByText(/Admin browser/)).toHaveCount(2);
      await adminPage.reload();
      await expect(timeline.getByText(commentText, { exact: true })).toBeVisible();
      await expect(timeline.getByText(commentText, { exact: true })).toHaveCount(1);

      const { sheet } = await service.start(tech, createdWork.id, {
        equipmentId: "browser-equipment2", qrRaw: "BROWSER2", requestId: "browser-comment-sheet",
      });
      const queued = "Comentariu pentru o altă fișă.";
      await commentField.fill(queued);
      await adminPage.getByRole("button", { name: "Adaugă comentariu", exact: true }).click();
      await expect(timeline.getByText(queued, { exact: true })).toBeVisible();
      await login(page, "browser-tech");
      await page.goto(`${detailUrl}/instalare?sheetId=${encodeURIComponent(sheet.id)}`);
      await expect(page.getByText(commentText, { exact: true })).toBeVisible();
      await expect(page.getByText("Instrucțiune introdusă la lansare", { exact: true })).toBeVisible();
      await expect(page.getByText(queued, { exact: true })).toHaveCount(0);
      await expect(page.getByLabel("Comentariu pentru următoarea fișă")).toHaveCount(0);
      assert.deepEqual(errors, []);
      console.log("BROWSER PASS installation comments: create field, manager timeline, persistent history and technician sheet isolation.");
      return;
    }
    if (process.env.INSTALLATION_DELETE_UI_ONLY === "1") {
      const detailUrl = `${origin}/dashboard/lucrari/${work.id}`;
      const deleteButton = adminPage.getByRole("button", {
        name: "Șterge tichetul",
        exact: true,
      });
      for (const tab of ["equipment", "sheets", "documents"]) {
        await adminPage.goto(`${detailUrl}?tab=${tab}`);
        await expect(deleteButton).toBeVisible({ timeout: 30000 });
      }

      const dispatcherContext = await browser.newContext();
      const dispatcherPage = await dispatcherContext.newPage();
      await login(dispatcherPage, "browser-dispatcher");
      await dispatcherPage.goto(detailUrl);
      await expect(
        dispatcherPage.getByRole("button", {
          name: "Șterge tichetul",
          exact: true,
        }),
      ).toHaveCount(0);
      await dispatcherContext.close();

      await adminPage.goto(detailUrl);
      await adminPage
        .getByRole("button", { name: "Șterge tichetul", exact: true })
        .click();
      const deleteDialog = adminPage.getByRole("alertdialog", {
        name: "Șterge tichetul",
      });
      await expect(deleteDialog).toBeVisible();
      await deleteDialog.getByRole("button", { name: "Șterge", exact: true }).click();
      await expect(adminPage).toHaveURL(/\/dashboard\/lucrari$/);
      assert.equal((await db.collection("lucrari").doc(work.id).get()).exists, false);
      assert.deepEqual(errors, []);
      console.log(
        "BROWSER PASS installation delete UI: admin action visible on each tab, dispatcher action hidden, confirmation deletes via installation endpoint.",
      );
      return;
    }
    const signature = {
      beneficiaryName: "Beneficiar browser",
      technicianSignature:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1UAAAAASUVORK5CYII=",
      beneficiarySignature:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1UAAAAASUVORK5CYII=",
    };
    async function drawSignatures(p: Page) {
      const canvases = p.locator("canvas");
      await expect(canvases).toHaveCount(2);
      for (let i = 0; i < 2; i++) {
        await canvases.first().scrollIntoViewIfNeeded();
        const bounds = await canvases.first().boundingBox();
        assert.ok(bounds);
        await p.mouse.move(bounds.x + 20, bounds.y + 30);
        await p.mouse.down();
        await p.mouse.move(bounds.x + 95, bounds.y + 60, { steps: 12 });
        await p.mouse.move(bounds.x + 140, bounds.y + 25, { steps: 12 });
        await p.mouse.up();
        await p
          .getByRole("button", { name: "Salvează semnătura", exact: true })
          .first()
          .click();
      }
    }
    if (process.env.INSTALLATION_FEEDBACK_ONLY === "1") {
      await login(page, "browser-tech");
      const fixture = await service.create(manager, {...input, nrLucrare: "#FEEDBACK"}, "browser-feedback");
      await page.goto(`${origin}/dashboard/lucrari/${fixture.id}`);
      await expect(page.getByText("Echipamente totale", {exact: true})).toHaveCount(0);
      await expect(page.getByText("Progresul instalării", {exact: true})).toBeVisible();
      await expect(page.getByText("Detalii instalare", {exact: true})).toBeVisible();
      await page.getByRole("button", {name: "Începe instalarea", exact: true}).click();
      const scanner = page.getByRole("dialog", {name: "Scanare QR Code Echipament", exact: true});
      await expect(scanner).toBeVisible();
      await expect(scanner.getByText(/nu corespunde/)).toBeVisible({timeout: 30000});
      assert.equal((await db.collection("lucrari").doc(fixture.id).collection("installationSheets").get()).size, 0);
      await scanner.getByRole("button", {name:"Close", exact:true}).click();
      await expect(scanner).toHaveCount(0);
      assert.equal((await db.collection("lucrari").doc(fixture.id).collection("installationSheets").get()).size, 0);
      await page.getByRole("button", {name:"Începe instalarea",exact:true}).click();
      await expect(scanner).toBeVisible();
      // Valid QR and repeated camera frames, with an explicit server error first.
      await page.route(`**/api/lucrari/${fixture.id}/installation`, route => route.request().method() === "POST" ? route.fulfill({status:409,contentType:"application/json",body:'{"error":"Eroare API simulată"}'}) : route.continue());
      await page.evaluate(svg => { (window as typeof window & {installationTestQr:string}).installationTestQr = svg; },qrSvg("BROWSER1"));
      await expect(scanner.getByText("Eroare API simulată",{exact:true})).toBeVisible();
      assert.equal((await db.collection("lucrari").doc(fixture.id).collection("installationSheets").get()).size,0);

      await page.evaluate(svg => { (window as typeof window & {installationTestQr:string}).installationTestQr = svg; },qrSvg(JSON.stringify({type:"equipment",id:"wrong-id",code:"BROWSER1"})));
      await page.unroute(`**/api/lucrari/${fixture.id}/installation`);
      await expect(scanner.getByText(/ID-ul echipamentului din QR nu corespunde/)).toBeVisible();
      assert.equal((await db.collection("lucrari").doc(fixture.id).collection("installationSheets").get()).size,0);
      await page.evaluate(svg => { (window as typeof window & {installationTestQr:string}).installationTestQr = svg; },qrSvg(JSON.stringify({type:"equipment",id:"browser-equipment",code:"BROWSER1",client:"Client browser",location:"Locație browser"})));

      await expect(page.getByLabel("Constatare la locație *",{exact:true})).toBeVisible({timeout:30000});
      const feedbackSheet = (await db.collection("lucrari").doc(fixture.id).collection("installationSheets").get()).docs[0];
      assert.equal((await db.collection("lucrari").doc(fixture.id).collection("installationSheets").get()).size,1);
      await expect(page.getByText("Echipa fișei",{exact:true})).toHaveCount(0);
      await expect(page.getByText(/Fișă zilnică ·/)).toHaveCount(0);
      await expect(page.getByText(/Fișa din /)).toHaveCount(0);
      await expect(page.getByText("Progresul completat este salvat.",{exact:true})).toBeVisible();
      await page.setViewportSize({width:390,height:844});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({path:"/private/tmp/fom-installation-feedback-mobile.png",fullPage:true});
      await adminPage.goto(`${origin}/dashboard/lucrari/${fixture.id}/instalare?sheetId=${feedbackSheet.id}`);
      await expect(adminPage.getByText("Echipa fișei",{exact:true})).toBeVisible();
      await expect(adminPage.getByText(/Fișa din /)).toBeVisible();
      const frozenFields = { finding:"Constatare feedback", operations:"Montaj feedback", installationStatus:"in_progress", blockReason:"", internalNote:"" };
      await service.save(tech,fixture.id,{sheetId:feedbackSheet.id,revision:feedbackSheet.data().revision,fields:frozenFields,signatures:signature},true);
      // Manual fallback after timeout, including a code longer than the old ten-character limit.
      const clientFixture = (await db.collection("clienti").doc("browser-client").get()).data()!;
      clientFixture.locatii[0].echipamente.push({id:"browser-long-equipment",nume:"Echipament cod lung",cod:"LONG-CODE-123456789",model:"Test"});
      await db.collection("clienti").doc("browser-client").set(clientFixture);
      const manualWork = await service.create(manager,{...input,equipmentIds:["browser-long-equipment"],nrLucrare:"#MANUAL"},"browser-feedback-manual");
      // Blank QR means camera produces no detection and the 15-second fallback is exercised.
      await page.goto(`${origin}/dashboard/lucrari/${manualWork.id}`);
      await page.evaluate(()=>{ (window as typeof window & {installationTestQr:string}).installationTestQr='<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640" fill="white"/></svg>'; });
      await page.getByRole("button",{name:"Începe instalarea",exact:true}).click();
      await expect(scanner).toBeVisible();
      await scanner.getByRole("button",{name:"Introdu codul manual",exact:true}).click({timeout:22000});
      await scanner.getByLabel("Cod echipament",{exact:true}).fill("WRONG-LONG-CODE");
      await scanner.getByRole("button",{name:"Verifică codul",exact:true}).click();
      await expect(scanner.getByText(/nu corespunde/)).toBeVisible();
      assert.equal((await db.collection("lucrari").doc(manualWork.id).collection("installationSheets").get()).size,0);
      await scanner.getByLabel("Cod echipament",{exact:true}).fill("LONG-CODE-123456789");
      await scanner.getByRole("button",{name:"Verifică codul",exact:true}).click();
      await expect(page.getByLabel("Constatare la locație *",{exact:true})).toBeVisible({timeout:30000});
      const manualSheet=(await db.collection("lucrari").doc(manualWork.id).collection("installationSheets").get()).docs[0];
      await service.save(tech,manualWork.id,{sheetId:manualSheet.id,revision:manualSheet.data().revision,fields:frozenFields,signatures:signature},true);
      const deniedContext = await browser.newContext();
      await deniedContext.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Permission denied", "NotAllowedError"); };
      });
      const deniedPage = await deniedContext.newPage();
      await login(deniedPage,"browser-tech");
      await deniedPage.goto(`${origin}/dashboard/lucrari/${work.id}`);
      await deniedPage.getByRole("button",{name:"Începe instalarea",exact:true}).click();
      const deniedScanner = deniedPage.getByRole("dialog",{name:"Scanare QR Code Echipament",exact:true});
      await deniedScanner.getByRole("button",{name:"Introdu codul manual",exact:true}).click();
      await expect(deniedScanner.getByLabel("Cod echipament",{exact:true})).toBeVisible();
      await deniedScanner.getByRole("button",{name:"Close",exact:true}).click();
      assert.equal((await db.collection("lucrari").doc(work.id).collection("installationSheets").get()).size,0);
      await deniedContext.close();
      // Isolate the legacy scanner from its existing ticket-level occupancy check.
      await db.collection("lucrari").doc(fixture.id).update({statusLucrare:"Finalizat"});
      await db.collection("lucrari").doc(manualWork.id).update({statusLucrare:"Finalizat"});
      // The default scanner still validates standard tickets locally.
      await db.collection("lucrari").doc("browser-feedback-standard").set({...input,id:"browser-feedback-standard",tipLucrare:"Intervenție",echipament:"Server browser",echipamentId:"browser-equipment",echipamentCod:"BROWSER1",statusLucrare:"Atribuită",statusFacturare:"Nefacturat"});
      await page.goto(`${origin}/dashboard/lucrari/browser-feedback-standard`);
      await page.getByRole("tab",{name:"Verificare echipament",exact:true}).click();
      await page.getByRole("button",{name:"Scanează QR Code",exact:true}).click();
      await expect(scanner).toBeVisible();
      await page.evaluate(svg => { (window as typeof window & {installationTestQr:string}).installationTestQr = svg; },qrSvg("BROWSER1"));
      await expect(page.getByRole("heading",{name:"Echipament verificat",exact:true}).first()).toBeVisible({timeout:30000});
      assert.equal((await db.collection("lucrari").doc("browser-feedback-standard").get()).data()?.equipmentVerified,true);
      await adminPage.goto(`${origin}/dashboard/lucrari/${fixture.id}`);
      await expect(adminPage.getByText("Echipamente totale",{exact:true})).toBeVisible();
      await adminPage.goto(`${origin}/dashboard`);
      await expect(adminPage.getByText("Instalare",{exact:true}).first()).toBeVisible();
      await expect(adminPage.getByText(/Emitent:/)).toHaveCount(0);
      assert.deepEqual(errors,[]);
      console.log("BROWSER PASS installation feedback: direct QR, rejection, cancellation, API error, one sheet, manual timeout/long code, role-specific compact view, standard scanner and dashboard work type.");
      return;
    }
    if (process.env.TICKET_DIALOG_ONLY !== "1") {
    await login(page, "browser-tech");
    await page.goto(
      `${origin}/dashboard/lucrari/${work.id}/instalare?equipmentId=browser-equipment`,
    );
    await expect(page.getByRole("dialog", { name: "Scanare QR Code Echipament", exact: true })).toBeVisible();
    await expect(
      page.getByRole("alert").filter({ hasText: "nu corespunde" }),
    ).toBeVisible({ timeout: 30000 });
    await page.evaluate((svg) => {
      (
        window as typeof window & { installationTestQr: string }
      ).installationTestQr = svg;
    }, qrSvg("BROWSER1"));
    await expect(
      page.getByLabel("Constatare la locație *", { exact: true }),
    ).toBeVisible({ timeout: 30000 });
    const firstSheet = (
      await db
        .collection("lucrari")
        .doc(work.id)
        .collection("installationSheets")
        .get()
    ).docs[0];
    started = {
      sheet: { ...firstSheet.data(), id: firstSheet.id },
    } as typeof started;
    // The sheet remains accessible after daily close and refresh through its stable ID.
    await page.goto(
      `${origin}/dashboard/lucrari/${work.id}/instalare?tab=sheets&sheetId=${started.sheet.id}`,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByLabel("Constatare la locație *", { exact: true }),
    ).toBeVisible();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      "Mobile sheet overflow",
    );
    await page.screenshot({
      path: "/private/tmp/fom-installation-sheet-mobile.png",
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.screenshot({
      path: "/private/tmp/fom-installation-sheet-desktop.png",
      fullPage: true,
    });
    await page
      .getByLabel("Constatare la locație *", { exact: true })
      .fill("Locație pregătită pentru instalare.");
    await page
      .getByRole("link", { name: "Înapoi la fișele zilnice", exact: true })
      .click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page
      .getByRole("button", { name: "Rămân pe fișă", exact: true })
      .click();
    await page
      .getByLabel("Operațiuni executate *", { exact: true })
      .fill("Montaj server și verificare conexiuni.");
    await page
      .getByLabel("Notă internă — nu apare în PDF")
      .fill("NOTA INTERNA BROWSER");
    await page
      .getByRole("button", { name: "Salvează ciorna", exact: true })
      .click();
    await expect(
      page.getByRole("status").filter({ hasText: "Ciorna a fost salvată" }),
    ).toBeVisible();
    await page.getByLabel("Fotografii (0/4)", { exact: true }).setInputFiles({
      name: "montaj.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1UAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    await expect(
      page.getByLabel("Fotografii (1/4)", { exact: true }),
    ).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole("img", { name: "montaj.jpg" })).toBeVisible();
    await page.reload();
    await expect(
      page.getByLabel("Constatare la locație *", { exact: true }),
    ).toHaveValue("Locație pregătită pentru instalare.", { timeout: 30000 });
    assert.equal(
      (
        await db
          .collection("lucrari")
          .doc(work.id)
          .collection("installationSheets")
          .get()
      ).size,
      1,
    );
    await page.getByLabel("Statusul instalării").selectOption("completed");
    await page
      .getByLabel("Numele beneficiarului *", { exact: true })
      .fill("Beneficiar browser");
    await drawSignatures(page);
    await page
      .getByRole("button", { name: "Închide fișa zilei", exact: true })
      .click();
    await expect(
      page.getByText("Fișă semnată · Finalizat", { exact: true }),
    ).toBeVisible({ timeout: 30000 });
    const saved = (
      await db
        .collection("lucrari")
        .doc(work.id)
        .collection("installationSheets")
        .doc(started.sheet.id)
        .get()
    ).data()!;
    assert.equal(saved.state, "closed");
    assert.ok(
      !JSON.stringify(saved.documentSnapshot).includes(
        "NOTA INTERNA BROWSER",
      ),
    );
    const downloadEvent = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Descarcă PDF", exact: true })
      .first()
      .click();
    const download = await downloadEvent;
    await download.saveAs("/private/tmp/fom-installation-sheet.pdf");
    await page
      .getByRole("button", {
        name: "Proces-verbal de terminare",
        exact: true,
      })
      .click();
    await page
      .getByLabel("Observații finale", { exact: true })
      .fill("Predat beneficiarului.");
    await page
      .getByLabel("Numele beneficiarului *", { exact: true })
      .fill("Beneficiar browser");
    await drawSignatures(page);
    await page
      .getByRole("button", {
        name: "Semnează și finalizează tichetul",
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("button", {
        name: "Descarcă procesul-verbal final",
        exact: true,
      }),
    ).toBeVisible({ timeout: 30000 });
    const finalDownload = page.waitForEvent("download");
    await page
      .getByRole("button", {
        name: "Descarcă procesul-verbal final",
        exact: true,
      })
      .click();
    await (
      await finalDownload
    ).saveAs("/private/tmp/fom-installation-completion.pdf");
    await page.screenshot({
      path: "/private/tmp/fom-installation-completed.png",
      fullPage: true,
    });
    await page.goto(`${origin}/dashboard/lucrari/${work.id}`);
    await expect(
      page.getByRole("tab", { name: "Echipamente", exact: true }),
    ).toBeVisible({ timeout: 30000 });
    await expect(
      page.getByRole("heading", { name: "Detalii instalare", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Informații client", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("firma@example.invalid", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("beneficiar@example.invalid", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Montaj server și configurare rețea.", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Google Maps", exact: true }),
    ).toHaveAttribute("href", /query=Adres%C4%83%20loca%C8%9Bie/);
    await expect(
      page.getByRole("link", { name: "Waze", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Contextul tichetului", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Statusuri", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Nr. ordine ONRC:", { exact: true }),
    ).toHaveCount(0);
    const frozenBefore = JSON.stringify(
      (
        await db
          .collection("lucrari")
          .doc(work.id)
          .collection("installationSheets")
          .doc(started.sheet.id)
          .get()
      ).data()?.documentSnapshot,
    );
    await db
      .collection("clienti")
      .doc("browser-client")
      .update({ email: "firma-actualizata@example.invalid" });
    await expect(
      page.getByText("firma-actualizata@example.invalid", { exact: true }),
    ).toBeVisible();
    assert.equal(
      JSON.stringify(
        (
          await db
            .collection("lucrari")
            .doc(work.id)
            .collection("installationSheets")
            .doc(started.sheet.id)
            .get()
        ).data()?.documentSnapshot,
      ),
      frozenBefore,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "Installation detail mobile overflow",
    );
    await page.screenshot({
      path: "/private/tmp/fom-installation-details-mobile.png",
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.screenshot({
      path: "/private/tmp/fom-installation-details-desktop.png",
      fullPage: true,
    });
    await page.getByRole("tab", { name: "Documente", exact: true }).click();
    await expect(
      page.getByRole("button", {
        name: "Descarcă procesul-verbal final",
        exact: true,
      }),
    ).toBeVisible();
    assert.equal(
      (await db.collection("lucrari").doc(work.id).get()).data()
        ?.statusLucrare,
      "Finalizat",
    );
    await page
      .getByRole("tab", { name: "Fișe zilnice", exact: true })
      .click();
    await expect(page).toHaveURL(/tab=sheets/);
    await page.reload();
    await expect(
      page.getByRole("tab", { name: "Fișe zilnice", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    // Create 27 explicit historical fixtures to test the cursor across page boundaries.
    const batch = db.batch();
    for (let i = 0; i < 27; i++)
      batch.set(
        db
          .collection("lucrari")
          .doc(work.id)
          .collection("installationSheets")
          .doc(`history-${i}`),
        {
          ...saved,
          id: `history-${i}`,
          createdAt: `2026-09-${String(i + 1).padStart(2, "0")}T10:00:00.000Z`,
        },
      );
    await batch.commit();
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Mai multe fișe", exact: true }),
    ).toBeVisible();
    await expect(page.locator("table tbody tr")).toHaveCount(25);
    await page
      .getByRole("button", { name: "Mai multe fișe", exact: true })
      .click();
    await expect(page.locator("table tbody tr")).toHaveCount(28);
    await expect(
      page.getByRole("button", { name: "Mai multe fișe", exact: true }),
    ).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("table")).not.toBeVisible();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      "Mobile history overflow",
    );
    await page.screenshot({
      path: "/private/tmp/fom-installation-history-mobile.png",
      fullPage: true,
    });
    await page.getByRole("tab", { name: "Echipamente", exact: true }).click();
    await expect(
      page.getByRole("tab", { name: "Echipamente", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await page.locator("main").evaluate((el) => el.scrollTo(0, 0));
    await page.screenshot({
      animations: "disabled",
      path: "/private/tmp/fom-installation-overview-mobile.png",
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(
      page.getByRole("tab", { name: "Echipamente", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await page.locator("main").evaluate((el) => el.scrollTo(0, 0));
    await page.screenshot({
      animations: "disabled",
      path: "/private/tmp/fom-installation-overview-desktop.png",
      fullPage: true,
    });
    await page.goto(`${origin}/raport/${work.id}?tab=documents`);
    await expect(
      page.getByRole("button", {
        name: "Descarcă procesul-verbal final",
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.locator("main")).toHaveCount(1);
    const followWork = await service.create(
      manager,
      {
        ...input,
        equipmentIds: ["browser-equipment", "browser-equipment2"],
        tehnicieni: ["Tehnician browser", "Alt tehnician browser"],
      },
      "browser-continuation-ui",
    );
    const draft = await service.start(tech, followWork.id, {
      equipmentId: "browser-equipment",
      qrRaw: "BROWSER1",
      requestId: "browser-readonly-draft",
    });
    const fields = {
      finding: "Constatare publică",
      operations: "Montaj parțial",
      installationStatus: "blocked",
      blockReason: "Lipsește alimentarea",
      internalNote: "NOTA PRIVATA PRINCIPAL",
    };
    const updatedDraft = await service.save(
      tech,
      followWork.id,
      { sheetId: draft.sheet.id, revision: draft.sheet.revision, fields },
      false,
    );
    const otherContext = await browser.newContext();
    const otherPage = await otherContext.newPage();
    await login(otherPage, "browser-other-tech");
    await otherPage.goto(
      `${origin}/dashboard/lucrari/${followWork.id}/instalare?sheetId=${draft.sheet.id}`,
    );
    await expect(
      otherPage.getByText("Constatare publică", { exact: true }),
    ).toBeVisible();
    await expect(
      otherPage.getByText("Lipsește alimentarea", { exact: true }),
    ).toBeVisible();
    assert.equal(await otherPage.locator("textarea").count(), 0);
    await expect(
      otherPage.getByText("NOTA PRIVATA PRINCIPAL", { exact: true }),
    ).toHaveCount(0);
    await otherContext.close();
    await adminPage.goto(
      `${origin}/dashboard/lucrari/${followWork.id}/instalare?sheetId=${draft.sheet.id}`,
    );
    await expect(
      adminPage.getByText("NOTA PRIVATA PRINCIPAL", { exact: true }),
    ).toBeVisible();
    assert.equal(await adminPage.locator("textarea").count(), 0);
    await adminPage.goto(`${origin}/dashboard/lucrari/${work.id}`);
    await expect(
      adminPage.getByRole("heading", { name: "Statusuri", exact: true }),
    ).toBeVisible({ timeout: 30000 });
    await expect(
      adminPage.getByText("J23/123/2026", { exact: true }),
    ).toBeVisible();
    await expect(
      adminPage.getByText("Montaj server și configurare rețea.", {
        exact: true,
      }),
    ).toBeVisible();
    assert.equal(
      await adminPage.locator("textarea, [role=combobox]").count(),
      0,
      "Details remain informational",
    );
    assert.equal(await adminPage.locator("main").count(), 1);
    await adminPage.screenshot({
      path: "/private/tmp/fom-installation-details-admin.png",
      fullPage: true,
    });
    const clientBefore = (
      await db.collection("clienti").doc("browser-client").get()
    ).data()!;
    await db.collection("clienti").doc("browser-client").delete();
    await expect(
      adminPage.getByText(
        "Datele actuale ale clientului nu sunt disponibile. Sunt afișate datele salvate în tichet.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      adminPage.getByText("Adresa locației nu este specificată.", {
        exact: true,
      }),
    ).toBeVisible();
    await db.collection("clienti").doc("browser-client").set(clientBefore);
    await expect(
      adminPage.getByText("firma-actualizata@example.invalid", {
        exact: true,
      }),
    ).toBeVisible();
    await service.save(
      tech,
      followWork.id,
      {
        sheetId: draft.sheet.id,
        revision: updatedDraft.sheet.revision,
        fields,
        signatures: signature,
      },
      true,
    );
    const dispatcherContext = await browser.newContext();
    const dispatcherPage = await dispatcherContext.newPage();
    await login(dispatcherPage, "browser-dispatcher");
    await dispatcherPage.goto(`${origin}/dashboard/lucrari/${work.id}`);
    await expect(
      dispatcherPage.getByRole("heading", { name: "Statusuri", exact: true }),
    ).toBeVisible({ timeout: 30000 });
    await expect(
      dispatcherPage.getByText("J23/123/2026", { exact: true }),
    ).toBeVisible();
    await dispatcherPage.goto(
      `${origin}/dashboard/lucrari/${followWork.id}/instalare?tab=documents`,
    );
    await expect(
      dispatcherPage.getByRole("button", {
        name: "Trimite restul spre replanificare",
        exact: true,
      }),
    ).toBeVisible();
    await dispatcherContext.close();
    await adminPage.goto(
      `${origin}/dashboard/lucrari/${followWork.id}/instalare`,
    );
    await expect(
      adminPage.getByText("Blocat", { exact: true }),
    ).toBeVisible();
    await adminPage.goto(
      `${origin}/dashboard/lucrari/${followWork.id}/instalare?tab=documents`,
    );
    await adminPage
      .getByRole("button", {
        name: "Trimite restul spre replanificare",
        exact: true,
      })
      .click();
    await expect(adminPage.getByRole("alertdialog")).toBeVisible();
    await adminPage
      .getByRole("button", { name: "Renunță", exact: true })
      .click();
    await expect(adminPage.getByRole("alertdialog")).toHaveCount(0);
    await adminPage
      .getByRole("button", {
        name: "Trimite restul spre replanificare",
        exact: true,
      })
      .click();
    await adminPage
      .getByRole("button", { name: "Confirmă replanificarea", exact: true })
      .click();
    await expect(
      adminPage.getByRole("link", {
        name: "Deschide tichetul de continuare",
        exact: true,
      }),
    ).toBeVisible();
    const continued = (
      await db.collection("lucrari").doc(followWork.id).get()
    ).data()!.installation.continuationWorkId;
    assert.deepEqual(
      (await db.collection("lucrari").doc(continued).get()).data()!
        .tehnicieni,
      [],
    );
    await adminPage
      .getByRole("link", {
        name: "Deschide tichetul de continuare",
        exact: true,
      })
      .click();
    await expect(adminPage).toHaveURL(
      new RegExp(`/dashboard/lucrari/${continued}$`),
    );
    await expect(
      adminPage.getByText("Neatribuit", { exact: true }),
    ).toBeVisible({ timeout: 30000 });
    await adminPage
      .getByRole("tab", { name: "Fișe zilnice", exact: true })
      .click();
    await expect(
      adminPage.getByText(
        "Nu există încă fișe de montaj pentru această selecție.",
        { exact: true },
      ),
    ).toBeVisible();
    await adminPage
      .getByRole("tab", { name: "Documente", exact: true })
      .click();
    await expect(
      adminPage.getByRole("link", {
        name: "Istoricul tichetului inițiale",
        exact: true,
      }),
    ).toBeVisible();
    await adminPage.screenshot({
      path: "/private/tmp/fom-installation-documents-desktop.png",
      fullPage: true,
    });
    await adminPage.goto(`${origin}/dashboard/lucrari/new`);
    await adminPage.locator("#tipLucrare").click();
    await adminPage
      .getByRole("option", { name: "Instalare", exact: true })
      .click();
    await expect(
      adminPage.getByText("Echipamente pentru instalare", { exact: true }),
    ).toBeVisible();
    assert.equal(await adminPage.locator("#echipament").count(), 0);
    console.log(
      "BROWSER PASS: dispatcher creation form exposes installation multiple equipment selector.",
    );
    // Full 1B: auto team -> secondary QR transfer -> stop -> former participant signs -> continuation.
    }
    // The same dialog handles create/edit from every entry point, with fictional data only.
    const dialogWork = await service.create(
      manager,
      { ...input, equipmentIds: ["browser-equipment"], nrLucrare: "#DIALOG" },
      "browser-dialog-installation",
    );
    for (const [id, tipLucrare] of [
      ["browser-dialog-standard", "Intervenție"],
      ["browser-dialog-revision", "Revizie"],
    ]) {
      await db
        .collection("lucrari")
        .doc(id)
        .set({
          ...input,
          id,
          tipLucrare,
          echipament: "Server browser",
          echipamentId: "browser-equipment",
          echipamentCod: "BROWSER1",
          statusLucrare: "Atribuită",
          statusFacturare: "Nefacturat",
          nrLucrare: id,
          persoanaContactEmail: "exceptie@example.invalid",
        });
    }
    const closeEditor = async () => {
      await adminPage
        .getByRole("dialog", { name: "Editează Tichet", exact: true })
        .getByRole("button", { name: "Anulează", exact: true })
        .click();
      if (await adminPage.getByRole("alertdialog").isVisible())
        await adminPage
          .getByRole("button", { name: "Părăsiți fără salvare", exact: true })
          .click();
      await expect(
        adminPage.getByRole("dialog", { name: "Editează Tichet", exact: true }),
      ).toHaveCount(0);
    };
    for (const id of [
      dialogWork.id,
      "browser-dialog-standard",
      "browser-dialog-revision",
    ]) {
      await adminPage.goto(`${origin}/dashboard/lucrari/${id}/edit`);
      const editor = adminPage.getByRole("dialog", {
        name: "Editează Tichet",
        exact: true,
      });
      await expect(editor).toBeVisible({ timeout: 30000 });
      await expect(adminPage).toHaveURL(
        new RegExp(`/dashboard/lucrari/${id}\\?edit=1`),
      );
      await expect(editor.locator("#descriere")).toHaveValue("Instalare test");
      await expect(
        editor.getByRole("button", { name: "Actualizează", exact: true }),
      ).toHaveCount(1);
      await expect(
        editor.getByRole("button", { name: "Salvează", exact: true }),
      ).toHaveCount(0);
      await editor.locator("#descriere").fill(`Editare comună ${id}`);
      await editor
        .getByRole("button", { name: "Actualizează", exact: true })
        .click();
      await expect(editor).toHaveCount(0, { timeout: 30000 });
      await expect(adminPage).toHaveURL(`${origin}/dashboard/lucrari/${id}`);
      const saved = (await db.collection("lucrari").doc(id).get()).data()!;
      assert.equal(saved.descriere, `Editare comună ${id}`);
      assert.equal(saved.dataEmiterii, input.dataEmiterii);
      assert.ok(saved.dataInterventie);
      if (id !== dialogWork.id)
        assert.equal(saved.persoanaContactEmail, "exceptie@example.invalid");
    }
    await adminPage.goto(`${origin}/dashboard/lucrari/${dialogWork.id}`);
    await adminPage
      .getByRole("button", {
        name: "Editează tichetul / echipamentele",
        exact: true,
      })
      .click();
    let editor = adminPage.getByRole("dialog", {
      name: "Editează Tichet",
      exact: true,
    });
    await expect(editor).toBeVisible();
    await editor
      .locator("label")
      .filter({ hasText: "Cameră browser" })
      .getByRole("checkbox")
      .check();
    let rejectedSaveRequests = 0;
    const simulatedSaveFailure = async (route: import("playwright").Route) => {
      if (route.request().method() !== "POST") return route.continue();
      rejectedSaveRequests++;
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: '{"error":"Eroare simulată la salvare"}',
      });
    };
    await adminPage.route(
      `**/api/lucrari/${dialogWork.id}/installation`,
      simulatedSaveFailure,
    );
    await editor
      .getByRole("button", { name: "Actualizează", exact: true })
      .evaluate((button) => {
        (button as HTMLButtonElement).click();
        (button as HTMLButtonElement).click();
      });
    await expect(
      editor.getByText("Eroare simulată la salvare", { exact: true }),
    ).toBeVisible();
    assert.equal(
      rejectedSaveRequests,
      1,
      "Double click must issue a single save",
    );
    await expect(
      editor
        .locator("label")
        .filter({ hasText: "Cameră browser" })
        .getByRole("checkbox"),
    ).toBeChecked();
    await adminPage.unroute(
      `**/api/lucrari/${dialogWork.id}/installation`,
      simulatedSaveFailure,
    );
    await editor
      .getByRole("button", { name: "Actualizează", exact: true })
      .click();
    await expect(editor).toHaveCount(0, { timeout: 30000 });
    assert.deepEqual(
      (await db.collection("lucrari").doc(dialogWork.id).get())
        .data()
        ?.equipmentIds.sort(),
      ["browser-equipment", "browser-equipment2"],
    );
    await expect(
      adminPage.getByText("Cameră browser", { exact: true }),
    ).toBeVisible();
    await adminPage
      .getByRole("button", {
        name: "Editează tichetul / echipamentele",
        exact: true,
      })
      .click();
    editor = adminPage.getByRole("dialog", {
      name: "Editează Tichet",
      exact: true,
    });
    await editor.locator("#descriere").fill("Modificare nesalvată dialog");
    await adminPage.keyboard.press("Escape");
    await expect(adminPage.getByRole("alertdialog")).toBeVisible();
    await adminPage
      .getByRole("button", { name: "Rămâneți pe pagină", exact: true })
      .click();
    await expect(editor.locator("#descriere")).toHaveValue(
      "Modificare nesalvată dialog",
    );
    await adminPage.mouse.click(5, 5);
    await expect(adminPage.getByRole("alertdialog")).toBeVisible();
    await adminPage
      .getByRole("button", { name: "Rămâneți pe pagină", exact: true })
      .click();
    await expect(adminPage.getByRole("alertdialog")).toHaveCount(0);
    await adminPage.waitForTimeout(300);
    await adminPage.screenshot({
      path: "/private/tmp/fom-ticket-dialog-desktop.png",
      fullPage: true,
    });
    await adminPage.setViewportSize({ width: 390, height: 844 });
    await expect(editor).toBeVisible();
    assert.ok(
      await editor.evaluate((el) => el.scrollWidth <= el.clientWidth),
      "Dialog content overflows on mobile",
    );
    await adminPage.screenshot({
      path: "/private/tmp/fom-ticket-dialog-mobile.png",
      fullPage: true,
    });
    const bounds = await editor.boundingBox();
    assert.ok(bounds && bounds.width <= 390 && bounds.height <= 844);
    await closeEditor();
    await adminPage.setViewportSize({ width: 1440, height: 1000 });
    const locked = await service.start(tech, dialogWork.id, {
      equipmentId: "browser-equipment",
      qrRaw: "BROWSER1",
      requestId: "browser-dialog-locked",
    });
    await adminPage.reload();
    await adminPage
      .getByRole("button", {
        name: "Editează tichetul / echipamentele",
        exact: true,
      })
      .click();
    editor = adminPage.getByRole("dialog", {
      name: "Editează Tichet",
      exact: true,
    });
    await expect(
      editor.getByRole("combobox").filter({ hasText: "Client browser" }),
    ).toBeDisabled();
    await expect(
      editor
        .locator("label")
        .filter({ hasText: "Server browser" })
        .getByRole("checkbox"),
    ).toBeDisabled();
    await closeEditor();
    await service.save(
      tech,
      dialogWork.id,
      {
        sheetId: locked.sheet.id,
        revision: locked.sheet.revision,
        fields: {
          finding: "Constatare test",
          operations: "Montaj test",
          installationStatus: "in_progress",
          blockReason: "",
          internalNote: "",
        },
        signatures: signature,
      },
      true,
    );
    await adminPage.goto(
      `${origin}/dashboard/lucrari?edit=browser-dialog-standard`,
    );
    await expect(
      adminPage.getByRole("dialog", { name: "Editează Tichet", exact: true }),
    ).toBeVisible({ timeout: 30000 });
    await closeEditor();
    await adminPage.goto(`${origin}/dashboard/lucrari`);
    await adminPage.getByRole("button", { name: /Adaugă Tichet/ }).click();
    const createDialog = adminPage.getByRole("dialog", {
      name: "Adaugă Tichet Nou",
      exact: true,
    });
    await expect(createDialog).toBeVisible();
    await expect(
      createDialog.getByRole("button", { name: "Salvează", exact: true }),
    ).toHaveCount(1);
    await createDialog.locator("#tipLucrare").click();
    await adminPage
      .getByRole("option", { name: "Instalare", exact: true })
      .click();
    await expect(
      createDialog.getByText("Echipamente pentru instalare", { exact: true }),
    ).toBeVisible();
    await createDialog
      .getByRole("button", { name: "Anulează", exact: true })
      .click();
    await expect(adminPage.getByRole("alertdialog")).toBeVisible();
    await adminPage
      .getByRole("button", { name: "Părăsiți fără salvare", exact: true })
      .click();
    console.log(
      "BROWSER PASS shared ticket dialog: list/create/details/legacy route, all work types, dates, contact exception, one footer, unsaved changes, mobile, installation equipment refresh and locks.",
    );

    if (process.env.TICKET_DIALOG_ONLY === "1") {
      assert.deepEqual(errors, []);
      return;
    }

    const teamWork = await service.create(
      manager,
      {
        ...input,
        equipmentIds: ["browser-equipment", "browser-equipment2"],
        tehnicieni: [
          "Tehnician browser",
          "Alt tehnician browser",
          "Tehnician fără cont",
        ],
      },
      "browser-installation-team",
    );
    const teamFirst = await service.start(tech, teamWork.id, {
      equipmentId: "browser-equipment",
      qrRaw: "BROWSER1",
      requestId: "browser-team-first",
    });
    await page.goto(
      `${origin}/dashboard/lucrari/${teamWork.id}/instalare?sheetId=${teamFirst.sheet.id}`,
    );
    await expect(page.getByText("Echipa fișei",{exact:true})).toHaveCount(0);
    await adminPage.goto(page.url());
    await expect(
      adminPage.getByText("Alt tehnician browser · secundar", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/Tehnician fără cont: nu a putut fi alocat automat/),
    ).toBeVisible();
    const teamContext = await browser.newContext({ acceptDownloads: true });
    await attachCamera(teamContext);
    const teamPage = await teamContext.newPage();
    teamPage.on("pageerror", (e) => errors.push(e.message));
    await login(teamPage, "browser-other-tech");
    await teamPage.goto(
      `${origin}/dashboard/lucrari/${teamWork.id}/instalare?equipmentId=browser-equipment2`,
    );
    await expect(
      teamPage.getByRole("dialog", { name: "Scanare QR Code Echipament", exact: true }),
    ).toBeVisible();
    await teamPage.evaluate((svg) => {
      (
        window as typeof window & { installationTestQr: string }
      ).installationTestQr = svg;
    }, qrSvg("BROWSER2"));

    await expect(
      teamPage.getByLabel("Constatare la locație *", { exact: true }),
    ).toBeVisible({ timeout: 30000 });
    const newTeamSheets = await db
      .collection("lucrari")
      .doc(teamWork.id)
      .collection("installationSheets")
      .get();
    const secondTeamSheet = newTeamSheets.docs.find(
      (d) => d.id !== teamFirst.sheet.id,
    )!;
    assert.deepEqual(secondTeamSheet.data().participantUids, [
      "browser-other-tech",
    ]);
    await teamPage
      .getByLabel("Constatare la locație *", { exact: true })
      .fill("Cameră pregătită.");
    await teamPage
      .getByLabel("Operațiuni executate *", { exact: true })
      .fill("Montaj parțial cameră.");
    await teamPage
      .getByRole("button", {
        name: "Semnează ulterior",
        exact: true,
      })
      .click();
    await expect(teamPage).toHaveURL(/\/instalare\?tab=sheets$/);
    await teamPage.goto(`${origin}/dashboard/lucrari/${teamWork.id}/instalare?sheetId=${secondTeamSheet.id}`);
    await expect(
      teamPage.getByText("Semnare ulterioară", { exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(page.getByText("Echipa fișei", {exact:true})).toHaveCount(0);
    await adminPage.goto(page.url());
    await expect(
      adminPage.getByText("Alt tehnician browser · secundar · mutat pe altă fișă", {
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByLabel("Constatare la locație *", { exact: true })
      .fill("Constatare înghețată 1B.");
    await page
      .getByLabel("Operațiuni executate *", { exact: true })
      .fill("Montaj server finalizat 1B.");
    await page
      .getByLabel("Notă internă — nu apare în PDF")
      .fill("NOTA PRIVATA 1B");
    await page.getByLabel("Fotografii (0/4)", { exact: true }).setInputFiles({
      name: "echipa.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1UAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    await expect(
      page.getByLabel("Fotografii (1/4)", { exact: true }),
    ).toBeVisible();
    await page.getByLabel("Statusul instalării").selectOption("completed");
    await page
      .getByRole("button", {
        name: "Semnează ulterior",
        exact: true,
      })
      .click();
    await expect(page).toHaveURL(/\/instalare\?tab=sheets$/);
    await page.goto(`${origin}/dashboard/lucrari/${teamWork.id}/instalare?sheetId=${teamFirst.sheet.id}`);
    await expect(
      page.getByText("Semnare ulterioară", { exact: true }),
    ).toBeVisible();
    assert.equal(
      (await db.collection("installationTechnicianSessions").get()).size,
      0,
    );
    await adminPage.goto(
      `${origin}/dashboard/lucrari/${teamWork.id}/instalare?tab=documents`,
    );
    await expect(
      adminPage.getByText(
        "Echipa este liberă. Pentru o fișă nouă pe acest echipament sau replanificare, semnează mai întâi fișa în așteptare.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      adminPage.getByRole("button", {
        name: "Trimite restul spre replanificare",
        exact: true,
      }),
    ).toBeDisabled();
    await expect(
      adminPage.getByRole("button", {
        name: "Proces-verbal de terminare",
        exact: true,
      }),
    ).toHaveCount(0);
    await adminPage
      .getByRole("tab", { name: "Echipamente", exact: true })
      .click();
    await expect(
      adminPage.getByRole("link", {
        name: "Vezi fișa în așteptare",
        exact: true,
      }),
    ).toHaveCount(2);
    await service.edit(manager, teamWork.id, {
      tehnicieni: ["Tehnician browser"],
    });
    await teamPage.goto(
      `${origin}/dashboard/lucrari/${teamWork.id}/instalare?sheetId=${teamFirst.sheet.id}`,
    );
    await expect(
      teamPage.getByText("Constatare înghețată 1B.", { exact: true }),
    ).toBeVisible();
    await expect(
      teamPage.getByText("NOTA PRIVATA 1B", { exact: true }),
    ).toHaveCount(0);
    await expect(
      teamPage.getByRole("img", { name: "echipa.jpg" }),
    ).toBeVisible();
    assert.equal(await teamPage.locator("textarea").count(), 0);
    await teamPage.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await teamPage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      "1B mobile sign overflow",
    );
    await teamPage.screenshot({
      path: "/private/tmp/fom-installation-1b-pending-mobile.png",
      fullPage: true,
    });
    await teamPage
      .getByLabel("Numele beneficiarului *", { exact: true })
      .fill("Beneficiar 1B");
    await drawSignatures(teamPage);
    await teamPage
      .getByRole("button", { name: "Semnează fișa zilei", exact: true })
      .click();
    await expect(
      teamPage.getByText("Fișă semnată · Finalizat", { exact: true }),
    ).toBeVisible();
    const teamSigned = (
      await db
        .collection("lucrari")
        .doc(teamWork.id)
        .collection("installationSheets")
        .doc(teamFirst.sheet.id)
        .get()
    ).data()!;
    assert.equal(
      teamSigned.documentSnapshot.technicianName,
      "Alt tehnician browser",
    );
    assert.equal(
      teamSigned.documentSnapshot.principalName,
      "Tehnician browser",
    );
    const teamDownload = teamPage.waitForEvent("download");
    await teamPage
      .getByRole("button", { name: "Descarcă PDF", exact: true })
      .click();
    await (
      await teamDownload
    ).saveAs("/private/tmp/fom-installation-1b-sheet.pdf");
    await teamPage.goto(
      `${origin}/dashboard/lucrari/${teamWork.id}/instalare?sheetId=${secondTeamSheet.id}`,
    );
    await teamPage
      .getByLabel("Numele beneficiarului *", { exact: true })
      .fill("Beneficiar 1B");
    await drawSignatures(teamPage);
    await teamPage
      .getByRole("button", { name: "Semnează fișa zilei", exact: true })
      .click();
    await expect(
      teamPage.getByText("Fișă semnată · În lucru", { exact: true }),
    ).toBeVisible();
    await adminPage.goto(
      `${origin}/dashboard/lucrari/${teamWork.id}/instalare?tab=documents`,
    );
    await expect(
      adminPage.getByRole("button", {
        name: "Trimite restul spre replanificare",
        exact: true,
      }),
    ).toBeEnabled();
    await adminPage
      .getByRole("button", {
        name: "Trimite restul spre replanificare",
        exact: true,
      })
      .click();
    await adminPage
      .getByRole("button", { name: "Confirmă replanificarea", exact: true })
      .click();
    await expect(
      adminPage.getByRole("link", {
        name: "Deschide tichetul de continuare",
        exact: true,
      }),
    ).toBeVisible();
    await teamContext.close();
    console.log(
      "BROWSER PASS 1B: automatic team, secondary QR transfer, frozen content/photos, pending blockers, former participant signs in own name on mobile, PDF, continuation.",
    );
    // Loading and API failure presentation remain usable, with a retry action.
    await page.route(
      `**/api/lucrari/${work.id}/installation`,
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 800));
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: '{"error":"Eroare de test local"}',
        });
      },
    );
    await page.goto(`${origin}/dashboard/lucrari/${work.id}/instalare`);
    await expect(
      page.getByLabel("Se încarcă instalarea", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("alert").filter({ hasText: "Eroare de test local" }),
    ).toBeVisible();
    await page.unroute(`**/api/lucrari/${work.id}/installation`);
    await page.getByRole("button", { name: "Reîncarcă", exact: true }).click();
    await expect(
      page.getByRole("tab", { name: "Echipamente", exact: true }),
    ).toBeVisible();
    assert.deepEqual(errors, []);
    console.log(
      "BROWSER PASS: virtual QR camera and wrong-code rejection, desktop/mobile, dirty warning, pagination, readonly roles, continuation dialog, report layout, loading/retry, authenticated draft save/reload, photo upload, signatures, daily PDF, final document/PDF, detail page, no runtime errors.",
    );
    writeFileSync(
      "/private/tmp/fom-installation-browser-result.json",
      JSON.stringify(
        { passed: true, errors, workId: work.id, sheetId: started.sheet.id },
        null,
        2,
      ),
    );
  } catch (error) {
    const failedPage = process.env.INSTALLATION_FEEDBACK_ONLY === "1" ? browser?.contexts()[0]?.pages()[0] : browser
      ?.contexts()
      .flatMap((context) => context.pages()).at(-1);
    if (failedPage) {
      console.log(
        "FAILED PAGE",
        failedPage.url(),
        (await failedPage.locator("body").innerText()).slice(0, 2000),
      );
      await failedPage.screenshot({
        path: "/private/tmp/fom-installation-browser-failure.png",
        fullPage: true,
      });
    }
    console.error(error);
    throw error;
  } finally {
    await browser?.close();
    spawnSync("agent-browser", ["--session", "fom-installation", "close"], {
      timeout: 10000,
    });
    server.kill("SIGTERM");
    log.end();
    await db.terminate();
    await deleteApp(app);
  }
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
