import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

/** The e-mail a report sends when it is finalized on the phone, read back from a mail server on this computer only. */
test("a report finalized on the phone is sent, attached and downloaded under its number", async () => {
  for (const name of ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST"])
    assert.match(process.env[name] || "", /^(127\.0\.0\.1|localhost):\d+$/);
  const messages: string[] = [];
  const smtp = createServer((socket) => {
    let buffer = "", reading = false, message = "";
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.write("220 localhost\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (reading && line === ".") {
          messages.push(message);
          message = "";
          reading = false;
          socket.write("250 Stored\r\n");
        } else if (reading) message += `${line}\r\n`;
        else if (/^EHLO/i.test(line)) socket.write("250-localhost\r\n250 AUTH PLAIN\r\n");
        else if (/^AUTH/i.test(line)) socket.write("235 OK\r\n");
        else if (/^DATA/i.test(line)) {
          reading = true;
          socket.write("354 Go\r\n");
        } else socket.write(/^QUIT/i.test(line) ? "221 Bye\r\n" : "250 OK\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  // The local sign-in service knows only the project it was started with.
  const projectId = process.env.GCLOUD_PROJECT || "demo-fom-report-email";
  assert.match(projectId, /^demo-/);
  Object.assign(process.env, {
    NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "true",
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
    NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: `${projectId}.appspot.com`,
    APP_DEPLOYMENT_ENV: "production",
    MAIL_TRANSPORT_MODE: "smtp",
    EMAIL_SMTP_HOST: "127.0.0.1",
    EMAIL_SMTP_PORT: String((smtp.address() as { port: number }).port),
    EMAIL_SMTP_SECURE: "false",
    EMAIL_USER: "test@example.invalid",
    EMAIL_PASSWORD: "local-test",
    EMAIL_APPEND_TO_SENT: "false",
  });
  // Outside a Next request there are no cookies: the phone signs in with its token anyway.
  const headers = require.resolve("next/headers");
  require.cache[headers] = { id: headers, filename: headers, loaded: true, exports: { cookies: async () => ({ get: () => undefined }) } } as never;
  const { adminApp, adminAuth, adminDb: db } = await import("@/lib/firebase/admin");
  const { dispatchEffect } = await import("./effects");
  const { documentHandlers } = await import("./document-http");
  // The mail rules send only for the live project; the database is already bound to the local one.
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "field-operational-manager";
  try {
    const uid = `tech-${randomUUID()}`, email = `${uid}@example.invalid`, clientId = `client-${uid}`;
    await adminAuth.createUser({ uid, email, password: "parola123" });
    await db.doc(`users/${uid}`).set({ uid, role: "tehnician", displayName: uid, email });
    await db.doc(`clienti/${clientId}`).set({ nume: "Client", email: "client@example.invalid", locatii: [{ id: "l1", nume: "Sediu", persoaneContact: [] }] });
    const signedIn = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "parola123", returnSecureToken: true }) },
    );
    const authorization = `Bearer ${(await signedIn.json()).idToken}`;
    const { GET } = documentHandlers(async () => ({ uid, role: "tehnician", displayName: uid }) as never);
    const downloaded = async (query: string) => {
      const response = await GET(new NextRequest(`http://localhost/api/mobile/document?${query}`));
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
      return response.headers.get("Content-Disposition");
    };
    let id = "";
    const finalize = async (fields: Record<string, unknown>) => {
      id = `work-${randomUUID()}`;
      await db.doc(`lucrari/${id}`).set({
        clientId, client: "Client", locationId: "l1", locatie: "Sediu", tehnicieni: [uid], dataEmiterii: "28.12.2026 10:00", dataInterventie: "28.12.2026 10:00",
        raportGenerat: true, statusLucrare: "Finalizat", constatareLaLocatie: "Constatare", descriereInterventie: "Lucrări", ...fields,
      });
      await db.doc(`mobileEffects/${uid}_${id}`).set({ action: "report.finalize", workId: id, status: "pending" });
      messages.length = 0;
      assert.deepEqual(
        await dispatchEffect(new NextRequest("http://localhost/api/mobile/commands", { headers: { authorization } }), uid, id),
        { status: "sent" },
      );
      assert.equal(messages.length, 1);
      return {
        subject: messages[0].match(/^Subject: (.*)$/m)?.[1].trim(),
        files: [...messages[0].matchAll(/Content-Disposition: attachment; filename="?([^"\r\n;]+)/g)].map((match) => match[1]),
      };
    };
    assert.deepEqual(await finalize({ tipLucrare: "Intervenție", nrLucrare: "#002638", numarRaport: "#002638" }), {
      subject: "Raport Interventie #002638 - Client - 28.12.2026",
      files: ["Raport #002638.pdf"],
    });
    assert.equal(await downloaded(`workId=${id}`), 'attachment; filename="Raport #002638.pdf"');
    assert.deepEqual(await finalize({ tipLucrare: "Revizie", nrLucrare: "#002639", numarRaport: "#002639" }), {
      subject: "Raport Interventie #002639 - Client - 28.12.2026",
      files: ["Raport #002639.pdf", "Fise operatiuni #002639.pdf"],
    });
    await db.doc(`lucrari/${id}/revisions/e1`).set({ equipmentId: "e1", equipmentName: "Ușă", sections: [] });
    assert.equal(await downloaded(`workId=${id}&revision=e1`), 'attachment; filename="Fisa revizie #002639 Usa.pdf"');
    assert.equal(await downloaded(`workId=${id}&revision=all`), 'attachment; filename="Fise operatiuni #002639.pdf"');
    // Older tickets may hold only the report's number.
    assert.deepEqual(await finalize({ tipLucrare: "Intervenție", numarRaport: "#000412" }), {
      subject: "Raport Interventie #000412 - Client - 28.12.2026",
      files: ["Raport #000412.pdf"],
    });
  } finally {
    await db.terminate();
    const { deleteApp } = await import("firebase-admin/app");
    await deleteApp(adminApp);
    await new Promise<void>((resolve) => smtp.close(() => resolve()));
  }
});
