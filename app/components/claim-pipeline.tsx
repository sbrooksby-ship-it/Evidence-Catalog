"use client";
import { teamLabel } from "./team-label";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Clock, Hourglass, Inbox, Lock, RefreshCw, Search, X } from "lucide-react";
import ReviewWorkspace, { type ReviewDetail } from "./review-workspace";
import SubmittedClaimsSidebar, { claimProgress } from "./submitted-claims-sidebar";

type Item = { id: string; package_id: string; item_code: string; path_type: "Path A" | "Path C"; assigned_team: "R&D" | "Compliance" | "IA" | "Submitter"; proposed_copy: string; status: string; stage_entered_at: string; created_at?: string; source?: string; is_new?: boolean };
type Team = "R&D" | "Compliance" | "IA";
type Package = { id: string; package_code: string; sku: string; submitter_name: string };
type Data = { items: Item[]; packages: Package[]; teams: string[]; pendingSync: Array<{ claim_item_id: string | null; package_id: string; failed: boolean }>; nextOffset: number | null };
type Props = { headers: () => Promise<Record<string, string>>; onClose: () => void; view: "board" | "queue"; initialItemId?: string };
type SharedClaim = { watching: true; item: Item; product: string };
const columns = [["draft", "Draft"], ["rd_review", "In Academic Studies Review"], ["compliance_review", "In Compliance Review"], ["ia_review", "In IA Review"], ["revisions_requested", "Revisions Requested"], ["approved", "Approved & Locked"]] as const;

function skuStyle(sku?: string): React.CSSProperties {
  let hash = 0;
  for (const char of sku ?? "") hash = (hash * 31 + char.charCodeAt(0)) % 360;
  const palettes = [
    { "--sku-bg": "var(--sky-soft)", "--sku-fg": "var(--secondary)", "--sku-accent": "var(--sky)" },
    { "--sku-bg": "var(--surface)", "--sku-fg": "var(--olive)", "--sku-accent": "var(--sage)" },
    { "--sku-bg": "var(--line-soft)", "--sku-fg": "var(--secondary)", "--sku-accent": "var(--charcoal)" },
  ];
  return palettes[hash % palettes.length] as React.CSSProperties;
}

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
function isSharedClaim(value: unknown): value is SharedClaim {
  if (!value || typeof value !== "object" || !("watching" in value) || value.watching !== true
    || !("product" in value) || typeof value.product !== "string" || !("item" in value)
    || !value.item || typeof value.item !== "object") return false;
  const item = value.item;
  return "id" in item && typeof item.id === "string" && "item_code" in item && typeof item.item_code === "string"
    && "proposed_copy" in item && typeof item.proposed_copy === "string" && "status" in item && typeof item.status === "string"
    && "path_type" in item && (item.path_type === "Path A" || item.path_type === "Path C");
}

export default function ClaimPipeline({ headers, onClose, view, initialItemId }: Props) {
  const [data, setData] = useState<Data | null>(null);
  const [detail, setDetail] = useState<ReviewDetail | null>(null);
  const [shared, setShared] = useState<SharedClaim | null>(null);
  const [packageFilter, setPackageFilter] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);
  const [scope, setScope] = useState<"mine" | "all">("all");
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"needs" | "flight" | "decided">("needs");
  const [pathFilter, setPathFilter] = useState<"all" | "Path A" | "Path C">("all");
  const [boardSearch, setBoardSearch] = useState("");
  const [boardProduct, setBoardProduct] = useState("all");
  const [boardSource, setBoardSource] = useState<"all" | "pipeline" | "legacy_approved">("all");
  const [columnLimit, setColumnLimit] = useState<Record<string, number>>({});
  const [sort, setSort] = useState<"oldest" | "newest">("oldest");
  const [search, setSearch] = useState("");
  const [routing, setRouting] = useState<string | null>(null);
  const [dragging, setDragging] = useState<Item | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mine, setMine] = useState<Data | null>(null);
  const [mineLoading, setMineLoading] = useState(false);
  const [mineError, setMineError] = useState("");
  const [located, setLocated] = useState<{ id: string; sequence: number } | null>(null);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const mineRequest = useRef(0);

  async function loadMine() {
    const request = ++mineRequest.current;
    setMineLoading(true);
    setMineError("");
    try {
      let offset = 0;
      let result: Data | null = null;
      for (;;) {
        const incoming = await responseJson(await fetch(`/api/claim-pipeline?offset=${offset}&scope=mine`, { headers: await headers() })) as Data;
        if (request !== mineRequest.current) return;
        if (result) {
          const previous: Data = result;
          result = { ...incoming, items: [...previous.items, ...incoming.items],
            packages: [...previous.packages, ...incoming.packages.filter((entry) => !previous.packages.some((pkg) => pkg.id === entry.id))],
            pendingSync: [...previous.pendingSync, ...incoming.pendingSync] };
        } else {
          result = incoming;
        }
        if (incoming.nextOffset === null) break;
        if (!Number.isInteger(incoming.nextOffset) || incoming.nextOffset <= offset) throw new Error("Invalid page returned for your submitted claims.");
        offset = incoming.nextOffset;
      }
      setMine(result);
    } catch (reason) {
      if (request === mineRequest.current) setMineError(reason instanceof Error ? reason.message : "Could not load your submitted claims.");
    } finally {
      if (request === mineRequest.current) setMineLoading(false);
    }
  }

  async function load(offset = 0, selectedScope = scope) {
    const request = ++listRequest.current;
    if (offset === 0 && view === "board") void loadMine();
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
      const incoming = await responseJson(await fetch(`/api/claim-pipeline?id=${encodeURIComponent(id)}`, { headers: await headers() }));
      if (request === detailRequest.current) {
        if (isSharedClaim(incoming)) { setShared(incoming); setDetail(null); }
        else { setDetail(incoming as ReviewDetail); setShared(null); }
        setError("");
        if (data?.items.some((entry) => entry.id === id && entry.is_new)) {
          setData((previous) => previous ? { ...previous, items: previous.items.map((entry) => entry.id === id ? { ...entry, is_new: false } : entry) } : previous);
          void (async () => fetch(`/api/claim-pipeline?id=${encodeURIComponent(id)}`, { method: "POST", headers: await headers(), body: JSON.stringify({ action: "mark_seen" }) }))().catch(() => undefined);
        }
        return true;
      }
      return false;
    } catch (reason) { if (request === detailRequest.current) setError(reason instanceof Error ? reason.message : "Could not load this item."); return false; }
  }
  useEffect(() => {
    void load();
    if (initialItemId) void open(initialItemId);
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => { window.clearInterval(timer); ++listRequest.current; ++mineRequest.current; ++detailRequest.current; };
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
  async function route(item: Item, target: Team) {
    setRouting(item.id); setError("");
    try {
      await responseJson(await fetch(`/api/claim-pipeline?id=${encodeURIComponent(item.id)}`, { method: "POST", headers: await headers(),
        body: JSON.stringify({ action: "route", target, request_id: crypto.randomUUID(), expected_stage: item.stage_entered_at }) }));
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not route this claim."); }
    finally { setRouting(null); setDragging(null); setDropTarget(null); }
  }
  async function move(item: Item, target: string) {
    setRouting(item.id); setError("");
    try {
      await responseJson(await fetch(`/api/claim-pipeline?id=${encodeURIComponent(item.id)}`, { method: "POST", headers: await headers(),
        body: JSON.stringify({ action: "move", target, request_id: crypto.randomUUID(), expected_stage: item.stage_entered_at }) }));
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not move this claim."); }
    finally { setRouting(null); setDragging(null); setDropTarget(null); }
  }
  const itemUrl = (id: string, extra = "") => `/api/claim-pipeline?id=${encodeURIComponent(id)}${extra}`;
  const substantiation = detail && detail.item.status === "rd_review" && (data?.teams.includes("R&D") || data?.teams.includes("Admin")) ? {
    canEdit: true,
    onUpload: async (file: File) => {
      await responseJson(await fetch(itemUrl(detail.item.id, "&upload=1"), { method: "POST", body: file,
        headers: { ...await headers(), "Content-Type": file.type || "application/octet-stream", "x-file-name": encodeURIComponent(file.name) } }));
      await open(detail.item.id);
    },
    onLink: async (title: string, url: string, note: string) => {
      await responseJson(await fetch(itemUrl(detail.item.id), { method: "POST", headers: await headers(), body: JSON.stringify({ action: "attach_link", title, url, note }) }));
      await open(detail.item.id);
    },
    onDownload: (id: string, name: string) => download(detail.item.id, id, name),
  } : detail?.item.substantiation_attachments?.length ? {
    canEdit: false, onUpload: async () => undefined, onLink: async () => undefined,
    onDownload: (id: string, name: string) => download(detail.item.id, id, name),
  } : undefined;
  async function download(itemId: string, fileId: string, name: string) {
    const response = await fetch(itemUrl(itemId, `&file=${encodeURIComponent(fileId)}`), { headers: await headers() });
    if (!response.ok) throw new Error("The file could not be downloaded.");
    const href = URL.createObjectURL(await response.blob());
    const link = document.createElement("a"); link.href = href; link.download = name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 10_000);
  }
  const isAdmin = Boolean(data?.teams.includes("Admin"));
  const canAct = (item: Item) => isAdmin || Boolean(data?.teams.includes(item.assigned_team));
  const inReview = (item: Item) => item.status === "rd_review" || item.status === "compliance_review" || item.status === "ia_review";
  const needle = search.trim().toLowerCase();
  const queueBase = (data?.items ?? []).filter((item) => (!packageFilter || item.package_id === packageFilter) && (pathFilter === "all" || item.path_type === pathFilter)
    && (!needle || [item.item_code, item.proposed_copy, data?.packages.find((entry) => entry.id === item.package_id)?.sku, data?.packages.find((entry) => entry.id === item.package_id)?.submitter_name, data?.packages.find((entry) => entry.id === item.package_id)?.package_code].some((value) => value?.toLowerCase().includes(needle))));
  const tabs = { needs: (item: Item) => inReview(item) && canAct(item), flight: (item: Item) => inReview(item) || item.status === "revisions_requested" || item.status === "draft",
    decided: (item: Item) => item.status === "approved" || item.status === "rejected" };
  const queue = queueBase.filter(tabs[tab]).sort((a, b) => (Date.parse(a.stage_entered_at) - Date.parse(b.stage_entered_at)) * (sort === "oldest" ? 1 : -1));
  const needsAll = (data?.items ?? []).filter((item) => inReview(item) && canAct(item));
  const waiting = (item: Item) => now - Date.parse(item.stage_entered_at);
  const oldest = needsAll.length ? Math.max(...needsAll.map(waiting)) : 0;
  const nextId = detail ? (() => { const list = queueBase.filter(tabs.needs).sort((a, b) => Date.parse(a.stage_entered_at) - Date.parse(b.stage_entered_at)); return list.find((item) => item.id !== detail.item.id)?.id; })() : undefined;
  const locatedItem = located ? mine?.items.find((item) => item.id === located.id) : undefined;
  const boardItems = data ? [...data.items, ...(locatedItem && !data.items.some((item) => item.id === locatedItem.id) ? [locatedItem] : [])] : [];
  const boardPackages = [...(data?.packages ?? []), ...(mine?.packages ?? []).filter((pkg) => !data?.packages.some((entry) => entry.id === pkg.id))];
  const boardQuery = boardSearch.trim().toLowerCase();
  const visible = boardItems.filter((item) => {
    if (packageFilter && item.package_id !== packageFilter) return false;
    if (pathFilter !== "all" && item.path_type !== pathFilter) return false;
    if (boardSource !== "all" && (item.source ?? "pipeline") !== boardSource) return false;
    const pkg = boardPackages.find((entry) => entry.id === item.package_id);
    if (boardProduct !== "all" && pkg?.sku !== boardProduct) return false;
    return !boardQuery || [item.proposed_copy, item.item_code, pkg?.package_code, pkg?.submitter_name].some((value) => value?.toLowerCase().includes(boardQuery));
  });
  const boardProducts = Array.from(new Set(boardPackages.map((pkg) => pkg.sku).filter(Boolean))).sort();
  const PAGE_SIZE = 10;
  useEffect(() => {
    if (!located || !data) return;
    const frame = window.requestAnimationFrame(() => {
      const card = document.getElementById(`pipeline-card-${located.id}`);
      card?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center", inline: "center" });
      card?.querySelector<HTMLButtonElement>(".cp-card-open")?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [located, data, rejected, packageFilter]);
  const displayColumns: Array<readonly [string, string]> = rejected ? [...columns, ["rejected", "Rejected"]] : [...columns];
  return <section className="cp-panel">
    <header className="cp-header"><div><p className="cp-eyebrow">CLAIMS PORTAL <span>/</span> WORKFLOW</p><h2>{view === "queue" ? "Review Queue" : "Claims Pipeline"}<span>.</span></h2><p>{view === "queue" ? "Claims waiting on your team, oldest first." : "From first look to final sign-off, all in one place."}</p></div>
      <div className="cp-header-actions">{data?.teams.includes("Admin") && <div className="cp-segment" aria-label="Claim visibility">{(["mine", "all"] as const).map((value) => <button key={value} type="button" aria-pressed={scope === value} onClick={() => { setScope(value); setPackageFilter(null); setDetail(null); setData(null); void load(0, value); }}>{value === "mine" ? "My Claims" : "All Claims"}</button>)}</div>}
        <button type="button" className="cp-button" onClick={() => void load()}><RefreshCw size={15} /> Refresh</button><button type="button" className="cp-button" onClick={onClose}><X size={15} /> Close</button></div></header>
    <div className="cp-controls"><div className="cp-controls-left"><label className="cp-check"><input type="checkbox" checked={rejected} onChange={(event) => setRejected(event.target.checked)} /> Show rejected</label>
      {view === "board" && <div className="cp-board-tools">
        <input type="search" className="cp-board-search" placeholder="Search claim, CLM-ID, package or submitter" aria-label="Search claims" value={boardSearch} onChange={(event) => setBoardSearch(event.target.value)} />
        <select aria-label="Filter by product" value={boardProduct} onChange={(event) => setBoardProduct(event.target.value)}><option value="all">All products</option>{boardProducts.map((sku) => <option key={sku} value={sku}>{sku}</option>)}</select>
        <select aria-label="Filter by path" value={pathFilter} onChange={(event) => setPathFilter(event.target.value as "all" | "Path A" | "Path C")}><option value="all">All paths</option><option value="Path A">Path A</option><option value="Path C">Path C</option></select>
        <select aria-label="Filter by source" value={boardSource} onChange={(event) => setBoardSource(event.target.value as "all" | "pipeline" | "legacy_approved")}><option value="all">All sources</option><option value="pipeline">Pipeline</option><option value="legacy_approved">Catalog / Legacy Approved</option></select>
      </div>}
      {packageFilter && <button className="cp-filter" type="button" onClick={() => setPackageFilter(null)}>Clear package filter <X size={13} /></button>}</div>
      {Boolean(data?.pendingSync.length) && <span className="cp-sync-pill" role="status"><i /> {data?.pendingSync.some((job) => job.failed) ? "Sync retrying" : "Sync pending"}</span>}</div>
    {error && !detail && <p role="alert" className="cp-error">{error}</p>}
    {!data && !error && <p className="cp-loading">Loading pipeline…</p>}
    {shared && <section className="cp-shared-claim" aria-label="Shared claim progress">
      <button type="button" className="cp-button" onClick={() => setShared(null)}>Close</button>
      <p>Shared claim · {shared.product}</p><h3>{shared.item.proposed_copy}</h3>
      <p>{claimProgress(shared.item.status, shared.item.path_type).label}</p>
      {claimProgress(shared.item.status, shared.item.path_type).percent !== null && <progress
        aria-label="Claim review progress" max={100} value={claimProgress(shared.item.status, shared.item.path_type).percent ?? 0} />}
    </section>}
    {view === "queue" && data && <div className="rq">
      <div className="rq-stats"><div className="rq-stat is-main"><i className="rq-dot" aria-hidden="true" /><span>Awaiting your review</span><strong>{needsAll.length}</strong><small>{needsAll.length ? "Oldest first keeps sign-off moving." : "You're all caught up."}</small></div>
        <div className="rq-stat"><span className="rq-mark rq-mark-alert" aria-hidden="true"><Clock /><AlertTriangle /></span><span>Waiting over 3 days</span><strong className={needsAll.some((item) => waiting(item) > 3 * 86_400_000) ? "is-amber" : ""}>{needsAll.filter((item) => waiting(item) > 3 * 86_400_000).length}</strong><small>Overdue</small></div>
        <div className="rq-stat"><span className="rq-mark" aria-hidden="true"><Hourglass /></span><span>Longest wait</span><strong>{needsAll.length ? age(new Date(now - oldest).toISOString(), now).text : "—"}</strong><small>In current stage</small></div></div>
      <div className="rq-toolbar"><div className="rq-tabs" role="tablist">{([["needs", "Needs my review", needsAll.length], ["flight", "In flight", (data.items.filter(tabs.flight)).length], ["decided", "Decided", (data.items.filter(tabs.decided)).length]] as const).map(([value, label, count]) =>
        <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => setTab(value)}>{label}<b>{count}</b></button>)}</div>
        <label className="rq-search"><Search size={14} /><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search code, claim, SKU, submitter…" aria-label="Search the queue" /></label>
        <div className="cp-segment" aria-label="Path filter">{(["all", "Path A", "Path C"] as const).map((value) => <button key={value} type="button" aria-pressed={pathFilter === value} onClick={() => setPathFilter(value)}>{value === "all" ? "All paths" : value}</button>)}</div>
        <select className="rq-sort" value={sort} aria-label="Sort queue" onChange={(event) => setSort(event.target.value === "newest" ? "newest" : "oldest")}><option value="oldest">Oldest first</option><option value="newest">Newest first</option></select></div>
      <div className="rq-list">{queue.map((item) => { const pkg = data.packages.find((entry) => entry.id === item.package_id); const elapsed = age(item.stage_entered_at, now); const actionable = tabs.needs(item);
        return <article className={`rq-row ${elapsed.color}`} key={item.id}><span className="rq-bar" />
          <div className="rq-main"><div className="rq-meta"><strong>{item.item_code}</strong>{item.is_new && <span className="cp-new-badge" title="Newly added to your pipeline" aria-label="New claim added to your pipeline">1</span>}<span className="rq-initial" aria-hidden="true">{(pkg?.sku ?? "?").charAt(0)}</span><span className={`cp-path ${item.path_type === "Path A" ? "is-a" : "is-c"}`}>{item.path_type}</span><span className="rq-team">{teamLabel(item.assigned_team)}</span><span className="rq-sku">{pkg?.sku ?? "SKU unavailable"}</span></div>
            <p>{item.proposed_copy}</p><div className="rq-sub"><span>Submitted by <strong>{pkg?.submitter_name ?? "Unknown"}</strong></span><button type="button" className="cp-package-link" onClick={() => setPackageFilter(item.package_id)}>{pkg?.package_code ?? "Package"} <ArrowRight size={12} /></button></div></div>
          <div className="rq-side"><span className={`rw-status is-${item.status}`}>{item.status.replaceAll("_", " ")}</span><span className={`cp-age ${elapsed.color || (now - Date.parse(item.stage_entered_at) >= 86_400_000 ? "is-warm" : "")}`}>{elapsed.text} in stage</span>
            <button type="button" className={actionable ? "rq-open is-primary" : "rq-open"} onClick={() => void open(item.id)}>{actionable ? "Review" : "View"} <ArrowRight size={13} /></button></div></article>; })}
        {!queue.length && <div className="rq-empty"><Inbox size={22} /><strong>{tab === "needs" ? "Nothing is waiting on you" : "No claims match"}</strong><span>{tab === "needs" ? "New Academic Studies and Compliance submissions will appear here, oldest first." : "Try another tab, path or search."}</span></div>}</div></div>}
    {view === "board" && <div className={`cp-board-layout${sidebarOpen ? "" : " is-collapsed"}`}>
      <SubmittedClaimsSidebar claims={(mine?.items ?? []).map((item) => ({
        ...item, sku: mine?.packages.find((pkg) => pkg.id === item.package_id)?.sku ?? "SKU unavailable",
      }))} loading={mineLoading} error={mineError} isOpen={sidebarOpen} canLocate={Boolean(data)}
        onToggle={() => setSidebarOpen((open) => !open)} onRetry={() => void loadMine()}
        onLocate={(id) => {
          const item = mine?.items.find((entry) => entry.id === id);
          if (!item) return;
          setPackageFilter(null);
          setDetail(null);
          if (item.status === "rejected") setRejected(true);
          setLocated((current) => ({ id, sequence: (current?.sequence ?? 0) + 1 }));
        }} />
      <div className="cp-board">{displayColumns.map(([status, title], stageIndex) => { const items = visible.filter((item) => item.status === status).sort((a, b) => Date.parse(b.created_at ?? b.stage_entered_at) - Date.parse(a.created_at ?? a.stage_entered_at));
      const limit = columnLimit[status] ?? PAGE_SIZE; const shown = items.slice(0, limit);
      const locatedHidden = located ? items.find((item) => item.id === located.id && !shown.includes(item)) : undefined; if (locatedHidden) shown.push(locatedHidden);
      const remaining = items.length - shown.length; const droppable = Boolean(isAdmin && dragging && dragging.status !== status && status !== "rejected" && (status !== "rd_review" || dragging.path_type === "Path A"));
      return <div className={`cp-lane${items.length && status !== "rejected" ? " is-active" : ""}${stageIndex === 0 ? " is-first" : ""}${status === "approved" ? " is-last" : ""}`} key={status}>
      {status !== "rejected" && <div className="cp-pipe" aria-hidden="true">
        <span className="cp-pipe-label"><b>{String(stageIndex + 1).padStart(2, "0")}</b>{title}</span>
        <span className="cp-pipe-tube" />{stageIndex === 0 && <span className="cp-pipe-elbow" />}{stageIndex > 0 && <i className="cp-pipe-collar" />}
        <span className="cp-pipe-node">{status === "approved" ? <Lock size={11} /> : null}</span>
      </div>}
      <section className={`cp-column cp-stage-${status}${droppable ? " is-droppable" : ""}${dropTarget === status && droppable ? " is-drop-over" : ""}`}
        onDragOver={droppable ? (event) => { event.preventDefault(); setDropTarget(status); } : undefined} onDragLeave={() => setDropTarget((current) => current === status ? null : current)}
        onDrop={droppable ? (event) => { event.preventDefault(); void move(dragging as Item, status); } : undefined}>
      <h3><span><i /> {title}</span><b>{items.length}</b></h3>
      <div className="cp-column-list">{shown.map((item) => { const pkg = boardPackages.find((entry) => entry.id === item.package_id); const elapsed = age(item.stage_entered_at, now); const pending = [...(data?.pendingSync ?? []), ...(mine?.pendingSync ?? [])].some((job) => job.claim_item_id === item.id || job.package_id === item.package_id);
        const draggable = isAdmin && item.status !== "rejected" && routing !== item.id;
        return <article id={`pipeline-card-${item.id}`} style={skuStyle(pkg?.sku)} className={`cp-card${located?.id === item.id ? " is-located" : ""}${draggable ? " is-draggable" : ""}${dragging?.id === item.id ? " is-dragging" : ""}`} key={item.id} draggable={draggable}
          onDragStart={draggable ? (event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", item.id); setDragging(item); } : undefined}
          onDragEnd={() => { setDragging(null); setDropTarget(null); }}><button type="button" className="cp-card-open" onClick={() => void open(item.id)}>
          <span className="cp-card-top"><strong>{item.item_code}</strong>{item.is_new && <span className="cp-new-badge" title="Newly added to your pipeline" aria-label="New claim added to your pipeline">1</span>}<span className="cp-sku" style={skuStyle(pkg?.sku)}>{pkg?.sku ?? "SKU unavailable"}</span><span className={`cp-path ${item.path_type === "Path A" ? "is-a" : "is-c"}`}>{item.path_type.replace("Path ", "Path ")}</span><span className={`cp-age ${elapsed.color}`}>{elapsed.text}</span></span>
          <span className="cp-preview" title={item.proposed_copy}>{item.proposed_copy}</span></button>
          <div className="cp-card-footer"><button type="button" className="cp-package-link" onClick={() => setPackageFilter(item.package_id)}>{pkg?.package_code ?? "Package"}</button><span className="cp-submitter" title={pkg?.submitter_name}>{pkg?.submitter_name ?? "Unknown"}</span><span className={`cp-sync ${pending ? "is-pending" : ""}`} title={pending ? "Sync pending" : "Synced"}><i /> {pending ? "Pending" : "Synced"}</span></div>
          {isAdmin && item.status === "draft" && <label className="cp-route"><span>Route</span><select aria-label={`Route ${item.item_code}`} disabled={routing === item.id} value="" onChange={(event) => { const target = event.target.value; if (target === "R&D" || target === "Compliance" || target === "IA") void route(item, target); }}>
            <option value="">{routing === item.id ? "Routing…" : "Choose team…"}</option>
            {item.path_type === "Path A" && <option value="R&D">Route to Academic Studies</option>}<option value="Compliance">Route to Compliance</option><option value="IA">Route to IA</option></select></label>}</article>;
      })}
      {!items.length && (boardQuery || boardProduct !== "all" || boardSource !== "all" || pathFilter !== "all") && <p className="cp-column-empty">No matching claims</p>}</div>
      {items.length > PAGE_SIZE && <div className="cp-column-more">
        {remaining > 0 && <button type="button" onClick={() => setColumnLimit((current) => ({ ...current, [status]: shown.length + PAGE_SIZE }))}>Show {Math.min(PAGE_SIZE, remaining)} more ({remaining} remaining)</button>}
        {remaining > 0 && <button type="button" className="is-link" onClick={() => setColumnLimit((current) => ({ ...current, [status]: items.length }))}>Show all</button>}
        {remaining === 0 && shown.length > PAGE_SIZE && <button type="button" className="is-link" onClick={() => setColumnLimit((current) => ({ ...current, [status]: PAGE_SIZE }))}>Collapse</button>}
      </div>}</section></div>; })}</div>
    </div>}
    {data?.nextOffset !== null && data?.nextOffset !== undefined && <button className="cp-button" type="button" onClick={() => void load(data.nextOffset ?? 0)}>Load more</button>}
    {detail && <ReviewWorkspace data={detail} busy={busy} error={error} onNext={nextId ? () => void open(nextId) : undefined} onBack={() => { ++detailRequest.current; setDetail(null); setError(""); }} onSibling={(id) => void open(id)} substantiation={substantiation}
      onDecision={detail.item.review_token && detail.item.status !== "draft" ? (decision, copy, notes, requestId) => action("review", { decision, revised_copy: copy, feedback_notes: notes, request_id: requestId }) : undefined}
      onResubmit={detail.canResubmit ? (copy, notes, requestId) => action("resubmit", { proposed_copy: copy, notes, request_id: requestId }) : undefined} />}
  </section>;
}
