import assert from "node:assert/strict"
import test from "node:test"
import { build } from "esbuild"
import { NextRequest } from "next/server"
import { createRequire } from "node:module"
import { resolve } from "node:path"

const state: { roles: string[] | null; authStatus: number | null; authMessage: string; calls: string[] } = {
  roles: null,
  authStatus: null,
  authMessage: "",
  calls: [],
}
;(globalThis as { __publicHolidaysRoute?: typeof state }).__publicHolidaysRoute = state

const stub = `
export class RequireRoleError extends Error {
  constructor(message, status = 403) {
    super(message)
    this.status = status
  }
}
export async function requireVerifiedRole(roles) {
  const s = globalThis.__publicHolidaysRoute
  s.roles = roles
  if (s.authStatus) throw new RequireRoleError(s.authMessage, s.authStatus)
  return { uid: "admin-1", role: "admin" }
}
`

const testRequire = createRequire(resolve("package.json"))
const routePromise = (async () => {
  const output = await build({
    entryPoints: ["app/api/hr/public-holidays/route.ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    packages: "external",
    plugins: [{
      name: "holiday-route-stubs",
      setup(builder) {
        builder.onResolve({ filter: /^@\// }, ({ path }) => {
          if (path === "@/lib/auth/require-role") return { path, namespace: "stub" }
          if (path === "@/lib/hr/public-holidays") return { path: resolve("lib/hr/public-holidays.ts") }
          return undefined
        })
        builder.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: stub, loader: "js" }))
      },
    }],
  })
  const module = { exports: {} as { GET?: (request: NextRequest) => Promise<Response> } }
  new Function("require", "module", "exports", output.outputFiles[0].text)(testRequire, module, module.exports)
  return module.exports
})()

const ORIGINAL_FETCH = globalThis.fetch
const NAGER = "https://date.nager.at/api/v3/PublicHolidays/2026/RO"

function reset() {
  state.roles = null
  state.authStatus = null
  state.authMessage = ""
  state.calls = []
  globalThis.fetch = ORIGINAL_FETCH
}

function request(year?: string) {
  const query = year === undefined ? "" : `?year=${encodeURIComponent(year)}`
  return new NextRequest(`https://example.test/api/hr/public-holidays${query}`)
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH
})

test("ruta cere admin sau dispecer și refuză anul invalid înainte de calendar", async () => {
  const route = await routePromise
  for (const year of [undefined, "", "1999", "2101", "2026a", "26", "02026"]) {
    reset()
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return jsonResponse([])
    }) as typeof fetch
    const response = await route.GET!(request(year))
    assert.equal(response.status, 400, String(year))
    assert.equal((await response.json()).error, "An invalid.")
    assert.equal(called, false)
    assert.deepEqual(state.roles, ["admin", "dispecer"])
  }
})

test("ruta nu contactează calendarul dacă sesiunea nu e admin sau dispecer", async () => {
  const route = await routePromise
  reset()
  state.authStatus = 401
  state.authMessage = "Autentificare necesară."
  let called = false
  globalThis.fetch = (async () => {
    called = true
    return jsonResponse([])
  }) as typeof fetch
  const response = await route.GET!(request("2026"))
  assert.equal(response.status, 401)
  assert.equal((await response.json()).error, "Autentificare necesară.")
  assert.equal(called, false)
})

test("ruta mapează sărbătorile publice și unește 1 iunie", async () => {
  const route = await routePromise
  reset()
  globalThis.fetch = (async (url: unknown) => {
    state.calls.push(String(url))
    return jsonResponse([
      { date: "2025-01-01", localName: "Anul Nou", types: ["Public"] },
      { date: "2026-12-01", localName: "Ziua Națională/Marea Unire", types: ["Public"] },
      { date: "2026-06-01", localName: "Ziua Copilului", types: ["Public"] },
      { date: "2026-06-01", localName: "Rusaliile", types: ["Public"] },
      { date: "2026-03-08", localName: "Ziua Femeii", types: ["Observance"] },
      { date: "2026-01-01", localName: "Anul Nou", types: ["Public"] },
    ])
  }) as typeof fetch

  const response = await route.GET!(request("2026"))
  assert.equal(response.status, 200)
  assert.deepEqual(state.calls, [NAGER])
  assert.deepEqual(await response.json(), {
    items: [
      { date: "2026-01-01", label: "Anul Nou" },
      { date: "2026-06-01", label: "Ziua Copilului / Rusaliile" },
      { date: "2026-12-01", label: "Ziua Națională/Marea Unire" },
    ],
  })
})

test("ruta întoarce 502 când calendarul pică, răspunde gol sau nu e listă", async () => {
  const route = await routePromise
  const cases: Array<[string, () => Promise<Response>]> = [
    ["rețea", async () => { throw new Error("offline") }],
    ["status", async () => new Response("no", { status: 503 })],
    ["json", async () => new Response("not-json", { status: 200, headers: { "content-type": "application/json" } })],
    ["obiect", async () => jsonResponse({ date: "2026-01-01" })],
  ]
  for (const [name, responder] of cases) {
    reset()
    globalThis.fetch = responder as typeof fetch
    const response = await route.GET!(request("2026"))
    assert.equal(response.status, 502, name)
    const body = await response.json()
    assert.equal(typeof body.error, "string")
    assert.equal(body.items, undefined)
  }
})

test("anul 2000 și 2100 sunt acceptate, iar lista goală nu e eroare", async () => {
  const route = await routePromise
  for (const year of ["2000", "2100"]) {
    reset()
    globalThis.fetch = (async (url: unknown) => {
      state.calls.push(String(url))
      return jsonResponse([])
    }) as typeof fetch
    const response = await route.GET!(request(year))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { items: [] })
    assert.equal(state.calls[0], `https://date.nager.at/api/v3/PublicHolidays/${year}/RO`)
  }
})
