import { NextResponse, type NextRequest } from "next/server"
import { RequireRoleError, requireVerifiedRole } from "@/lib/auth/require-role"
import { ReportInputError, parseNoInvoiceFilters } from "@/lib/reports/no-invoice"
import { getNoInvoiceReport, parsePageSize } from "@/lib/reports/report-data.server"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  try {
    await requireVerifiedRole(["admin"], request)
    const params = request.nextUrl.searchParams
    const report = await getNoInvoiceReport({
      filters: parseNoInvoiceFilters(params),
      cursor: params.get("cursor"),
      pageSize: parsePageSize(params.get("limit")),
    })
    return NextResponse.json(report)
  } catch (error) {
    const status = error instanceof RequireRoleError ? error.status : error instanceof ReportInputError ? 400 : 500
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Raportul nu a putut fi generat." },
      { status },
    )
  }
}
