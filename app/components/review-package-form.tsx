"use client";

import { useEffect, useRef, useState } from "react";
import type { DiscussionVariation, DualTrack } from "./dossier-utils";
import { REVIEW_CHANNELS, hasProductIdentity, prohibitedCopyTerms } from "../../compliance-policy";
import { labelSupportsNutrientClaim } from "../../conventional-food";
import { isConventionalFood } from "../../product-registry";

type Props = {
  submissionId: string;
  claim: string;
  track: DualTrack | null;
  product?: string | null;
  discussionVariations: DiscussionVariation[];
  headers: () => Promise<Record<string, string>>;
  defaultName?: string;
  defaultDepartment?: string;
};

type Screening = { path: "A" | "C"; copy: string; verdict: "related" | "new_search"; explanation: string };

function parseScreening(value: unknown): Screening[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const entry: Record<string, unknown> = Object.fromEntries(Object.entries(item));
    if ((entry.path !== "A" && entry.path !== "C") || typeof entry.copy !== "string"
      || (entry.verdict !== "related" && entry.verdict !== "new_search") || typeof entry.explanation !== "string") return [];
    return [{ path: entry.path, copy: entry.copy, verdict: entry.verdict, explanation: entry.explanation }];
  });
}

export default function ReviewPackageForm({ submissionId, claim, track, product = null, discussionVariations, headers, defaultName = "", defaultDepartment = "" }: Props) {
  const allOptions = [
    ...(track?.path_c_status !== "copy_unavailable" && track?.path_c
      && !/^Product label facts could not be verified\./.test(track.path_c.copy) ? [track.path_c, ...(track.path_c_alternatives ?? [])] : [])
      .map((option) => ({ path: "C" as const, copy: option.copy })),
    { path: isConventionalFood(product) && labelSupportsNutrientClaim(track?.path_a.copy || claim, track?.conventional_nutrition?.facts ?? null) ? "C" as const : "A" as const, copy: track?.path_a.copy || claim },
    ...discussionVariations,
  ].filter((option, index, all) => all.findIndex((other) => other.path === option.path && other.copy === option.copy) === index);
  const options = allOptions.filter((option) => option.path !== "C" || (!prohibitedCopyTerms(option.copy, product).length && hasProductIdentity(option.copy, product)));
  const withheldOptions = allOptions.length - options.length;
  const optionKey = (option: DiscussionVariation) => JSON.stringify([option.path, option.copy]);
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState(defaultName);
  const [department, setDepartment] = useState(defaultDepartment);
  const [channels, setChannels] = useState<string[]>([]);
  useEffect(() => { setName((current) => current || defaultName); }, [defaultName]);
  useEffect(() => { setDepartment((current) => current || defaultDepartment); }, [defaultDepartment]);
  const [rawInput, setRawInput] = useState("");
  const [additionalC, setAdditionalC] = useState("");
  const [additionalA, setAdditionalA] = useState("");
  const [screening, setScreening] = useState<Screening[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const requestId = useRef<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const variations = [
      ...options.filter((option) => selected.includes(optionKey(option))),
      ...additionalC.split("\n").map((copy) => copy.trim()).filter(Boolean).map((copy) => ({ path: "C" as const, copy })),
      ...additionalA.split("\n").map((copy) => copy.trim()).filter(Boolean).map((copy) => ({ path: "A" as const, copy })),
    ];
    if (!variations.length || variations.length > 10 || variations.some((variation) => variation.copy.length > 500)) {
      setMessage("Select or enter 1–10 variations, each up to 500 characters.");
      return;
    }
    if (!channels.length) { setMessage("Select at least one channel."); return; }
    const channel = REVIEW_CHANNELS.filter((item) => channels.includes(item)).join(", ");
    setBusy(true);
    setMessage("");
    setScreening([]);
    let sent = false;
    try {
      const auth = await headers();
      sent = true;
      requestId.current ??= crypto.randomUUID();
      const response = await fetch("/api/review-package", {
        method: "POST", headers: auth,
        body: JSON.stringify({ requestId: requestId.current, submissionId, name, department, channel, rawInput, variations }),
      });
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new Error("Unreadable response. Check the sheet before retrying to avoid duplicates."); }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Unreadable response. Check the sheet before retrying.");
      const result = payload as { error?: unknown; screening?: unknown; packageCode?: unknown };
      setScreening(parseScreening(result.screening));
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Submission failed. Check the sheet before retrying.");
      setSubmitted(true);
      setMessage(`${typeof result.packageCode === "string" ? result.packageCode : "Review package"} created as a draft. Sheet synchronization and admin routing are pending.`);
    } catch (error) {
      setMessage(error instanceof TypeError && sent ? "Connection lost. Check the sheet before retrying to avoid duplicates."
        : error instanceof Error ? error.message : "Could not send the review package.");
    } finally {
      setBusy(false);
    }
  }

  return <form className="fd-review-package" onSubmit={submit}>
    <h4>Send to Review Package</h4>
    <p>Choose the potential claim you want reviewed. Ivy checks each selection against this dossier and leaves any gaps as notes for reviewers. This is not approval.</p>
    {isConventionalFood(product) && <p>At submission, Ivy assigns each claim to Path C for identity or label-threshold content, or Path A for physiological or unverified nutrient claims. An admin routes the resulting drafts.</p>}
    {withheldOptions > 0 && <p role="status">{withheldOptions} saved or suggested Path C {withheldOptions === 1 ? "option needs" : "options need"} revision under the current compliance wording rules.</p>}
    {track?.path_c_status === "label_unavailable" && <p role="status">Label facts could not be verified. Confirm the current label before using any copy.</p>}
    <fieldset disabled={busy || submitted}>
      <legend>Choose copy for this package</legend>
      {(["C", "A"] as const).map((path) => {
        const pathOptions = options.filter((option) => option.path === path);
        const selectedCount = pathOptions.filter((option) => selected.includes(optionKey(option))).length;
        return <details className={`fd-review-group is-path-${path.toLowerCase()}`} key={path} open={path === "C"}>
          <summary><span><strong>Path {path}</strong> · {path === "C" ? isConventionalFood(product) ? "Identity or label-based" : "General wellness" : "Targeted claim"}</span>
            <span>{pathOptions.length} {pathOptions.length === 1 ? "option" : "options"} · {selectedCount} selected</span></summary>
          <div className="fd-review-options">
            {pathOptions.length === 0 && <p>No generated copy is available for this path.</p>}
            {pathOptions.map((option) => <label className="fd-review-choice" key={optionKey(option)}>
              <input type="checkbox" checked={selected.includes(optionKey(option))} onChange={(event) => {
                const key = optionKey(option);
                const checked = event.target.checked;
                setSelected((previous) => checked ? [...previous, key] : previous.filter((value) => value !== key));
              }} />
              <span>{option.copy}</span>
            </label>)}
          </div>
        </details>;
      })}
      <details className="fd-review-extra">
        <summary>Paste additional variations</summary>
        <label className="fd-field"><span className="fd-field-label">Additional Path C variations — one per line</span>
          <textarea value={additionalC} onChange={(event) => setAdditionalC(event.target.value)} maxLength={5000} placeholder="Paste general wellness variations from the discussion" /></label>
        <label className="fd-field"><span className="fd-field-label">Additional Path A variations — one per line</span>
          <textarea value={additionalA} onChange={(event) => setAdditionalA(event.target.value)} maxLength={5000} placeholder="Paste targeted claim variations from the discussion" /></label>
      </details>
      <div className="fd-review-fields">
        <label className="fd-field"><span className="fd-field-label">Submitter name</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength={150} required /></label>
        <label className="fd-field"><span className="fd-field-label">Department</span><input value={department} onChange={(event) => setDepartment(event.target.value)} maxLength={150} required /></label>
        <fieldset className="fd-field fd-channel-group"><legend className="fd-field-label">Channels (select one or more)</legend>
          <div className="fd-channel-pills">{REVIEW_CHANNELS.map((item) => <label key={item} className={channels.includes(item) ? "is-on" : ""}>
            <input type="checkbox" checked={channels.includes(item)} onChange={(event) => setChannels((previous) => event.target.checked ? [...previous, item] : previous.filter((value) => value !== item))} />{item}
          </label>)}</div></fieldset>
      </div>
      <label className="fd-field"><span className="fd-field-label">Original submission theme (optional)</span>
        <textarea value={rawInput} onChange={(event) => setRawInput(event.target.value)} maxLength={3000} placeholder="The original idea is not saved with this dossier; add it here if available." /></label>
      <button className="fd-find-studies" type="submit">{busy ? "Checking and sending…" : "Send to Review Package"}</button>
    </fieldset>
    {message && <p role="status">{message}</p>}
    {screening.length > 0 && <ul>{screening.map((item, index) => <li key={index}><strong>Path {item.path}: {item.copy}</strong> — {item.verdict === "new_search" ? "Flagged for reviewers: new search or different path may be needed. " : "Within dossier scope; review required. "}{item.explanation}</li>)}</ul>}
    {submitted && <button type="button" onClick={() => { requestId.current = null; setSubmitted(false); setSelected([]); setAdditionalC(""); setAdditionalA(""); setScreening([]); setMessage(""); }}>Start another package</button>}
  </form>;
}
