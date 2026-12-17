"use client";

import { useMemo, useRef, useState } from "react";
import { Upload, X } from "lucide-react";
import {
  dedupeImportClaims, IMPORT_PATHS, IMPORT_PRODUCT_LINES, IMPORT_VARIETIES, importSummary, parseCsvClaims, parsePastedClaims,
} from "../../claim-import";

export default function ClaimImport({ getHeaders, onClose }: { getHeaders: () => Promise<Record<string, string>>; onClose: () => void }) {
  const [productLine, setProductLine] = useState<string>("Guiltless Snacks");
  const [variety, setVariety] = useState("All");
  const [path, setPath] = useState("Path C");
  const [pasted, setPasted] = useState("");
  const [csv, setCsv] = useState("");
  const [csvName, setCsvName] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const defaults = { productLine, variety: productLine === "Guiltless Snacks" ? variety : "All", path };
  const parsed = useMemo(() => {
    const a = parsePastedClaims(pasted, defaults);
    const b = parseCsvClaims(csv, defaults);
    return { claims: dedupeImportClaims([...a.claims, ...b.claims]), errors: [...a.errors, ...b.errors] };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pasted, csv, productLine, variety, path]);

  async function submit() {
    setBusy(true); setResult(null);
    try {
      const response = await fetch("/api/claim-import", { method: "POST", headers: await getHeaders(), body: JSON.stringify({ claims: parsed.claims }) });
      const body: unknown = await response.json().catch(() => null);
      const data = body && typeof body === "object" ? body as { imported?: unknown; duplicates?: unknown; error?: unknown } : {};
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "The import failed.");
      const duplicates = typeof data.duplicates === "number" ? data.duplicates : 0;
      setResult({ ok: true, text: importSummary(typeof data.imported === "number" ? data.imported : 0, duplicates) });
      setPasted(""); setCsv(""); setCsvName("");
    } catch (error) {
      setResult({ ok: false, text: error instanceof Error ? error.message : "The import failed." });
    } finally { setBusy(false); }
  }

  return <div className="ci-overlay" role="presentation"><section className="ci-modal" role="dialog" aria-modal="true" aria-labelledby="ci-heading">
    <header><div><small>Admin · Claim Catalog</small><h2 id="ci-heading">Import approved claims</h2></div>
      <button type="button" className="rd-close-button" onClick={onClose} aria-label="Close importer"><X aria-hidden="true" /></button></header>
    <div className="ci-defaults">
      <label>Product line<select value={productLine} onChange={(event) => { setProductLine(event.target.value); setVariety("All"); }}>{IMPORT_PRODUCT_LINES.map((line) => <option key={line}>{line}</option>)}</select></label>
      {productLine === "Guiltless Snacks" && <label>Variety / Sub-SKU<select value={variety} onChange={(event) => setVariety(event.target.value)}>{IMPORT_VARIETIES.map((entry) => <option key={entry}>{entry}</option>)}</select></label>}
      <label>Path type<select value={path} onChange={(event) => setPath(event.target.value)}>{IMPORT_PATHS.map((entry) => <option key={entry}>{entry}</option>)}</select></label>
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
    <p className="ci-preview">If approved channels are omitted, a new review is required before using the claim in a channel.</p>
    <p className="ci-preview"><strong>{parsed.claims.length}</strong> claim{parsed.claims.length === 1 ? "" : "s"} ready to import{parsed.errors.length > 0 && <em> · {parsed.errors.length} row{parsed.errors.length === 1 ? "" : "s"} skipped</em>}</p>
    {parsed.errors.length > 0 && <ul className="ci-errors">{parsed.errors.slice(0, 4).map((error) => <li key={error}>{error}</li>)}</ul>}
    {result && <p className={result.ok ? "ci-result" : "ci-result ci-fail"} role="status">{result.text}</p>}
    <footer><button type="button" onClick={onClose}>Close</button>
      <button type="button" className="ci-submit" disabled={busy || !parsed.claims.length || parsed.claims.length > 500} onClick={() => void submit()}>{busy ? "Importing…" : `Import ${parsed.claims.length} claim${parsed.claims.length === 1 ? "" : "s"}`}</button></footer>
  </section></div>;
}
