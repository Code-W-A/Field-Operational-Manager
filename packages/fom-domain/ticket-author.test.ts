import { test } from "node:test";
import assert from "node:assert/strict";
import {
  otherScanner,
  sameInterventionTexts,
  singleAuthorWork,
  ticketAuthorMessage,
} from "./index";
import { mobileErrorCode } from "./error-codes";

const actor = { uid: "uid-2", displayName: "Tehnician Doi" };
const work = {
  tipLucrare: "Intervenție contra cost",
  equipmentVerified: true,
  equipmentVerifiedBy: "uid-1",
};

test("only simple tickets have a single author", () => {
  for (const tipLucrare of [
    "Intervenție contra cost",
    "Intervenție în garanție",
    "Intervenție în contract",
    "Re-Intervenție",
    "Predare",
    "Pregătire în atelier",
    // Before the installation sheets existed, this was an ordinary ticket.
    "Instalare",
  ])
    assert.equal(singleAuthorWork({ tipLucrare }), true, tipLucrare);
  assert.equal(singleAuthorWork({ tipLucrare: "Revizie" }), false);
  assert.equal(
    singleAuthorWork({
      tipLucrare: "Instalare",
      installation: { schemaVersion: 1 },
    }),
    false,
  );
});

test("the colleague is recognised by uid or, for old web scans, by name", () => {
  assert.equal(otherScanner(work, actor), "uid-1");
  assert.equal(otherScanner({ ...work, equipmentVerifiedBy: "uid-2" }, actor), null);
  assert.equal(
    otherScanner({ ...work, equipmentVerifiedBy: "Tehnician Doi" }, actor),
    null,
  );
  assert.equal(
    otherScanner({ ...work, equipmentVerifiedBy: "Tehnician Unu" }, actor),
    "Tehnician Unu",
  );
});

test("a ticket nobody scanned, or scanned anonymously, stays open to the whole team", () => {
  assert.equal(otherScanner({ ...work, equipmentVerified: false }, actor), null);
  for (const equipmentVerifiedBy of [undefined, null, "", "  ", 7])
    assert.equal(otherScanner({ ...work, equipmentVerifiedBy }, actor), null);
});

test("revisions and installations keep several writers", () => {
  assert.equal(otherScanner({ ...work, tipLucrare: "Revizie" }, actor), null);
  assert.equal(
    otherScanner(
      { ...work, tipLucrare: "Instalare", installation: { schemaVersion: 1 } },
      actor,
    ),
    null,
  );
});

test("signing with the saved texts is not a text change", () => {
  const saved = {
    constatareLaLocatie: "Constatare",
    descriereInterventie: "Descriere\npe două rânduri",
    necesitaOferta: false,
    comentariiOferta: "",
  };
  assert.equal(sameInterventionTexts(saved, { ...saved }), true);
  assert.equal(
    sameInterventionTexts(saved, {
      ...saved,
      descriereInterventie: " Descriere\npe două rânduri ",
      notaInternaTehnician: "",
      comentariiOferta: undefined,
    }),
    true,
    "Missing and empty are the same; so are outer spaces",
  );
  // The server drops these texts itself when their switch is off.
  assert.equal(
    sameInterventionTexts(saved, { ...saved, comentariiOferta: "ascuns" }),
    true,
  );
  assert.equal(
    sameInterventionTexts(
      { ...saved, tehnicianGarantieDecizie: "confirma", tehnicianGarantieNuIntraMotiv: "vechi" },
      { ...saved, tehnicianGarantieDecizie: "confirma", tehnicianGarantieNuIntraMotiv: "" },
    ),
    true,
  );
});

test("any text typed by the colleague is a change", () => {
  const saved = { constatareLaLocatie: "Constatare", descriereInterventie: "Descriere" };
  for (const change of [
    { constatareLaLocatie: "Altă constatare" },
    { descriereInterventie: "" },
    { notaInternaTehnician: "Notă" },
    { necesitaOferta: true, comentariiOferta: "Ofertă" },
    { tehnicianGarantieDecizie: "nu_intra", tehnicianGarantieNuIntraMotiv: "Motiv" },
  ])
    assert.equal(
      sameInterventionTexts(saved, { ...saved, ...change }),
      false,
      JSON.stringify(change),
    );
});

test("the refusal has its own code whatever the colleague is called", () => {
  // The name is free text; these would match other rules if the author rule were not the first.
  for (const name of [
    "Tehnician Unu",
    "Data Invalid",
    "Internet GPS oprit",
    "Completează semnătura obligatorie",
    "colegul tău",
  ])
    assert.equal(
      mobileErrorCode(ticketAuthorMessage(name), 403),
      "TICKET_FILLED_BY_COLLEAGUE",
      name,
    );
  assert.equal(mobileErrorCode("Tichetul nu îți mai este atribuit.", 403), "WORK_UNAVAILABLE");
  assert.equal(
    mobileErrorCode("Tichetul a fost modificat. Ciorna este păstrată.", 409),
    "DATA_CHANGED",
  );
});
