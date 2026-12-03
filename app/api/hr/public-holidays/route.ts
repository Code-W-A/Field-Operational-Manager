import { NextResponse, type NextRequest } from "next/server"
import { RequireRoleError, requireVerifiedRole } from "@/lib/auth/require-role"
import { mapPublicHolidays } from "@/lib/hr/public-holidays"

export const dynamic = "force-dynamic"

const NAGER_URL = "https://date.nager.at/api/v3/PublicHolidays"

function parseYear(value: string | null): number | null {
  if (!value || !/^\d{4}$/.test(value)) return null
  const year = Number(value)
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return null
  return year
}

export async function GET(request: NextRequest) {
  try {
    await requireVerifiedRole(["admin", "dispecer"], request)
    const year = parseYear(request.nextUrl.searchParams.get("year"))
    if (year == null) {
      return NextResponse.json({ error: "An invalid." }, { status: 400 })
    }

    let upstream: Response
    try {
      upstream = await fetch(`${NAGER_URL}/${year}/RO`, { next: { revalidate: 60 * 60 * 24 } })
    } catch {
      return NextResponse.json({ error: "Calendarul oficial nu a putut fi contactat." }, { status: 502 })
    }
    if (!upstream.ok) {
      return NextResponse.json({ error: "Calendarul oficial nu a putut fi preluat." }, { status: 502 })
    }

    const payload = await upstream.json().catch(() => null)
    if (!Array.isArray(payload)) {
      return NextResponse.json({ error: "Calendarul oficial a răspuns neașteptat." }, { status: 502 })
    }

    return NextResponse.json({ items: mapPublicHolidays(payload, year) })
  } catch (error) {
    const status = error instanceof RequireRoleError ? error.status : 500
    const message = error instanceof Error ? error.message : "Importul nu a putut fi făcut."
    return NextResponse.json({ error: message }, { status })
  }
}
