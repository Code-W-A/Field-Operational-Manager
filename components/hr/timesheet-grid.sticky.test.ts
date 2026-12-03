import assert from "node:assert/strict"
import test from "node:test"
import { build } from "esbuild"
import { createRequire } from "node:module"
import { existsSync, statSync } from "node:fs"
import { resolve } from "node:path"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import type { Employee } from "@/lib/hr/types"

const storageStub = `
export function daysInMonth(monthKey) {
  const [y, m] = String(monthKey).split("-").map(Number)
  return new Date(y, m, 0).getDate()
}
`

function resolveAlias(spec: string) {
  const base = resolve(spec.slice(2))
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}/index.ts`, `${base}/index.tsx`]
  return candidates.find((file) => existsSync(file) && statSync(file).isFile())
}

const testRequire = createRequire(resolve("package.json"))
const gridPromise = (async () => {
  const output = await build({
    entryPoints: ["components/hr/timesheet-grid.tsx"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    packages: "external",
    plugins: [{
      name: "timesheet-grid-stubs",
      setup(builder) {
        builder.onResolve({ filter: /^@\// }, ({ path }) => {
          if (path === "@/lib/hr/storage") return { path, namespace: "storage-stub" }
          const file = resolveAlias(path)
          if (!file) throw new Error(`Nu pot rezolva ${path}`)
          return { path: file }
        })
        builder.onLoad({ filter: /.*/, namespace: "storage-stub" }, () => ({ contents: storageStub, loader: "js" }))
      },
    }],
  })
  const module = { exports: {} as { TimesheetGrid?: React.ComponentType<Record<string, unknown>> } }
  new Function("require", "module", "exports", output.outputFiles[0].text)(testRequire, module, module.exports)
  return module.exports.TimesheetGrid!
})()

const employees: Employee[] = [
  { id: "ana", nume: "Popescu", prenume: "Ana", active: true, title: "Dispecer" },
  { id: "mihai", nume: "Ionescu", prenume: "Mihai", active: true },
]

async function markup(compact = false) {
  const TimesheetGrid = await gridPromise
  return renderToStaticMarkup(
    React.createElement(TimesheetGrid, {
      monthKey: "2026-11",
      employees,
      getCell: () => undefined,
      onCellClick: () => undefined,
      compact,
      extraColumns: [{ id: "ore_prezenta", label: "Ore prezență", widthPx: 110, render: () => "8" }],
    }),
  )
}

test("coloana Salariat rămâne sticky pe toată lățimea lunii", async () => {
  const html = await markup(false)
  assert.match(html, /w-max min-w-full/)
  assert.equal((html.match(/grid w-max/g) ?? []).length, 3)
  assert.equal((html.match(/sticky left-0/g) ?? []).length, 3)
  assert.match(html, /sticky top-0/)
  assert.match(html, />Salariat</)
  assert.match(html, />Ana Popescu</)
  assert.match(html, />Dispecer</)
  assert.match(html, />Mihai Ionescu</)
  assert.equal(html.includes("bg-inherit"), false)
  assert.match(html, /sticky left-0 z-30 bg-white/)
  assert.match(html, /sticky left-0 z-10[^"]*bg-white/)
  assert.match(html, /sticky left-0 z-10[^"]*bg-gray-50/)
  assert.equal((html.match(/data-day="/g) ?? []).length, 60)
})

test("modul compact păstrează aceeași coloană sticky", async () => {
  const html = await markup(true)
  assert.match(html, /w-max min-w-full/)
  assert.equal((html.match(/sticky left-0/g) ?? []).length, 3)
  assert.match(html, />Salariat</)
  assert.equal(html.includes(">Dispecer<"), false)
  assert.equal((html.match(/data-day="/g) ?? []).length, 60)
})
