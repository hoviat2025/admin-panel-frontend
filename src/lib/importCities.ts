import type { CityIssue, ImportResult, ImportRow } from "./businessImport";
import type { AdminLocationCatalogue, AdminLocationState, LocationCityRecord } from "./serviceApi";

type CityEvidence = {
  external_id: string;
  address: string | null;
  postal_code: string | null;
  source_url: string | null;
  google_maps_url: string | null;
};
export type CityGroup = CityIssue & { key: string; records: CityEvidence[] };
export type CityDecision = { action: "existing"; city_id: number } |
  { action: "new"; state_id: number; name: string };
export type ResolvedLocation = { country_code: string; state: string; city: string };

function sourceText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export function collectCityIssues(rows: ImportRow[], results: ImportResult[]): CityGroup[] {
  const issues = new Map(results.map(result => [result.external_id, result.city_issue]));
  const groups = new Map<string, CityGroup>();
  for (const row of rows) {
    const id = row.service.external_id;
    const issue = issues.get(id);
    if (!issue) continue;
    // Keep easily confusable locations separate when preview could not select a region.
    const groupKey = issue.reason === "unknown"
      ? JSON.stringify([issue.country_code, issue.state, issue.city])
      : id;
    const group = groups.get(groupKey) ?? { ...issue, key: id, records: [] };
    const source = row.sources.find(value => value.source_ref === row.metadata.source_ref);
    group.records.push({
      external_id: id,
      address: sourceText(row.service.address),
      postal_code: sourceText(row.service.postal_code),
      source_url: sourceText(source?.message_url ?? source?.source_url),
      google_maps_url: row.google_maps_url,
    });
    groups.set(groupKey, group);
  }
  return [...groups.values()];
}

export function availableStates(group: CityGroup, catalogue: AdminLocationCatalogue): AdminLocationState[] {
  return catalogue.states.filter(state => !group.country_code || state.country_code === group.country_code);
}

export function availableCities(group: CityGroup, catalogue: AdminLocationCatalogue): LocationCityRecord[] {
  const stateIds = new Set(availableStates(group, catalogue).map(state => state.id));
  return catalogue.cities.filter(city => stateIds.has(city.state_id));
}

export function validCityDecision(
  decision: CityDecision | undefined, group: CityGroup, catalogue: AdminLocationCatalogue,
): boolean {
  if (!decision) return false;
  if (decision.action === "existing") {
    return availableCities(group, catalogue).some(city => city.id === decision.city_id);
  }
  return Boolean(decision.name.trim() && decision.name.trim().length <= 150 &&
    availableStates(group, catalogue).some(state => state.id === decision.state_id));
}

export function readCityDecisions(
  input: unknown, groups: CityGroup[], catalogue: AdminLocationCatalogue,
): Map<string, CityDecision> {
  const doc = input as { schema_version?: unknown; resolutions?: unknown } | null;
  if (doc?.schema_version !== "1.0" || !Array.isArray(doc.resolutions)) {
    throw new Error("ساختار فایل بررسی شهرها معتبر نیست.");
  }
  const byKey = new Map(groups.map(group => [group.key, group]));
  const decisions = new Map<string, CityDecision>();
  for (const entry of doc.resolutions) {
    const key = entry?.key;
    const group = typeof key === "string" && byKey.get(key);
    if (!group || decisions.has(key)) {
      throw new Error("شناسه‌ای ناشناخته یا تکراری در فایل بررسی شهرها وجود دارد.");
    }
    let decision: CityDecision;
    if (entry.action === "existing" && Number.isSafeInteger(entry.city_id)) {
      decision = { action: "existing", city_id: entry.city_id };
    } else if (entry.action === "new" && Number.isSafeInteger(entry.state_id) && typeof entry.name === "string") {
      decision = { action: "new", state_id: entry.state_id, name: entry.name.trim() };
    } else {
      throw new Error(`${group.city}: انتخاب شهر یا استان در فایل معتبر نیست.`);
    }
    if (!validCityDecision(decision, group, catalogue)) {
      throw new Error(`${group.city}: شهر یا استان انتخاب‌شده در فهرست معتبر نیست.`);
    }
    decisions.set(key, decision);
  }
  return decisions;
}
