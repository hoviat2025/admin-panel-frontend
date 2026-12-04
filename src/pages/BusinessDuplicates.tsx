import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Header } from "@/components/Header";
import { Button } from "@/components/ui/button";
import { fetchCategories, fetchLocationCatalogue } from "@/lib/serviceApi";
import { Category } from "@/types/service";
import { addDuplicateFiles, archivePage, archivedRecord, combineDuplicateFiles, downloadDuplicateFile, duplicateGroupKey, exportDuplicatePage, mergeDuplicateGroups,
  readableDuplicateReport, type ArchivePage, type ContentChoice, type DuplicateGroup, type LoadedDuplicateFile, type MergeResult } from "@/lib/businessDuplicates";
import { buildReviewFiles, reviewZip, type CompactRecord } from "@/lib/duplicateReviewExport";
import prompt from "@/data/business-duplicates-prompt.txt?raw";
import "./service-management.css";
import "./business-duplicates.css";

const errorMessage = (e: unknown) => e instanceof Error ? e.message : "عملیات ناموفق بود؛ دوباره تلاش کنید.";
const comparisonKey = (result: MergeResult) => duplicateGroupKey(result.requested_group ?? result);
const readyToMerge = (result: MergeResult) =>
  result.action === "preview" && result.confidence === "likely" && Boolean(result.preview_token);

function sourceLabel(choice: ContentChoice<unknown>) {
  const basis = {
    message_id: "شماره پیام در همان کانال",
    mixed: "شماره پیام در هر کانال و زمان به‌روزرسانی بین کانال‌ها",
    timestamp: "زمان به‌روزرسانی یا ثبت، در صورت نیاز",
    address_fallback: "نشانی کامل‌تر از نسخه هم‌خوان",
  }[choice.basis];
  return `از رکورد #${choice.record_id}${choice.message_id ? `، پیام ${choice.message_id}` : ""} · ${basis}`;
}

function MergedContent({ content }: { content: NonNullable<NonNullable<MergeResult["plan"]>["content"]> }) {
  const location = content.location?.value;
  const address = location && [location.address, location.postal_code, location.city, location.state, location.country_code].filter(Boolean).join("، ");
  const mapLink = content.google_maps_url?.value ?? location?.google_maps_url;
  return <section className="duplicate-incremental" aria-label="نتیجه ادغام">
    <h4 className="font-bold">نتیجه ادغام</h4>
    {content.name && <p>{content.name.value}<br /><small>{sourceLabel(content.name)}</small></p>}
    {content.location && <p><strong>نشانی </strong><bdi>{address || "—"}</bdi>
      {location?.latitude != null && location.longitude != null && <> · <bdi>{location.latitude}, {location.longitude}</bdi></>}
      <br /><small>{sourceLabel(content.location)}</small></p>}
    {mapLink && <p className="break-all"><strong>پیوند گوگل مپ </strong><bdi>{mapLink}</bdi>
      {content.google_maps_url && <><br /><small>{sourceLabel(content.google_maps_url)}</small></>}</p>}
    <p><strong>شماره‌های تلفن </strong>{content.phones?.value.length ? content.phones.value.map((phone, i) => <span key={phone.value}>
      {i > 0 && "، "}<bdi>{phone.value}</bdi>{!phone.is_visible && " (پنهان)"}
    </span>) : "—"}{content.phones && <><br /><small>{sourceLabel(content.phones)}</small></>}</p>
    {Object.entries(content.other_contacts ?? {}).map(([method, choice]) =>
      <p className="break-all" key={method}>{choice.value.map((contact, index) => <span key={index}>
        {index > 0 && <br />}<strong>{contact.title} </strong><bdi>{contact.value}</bdi>{!contact.is_visible && " (پنهان)"}
      </span>)}<br /><small>{sourceLabel(choice)}</small></p>
    )}
    {content.description && <details><summary>توضیحات نهایی</summary><p className="whitespace-pre-wrap">{content.description.value.description}</p><small>{sourceLabel(content.description)}</small></details>}
  </section>;
}

export default function BusinessDuplicates() {
  const [cities, setCities] = useState<string[]>([]);
  const [parents, setParents] = useState<Category[]>([]);
  const [city, setCity] = useState("");
  const [parent, setParent] = useState("");
  const [incremental, setIncremental] = useState(false);
  const [cutoff, setCutoff] = useState("");
  const [maxRecords, setMaxRecords] = useState(300);
  const [reviews, setReviews] = useState<Record<string, DuplicateGroup[]>>({});
  const [coverage, setCoverage] = useState<{ received: number; total: number | null; complete: boolean } | null>(null);
  const [keeperChoices, setKeeperChoices] = useState<Record<string, number>>({});
  const [loadedFiles, setLoadedFiles] = useState<LoadedDuplicateFile[]>([]);
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [results, setResults] = useState<MergeResult[]>([]);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [reportOpen, setReportOpen] = useState(false);
  const [openComparison, setOpenComparison] = useState<string | null>(null);
  const [archives, setArchives] = useState<ArchivePage>({ records: [], next_after: null });
  const [archiveLoaded, setArchiveLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchCategories(true), fetchLocationCatalogue()]).then(([cats, places]) => {
      if (cancelled) return;
      setParents(cats.filter(c => c.parent_id == null));
      setCities([...new Set(places.flatMap(c => c.states.flatMap(s => s.cities.map(x => x.city))))].sort());
    }).catch(() => { if (!cancelled) setError("دریافت فیلترها ناموفق بود؛ خروجی همه کسب‌وکارها همچنان در دسترس است."); });
    return () => { cancelled = true; };
  }, []);

  async function perform(action: () => Promise<void>) {
    setBusy(true); setError(""); setMessage("");
    try { await action(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  async function exportData() {
    await perform(async () => {
      const startedAt = new Date().toISOString();
      const checkedThrough = incremental && cutoff ? new Date(cutoff).toISOString() : null;
      if (incremental && !checkedThrough) throw new Error("زمان آخرین بررسی کامل را وارد کنید یا حالت بررسی تازه‌ها را خاموش کنید.");
      if (incremental && (!Number.isInteger(maxRecords) || maxRecords < 2 || maxRecords > 5000)) throw new Error("تعداد رکورد هر فایل باید بین ۲ و ۵۰۰۰ باشد.");
      if (checkedThrough && checkedThrough > startedAt) throw new Error("زمان آخرین بررسی نمی‌تواند در آینده باشد.");
      let after = 0, ceiling: number | undefined, bytes = 0;
      const records: CompactRecord[] = [];
      do {
        const params = new URLSearchParams({ after: String(after), size: "200" });
        if (city.trim()) params.set("city", city.trim());
        if (parent) params.set("parent_id", parent);
        if (checkedThrough) params.set("checked_through", checkedThrough);
        if (ceiling !== undefined) params.set("ceiling", String(ceiling));
        const page = await exportDuplicatePage(params);
        ceiling = page.ceiling;
        bytes += new TextEncoder().encode(JSON.stringify(page.records)).length;
        if (bytes > 25 * 1024 * 1024) throw new Error("خروجی بیش از ۲۵ مگابایت است؛ شهر یا گروه را محدود کنید. فایل ناقص دانلود نشد.");
        records.push(...page.records);
        setMessage(`دریافت ${records.length} کسب‌وکار…`);
        if (page.next_after === null) break;
        if (page.next_after <= after) throw new Error("صفحه‌بندی خروجی معتبر نیست.");
        after = page.next_after;
      } while (after > 0);
      const filters = { city: city || null, parent_id: parent || null };
      if (checkedThrough) {
        const exportId = crypto.randomUUID();
        setMessage("در حال آماده‌سازی بخش‌ها و فایل ZIP…");
        await new Promise(resolve => setTimeout(resolve, 0));
        const files = buildReviewFiles(records, { exportId, checkedThrough, startedAt, filters, maxRecords });
        if (!files.length) { setMessage("رکورد تازه‌ای پس از زمان انتخاب‌شده نیست؛ برای بررسی همه، حالت بررسی تازه‌ها را خاموش کنید."); return; }
        const blob = reviewZip([...files, { name: "analysis-prompt.txt", content: prompt }]);
        const url = URL.createObjectURL(new Blob([blob], { type: "application/zip" }));
        const link = document.createElement("a"); link.href = url; link.download = `business-review-${exportId.slice(0, 8)}.zip`; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        const fresh = records.filter(r => r.review_status === "new").length;
        setMessage(`بسته ${files.length - 1} بخشی آماده شد: ${fresh} تازه و ${records.length - fresh} قبلی. فایل ZIP را باز کنید؛ هر بخش را همراه دستور در یک جلسه جدا بدهید. نتیجه هر بخش را جداگانه یا چندتایی به صفحه اضافه کنید.`);
      } else {
        downloadDuplicateFile("business-duplicate-candidates.json", JSON.stringify({ schema_version: "1.0", filters, records }, null, 2));
        setMessage(`خروجی ${records.length} کسب‌وکار آماده شد. آن را همراه دستور تحلیل به هوش مصنوعی بدهید.`);
      }
    });
  }

  async function loadFiles(fileList: FileList | null) {
    const files = Array.from(fileList ?? []);
    if (!files.length) return;
    await perform(async () => {
      if (files.length > 5000 || files.some(f => f.size > 2 * 1024 * 1024) || files.reduce((sum, f) => sum + f.size, 0) > 25 * 1024 * 1024) throw new Error("حداکثر هر فایل ۲ مگابایت و مجموع فایل‌ها ۲۵ مگابایت است.");
      const incoming = await Promise.all(files.map(async f => ({ name: f.name, text: await f.text() })));
      await installFiles(addDuplicateFiles(loadedFiles, incoming));
    });
  }

  async function installFiles(files: LoadedDuplicateFile[]) {
    const parsed = combineDuplicateFiles(files.map(f => f.text));
    setLoadedFiles(files); setResults([]); setKeeperChoices({});
    if (!files.length) {
      setExcluded(new Set());
      setReportOpen(false);
      setOpenComparison(null);
    }
    setGroups(parsed.groups); setReviews(parsed.reviews); setCoverage(files.length ? parsed.coverage : null);
    if (files.length) await loadComparisons(parsed.groups, parsed.reviews);
    else setMessage("فایل‌های این صفحه پاک شدند؛ اطلاعات پایگاه داده تغییری نکرد.");
  }

  async function loadComparisons(proposals = groups, originalReviews = reviews) {
    setResults([]);
    const collected: MergeResult[] = [];
    for (let i = 0; i < proposals.length; i += 20) {
      const page = await mergeDuplicateGroups(proposals.slice(i, i + 20), true);
      collected.push(...page.results.map(r => ({ ...r, proposals: originalReviews[comparisonKey(r)] })));
      setResults([...collected]);
      setMessage(`دریافت مقایسه ${Math.min(i + 20, proposals.length)} از ${proposals.length} کسب‌وکار…`);
    }
    setMessage(proposals.length ? "" : "در فایل‌های فعلی، کسب‌وکار تکراری پیشنهاد نشده است.");
  }

  async function includePossible(result: MergeResult) {
    await perform(async () => {
      const key = comparisonKey(result);
      const keep = keeperChoices[key] ?? result.keep_id;
      const confirmedGroup: DuplicateGroup = { keep_id: keep, remove_ids: [result.keep_id, ...result.remove_ids].filter(id => id !== keep), confidence: "likely",
        reason: (`مدیر یکسان بودن همه موارد و نگه‌داری رکورد ${keep} را پس از بررسی تأیید کرد. ` + (result.proposals ?? [result]).map(g => g.reason).join("؛ ")).slice(0, 2000) };
      const preview = (await mergeDuplicateGroups([confirmedGroup], true)).results[0];
      const refreshed = { ...preview, requested_group: preview.requested_group ?? result.requested_group, proposals: result.proposals };
      const changed = result.records_token && refreshed.records_token !== result.records_token;
      if (readyToMerge(refreshed) && changed) {
        refreshed.confidence = "possible";
        setMessage("اطلاعات تغییر کرده است. نتیجه به‌روز را دوباره بررسی کنید.");
      } else if (readyToMerge(refreshed)) {
        setMessage("این کسب‌وکار به ادغام اضافه شد.");
        if (!result.requested_group) {
          setGroups(old => old.map(g => duplicateGroupKey(g) === key ? confirmedGroup : g));
        }
      }
      setResults(old => old.map(r => r === result ? refreshed : r));
    });
  }

  async function mergeIncluded() {
    await perform(async () => {
      const updated = [...results];
      const included = updated.flatMap((r, index) => readyToMerge(r) && !excluded.has(comparisonKey(r)) ? [{ r, index }] : []);
      let completed = 0;
      let failed = 0;
      setArchiveLoaded(false);
      for (const [step, { r, index }] of included.entries()) {
        setMessage(`در حال ادغام ${step + 1} از ${included.length} کسب‌وکار…`);
        const { results: applied } = await mergeDuplicateGroups([{
          keep_id: r.keep_id, remove_ids: r.remove_ids, reason: r.reason, confidence: r.confidence, preview_token: r.preview_token,
        }], false);
        updated[index] = { ...r, ...applied[0] };
        if (applied[0].action === "merged") completed += 1;
        else if (applied[0].action !== "already_applied") failed += 1;
        setResults([...updated]);
      }
      setMessage(`${completed} کسب‌وکار ادغام شد.${failed ? ` ${failed} مورد انجام نشد. جزئیات را در گزارش ببینید.` : ""}`);
    });
  }

  const actionable = results.filter(readyToMerge);
  const included = actionable.filter(r => !excluded.has(comparisonKey(r)));
  const duplicateCount = included.reduce((count, r) => count + r.remove_ids.length, 0);
  const excludedCount = actionable.length - included.length;
  const needsReview = results.filter(r => r.action === "preview" && r.confidence === "possible").length;
  const failedCount = results.filter(r => r.action === "blocked" || r.action === "error").length;

  async function loadArchives(after = 0) {
    await perform(async () => {
      const page = await archivePage(after);
      setArchives(old => ({ ...page, records: after ? [...old.records, ...page.records] : page.records }));
      setArchiveLoaded(true);
    });
  }

  return <div dir="rtl"><Header /><main className="business-workspace duplicate-workspace">
    <header className="business-workspace__heading"><h1>ادغام کسب‌وکارهای تکراری</h1><Link to="/services">بازگشت به کسب‌وکارها</Link></header>
    {error && <p role="alert" className="duplicate-error">{error}</p>}
    {message && <p role="status">{message}</p>}
    <section className="duplicate-panel"><h2>۱. دریافت خروجی برای تحلیل</h2>
      <div className="duplicate-controls">
        <label>شهر (اختیاری)<input list="duplicate-cities" value={city} disabled={busy} onChange={e => setCity(e.target.value)} placeholder="همه شهرها" /><datalist id="duplicate-cities">{cities.map(c => <option key={c} value={c} />)}</datalist></label>
        <label>دسته اصلی (اختیاری)<select value={parent} disabled={busy} onChange={e => setParent(e.target.value)}><option value="">همه دسته‌ها</option>{parents.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <Button disabled={busy} onClick={exportData}>{incremental ? "دانلود بسته بخش‌بندی‌شده" : "دانلود JSON کسب‌وکارها"}</Button>
        <Button variant="outline" disabled={busy} onClick={() => downloadDuplicateFile("business-duplicates-prompt.txt", prompt, "text/plain")}>دانلود دستور تحلیل</Button>
      </div><p>فقط عنوان، تلفن‌ها، شهر، نشانی، تاریخ ایجاد و ۱۲۰ نویسه اول توضیحات صادر می‌شود. فیلترها اختیاری‌اند؛ رکوردهای بایگانی‌شده وارد خروجی نمی‌شوند.</p>
      <p>فیلتر شهر یا گروه ممکن است بعضی تکراری‌های میان گروه‌ها را از دید تحلیل پنهان کند.</p>
      <label className="duplicate-check"><input type="checkbox" disabled={busy} checked={incremental} onChange={e => setIncremental(e.target.checked)} />فقط رکوردهای تازه را با داده‌های قبلی مقایسه کن</label>
      {incremental && <div className="duplicate-incremental"><div className="duplicate-controls">
        <label>بررسی کامل انجام‌شده تا<input type="datetime-local" value={cutoff} disabled={busy} onChange={e => setCutoff(e.target.value)} /></label>
        <label>حداکثر رکورد در هر فایل<input type="number" min={2} max={5000} value={maxRecords} disabled={busy} onChange={e => setMaxRecords(Number(e.target.value))} /></label>
      </div><p>زمان بر اساس ساعت این دستگاه است. موارد ایجاد یا ویرایش‌شده پس از آن، تازه‌اند. همه تازه‌ها در هر بخش تکرار می‌شوند؛ داده‌های قبلی بین بخش‌ها تقسیم می‌شوند. فقط بخش اول تازه‌ها را با یکدیگر مقایسه می‌کند.</p><p>این تاریخ فرضِ بررسی قبلی شماست؛ خروجی گرفتن چیزی را بررسی‌شده علامت نمی‌زند. فقط پس از پایان همه بخش‌ها و رسیدگی به نتایج، تاریخ را جلو ببرید؛ بررسی یک شهر یا گروه به معنی بررسی کل پایگاه نیست.</p></div>}
    </section>
    <section className="duplicate-panel"><h2>۲. بررسی نتیجه هوش مصنوعی</h2>
      <div className="duplicate-controls"><label>افزودن فایل نتیجه JSON<input type="file" multiple accept=".json,application/json" disabled={busy} onChange={e => { void loadFiles(e.target.files); e.target.value = ""; }} /></label></div>
      {coverage && <p role="status">{coverage.total === null ? `${coverage.received} فایل نتیجه خوانده شد.` : `${coverage.received} از ${coverage.total} بخش دریافت شد.`}{!coverage.complete && " بخش‌های دیگر را می‌توانید بعداً اضافه کنید."}</p>}
      {results.length > 0 && <div className="duplicate-review-summary">
        {included.length > 0 && <div className="duplicate-review-action">
          <p>{included.length} کسب‌وکار آماده ادغام است و {duplicateCount} نسخه تکراری بایگانی می‌شود.</p>
          <Button variant="destructive" disabled={busy} onClick={mergeIncluded}>ادغام تکراری‌ها</Button>
        </div>}
        {(excludedCount > 0 || needsReview > 0 || failedCount > 0) && <p className="duplicate-review-status">
          {excludedCount > 0 && <span>{excludedCount} کسب‌وکار کنار گذاشته شده</span>}
          {needsReview > 0 && <span>{needsReview} مورد نیاز به بررسی دارد</span>}
          {failedCount > 0 && <span>{failedCount} مورد قابل ادغام نیست</span>}
        </p>}
      </div>}
      {results.length > 0 && <details className="duplicate-review-report" onToggle={e => setReportOpen(e.currentTarget.open)}>
        <summary>جزئیات گزارش ({results.length} کسب‌وکار)</summary>
        {reportOpen && results.map((r, index) => {
          const key = comparisonKey(r);
          const expanded = openComparison === key;
          const skipped = readyToMerge(r) && excluded.has(key);
          const name = r.records?.find(record => record.service.id === r.keep_id)?.service.name || `کسب‌وکار #${r.keep_id}`;
          const status = skipped ? "کنار گذاشته شد" : readyToMerge(r) ? "آماده ادغام" :
            ({ preview: "نیاز به بررسی", blocked: "قابل ادغام نیست", merged: "ادغام شد", already_applied: "قبلاً ادغام شد", error: "خطا" } as Record<string, string>)[r.action] ?? r.action;
          return <article className="duplicate-group" key={key}>
            <div className="duplicate-group-row">
              <button className="duplicate-group-toggle" type="button" aria-expanded={expanded} aria-controls={`duplicate-comparison-${index}`}
                onClick={() => setOpenComparison(expanded ? null : key)}>
                <strong><span aria-hidden="true">{expanded ? "▾ " : "◂ "}</span>{name}</strong>
                <span>{status} · {r.remove_ids.length} نسخه تکراری</span>
              </button>
              {readyToMerge(r) && <Button variant={skipped ? "outline" : "ghost"} disabled={busy}
                aria-label={`${skipped ? "بازگرداندن به ادغام" : "کنار گذاشتن از ادغام"}: ${name}`}
                onClick={() => setExcluded(current => {
                  const next = new Set(current);
                  if (skipped) next.delete(key);
                  else next.add(key);
                  return next;
                })}>{skipped ? "بازگرداندن" : "کنار گذاشتن"}</Button>}
            </div>
            <div id={`duplicate-comparison-${index}`} className="duplicate-group-content" hidden={!expanded}>
              {expanded && <>
              <p>{r.reason}</p>{r.message && <p role="alert">{r.message}</p>}
              {r.resolved_ids && <p>برخی نسخه‌ها قبلاً بایگانی شده‌اند. مقایسه بر اساس رکوردهای فعلی است.</p>}
              {r.proposals && <details><summary>پیشنهادهای اولیه</summary>{r.proposals.map((g, i) => <p key={i}>نگه‌داری #{g.keep_id} · بایگانی {g.remove_ids.join("، ")} · {g.reason}</p>)}</details>}
              {r.plan?.blocked.map(reason => <p className="duplicate-error" key={reason}>{reason}</p>)}
              {r.records?.length ? <div className="duplicate-records">{r.records.map(record => <section key={record.service.id} className={record.service.id === r.keep_id ? "duplicate-keeper" : ""}>
                <h4>{record.service.id === r.keep_id ? "نسخه پیشنهادی برای نگه‌داری" : "نسخه تکراری پیشنهادی"} <Link to={`/services/${record.service.id}`} target="_blank">#{record.service.id}</Link></h4>
                <p>{record.service.name} · {record.service.city || "شهر نامشخص"} · {record.service.address || "نشانی نامشخص"}</p>
                <p className="whitespace-pre-wrap">{record.service.description || "بدون توضیحات"}</p>
                <ul>{record.contacts.map((c, i) => <li key={i}>{c.title} <bdi>{c.value}</bdi>{!c.is_visible && " (پنهان)"}</li>)}</ul>
                <details><summary>تمام جزئیات و متن منبع</summary><pre dir="ltr">{JSON.stringify(record, null, 2)}</pre></details>
              </section>)}</div> : null}
              {r.plan?.content && (r.action === "preview" || r.action === "merged") && <MergedContent content={r.plan.content} />}
              {r.action === "preview" && r.confidence === "possible" && <div className="duplicate-incremental">
                <p>اگر این نسخه‌ها مربوط به یک کسب‌وکارند، نسخه‌ای را که باید باقی بماند انتخاب کنید.</p>
                <div className="duplicate-controls"><label>نسخه قابل نگه‌داری
                  <select disabled={busy} value={keeperChoices[key] ?? r.keep_id} onChange={e => setKeeperChoices(old => ({ ...old, [key]: Number(e.target.value) }))}>
                    {r.records?.map(record => <option value={record.service.id} key={record.service.id}>#{record.service.id} · {record.service.name}</option>)}
                  </select>
                </label><Button variant="outline" disabled={busy} onClick={() => includePossible(r)}>افزودن به ادغام</Button></div>
              </div>}
              </>}
            </div>
          </article>;
        })}
      </details>}
      {loadedFiles.length > 0 && <details className="duplicate-loaded-files"><summary>دانلود گزارش و مدیریت فایل‌ها</summary>
        <div className="duplicate-controls"><Button variant="outline" disabled={busy || !groups.length} onClick={() => perform(() => loadComparisons())}>تازه‌سازی مقایسه‌ها</Button>
          <Button variant="outline" disabled={busy || !results.length} onClick={() => downloadDuplicateFile("business-duplicates-report.json", JSON.stringify({ schema_version: "1.0", results }, null, 2))}>دانلود گزارش JSON</Button>
          <Button variant="outline" disabled={busy || !results.length} onClick={() => downloadDuplicateFile("business-duplicates-report.txt", readableDuplicateReport(results), "text/plain")}>دانلود گزارش متنی</Button></div>
        <ul>{loadedFiles.map((file, index) => <li key={index}><bdi>{file.name}</bdi><Button variant="ghost" disabled={busy} onClick={() => perform(() => installFiles(loadedFiles.filter((_, i) => i !== index)))}>برداشتن فایل از صفحه</Button></li>)}</ul>
        <Button variant="outline" disabled={busy} onClick={() => perform(() => installFiles([]))}>شروع بررسی جدید</Button>
      </details>}
    </section>
    <details className="duplicate-panel"><summary>بایگانی نسخه‌های حذف‌شده (اختیاری)</summary><Button variant="outline" disabled={busy} onClick={() => loadArchives()}>دریافت بایگانی</Button>
      {archiveLoaded && !archives.records.length && <p>بایگانی خالی است.</p>}
      <ul>{archives.records.map(a => <li key={a.original_id}>#{a.original_id} ← {a.survivor_id ? <Link to={`/services/${a.survivor_id}`}>#{a.survivor_id}</Link> : "رکورد اصلی دیگر موجود نیست"} · {a.reason} <Button variant="outline" disabled={busy} onClick={() => perform(async () => downloadDuplicateFile(`business-archive-${a.original_id}.json`, JSON.stringify(await archivedRecord(a.original_id), null, 2)))}>دانلود نسخه کامل</Button></li>)}</ul>
      {archives.next_after !== null && <Button disabled={busy} onClick={() => loadArchives(archives.next_after!)}>موارد بیشتر</Button>}
    </details>
  </main></div>;
}
