import assert from "node:assert/strict"
import test from "node:test"
import { CLIENT_INFO_MAX_LENGTH, normalizeClientInfo } from "./client-info"

test("the text of the client is trimmed, limited and never anything but text", () => {
  assert.equal(normalizeClientInfo("  PO 4500123\r\n\r\n\r\n\r\nFactura pe sediu \n"), "PO 4500123\n\nFactura pe sediu")
  assert.equal(normalizeClientInfo("x".repeat(5000)).length, CLIENT_INFO_MAX_LENGTH)
  for (const value of [undefined, null, 12, {}, ["PO"], " \n "]) assert.equal(normalizeClientInfo(value), "")
})
