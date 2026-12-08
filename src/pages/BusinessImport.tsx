import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Header } from "@/components/Header";
import { prepareImport, sendImport, splitImport, type ImportResult, type PreparedImport } from "@/lib/businessImport";
import { activeCategoryDocument, baseDefinitions, categoryDocument, prepareCategoryImport, sendCategories, type CategoryImportResult } from "@/lib/categoryImport";
import { fetchCategories } from "@/lib/serviceApi";
import { collectCityIssues, type ResolvedLocation } from "@/lib/importCities";
import extractionPrompt from "@/data/telegram-business-extraction-prompt.md?raw";
import ImportCityReview from "./ImportCityReview";
import "./business-import.css";

const actions = { created: "افزودن", updated: "به‌روزرسانی", skipped: "بدون تغییر", error: "خطا" };
function downloadFile(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function BusinessImport() {
  const [prepared, setPrepared] = useState<PreparedImport | null>(null);
  const [content, setContent] = useState<"combined" | "categories">(() => new URLSearchParams(window.location.search).get("type") === "categories" ? "categories" : "combined");
  const [categoryResults, setCategoryResults] = useState<CategoryImportResult[]>([]);
  const [phase, setPhase] = useState("");
  const [mode, setMode] = useState<"add" | "update">("add");
  const [status, setStatus] = useState<"published" | "draft">("published");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [downloadingCatalogue, setDownloadingCatalogue] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [results, setResults] = useState<ImportResult[]>([]), [previewed, setPreviewed] = useState(false), [applied, setApplied] = useState(false);
  const [progress, setProgress] = useState(0), [filter, setFilter] = useState("");
  const [resolvedLocations, setResolvedLocations] = useState(new Map<string, ResolvedLocation>());
  const [savingCities, setSavingCities] = useState(false);
  const [cityResolutionSaved, setCityResolutionSaved] = useState(false);
  const cityGroups = useMemo(() => collectCityIssues(prepared?.rows ?? [], results), [prepared, results]);
  const locked = busy || savingCities;
  const stop = useRef(false);
  useEffect(() => () => { stop.current = true; }, []);
  const invalidate = () => { setPreviewed(false); setApplied(false); setResults([]); setCategoryResults([]); setProgress(0); setPhase(""); };
  const run = async (preview: boolean) => {
    if (!prepared || locked) return;
    setBusy(true); setError(""); stop.current = false; setProgress(0);
    setCityResolutionSaved(false);
    const versions = new Map(results.map(r => [r.external_id, r.expected_updated_at]));
    const incoming = prepared.rows.map(row => {
      const location = resolvedLocations.get(row.service.external_id);
      return {
        ...row,
        service: location ? { ...row.service, ...location } : row.service,
        expected_updated_at: versions.get(row.service.external_id) ?? null,
      };
    });
    const collected: ImportResult[] = [];
    setResults([]); setCategoryResults([]); setPreviewed(false); setApplied(false);
    try {
      setPhase("بررسی دسته‌ها");
      const categories = new Map<string, CategoryImportResult>();
      for (let i = 0; i < prepared.definitions.length; i += 25) {
        if (stop.current) throw new Error("عملیات متوقف شد؛ برای ادامه دوباره پیش‌نمایش بگیرید.");
        const result = await sendCategories(prepared.definitions, prepared.definitions.slice(i, i + 25).map(d => d.key), preview);
        result.forEach(r => categories.set(r.key, r));
        setCategoryResults([...categories.values()]);
        setProgress(Math.min(i + 25, prepared.definitions.length));
      }
      setPhase(content === "categories" ? "دسته‌ها" : "کسب‌وکارها");
      for (const batch of splitImport(incoming)) {
        if (stop.current) throw new Error("عملیات متوقف شد. برای ادامه، دوباره پیش‌نمایش بگیرید؛ رکوردهای ذخیره‌شده تکرار نمی‌شوند.");
        const result = await sendImport(batch, prepared.definitions, mode, preview, status);
        collected.push(...result); setResults([...collected]); setProgress(prepared.definitions.length + collected.length);
      }
      if (preview) setPreviewed(!collected.some(r => r.action === "error"));
      else setApplied(!collected.some(r => r.action === "error"));
    } catch (e) { setError((e instanceof Error ? e.message : "ارتباط قطع شد.") + (!preview ? " رکوردهای قبلی ممکن است ذخیره شده باشند؛ پیش‌نمایش و اجرای دوباره امن است." : "")); }
    finally { setBusy(false); }
  };
  const storeResolvedLocations = (locations: Map<string, ResolvedLocation>) => {
    setResolvedLocations(previous => new Map([...previous, ...locations]));
    setResults(previous => previous.filter(result => !locations.has(result.external_id)));
    setCityResolutionSaved(true);
    setPreviewed(false);
  };
  const clearResolvedLocations = () => {
    setResolvedLocations(new Map());
    setCityResolutionSaved(false);
  };
  const downloadReport = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ files: prepared?.files, mode, results, category_results: categoryResults, skipped: prepared?.skipped }, null, 2)], { type: "application/json" }));
    const a = document.createElement("a"); a.href = url; a.download = "business-import-report.json"; a.click(); URL.revokeObjectURL(url);
  };
  const downloadCategories = () => {
    if (!prepared) return;
    downloadFile("import-category-definitions.json", JSON.stringify(categoryDocument(prepared.definitions), null, 2), "application/json");
  };
  const downloadActiveCatalogue = async () => {
    setDownloadingCatalogue(true);
    setDownloadError("");
    try {
      const catalogue = activeCategoryDocument(await fetchCategories(false));
      downloadFile("category-catalogue.json", JSON.stringify(catalogue, null, 2), "application/json");
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : "دریافت دسته‌بندی‌ها ناموفق بود.");
    } finally {
      setDownloadingCatalogue(false);
    }
  };
  const renderCategory = (d: PreparedImport["definitions"][number]) => {
    const result = categoryResults.find(r => r.key === d.key);
    return <details key={d.key}><summary><bdi>{d.name}</bdi><span>{result ? actions[result.action] : "آماده بررسی"}</span></summary><p dir="ltr">{d.key}</p>{d.reason && <p>{d.reason}</p>}</details>;
  };
  return <div dir="rtl" className="business-import"><Header /><main>
    <Link to="/services">← مدیریت کسب‌وکارها</Link><h1>ورود اطلاعات از JSON</h1>
    <p>فایل‌ها ابتدا در مرورگر خوانده می‌شوند. پیش‌نمایش چیزی ذخیره نمی‌کند؛ ثبت نهایی در دسته‌های کوچک انجام می‌شود.</p>
    <section>
      <h2>آماده‌سازی فایل با هوش مصنوعی</h2>
      <p>این دو فایل را همراه متن خام تلگرام به هوش مصنوعی بدهید. سپس فایل JSON حاصل را در همین صفحه وارد کنید.</p>
      <div className="import-buttons">
        <button type="button" onClick={() => downloadFile("telegram-business-extraction-prompt.md", extractionPrompt, "text/markdown")}>دانلود دستور استخراج</button>
        <button type="button" disabled={downloadingCatalogue} onClick={downloadActiveCatalogue}>{downloadingCatalogue ? "در حال دریافت دسته‌ها…" : "دانلود دسته‌های فعلی"}</button>
      </div>
      {downloadError && <p role="alert" className="import-error">{downloadError}</p>}
    </section>
  <div className="import-buttons" role="group" aria-label="نوع ورود"><button disabled={locked} aria-pressed={content === "combined"} onClick={() => { setContent("combined"); setPrepared(null); setError(""); invalidate(); clearResolvedLocations(); }}>کسب‌وکارها و دسته‌ها</button><button disabled={locked} aria-pressed={content === "categories"} onClick={() => { setContent("categories"); setPrepared(null); setError(""); invalidate(); clearResolvedLocations(); }}>فقط دسته‌بندی‌ها</button></div>
    <section>
    <p>{content === "combined" ? "دسته‌های فعلی برای بررسی استفاده می‌شوند. پیش از ورود کسب‌وکارها، دسته‌های پیشنهادی ثبت می‌شوند." : "فایل دسته‌بندی یا فایل استخراج را انتخاب کنید. فقط دسته‌ها ثبت می‌شوند و کسب‌وکارها تغییری نمی‌کنند."}</p>
    {content === "categories" && <div className="import-buttons"><button disabled={busy} onClick={() => { invalidate(); setError(""); setPrepared({ definitions: baseDefinitions(), rows: [], skipped: [], files: ["فهرست پایه"] }); }}>استفاده از فهرست پایه</button></div>}
  <label className="import-file">انتخاب یک یا چند فایل JSON<input key={content} type="file" accept=".json,application/json" multiple disabled={locked} onChange={async e => {
    const files = Array.from(e.target.files || []); invalidate(); clearResolvedLocations(); setPrepared(null); setError(""); setBusy(true);
      try { if (files.length) setPrepared(content === "combined" ? await prepareImport(files) : { definitions: await prepareCategoryImport(files), rows: [], skipped: [], files: files.map(f => f.name) }); } catch (e) { setError(e instanceof Error ? e.message : "فایل معتبر نیست."); } finally { setBusy(false); }
    }} /></label>
  {content === "combined" && <div className="import-options"><label>رکوردهای تکراری<select value={mode} disabled={locked} onChange={e => { setMode(e.target.value as typeof mode); invalidate(); }}><option value="add">فقط افزودن جدید؛ قبلی‌ها تغییر نکنند</option><option value="update">به‌روزرسانی رکوردهای با منبع یکسان</option></select></label>
  <label>وضعیت کسب‌وکارهای جدید<select value={status} disabled={locked} onChange={e => { setStatus(e.target.value as typeof status); invalidate(); }}><option value="published">منتشرشده</option><option value="draft">پیش‌نویس</option></select></label></div>}
    {content === "combined" && mode === "update" && <p className="import-warning">در حالت به‌روزرسانی، نام، توضیحات، موقعیت، تماس‌ها و دسته‌ها با داده جدید جایگزین می‌شوند. مالک، تنظیمات نمایش فرد، عکس و وضعیت انتشار قبلی حفظ می‌شوند.</p>}
    {prepared && <><p>{prepared.definitions.length.toLocaleString("fa-IR")} گروه و دسته · {prepared.rows.length.toLocaleString("fa-IR")} کسب‌وکار · {prepared.files.join("، ")}</p>
    <div className="import-buttons"><button disabled={locked} onClick={() => run(true)}>۱. بررسی و پیش‌نمایش</button><button disabled={locked || !previewed || applied} onClick={() => run(false)}>۲. ثبت در پایگاه داده</button>{busy && <button onClick={() => { stop.current = true; }}>توقف پس از دسته فعلی</button>}{(results.length > 0 || categoryResults.length > 0) && <button disabled={locked} onClick={downloadReport}>دریافت گزارش</button>}<button disabled={locked} onClick={downloadCategories}>دریافت JSON دسته‌ها</button></div>
      {(busy || progress > 0) && <p role="status">{busy ? "در حال پردازش" : applied ? "ثبت پایان یافت" : "پیش‌نمایش"} · {phase}: {progress} از {prepared.rows.length + prepared.definitions.length}</p>}
      <progress max={prepared.rows.length + prepared.definitions.length} value={progress} aria-label="پیشرفت ورود" />
    </>}
  {cityResolutionSaved && <p role="status">انتخاب‌های شهر ذخیره شد. برای ادامه دوباره پیش‌نمایش بگیرید.</p>}
    {error && <p role="alert" className="import-error">{error}</p>}
    </section>
  {cityGroups.length > 0 && <ImportCityReview groups={cityGroups} busy={locked}
    onSaving={setSavingCities} onResolved={storeResolvedLocations} download={downloadFile} />}
    {prepared && prepared.definitions.length > 0 && <section><h2>گروه‌ها و دسته‌ها</h2><p>دسته‌های موجود بدون تغییر می‌مانند. اختلاف نام یا والد باید پیش از ثبت برطرف شود.</p>
      {prepared.definitions.filter(d => !d.parent_keys?.length).map(group => {
        const children = prepared.definitions.filter(d => d.parent_keys?.includes(group.key));
        const result = categoryResults.find(r => r.key === group.key);
        return <details key={group.key}><summary><bdi>{group.name}</bdi><span>{children.length.toLocaleString("fa-IR")} دسته {result ? `· ${actions[result.action]}` : ""}</span></summary><p dir="ltr">{group.key}</p>{children.map(renderCategory)}</details>;
      })}
      {prepared.definitions.filter(d => d.parent_keys?.length && !d.parent_keys.some(k => prepared.definitions.some(p => p.key === k))).map(d => <div key={d.key}>{renderCategory(d)}<p>گروه موجود: {d.parent_keys.join("، ")}</p></div>)}
    </section>}
    {prepared && content === "combined" && <section><h2>رکوردها و نتیجه بررسی</h2><input type="search" placeholder="جست‌وجوی نام یا شناسه منبع" value={filter} onChange={e => setFilter(e.target.value)} />
      {prepared.rows.filter(r => (r.service.name + r.service.external_id).toLowerCase().includes(filter.toLowerCase())).map(row => {
        const result = results.find(r => r.external_id === row.service.external_id);
      return <details key={row.service.external_id}><summary><bdi>{row.service.name}</bdi><span className={result?.action === "error" && !result.city_issue ? "import-error" : ""}>{result?.city_issue ? "بررسی شهر" : result ? actions[result.action] : "آماده بررسی"}</span></summary>
          <p dir="auto">{String(row.service.description || "")}</p><p dir="ltr">{row.service.external_id}</p><p>{row.category_assignments.map(a => a.category_key + (a.is_primary ? " (اصلی)" : "")).join("، ")}</p>
        {result?.city_issue ? <p>موقعیت این رکورد را در بخش «شهرهای نیازمند بررسی» انتخاب کنید.</p>
          : result?.message && <p className={result.action === "error" ? "import-error" : ""}>{result.message}</p>}
          {!!result?.new_categories?.length && <p>دسته‌های جدید: {result.new_categories.map(c => c.name).join("، ")}</p>}
          <details><summary>متن اصلی و اطلاعات استخراج</summary><pre dir="auto">{JSON.stringify(row, null, 2)}</pre></details>
        </details>;
      })}
      <details><summary>موارد کنارگذاشته‌شده (وارد نمی‌شوند)</summary><pre dir="auto">{JSON.stringify(prepared.skipped, null, 2)}</pre></details>
    </section>}
  </main></div>;
}
