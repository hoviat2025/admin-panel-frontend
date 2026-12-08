import test from "node:test";
import assert from "node:assert/strict";
import { collectCityIssues, readCityDecisions } from "../src/lib/importCities.ts";

const issue = { reason: "unknown", city: "Worms", country_code: "DE", state: null };
const catalogue = {
  states: [{ id: 1, name: "Rheinland-Pfalz", country_code: "DE" }, { id: 2, name: "Wien", country_code: "AT" }],
  cities: [{ id: 20, state_id: 1, name: "Trier", aliases: [] }, { id: 21, state_id: 2, name: "Wien", aliases: [] }],
};
const row = id => ({
  service: { external_id: id, address: "Rathenaustraße 6", postal_code: "67547", contacts: ["private"] },
  metadata: { source_ref: "one" },
  sources: [{ source_ref: "one", message_url: "https://t.me/hamvatande/887", raw_text: "original" }],
  google_maps_url: null,
});
const groups = collectCityIssues([row("hamvatande:887:2"), row("second")], [
  { external_id: "hamvatande:887:2", city_issue: issue }, { external_id: "second", city_issue: issue },
]);

test("collects affected rows with only the location evidence", () => {
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].records[0], {
    external_id: "hamvatande:887:2", address: "Rathenaustraße 6", postal_code: "67547",
    source_url: "https://t.me/hamvatande/887", google_maps_url: null,
  });
  assert.equal(groups[0].records.length, 2);
});

test("stages valid decisions and rejects unknown keys, foreign locations and duplicate decisions", () => {
  const key = groups[0].key;
  const existing = { action: "existing", city_id: 20 };
  const add = { action: "new", state_id: 1, name: "Worms" };
  const parse = resolutions => readCityDecisions({ schema_version: "1.0", resolutions }, groups, catalogue);
  assert.deepEqual(parse([{ key, ...existing }]).get(key), existing);
  assert.deepEqual(parse([{ key, ...add }]).get(key), add);
  assert.equal(parse([]).size, 0);
  for (const resolutions of [
    [{ key: "unknown", ...add }],
    [{ key, ...existing, city_id: 21 }],
    [{ key, ...add, state_id: 2 }],
    [{ key, ...add }, { key, ...existing }],
  ]) assert.throws(() => parse(resolutions));
});
