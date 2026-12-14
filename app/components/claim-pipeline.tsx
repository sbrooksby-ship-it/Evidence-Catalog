"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, RefreshCw, X } from "lucide-react";
import ReviewWorkspace, { type ReviewDetail } from "./review-workspace";

type Item = { id: string; package_id: string; item_code: string; path_type: "Path A" | "Path C"; assigned_team: "R&D" | "Compliance"; proposed_copy: string; status: string; stage_entered_at: string };
type Package = { id: string; package_code: string; sku: string; submitter_name: string };
type Data = { items: Item[]; packages: Package[]; teams: string[]; pendingSync: Array<{ claim_item_id: string | null; package_id: string; failed: boolean }>; nextOffset: number | null };
type Props = { headers: () => Promise<Record<string, string>>; onClose: () => void };
const columns = [["draft", "Draft"], ["rd_review", "In R&D Review"], ["compliance_review", "In Compliance Review"], ["revisions_requested", "Revisions Requested"], ["approved", "Approved & Locked"]] as const;

function age(since: string, now: number): { text: string; color: string } {
  const elapsed = Math.max(0, now - Date.parse(since));
  if (!Number.isFinite(elapsed)) return { text: "Time unavailable", color: "" };
  const hours = Math.floor(elapsed / 3_600_000);
  return { text: `${Math.floor(hours / 24)}d ${hours % 24}h`, color: elapsed > 5 * 86_400_000 ? "is-red" : elapsed > 3 * 86_400_000 ? "is-amber" : "" };
}
async function responseJson(response: Response): Promise<unknown> {
  const data: unknown = await response.json();
  if (!response.ok) throw new Error(data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : "The pipeline request failed.");
  return data;
}

export default function ClaimPipeline({ headers, onClose }: Props) {
  const [data, setData] = useState<Data | null>(null);
  const [detail, setDetail] = useState<ReviewDetail | null>(null);
  const [packageFilter, setPackageFilter] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);
  const [scope, setScope] = useState<"mine" | "all">("all");
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);

  async function load(offset = 0, selectedScope = scope) {
    const request = ++listRequest.current;
    try {
      const incoming = await responseJson(await fetch(`/api/claim-pipeline?offset=${offset}&scope=${selectedScope}`, { headers: await headers() })) as Data;
      if (request !== listRequest.current) return;
      setData((previous) => offset && previous ? { ...incoming, items: [...previous.items, ...incoming.items], packages: [...previous.packages, ...incoming.packages.filter((entry) => !previous.packages.some((item) => item.id === entry.id))] } : incoming);
      setError("");
    } catch (reason) { if (request === listRequest.current) setError(reason instanceof Error ? reason.message : "Could not load the pipeline."); }
  }
  async function open(id: string) {
    const request = ++detailRequest.current;
    try {
      const incoming = await responseJson(await fetch(`/api/claim-pipeline?id=${encodeURIComponent(id)}`, { headers: await headers() })) as ReviewDetail;
      if (request === detailRequest.current) { setDetail(incoming); setError(""); return true; }
      return false;
    } catch (reason) { if (request === detailRequest.current) setError(reason instanceof Error ? reason.message : "Could not load this item."); return false; }
  }
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function action(kind: "review" | "resubmit", payload: Record<string, string>) {
    if (!detail) throw new Error("The item is no longer available.");
    setBusy(true);
    try {
      const url = kind === "review"
        ? `/api/claim-review?${new URLSearchParams({ itemCode: detail.item.item_code, token: detail.item.review_token || "" })}`
        : `/api/claim-pipeline?id=${encodeURIComponent(detail.item.id)}`;
      await responseJson(await fetch(url, { method: "POST", headers: await headers(), body: JSON.stringify({ ...payload, expected_stage: detail.item.stage_entered_at }) }));
      const [, refreshed] = await Promise.all([load(), open(detail.item.id)]);
      if (!refreshed) { setDetail(null); setError("Changes saved, but the updated dossier could not be loaded. Refresh before continuing."); }
    } finally { setBusy(false); }
  }
  const visible = data?.items.filter((item) => !packageFilter || item.package_id === packageFilter) ?? [];
  const displayColumns: Array<readonly [string, string]> = rejected ? [...columns, ["rejected", "Rejected"]] : [...columns];
  return <section className="cp-panel">
    <header className="cp-header"><div><p className="cp-eyebrow">CLAIMS PORTAL <span>/</span> WORKFLOW</p><h2>Claim Pipeline<span>.</span></h2><p>From first look to final sign-off, all in one place.</p></div>
      <div className="cp-header-actions">{data?.teams.includes("Admin") && <div className="cp-segment" aria-label="Claim visibility">{(["mine", "all"] as const).map((value) => <button key={value} type="button" aria-pressed={scope === value} onClick={() => { setScope(value); setPackageFilter(null); setDetail(null); setData(null); void load(0, value); }}>{value === "mine" ? "My Claims" : "All Claims"}</button>)}</div>}
        <button type="button" className="cp-button" onClick={() => void load()}><RefreshCw size={15} /> Refresh</button><button type="button" className="cp-button" onClick={onClose}><X size={15} /> Close</button></div></header>
    <div className="cp-controls"><div className="cp-controls-left"><label className="cp-check"><input type="checkbox" checked={rejected} onChange={(event) => setRejected(event.target.checked)} /> Show rejected</label>
      {packageFilter && <button className="cp-filter" type="button" onClick={() => setPackageFilter(null)}>Clear package filter <X size={13} /></button>}</div>
      {Boolean(data?.pendingSync.length) && <span className="cp-sync-pill" role="status"><i /> {data?.pendingSync.some((job) => job.failed) ? "Sync retrying" : "Sync pending"}</span>}</div>
    {error && !detail && <p role="alert" className="cp-error">{error}</p>}
    {!data && !error && <p className="cp-loading">Loading pipeline…</p>}
    <div className="cp-board">{displayColumns.map(([status, title]) => { const items = visible.filter((item) => item.status === status); return <section className={`cp-column cp-stage-${status}`} key={status}>
      <h3><span><i /> {title}</span><b>{items.length}</b></h3>
      {items.map((item) => { const pkg = data?.packages.find((entry) => entry.id === item.package_id); const elapsed = age(item.stage_entered_at, now); const pending = data?.pendingSync.some((job) => job.claim_item_id === item.id || job.package_id === item.package_id);
        return <article className="cp-card" key={item.id}><button type="button" className="cp-card-open" onClick={() => void open(item.id)}>
          <span className="cp-card-top"><strong>{item.item_code}</strong><span className={`cp-path ${item.path_type === "Path A" ? "is-a" : "is-c"}`}>{item.path_type}</span><span className={`cp-age ${elapsed.color}`}>{elapsed.text}</span></span>
          <span className="cp-preview">{item.proposed_copy}</span><span className="cp-sku">{pkg?.sku ?? "SKU unavailable"}</span><span className="cp-submitter">Submitted by <strong>{pkg?.submitter_name ?? "Unknown"}</strong></span></button>
          <div className="cp-card-footer"><button type="button" className="cp-package-link" onClick={() => setPackageFilter(item.package_id)}>{pkg?.package_code ?? "Package"} <ArrowRight size={12} /></button><span className={`cp-sync ${pending ? "is-pending" : ""}`}><i /> {pending ? "Sync pending" : "Synced"}</span></div></article>;
      })}</section>; })}</div>
    {data?.nextOffset !== null && data?.nextOffset !== undefined && <button className="cp-button" type="button" onClick={() => void load(data.nextOffset ?? 0)}>Load more</button>}
    {detail && <ReviewWorkspace data={detail} busy={busy} error={error} onBack={() => { ++detailRequest.current; setDetail(null); setError(""); }} onSibling={(id) => void open(id)}
      onDecision={detail.item.review_token ? (decision, copy, notes, requestId) => action("review", { decision, revised_copy: copy, feedback_notes: notes, request_id: requestId }) : undefined}
      onResubmit={detail.canResubmit ? (copy, notes, requestId) => action("resubmit", { proposed_copy: copy, notes, request_id: requestId }) : undefined} />}
  </section>;
}
