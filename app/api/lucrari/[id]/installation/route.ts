import { NextRequest, NextResponse } from "next/server";
import { requireVerifiedRole } from "@/lib/auth/require-role";
import { adminDb } from "@/lib/firebase/admin";
import { installationService } from "@/lib/installations/service";
import { installationFailure } from "@/lib/installations/http";
import { check } from "@/lib/installations/validation";
import { sendInstallationCompletion } from "@/lib/installations/delivery.server";

export const runtime = "nodejs";
const service = installationService(adminDb);
type Context = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, context: Context) {
  try {
    const actor = await requireVerifiedRole(
      ["admin", "dispecer", "tehnician"],
      request,
    );
    const { id } = await context.params;
    if (request.nextUrl.searchParams.has("comments")) {
      const cursor = request.nextUrl.searchParams.get("commentCursor");
      return NextResponse.json(await service.comments(actor, id, cursor === null ? undefined : Number(cursor)), {
        headers: { "Cache-Control": "private, no-store" },
      });
    }
    return NextResponse.json(
      await service.list(
        actor,
        id,
        request.nextUrl.searchParams.get("cursor") || undefined,
        request.nextUrl.searchParams.get("sheetId") || undefined,
      ),
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return installationFailure(error);
  }
}
export async function POST(request: NextRequest, context: Context) {
  try {
    const actor = await requireVerifiedRole(
      ["admin", "dispecer", "tehnician"],
      request,
    );
    const { id } = await context.params;
    const body = await request.json();
    check(JSON.stringify(body).length < 700000, "Datele fișei sunt prea mari.");
    switch (body.action) {
      case "archive":
        return NextResponse.json(await service.archive(actor, id));
      case "manage":
        return NextResponse.json(await service.manage(actor, id, body));
      case "cancel":
        return NextResponse.json(await service.cancel(actor, id, body.reason));
      case "delete":
        return NextResponse.json(await service.delete(actor, id));
      case "edit":
        return NextResponse.json(await service.edit(actor, id, body.work));
      case "add_comment":
        return NextResponse.json(await service.addComment(actor, id, body));
      case "start":
        return NextResponse.json(await service.start(actor, id, body));
      case "save":
        return NextResponse.json(await service.save(actor, id, body));
      case "close":
        return NextResponse.json(await service.save(actor, id, body, true));
      case "stop":
        return NextResponse.json(await service.stop(actor, id, body));
      case "sign":
        return NextResponse.json(await service.sign(actor, id, body));
      case "continue":
        return NextResponse.json(await service.continueWork(actor, id));
      case "complete": {
        const result = await service.complete(actor, id, body);
        const delivery = await sendInstallationCompletion(
          request,
          id,
          result.document?.deliveryEffectId,
        );
        return NextResponse.json({
          ...result,
          ...(delivery ? { delivery } : {}),
        });
      }
      default:
        return NextResponse.json(
          { error: "Acțiune necunoscută." },
          { status: 400 },
        );
    }
  } catch (error) {
    return installationFailure(error);
  }
}
