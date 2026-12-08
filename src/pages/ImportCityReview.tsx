import { useEffect, useState } from "react";
import {
  availableCities, availableStates, readCityDecisions, validCityDecision,
  type CityDecision, type CityGroup, type ResolvedLocation,
} from "@/lib/importCities";
import {
  addLocationCityAlias, createLocationCity, fetchAdminLocationCatalogue,
  type AdminLocationCatalogue,
} from "@/lib/serviceApi";
import cityPrompt from "@/data/import-city-review-prompt.md?raw";

type Props = {
  groups: CityGroup[];
  busy: boolean;
  onSaving: (saving: boolean) => void;
  onResolved: (locations: Map<string, ResolvedLocation>) => void;
  download: (name: string, content: string, type: string) => void;
};

const reasons = {
  unknown: "در فهرست نیست",
  ambiguous: "چند شهر هم‌نام",
  missing_country: "کشور مشخص نیست",
};
const emptyChoice: CityDecision = { action: "existing", city_id: 0 };
const sameName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;
const errorText = (error: unknown) => error instanceof Error ? error.message : "عملیات انجام نشد.";

export default function ImportCityReview({ groups, busy, onSaving, onResolved, download }: Props) {
  const [catalogue, setCatalogue] = useState<AdminLocationCatalogue | null>(null);
  const [decisions, setDecisions] = useState(new Map<string, CityDecision>());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadCatalogue = async () => {
    setLoading(true);
    setError("");
    try { setCatalogue(await fetchAdminLocationCatalogue()); }
    catch (error) { setError(errorText(error)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void loadCatalogue(); }, []);

  const ready = catalogue
    ? groups.filter(group => validCityDecision(decisions.get(group.key), group, catalogue))
    : [];
  const setDecision = (key: string, decision: CityDecision) => {
    setDecisions(previous => new Map(previous).set(key, decision));
  };
  const exportReview = () => {
    const data = JSON.stringify({ schema_version: "1.0", unresolved: groups, catalogue }, null, 2);
    download("city-review.md", `${cityPrompt}\n\n## Review data\n\n\`\`\`json\n${data}\n\`\`\`\n`, "text/markdown");
  };
  const readFile = async (file: File) => {
    if (!catalogue) return;
    setError("");
    try {
      if (file.size > 2_000_000) throw new Error("حجم فایل بررسی شهرها بیش از ۲ مگابایت است.");
      const imported = readCityDecisions(JSON.parse((await file.text()).replace(/^\uFEFF/, "")), groups, catalogue);
      setDecisions(previous => new Map([...previous, ...imported]));
    } catch (error) { setError(errorText(error)); }
  };
  const save = async () => {
    if (busy || !ready.length) return;
    onSaving(true);
    setError("");
    const locations = new Map<string, ResolvedLocation>();
    const errors: string[] = [];
    try {
      const current = await fetchAdminLocationCatalogue();
      for (const group of ready) {
        const decision = decisions.get(group.key);
        if (!decision || !validCityDecision(decision, group, current)) {
          errors.push(`${group.city}: فهرست شهرها تغییر کرده است. دوباره انتخاب کنید.`);
          continue;
        }
        try {
          let city;
          if (decision.action === "existing") {
            city = await addLocationCityAlias(decision.city_id, group.city);
          } else {
            const name = decision.name.trim();
            const existing = current.cities.find(city => city.state_id === decision.state_id && sameName(city.name, name));
            city = existing
              ? await addLocationCityAlias(existing.id, group.city)
              : await createLocationCity(decision.state_id, name, sameName(group.city, name) ? [] : [group.city]);
          }
          const state = current.states.find(state => state.id === city.state_id);
          if (!state) throw new Error("استان شهر در فهرست پیدا نشد.");
          current.cities = [...current.cities.filter(item => item.id !== city.id), city];
          for (const record of group.records) {
            locations.set(record.external_id, { country_code: state.country_code, state: state.name, city: city.name });
          }
        } catch (error) { errors.push(`${group.city}: ${errorText(error)}`); }
      }
      setCatalogue(current);
      if (locations.size) onResolved(locations);
      if (errors.length) setError(errors.join("\n"));
    } catch (error) { setError(errorText(error)); }
    finally { onSaving(false); }
  };

  return <section aria-labelledby="import-city-heading">
    <h2 id="import-city-heading">شهرهای نیازمند بررسی ({groups.length.toLocaleString("fa-IR")})</h2>
    <p>شهر موجود را انتخاب کنید یا شهر جدید را به فهرست اضافه کنید.</p>
    {loading && <p role="status">در حال دریافت فهرست شهرها…</p>}
    {!loading && !catalogue && <div className="import-buttons"><button onClick={loadCatalogue}>دریافت دوباره فهرست</button></div>}
    {error && <p className="import-error import-city-errors" role="alert">{error}</p>}
    {catalogue && <>
      {groups.map(group => {
        const choice = decisions.get(group.key) ?? emptyChoice;
        const selected = choice.action === "existing" ? catalogue.cities.find(city => city.id === choice.city_id) : null;
        const states = availableStates(group, catalogue);
        const state = states.find(state => state.id === (choice.action === "new" ? choice.state_id : selected?.state_id));
        return <details key={group.key} open={groups.length === 1 || undefined}>
          <summary>
            <bdi>{[group.city, group.state, group.country_code].filter(Boolean).join(" · ")}</bdi>
            <span>{validCityDecision(choice, group, catalogue)
              ? <bdi>{`${choice.action === "new" ? "شهر جدید" : "نام جایگزین"}: ${choice.action === "new" ? choice.name : selected?.name} · ${state?.name}`}</bdi>
              : `${reasons[group.reason]} · ${group.records.length.toLocaleString("fa-IR")} رکورد`}</span>
          </summary>
          <ul className="import-city-evidence">
            {group.records.map(record => <li key={record.external_id}>
              <bdi>{[record.address, record.postal_code].filter(Boolean).join("، ") || record.external_id}</bdi>
            </li>)}
          </ul>
          <div className="import-options">
            <label>روش ثبت<select disabled={busy} value={choice.action} onChange={event => {
              const stateId = states.find(state => state.name === group.state)?.id ?? 0;
              setDecision(group.key, event.target.value === "new"
                ? { action: "new", state_id: stateId, name: group.city } : emptyChoice);
            }}><option value="existing">انتخاب شهر موجود</option><option value="new">افزودن شهر جدید</option></select></label>
            {choice.action === "existing" ? <label>شهر<select disabled={busy} value={choice.city_id} onChange={event => {
              setDecision(group.key, { action: "existing", city_id: Number(event.target.value) });
            }}>
              <option value={0}>انتخاب کنید</option>
              {availableCities(group, catalogue).map(city => {
                const region = states.find(state => state.id === city.state_id);
                return <option key={city.id} value={city.id}>{city.name} · {region?.name} ({region?.country_code})</option>;
              })}
            </select></label> : <>
              <label>نام رسمی شهر<input dir="auto" type="text" maxLength={150} disabled={busy} value={choice.name} onChange={event => {
                setDecision(group.key, { ...choice, name: event.target.value });
              }} /></label>
              <label>استان<select disabled={busy} value={choice.state_id} onChange={event => {
                setDecision(group.key, { ...choice, state_id: Number(event.target.value) });
              }}>
                <option value={0}>انتخاب کنید</option>
                {states.map(state => <option key={state.id} value={state.id}>{state.name} ({state.country_code})</option>)}
              </select></label>
            </>}
          </div>
        </details>;
      })}
      <details>
        <summary>بررسی با هوش مصنوعی (اختیاری)</summary>
        <p>بستهٔ بررسی شامل دستور، شهرهای نیازمند بررسی و فهرست فعلی است. آن را به هوش مصنوعی بدهید، نتیجهٔ JSON را بارگذاری کنید و انتخاب‌ها را پیش از ثبت مرور کنید.</p>
        <div className="import-buttons"><button disabled={busy} onClick={exportReview}>دانلود بستهٔ بررسی شهرها</button></div>
        <label className="import-file">بارگذاری نتیجهٔ بررسی شهرها<input type="file" accept=".json,application/json" disabled={busy} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void readFile(file);
        }} /></label>
      </details>
      <div className="import-buttons import-city-actions">
        <button disabled={busy || !ready.length} onClick={save}>ثبت انتخاب‌ها{ready.length > 0 ? ` (${ready.length.toLocaleString("fa-IR")})` : ""}</button>
      </div>
    </>}
  </section>;
}
