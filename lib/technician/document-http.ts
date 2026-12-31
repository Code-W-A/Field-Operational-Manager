import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase/admin";
import { headers, failure } from "./http";
import { workDocument } from "./documents";
import { canGenerateHrRequestDocx } from "@/lib/hr/request-document-format";
import { generateHrRequestPdfBuffer } from "@/lib/hr/request-pdf.server";
import { generateHrRequestDocxBuffer } from "@/lib/hr/request-docx.server";
import { generateReceiptListPdf } from "@/lib/hr/receipt-list-pdf";
import { isReceiptMonthKey, RECEIPT_KIND } from "@/packages/fom-domain/receipts";
import { serial, TechnicianError as MobileError } from "./service";
export function documentHandlers(resolveActor: (request: NextRequest) => Promise<import("@/packages/fom-domain").Actor>) {
async function GET(request: NextRequest) {
  try {
    const a = await resolveActor(request),
      q = request.nextUrl.searchParams;
    if (q.has("receiptMonth")) {
      // Lista bonurilor de decontat ale salariatului legat de cont, pe luna cerută.
      const monthKey = q.get("receiptMonth") || "";
      if (!isReceiptMonthKey(monthKey)) throw new MobileError("Lună invalidă.");
      const employees = await adminDb
        .collection("hrEmployees")
        .where("userUid", "==", a.uid)
        .get();
      if (employees.size !== 1)
        throw new MobileError("Contul trebuie asociat unui salariat HR.", 409);
      const employee: Record<string, any> = {
        ...employees.docs[0]!.data(),
        id: employees.docs[0]!.id,
      };
      const requests = (
        await adminDb
          .collection("hrRequests")
          .where("employeeId", "==", employee.id)
          .get()
      ).docs.map((d): Record<string, any> => ({ ...d.data(), id: d.id }));
      const sectorIds = [
        ...new Set(
          requests
            .filter(
              (r) =>
                r.kind === RECEIPT_KIND &&
                String(r.payload?.date ?? "").startsWith(`${monthKey}-`),
            )
            .map((r) => String(r.sectorId || "")),
        ),
      ].filter(Boolean);
      if (!sectorIds.length && employee.sectorIds?.[0])
        sectorIds.push(String(employee.sectorIds[0]));
      const departments = await Promise.all(
        sectorIds
          .filter((sid) => !sid.includes("/"))
          .map((sid) => adminDb.collection("hrDepartments").doc(sid).get()),
      );
      const { bytes, filename } = await generateReceiptListPdf({
        employeeName:
          `${employee.nume || ""} ${employee.prenume || ""}`.trim() ||
          a.displayName ||
          "",
        departmentName: departments
          .map((d) => String(d.data()?.name || "").trim())
          .filter(Boolean)
          .join(", "),
        monthKey,
        requests,
      });
      return new NextResponse(bytes, {
        headers: {
          ...headers(request),
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}"`,
        },
      });
    }
    if (q.get("requestId")) {
      const rid = q.get("requestId")!;
      if (!/^[\w-]{1,250}$/.test(rid))
        throw new MobileError("Identificator invalid.");
      const snap = await adminDb.collection("hrRequests").doc(rid).get();
      if (snap.data()?.requesterUid !== a.uid)
        throw new MobileError("Cerere inaccesibilă.", 403);
      const data = serial({ ...snap.data(), id: snap.id });
      if (!canGenerateHrRequestDocx(data.kind)) {
        const { buffer, filename } = await generateHrRequestPdfBuffer(data);
        return new NextResponse(new Uint8Array(buffer), {
          headers: {
            ...headers(request),
            "Content-Type": "application/pdf",
            "Content-Disposition": `attachment; filename="${filename.replace(/["\r\n]/g, "")}"`,
          },
        });
      }
      const { buffer, filename } = await generateHrRequestDocxBuffer(data);
      return new NextResponse(new Uint8Array(buffer), {
        headers: {
          ...headers(request),
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "Content-Disposition": `attachment; filename="${filename.replace(/["\r\n]/g, "")}"`,
        },
      });
    }
    const { bytes, filename } = await workDocument(
      adminDb,
      a,
      q.get("workId") || "",
      q.get("sheetId") || undefined,
      q.get("revision") || undefined,
      q.get("historyCode") || undefined,
    );
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        ...headers(request),
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (e) {
    return failure(request, e);
  }
}

return {GET};
}
