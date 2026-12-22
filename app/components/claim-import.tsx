"use client";

import { useMemo, useRef, useState } from "react";
import { Upload, X } from "lucide-react";
import {
  dedupeImportClaims, IMPORT_PATHS, IMPORT_PRODUCT_LINES, IMPORT_VARIETIES, importSummary, MAX_IMPORT_BYTES, MAX_IMPORT_STUDIES, MAX_STUDIES_PER_CLAIM,
  MAX_STUDY_FILE_BYTES, parseCsvClaims, parsePastedClaims, type ImportClaim, type ImportDefaults,
} from "../../claim-import";
import { REVIEW_CHANNELS } from "../../compliance-policy";

type StudyRow = { id: string; citation: string; file: File | null };
type ClaimRow = { id: string; copy: string; channels: string[]; studies: StudyRow[] };
const emptyClaim = (id: string): ClaimRow => ({ id, copy: "", channels: [], studies: [{ id: `${id}-study`, citation: "", file: null }] });

export function prepareManualClaims(rows: ClaimRow[], defaults: ImportDefaults, bulkClaims: ImportClaim[]) {
  const errors: string[] = [];
  const claims = rows.flatMap((row, index) => {
    const studies = row.studies.filter((study) => study.citation.trim() || study.file);
    if (!row.copy.trim() && !row.channels.length && !studies.length) return [];
    const result = parsePastedClaims(row.copy, defaults);
    if (result.errors.length || result.claims.length !== 1) {
      errors.push(`Claim ${index + 1}: enter one claim of 1–500 characters.`);
      return [];
    }
    if (studies.length > MAX_STUDIES_PER_CLAIM) errors.push(`Claim ${index + 1}: include at most ${MAX_STUDIES_PER_CLAIM} studies.`);
    if (studies.some((study) => study.citation.length > 2000)) errors.push(`Claim ${index + 1}: study citations must be 2,000 characters or fewer.`);
    if (studies.some((study) => study.file && (!/\.(pdf|docx)$/i.test(study.file.name) || study.file.size > MAX_STUDY_FILE_BYTES || !study.file.size))) {
      errors.push(`Claim ${index + 1}: study files must be PDF or DOCX and no larger than 2 MiB.`);
    }
    return [{ ...result.claims[0], ...(row.channels.length ? { approved_channels: row.channels } : {}), studies }];
  });
  const combined = [...bulkClaims, ...claims];
  if (dedupeImportClaims(combined).length !== combined.length) errors.push("Remove duplicate claims before importing so their channels and studies are not lost.");
  const allStudies = claims.flatMap((claim) => claim.studies);
  if (allStudies.length > MAX_IMPORT_STUDIES) errors.push(`Import at most ${MAX_IMPORT_STUDIES} studies at a time.`);
  if (allStudies.reduce((total, study) => total + (study.file ? Math.ceil(study.file.size / 3) * 4 : 0), 0) > MAX_IMPORT_BYTES) {
    errors.push("The combined study files exceed the 8 MiB request limit. Split them into smaller imports.");
  }
  return { claims, errors };
}

async function encodeFile(file: File): Promise<string> {
  const buffer = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < buffer.length; offset += 0x8000) {
    binary += String.fromCharCode(...Array.from(buffer.subarray(offset, offset + 0x8000)));
  }
  return btoa(binary);
}

export default function ClaimImport({ getHeaders, onClose }: { getHeaders: () => Promise<Record<string, string>>; onClose: () => void }) {
  const [productLine, setProductLine] = useState<string>("Guiltless Snacks");
  const [variety, setVariety] = useState("All");
  const [path, setPath] = useState("Path C");
  const [pasted, setPasted] = useState("");
  const [csv, setCsv] = useState("");
  const [csvName, setCsvName] = useState("");
  const [rows, setRows] = useState<ClaimRow[]>([emptyClaim("initial")]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const defaults = { productLine, variety: productLine === "Guiltless Snacks" ? variety : "All", path };
  const parsed = useMemo(() => {
    const a = parsePastedClaims(pasted, defaults);
    const b = parseCsvClaims(csv, defaults);
    const allClaims = [...a.claims, ...b.claims];
    const conflicts = new Map<string, ImportClaim>();
    let conflictingDuplicate = false;
    for (const claim of allClaims) {
      const key = [claim.sku, claim.variety, claim.path, claim.copy.toLowerCase()].join("|");
      const previous = conflicts.get(key);
      if (previous && [previous, claim].some((entry) => entry.approved_channels?.length || entry.claim_type || entry.approved_date || entry.legacy_notes)) {
        conflictingDuplicate = true;
      }
      if (!previous) conflicts.set(key, claim);
    }
    return { claims: dedupeImportClaims(allClaims), errors: [...a.errors, ...b.errors], conflictingDuplicate };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pasted, csv, productLine, variety, path]);

  const manual = useMemo(() => prepareManualClaims(rows, defaults, parsed.claims),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [rows, parsed.claims, productLine, variety, path]);
  const hasStudies = manual.claims.some((claim) => claim.studies.length > 0);
  const count = parsed.claims.length + manual.claims.length;

  function updateRow(id: string, update: (row: ClaimRow) => ClaimRow) {
    setRows((current) => current.map((row) => row.id === id ? update(row) : row));
  }

  async function submit() {
    setBusy(true); setResult(null);
    try {
      const entries = await Promise.all(manual.claims.map(async ({ studies, ...claim }) => ({
        ...claim,
        ...(studies.length ? { studies: await Promise.all(studies.map(async (study) => ({
          citation: study.citation.trim(),
          ...(study.file ? {
            fileName: study.file.name,
            fileMimeType: /\.pdf$/i.test(study.file.name) ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            fileBase64: await encodeFile(study.file),
          } : {}),
        }))) } : {}),
      })));
      const requestBody = JSON.stringify({ claims: [...parsed.claims, ...entries], ...(hasStudies ? { evidence_confirmed: confirmed } : {}) });
      if (new TextEncoder().encode(requestBody).length > MAX_IMPORT_BYTES) throw new Error("The import exceeds the 8 MiB request limit. Split it into smaller imports.");
      const response = await fetch("/api/claim-import", { method: "POST", headers: await getHeaders(), body: requestBody });
      const body: unknown = await response.json().catch(() => null);
      const data = body && typeof body === "object" ? body as { imported?: unknown; duplicates?: unknown; error?: unknown; warnings?: unknown } : {};
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "The import failed.");
      if (typeof data.imported !== "number" || !Number.isInteger(data.imported) || data.imported < 0
        || typeof data.duplicates !== "number" || !Number.isInteger(data.duplicates) || data.duplicates < 0) {
        throw new Error("The import result could not be confirmed. Check the catalog before retrying.");
      }
      if (hasStudies && (!Array.isArray(data.warnings) || !data.warnings.every((warning: unknown) => typeof warning === "string"))) {
        throw new Error("The import result could not be confirmed. Check the catalog before retrying.");
      }
      setResult({ ok: true, text: [importSummary(data.imported, data.duplicates), ...(Array.isArray(data.warnings) ? data.warnings : [])].join(" ") });
      setPasted(""); setCsv(""); setCsvName(""); setRows([emptyClaim(crypto.randomUUID())]); setConfirmed(false);
    } catch (error) {
      setResult({ ok: false, text: error instanceof Error ? error.message : "The import failed." });
    } finally { setBusy(false); }
  }

  return <div className="ci-overlay" role="presentation"><section className="ci-modal" role="dialog" aria-modal="true" aria-labelledby="ci-heading">
    <header><div><small>Admin · Claim Catalog</small><h2 id="ci-heading">Import approved claims</h2></div>
      <button type="button" className="rd-close-button" onClick={onClose} aria-label="Close importer" disabled={busy}><X aria-hidden="true" /></button></header>
    <fieldset className="ci-form" disabled={busy}>
    <div className="ci-defaults">
      <label>Product line<select value={productLine} onChange={(event) => { setProductLine(event.target.value); setVariety("All"); }}>{IMPORT_PRODUCT_LINES.map((line) => <option key={line}>{line}</option>)}</select></label>
      {productLine === "Guiltless Snacks" && <label>Variety / Sub-SKU<select value={variety} onChange={(event) => setVariety(event.target.value)}>{IMPORT_VARIETIES.map((entry) => <option key={entry}>{entry}</option>)}</select></label>}
      <label>Path type<select value={path} onChange={(event) => setPath(event.target.value)}>{IMPORT_PATHS.map((entry) => <option key={entry}>{entry}</option>)}</select></label>
    </div>
    <div className="ci-rows">
      <p className="ci-preview">Enter each approved claim with its channels and supporting studies. Product, variety, and path above apply to these rows. Links must be publicly readable; citations alone contain no study text. PDF and DOCX files can be up to 2 MiB each.</p>
      {rows.map((row, index) => <fieldset className="ci-claim-row" key={row.id}>
        <legend>Claim {index + 1}</legend>
        <label className="ci-field">Claim text
          <textarea rows={2} value={row.copy} onChange={(event) => { const copy = event.target.value; updateRow(row.id, (current) => ({ ...current, copy })); }} /></label>
        <fieldset className="ci-channels"><legend>Approved channels</legend>
          {REVIEW_CHANNELS.map((channel) => <label key={channel}><input type="checkbox" checked={row.channels.includes(channel)}
            onChange={(event) => { const checked = event.target.checked; updateRow(row.id, (current) => ({ ...current, channels: checked
              ? [...current.channels, channel] : current.channels.filter((value) => value !== channel) })); }} /> {channel}</label>)}
        </fieldset>
        {row.studies.map((study, studyIndex) => <div className="ci-study-row" key={study.id}>
          <label className="ci-field">Study {studyIndex + 1}: link or citation
            <input type="text" value={study.citation} onChange={(event) => { const citation = event.target.value; updateRow(row.id, (current) => ({
              ...current, studies: current.studies.map((entry) => entry.id === study.id ? { ...entry, citation } : entry),
            })); }} /></label>
          <label className="ci-field">Study document (PDF or DOCX)
            <input type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={(event) => { const file = event.target.files?.[0] ?? null; updateRow(row.id, (current) => ({
                ...current, studies: current.studies.map((entry) => entry.id === study.id ? { ...entry, file } : entry),
              })); }} /></label>
          {row.studies.length > 1 && <button type="button" onClick={() => updateRow(row.id, (current) => ({
            ...current, studies: current.studies.filter((entry) => entry.id !== study.id),
          }))}>Remove study</button>}
        </div>)}
        <div className="ci-row-actions">
          <button type="button" onClick={() => updateRow(row.id, (current) => ({
            ...current, studies: [...current.studies, { id: crypto.randomUUID(), citation: "", file: null }],
          }))}>Add study</button>
          {rows.length > 1 && <button type="button" onClick={() => setRows((current) => current.filter((entry) => entry.id !== row.id))}>Remove claim</button>}
        </div>
      </fieldset>)}
      <button type="button" onClick={() => setRows((current) => [...current, emptyClaim(crypto.randomUUID())])}>Add claim</button>
      {hasStudies && <label className="ci-confirm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        I confirm these studies are approved evidence for their respective claims.</label>}
    </div>
    <label className="ci-field">Paste claims, one per line
      <textarea value={pasted} onChange={(event) => setPasted(event.target.value)} rows={7} placeholder="Mouthwatering Mangos™ made with our tailored vacuum-cold process" /></label>
    <div className="ci-csv">
      <button type="button" onClick={() => fileInput.current?.click()}><Upload aria-hidden="true" /> Upload CSV</button>
      <span>{csvName || "Columns: product, claim_text, path, claim_type, approved_date, legacy_notes, approved_channels (separate channels with ;), variety"}</span>
      <input ref={fileInput} type="file" accept=".csv,text/csv" hidden onChange={async (event) => {
        const file = event.target.files?.[0]; event.target.value = "";
        if (!file) return;
        if (file.size > 500_000) { setResult({ ok: false, text: "The CSV is too large (500 KB maximum)." }); return; }
        setCsv(await file.text()); setCsvName(file.name);
      }} />
    </div>
    </fieldset>
    <p className="ci-preview">If approved channels are omitted, a new review is required before using the claim in a channel.</p>
    <p className="ci-preview"><strong>{count}</strong> claim{count === 1 ? "" : "s"} ready to import{parsed.errors.length > 0 && <em> · {parsed.errors.length} row{parsed.errors.length === 1 ? "" : "s"} skipped</em>}</p>
    {parsed.errors.length > 0 && <ul className="ci-errors">{parsed.errors.slice(0, 4).map((error) => <li key={error}>{error}</li>)}</ul>}
    {parsed.conflictingDuplicate && <p className="ci-errors">Remove duplicate bulk claims with approval metadata so their channels and notes are not lost.</p>}
    {manual.errors.length > 0 && <ul className="ci-errors">{manual.errors.map((error) => <li key={error}>{error}</li>)}</ul>}
    {result && <p className={result.ok ? "ci-result" : "ci-result ci-fail"} role="status">{result.text}</p>}
    <footer><button type="button" onClick={onClose} disabled={busy}>Close</button>
      <button type="button" className="ci-submit" disabled={busy || !count || count > 500 || manual.errors.length > 0 || parsed.conflictingDuplicate || (hasStudies && !confirmed)} onClick={() => void submit()}>{busy ? "Importing…" : `Import ${count} claim${count === 1 ? "" : "s"}`}</button></footer>
  </section></div>;
}
