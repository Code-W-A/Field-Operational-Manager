import test from "node:test"
import assert from "node:assert/strict"
import { loadProfile } from "./load-profile"

const failing = (times: number, value: unknown, code = "unavailable") => {
  let reads = 0
  return {
    reads: () => reads,
    read: async () => {
      if (++reads <= times) throw Object.assign(new Error("Failed to get document because the client is offline."), { code })
      return value as any
    },
  }
}

test("a read that fails is tried again until the profile comes, with growing waits", async () => {
  const waits: number[] = []
  const source = failing(7, { role: "dispecer" })
  const failures: number[] = []
  const profile = await loadProfile(source.read, {
    current: () => true,
    onFailure: (_error, attempt) => failures.push(attempt),
    wait: async (ms) => { waits.push(ms) },
  })
  assert.deepEqual(profile, { role: "dispecer" })
  assert.equal(source.reads(), 8)
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 15000, 15000, 15000])
  assert.deepEqual(failures, [1, 2, 3, 4, 5, 6, 7])
})

test("a profile that does not exist is known at once", async () => {
  const source = failing(0, null)
  assert.equal(await loadProfile(source.read, { current: () => true, wait: async () => assert.fail("nothing to wait for") }), null)
  assert.equal(source.reads(), 1)
})

test("an account refused again and again has no profile; one refusal is not enough", async () => {
  const wait = async () => {}
  assert.deepEqual(await loadProfile(failing(2, { role: "admin" }, "permission-denied").read, { current: () => true, wait }), { role: "admin" })
  const source = failing(99, { role: "admin" }, "permission-denied")
  assert.equal(await loadProfile(source.read, { current: () => true, wait }), null)
  assert.equal(source.reads(), 3)
})

test("signing out, or another sign-in, stops the tries and keeps the old answer out", async () => {
  let signedIn = true
  const source = failing(99, {})
  assert.equal(await loadProfile(source.read, { current: () => signedIn, wait: async () => { signedIn = false } }), undefined)
  assert.equal(source.reads(), 1)
  signedIn = true
  assert.equal(await loadProfile(async () => { signedIn = false; return { role: "admin" } }, { current: () => signedIn }), undefined)
})
