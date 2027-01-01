import test from "node:test";
import assert from "node:assert/strict";
import { activeWorkMessage, activeWorkOf } from "./active-work";
import { mobileErrorCode } from "./error-codes";

test("the refusal names the ticket in progress and the phone can read it back", () => {
  for (const ticket of ["tichetul #002638, Client SRL", "tichetul #002638", "Client S.R.L.", "Hotel Internet GPS", "Data invalidă SA"]) {
    const message = activeWorkMessage(ticket);
    assert.equal(mobileErrorCode(message, 409), "ACTIVE_WORK_EXISTS", ticket);
    assert.equal(activeWorkMessage(activeWorkOf(message)), message, ticket);
  }
  assert.equal(activeWorkMessage("Client S.R.L."), "Ai deja o intervenție în lucru: Client S.R.L. Revino la ea înainte de a începe alta.");
});

test("without a name, and from an older server, it is the sentence known before", () => {
  const before = "Ai deja o intervenție în lucru. Revino la ea înainte de a începe alta.";
  assert.equal(activeWorkMessage(""), before);
  assert.equal(activeWorkOf(before), "");
  assert.equal(activeWorkOf("Ai deja o intervenție în lucru."), "");
  assert.equal(mobileErrorCode("Ai deja o intervenție în lucru.", 409), "ACTIVE_WORK_EXISTS");
});
