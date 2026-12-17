"use client";

import { useEffect, useRef, useState } from "react";
import { parseNutritionFacts, type NutritionFacts } from "../../conventional-food";

type LabelRow = { variety: string; status: "synced" | "manual" | "missing"; facts?: NutritionFacts; raw_label?: string; source_url?: string; sync_error?: string };
type Fields = { raw: string; source: string; serving: string; ingredients: string; calories: string; fat: string; sugars: string; added: string; fiber: string; protein: string; dv: string };
const empty: Fields = { raw: "", source: "", serving: "", ingredients: "", calories: "", fat: "", sugars: "", added: "", fiber: "", protein: "", dv: "" };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const numberText = (value: number | null | undefined) => value === null || value === undefined ? "" : String(value);

function fieldsFor(row: LabelRow | undefined): Fields {
  const facts = row?.facts;
  return { raw: row?.raw_label ?? "", source: row?.source_url ?? "", serving: facts?.serving_size ?? "",
    ingredients: facts?.ingredients?.join(", ") ?? "", calories: numberText(facts?.calories), fat: numberText(facts?.total_fat_g),
    sugars: numberText(facts?.total_sugars_g), added: numberText(facts?.added_sugars_g), fiber: numberText(facts?.dietary_fiber_g),
    protein: numberText(facts?.protein_g), dv: Object.entries(facts?.dv ?? {}).map(([name, value]) => `${name}: ${value}`).join("\n") };
}

export default function GuiltlessLabelEditor({ onClose, headers, initialVariety }: { onClose: () => void; headers: () => Promise<Record<string, string>>; initialVariety: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<LabelRow[]>([]);
  const [variety, setVariety] = useState("");
  const [fields, setFields] = useState<Fields>(empty);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    void (async () => {
      try {
        const response = await fetch("/api/guiltless-labels", { headers: await headers() });
        const data: unknown = await response.json();
        if (!response.ok || !isRecord(data) || !Array.isArray(data.varieties)) {
          throw new Error(isRecord(data) && typeof data.error === "string" ? data.error : "Could not load labels.");
        }
        const loaded: LabelRow[] = data.varieties.map((item: unknown) => {
          if (!isRecord(item) || typeof item.variety !== "string"
            || (item.status !== "synced" && item.status !== "manual" && item.status !== "missing")) throw new Error("Label data is invalid.");
          const facts = parseNutritionFacts(item.facts, item.variety);
          return { variety: item.variety, status: item.status, ...(facts ? { facts } : {}),
            ...(typeof item.raw_label === "string" ? { raw_label: item.raw_label } : {}),
            ...(typeof item.source_url === "string" ? { source_url: item.source_url } : {}),
            ...(typeof item.sync_error === "string" ? { sync_error: item.sync_error } : {}) };
        });
        if (active) {
          const first = loaded.find((row) => row.variety === initialVariety);
          if (!first) throw new Error("The selected variety is no longer available. Try the lookup again.");
          setRows([first]); setVariety(first.variety); setFields(fieldsFor(first));
        }
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : "Could not load labels.");
      } finally { if (active) setBusy(false); }
    })();
    return () => { active = false; };
  }, [headers, initialVariety]);

  const row = rows.find((item) => item.variety === variety);
  const update = (key: keyof Fields, value: string) => setFields((current) => ({ ...current, [key]: value }));
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setError(""); setMessage("");
    try {
      const number = (value: string): number | null => {
        if (!value.trim()) return null;
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed < 0) throw new Error("Nutrient values must be nonnegative numbers.");
        return parsed;
      };
      const dv: Record<string, number> = {};
      for (const line of fields.dv.split(/\r?\n/).filter((value) => value.trim())) {
        const match = line.match(/^\s*([a-z][a-z0-9 -]{0,60})\s*:\s*(\d+(?:\.\d+)?)\s*%?\s*$/i);
        if (!match) throw new Error("Daily values must be one per line, like dietary fiber: 23.");
        dv[match[1].trim().toLowerCase()] = Number(match[2]);
      }
      const facts = { ...row?.facts, serving_size: fields.serving.trim(), ingredients: fields.ingredients.split(",").map((item) => item.trim()).filter(Boolean),
        calories: number(fields.calories), total_fat_g: number(fields.fat), total_sugars_g: number(fields.sugars),
        added_sugars_g: number(fields.added), dietary_fiber_g: number(fields.fiber), protein_g: number(fields.protein), dv };
      setBusy(true);
      const response = await fetch("/api/guiltless-labels", { method: "POST", headers: { "Content-Type": "application/json", ...await headers() },
        body: JSON.stringify({ variety, source_url: fields.source.trim(), raw_label: fields.raw, facts }) });
      const data: unknown = await response.json();
      if (!response.ok) throw new Error(isRecord(data) && typeof data.error === "string" ? data.error : "Could not save the label.");
      setRows((current) => current.map((item) => item.variety === variety
        ? { variety, status: "manual", facts: parseNutritionFacts(facts, variety) ?? undefined, raw_label: fields.raw, source_url: fields.source } : item));
      setMessage("Manual fallback saved. Confirm the label and applicable FDA conditions before use.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the label.");
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} className="gl-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }} aria-labelledby="gl-heading">
    <header><div><h2 id="gl-heading">Attach / Edit Label Facts</h2><p>Guiltless Snacks · Academic Studies and Admin</p></div>
      <button type="button" onClick={onClose} aria-label="Close label editor">×</button></header>
    <p>Live-synced labels are read-only. Add a manual fallback only when a live label is missing.</p>
    {error && <p className="gp-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <label>Variety<select value={variety} disabled={busy || !rows.length} onChange={(event) => {
      const next = rows.find((item) => item.variety === event.target.value);
      setVariety(event.target.value); setFields(fieldsFor(next)); setError(""); setMessage("");
    }}>{rows.map((item) => <option key={item.variety} value={item.variety}>{item.variety} · {item.status === "synced" ? "live label" : item.status === "manual" ? "manual fallback" : "missing label"}</option>)}</select></label>
    {row?.sync_error && <p className="gp-error" role="status">Last live sync failed: {row.sync_error}</p>}
    {row?.status === "synced" ? <p>This label is synced from the live site and cannot be edited.</p> : row && <form onSubmit={(event) => void save(event)}>
      <label>Paste Nutrition Facts and ingredient list<textarea required maxLength={20000} rows={5} value={fields.raw} onChange={(event) => update("raw", event.target.value)} /></label>
      <label>Or upload a text file<input type="file" accept=".txt,.md,text/plain,text/markdown" onChange={(event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        if (file.size > 20000) { setError("Label text files must be 20 KB or smaller."); return; }
        void file.text().then((text) => update("raw", text)).catch(() => setError("Could not read the file."));
      }} /></label>
      <p>Enter the values exactly as printed. Leave unlisted values blank.</p>
      <label>Official label URL (optional)<input type="url" value={fields.source} onChange={(event) => update("source", event.target.value)} /></label>
      <label>Serving size<input required maxLength={120} value={fields.serving} onChange={(event) => update("serving", event.target.value)} /></label>
      <label>Ingredients, separated by commas<input required value={fields.ingredients} onChange={(event) => update("ingredients", event.target.value)} /></label>
      <div className="gl-nutrients">{([
        ["calories", "Calories"], ["fat", "Total fat (g)"], ["sugars", "Total sugars (g)"], ["added", "Added sugars (g)"],
        ["fiber", "Dietary fiber (g)"], ["protein", "Protein (g)"],
      ] as const).map(([key, title]) => <label key={key}>{title}<input type="number" min="0" step="any" value={fields[key]} onChange={(event) => update(key, event.target.value)} /></label>)}</div>
      <label>Daily values, one per line (e.g. dietary fiber: 23)<textarea rows={3} value={fields.dv} onChange={(event) => update("dv", event.target.value)} /></label>
      <footer><button type="submit" disabled={busy}>{busy ? "Saving…" : "Save manual fallback"}</button></footer>
    </form>}
  </dialog>;
}
