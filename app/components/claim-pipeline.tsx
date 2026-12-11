"use client";

import { useEffect, useRef, useState } from "react";
import PrintDossier from "./print-dossier";

type Item = { id: string; package_id: string; item_code: string; path_type: "Path A" | "Path C";
  assigned_team: "R&D" | "Compliance"; proposed_copy: string; status: string; stage_entered_at: string };
type Package = { id: string; package_code: string; sku: string; submitter_name: string };
type Event = { created_at: string; decision?: string; reviewer_role?: string; reviewer_email?: string;
  proposed_copy?: string; revised_copy?: string | null; feedback_notes?: string; actor_email?: string; previous_copy?: string; notes?: string };
type Detail = { item: Item & { review_token?: string }; package: Package & { channel: string; created_at: string; google_doc_url: string | null; original_marketing_input: string; dossier_snapshot: unknown };
  reviews: Event[]; revisions: Event[]; siblings: Item[]; canResubmit: boolean };
type Data = { items: Item[]; packages: Package[]; teams: string[]; pendingSync: Array<{ claim_item_id: string | null; package_id: string; failed: boolean }>; nextOffset: number | null };
type Props = { headers: () => Promise<Record<string, string>>; onClose: () => void };

const columns = [
  ["draft", "Draft"], ["rd_review", "In R&D Review"], ["compliance_review", "In Compliance Review"],
  ["revisions_requested", "Revisions Requested"], ["approved", "Approved & Locked"],
] as const;

function age(since: string, now: number): { text: string; color: string } {
  const elapsed = Math.max(0, now - Date.parse(since));
  if (!Number.isFinite(elapsed)) return { text: "Time unavailable", color: "" };
  const hours = Math.floor(elapsed / 3_600_000);
  return { text: `${Math.floor(hours / 24)}d ${hours % 24}h`, color: elapsed > 5 * 86_400_000 ? "is-red" : elapsed > 3 * 86_400_000 ? "is-amber" : "" };
}

function googleDocLink(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "docs.google.com" ? url.toString() : null;
  } catch { return null; }
}

async function responseJson(response: Response): Promise<unknown> {
  const data: unknown = await response.json();
  if (!response.ok) {
    const message = data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : "The pipeline request failed.";
    throw new Error(message);
  }
  return data;
}

export default function ClaimPipeline({ headers, onClose }: Props) {
  const [data, setData] = useState<Data | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [packageFilter, setPackageFilter] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);
  const [scope, setScope] = useState<"mine" | "all">("all");
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState("");
  const [copy, setCopy] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const revisionRequest = useRef<string | null>(null);
  const listRequest = useRef(0);

  async function load(offset = 0, selectedScope = scope) {
    const request = ++listRequest.current;
    try {
      const response = await fetch(`/api/claim-pipeline?offset=${offset}&scope=${selectedScope}`, { headers: await headers() });
      const incoming = await responseJson(response) as Data;
      if (request !== listRequest.current) return;
      setData((previous) => offset && previous ? { ...incoming, items: [...previous.items, ...incoming.items],
        packages: [...previous.packages, ...incoming.packages.filter((entry) => !previous.packages.some((item) => item.id === entry.id))] } : incoming);
      setError("");
    } catch (reason) {
      if (request === listRequest.current) setError(reason instanceof Error ? reason.message : "Could not load the pipeline.");
    }
  }

  async function open(id: string) {
    try {
      const response = await fetch(`/api/claim-pipeline?id=${encodeURIComponent(id)}`, { headers: await headers() });
      const incoming = await responseJson(response) as Detail;
      setDetail(incoming);
      setCopy(incoming.item.proposed_copy);
      setNotes("");
      revisionRequest.current = null;
      setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load this item."); }
  }

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
    // The parent provides a stable authentication helper.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function resubmit() {
    if (!detail) return;
    setBusy(true);
    try {
      revisionRequest.current ??= crypto.randomUUID();
      const response = await fetch(`/api/claim-pipeline?id=${encodeURIComponent(detail.item.id)}`, {
        method: "POST", headers: await headers(),
        body: JSON.stringify({ request_id: revisionRequest.current, proposed_copy: copy, notes, expected_stage: detail.item.stage_entered_at }),
      });
      await responseJson(response);
      revisionRequest.current = null;
      await Promise.all([load(), open(detail.item.id)]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not resubmit the revision."); }
    finally { setBusy(false); }
  }

  const visible = data?.items.filter((item) => !packageFilter || item.package_id === packageFilter) ?? [];
  const displayColumns: Array<readonly [string, string]> = rejected ? [...columns, ["rejected", "Rejected"]] : [...columns];
  const timeline = detail ? [
    ...detail.reviews.map((event) => ({ time: event.created_at, text: `${event.reviewer_role} (${event.reviewer_email}): ${event.decision}`,
      copy: event.revised_copy, notes: event.feedback_notes })),
    ...detail.revisions.map((event) => ({ time: event.created_at, text: `${event.actor_email} resubmitted`,
      copy: event.revised_copy, notes: event.notes })),
  ].sort((a, b) => Date.parse(a.time) - Date.parse(b.time)) : [];
  const documentUrl = detail && googleDocLink(detail.package.google_doc_url);

  return <section className="cp-panel">
    <header className="cp-header"><div><h2>Claim Pipeline</h2><p>Each selected Path A or Path C option is tracked separately.</p></div>
      <div>{data?.teams.includes("Admin") && <label>Visibility <select value={scope} onChange={(event) => {
        const next = event.target.value === "mine" ? "mine" : "all";
        setScope(next); setPackageFilter(null); setDetail(null); setData(null); void load(0, next);
      }}><option value="mine">My Claims</option><option value="all">All Claims</option></select></label>}{" "}
        <button type="button" onClick={() => void load()}>Refresh</button> <button type="button" onClick={onClose}>Close</button></div></header>
    <div className="cp-controls"><label><input type="checkbox" checked={rejected} onChange={(event) => setRejected(event.target.checked)} /> Show rejected</label>
      {packageFilter && <button type="button" onClick={() => setPackageFilter(null)}>Show all packages</button>}
      {data?.pendingSync.some((job) => job.failed) && <span role="status">Some sheet or knowledge syncs failed and will retry.</span>}
      {data && data.pendingSync.length > 0 && !data.pendingSync.some((job) => job.failed) && <span role="status">Synchronization pending.</span>}
    </div>
    {error && <p role="alert" className="cp-error">{error}</p>}
    {!data && !error && <p>Loading pipeline…</p>}
    <div className="cp-board">{displayColumns.map(([status, title]) => <section className="cp-column" key={status}>
      <h3>{title} <span>{visible.filter((item) => item.status === status).length}</span></h3>
      {visible.filter((item) => item.status === status).map((item) => {
        const pkg = data?.packages.find((entry) => entry.id === item.package_id);
        const elapsed = age(item.stage_entered_at, now);
        const pending = data?.pendingSync.some((job) => job.claim_item_id === item.id || job.package_id === item.package_id);
        return <article className="cp-card" key={item.id}>
          <button type="button" className="cp-card-open" onClick={() => void open(item.id)}><strong>{item.item_code}</strong>
            <span>{item.path_type} · {pkg?.sku ?? "SKU unavailable"}</span><span>{pkg?.submitter_name ?? "Submitter unavailable"}</span>
            <span className={elapsed.color}>{elapsed.text} in {item.assigned_team}</span></button>
          <button type="button" className="cp-package-link" onClick={() => setPackageFilter(item.package_id)}>{pkg?.package_code ?? "Package"}</button>
          {pending && <small>Sync pending</small>}
        </article>;
      })}
    </section>)}</div>
    {data?.nextOffset !== null && data?.nextOffset !== undefined && <button type="button" onClick={() => void load(data.nextOffset ?? 0)}>Load more</button>}
    {detail && <div className="cp-overlay" role="presentation" onClick={() => setDetail(null)}>
      <aside className="cp-drawer" role="dialog" aria-modal="true" aria-label={`Dossier ${detail.item.item_code}`} onClick={(event) => event.stopPropagation()}>
        <button type="button" onClick={() => setDetail(null)}>Close</button>
        <button type="button" onClick={() => window.print()}>Export / Print Dossier</button>
        <PrintDossier data={detail} />
        {error && <p role="alert" className="cp-error">{error}</p>}
        <h2>{detail.item.item_code}</h2><p>{detail.package.package_code} · {detail.package.sku} · {detail.item.path_type}</p>
        <h3>Current copy</h3><p>{detail.item.proposed_copy}</p>
        <p>Assigned: {detail.item.assigned_team} · {detail.item.status.replaceAll("_", " ")}</p>
        <h3>Original marketing input</h3><p>{detail.package.original_marketing_input || "Not available."}</p>
        <details><summary>Evidence dossier snapshot</summary><pre className="cp-snapshot">{JSON.stringify(detail.package.dossier_snapshot, null, 2)}</pre></details>
        {detail.item.review_token && <p><a href={`/review/${encodeURIComponent(detail.item.item_code)}?token=${encodeURIComponent(detail.item.review_token)}`}>Open reviewer page</a></p>}
        {documentUrl && <p><a href={documentUrl} target="_blank" rel="noreferrer">Open Google Doc</a></p>}
        <h3>Sibling items</h3><ul>{detail.siblings.map((item) => <li key={item.id}><button type="button" onClick={() => void open(item.id)}>{item.item_code}</button> · {item.status.replaceAll("_", " ")}</li>)}</ul>
        <h3>Discussion history</h3>
        {timeline.length ? <ol>{timeline.map((event, index) => <li key={`${event.time}-${index}`}><strong>{event.text}</strong><br /><small>{new Date(event.time).toLocaleString()}</small>
          {event.copy && <p>Suggested copy: {event.copy}</p>}{event.notes && <p>{event.notes}</p>}</li>)}</ol> : <p>No review feedback yet.</p>}
        {detail.item.status === "revisions_requested" && detail.canResubmit && <section>
          <h3>Resubmit to {detail.item.assigned_team}</h3>
          <label>Revised copy<textarea value={copy} maxLength={500} onChange={(event) => setCopy(event.target.value)} /></label>
          <label>Notes<textarea value={notes} maxLength={5000} onChange={(event) => setNotes(event.target.value)} /></label>
          <button type="button" disabled={busy || !copy.trim()} onClick={() => void resubmit()}>Resubmit revision</button>
        </section>}
      </aside>
    </div>}
  </section>;
}
