"use client";

import { useEffect, useState } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";

type Node = {
  id: string;
  node_type: string;
  label: string;
  properties: Record<string, unknown>;
  source_url: string | null;
  review_status: string;
};
type Edge = {
  id: string;
  source_id: string;
  target_id: string;
  relation_type: string;
  properties: Record<string, unknown>;
  source_url: string | null;
  review_status: string;
};
type GraphResult = {
  runId: string;
  nodes: Node[];
  edges: Edge[];
  paths: Array<{ node_ids: string[]; edge_ids: string[]; hops: number }>;
  warnings: string[];
  labels: Array<{ product_page_url: string; image_urls: string[]; extracted_at: string }>;
  reviews: Array<{ target_type: string; target_id: string; decision: string; reviewer_email: string; reviewed_at: string }>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sourceLink(url: string | null) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return <a href={parsed.toString()} target="_blank" rel="noreferrer">View source</a>;
  } catch {
    return null;
  }
}

function details(properties: Record<string, unknown>): string {
  return Object.entries(properties)
    .filter(([, value]) => value !== null && value !== "" && value !== undefined)
    .map(([name, value]) => `${name.replaceAll("_", " ")}: ${String(value)}`).join(" · ");
}

export default function GraphPrototype({ supabase, initialClaim, onClose }: {
  supabase: SupabaseClient | null;
  initialClaim: string;
  onClose(): void;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [claim, setClaim] = useState(initialClaim);
  const [product, setProduct] = useState("Fruits & Veggies");
  const [runId, setRunId] = useState("");
  const [graph, setGraph] = useState<GraphResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      const savedClaim = window.sessionStorage.getItem("prototype-oauth-claim");
      if (savedClaim !== null) {
        setClaim(savedClaim);
        window.sessionStorage.removeItem("prototype-oauth-claim");
      }
    } catch (caught) {
      setError(caught instanceof Error ? `Could not restore the graph draft: ${caught.message}` : "Could not restore the graph draft.");
    }
    if (!supabase) {
      setAuthLoading(false);
      return;
    }
    let active = true;
    void supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return;
      if (sessionError) setError(`Could not read your session: ${sessionError.message}`);
      setSession(data.session);
      setAuthLoading(false);
    });
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setGraph(null);
    });
    return () => { active = false; subscription.subscription.unsubscribe(); };
  }, [supabase]);

  async function signIn() {
    if (!supabase) return;
    setError("");
    try {
      window.sessionStorage.setItem("prototype-oauth-pending", "1");
      window.sessionStorage.setItem("prototype-oauth-claim", claim);
    } catch (caught) {
      setError(caught instanceof Error ? `Could not save the graph draft: ${caught.message}` : "Could not save the graph draft.");
      return;
    }
    const { error: signInError } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${window.location.origin}${window.location.pathname}` },
    });
    if (signInError) setError(`Google sign-in failed: ${signInError.message}`);
  }

  async function api(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
    if (!supabase) throw new Error("Supabase is not configured.");
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !data.session) throw new Error("Your session is unavailable. Sign in again.");
    const result = await fetch(path, {
      ...init,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session.access_token}`, ...init?.headers },
    });
    const payload: unknown = await result.json();
    if (!result.ok || !isRecord(payload)) throw new Error(isRecord(payload) && typeof payload.error === "string" ? payload.error : "The graph request failed.");
    return payload;
  }

  async function load(id: string) {
    const payload = await api(`/api/prototype/graphs?runId=${encodeURIComponent(id)}`);
    if (typeof payload.runId !== "string" || !Array.isArray(payload.nodes) || !Array.isArray(payload.edges)
      || !Array.isArray(payload.paths) || !Array.isArray(payload.warnings) || !Array.isArray(payload.labels)
      || !Array.isArray(payload.reviews)) throw new Error("The graph service returned an invalid response.");
    setGraph(payload as GraphResult);
    setRunId(payload.runId);
  }

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setGraph(null);
    try {
      const payload = await api("/api/prototype/graphs", {
        method: "POST",
        body: JSON.stringify({ claim, product }),
      });
      if (typeof payload.runId !== "string") throw new Error("The graph service did not return a run ID.");
      setRunId(payload.runId);
      await load(payload.runId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the graph.");
    } finally { setBusy(false); }
  }

  async function loadSaved() {
    setBusy(true);
    setError("");
    try { await load(runId.trim()); } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load the graph.");
    } finally { setBusy(false); }
  }

  async function review(targetType: "node" | "edge", targetId: string, decision: "approved" | "rejected") {
    if (!graph) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/prototype/review", {
        method: "POST",
        body: JSON.stringify({ runId: graph.runId, targetType, targetId, decision }),
      });
      await load(graph.runId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save your review.");
    } finally { setBusy(false); }
  }

  const nodeMap = new Map(graph?.nodes.map((node) => [node.id, node]) ?? []);
  const edgeMap = new Map(graph?.edges.map((edge) => [edge.id, edge]) ?? []);
  const reviewControls = (type: "node" | "edge", id: string, status: string) => <div className="gp-actions">
    <span className={`gp-status gp-status-${status}`}>{status}</span>
    <button type="button" disabled={busy || status === "approved"} onClick={() => void review(type, id, "approved")}>Approve</button>
    <button type="button" disabled={busy || status === "rejected"} onClick={() => void review(type, id, "rejected")}>Reject</button>
  </div>;

  return <div className="gp-overlay">
    <section className="gp-dialog" role="dialog" aria-modal="true" aria-labelledby="gp-heading">
      <header className="gp-header">
        <div><small>Research &amp; Regulatory · Prototype</small><h2 id="gp-heading">Evidence chain review</h2></div>
        <button type="button" onClick={onClose} aria-label="Close evidence chain review">Close</button>
      </header>
      <p>AI-extracted facts and connections are unverified. A human expert makes the final determination; a connected path is not proof of substantiation.</p>
      {error && <p className="gp-error" role="alert">{error}</p>}
      {!supabase ? <p>Supabase is not configured.</p> : authLoading ? <p role="status">Checking your session…</p> : !session
        ? <button className="gp-primary" type="button" onClick={() => void signIn()}>Sign in with Google</button>
        : <>
          <div className="gp-identity"><span>Signed in as {session.user.email}</span><button type="button" onClick={() => void supabase.auth.signOut().then(({ error: signOutError }) => { if (signOutError) setError(signOutError.message); })}>Sign out</button></div>
          <form className="gp-form" onSubmit={(event) => void create(event)}>
            <label>Marketing claim<input required maxLength={180} value={claim} onChange={(event) => setClaim(event.target.value)} /></label>
            <label>Product<select value={product} onChange={(event) => setProduct(event.target.value)}>
              <option>Fruits &amp; Veggies</option><option>Fiber &amp; Spice</option><option>Whole Health System</option>
            </select></label>
            <button className="gp-primary" disabled={busy || !claim.trim()} type="submit">{busy ? "Working…" : "Build evidence chain"}</button>
          </form>
          <div className="gp-load"><label>Saved graph ID<input value={runId} onChange={(event) => setRunId(event.target.value)} placeholder="Paste a graph ID" /></label><button disabled={busy || !runId.trim()} type="button" onClick={() => void loadSaved()}>Load graph</button></div>
          {busy && <p role="status">Processing. Label extraction and research may take a few minutes.</p>}
          {graph && <>
            <p className="gp-run">Graph ID: {graph.runId} · Save this ID to return to this snapshot.</p>
            <section className="gp-panel"><h3>Gaps for human review</h3><ul>{graph.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></section>
            <section className="gp-panel"><h3>Public label sources</h3>{graph.labels.map((label) => <div key={label.product_page_url}>
              {sourceLink(label.product_page_url)} · Extracted {new Date(label.extracted_at).toLocaleString()}
              <ul>{label.image_urls.map((url, index) => <li key={url}><a href={url} target="_blank" rel="noreferrer">Supplement Facts image {index + 1}</a></li>)}</ul>
            </div>)}</section>
            <section className="gp-panel"><h3>Walked paths from claim</h3>
              <p>Paths are candidate connections, including unverified and rejected items. Inspect each fact and link below.</p>
              {graph.paths.filter((path) => path.hops === 4 && nodeMap.get(path.node_ids[4])?.node_type === "Product").length === 0
                ? <p>No complete four-hop claim-to-product path was found.</p>
                : <ol>{graph.paths.filter((path) => path.hops === 4 && nodeMap.get(path.node_ids[4])?.node_type === "Product").slice(0, 25).map((path) => <li key={path.edge_ids.join(":")}>
                  {path.node_ids.map((id, index) => {
                    const edge = index > 0 ? edgeMap.get(path.edge_ids[index - 1]) : null;
                    return <span key={id}>{edge && <> {edge.target_id === id ? "—" : "←"} {edge.relation_type} ({edge.review_status}) {edge.target_id === id ? "→" : "—"} </>}{nodeMap.get(id)?.label} ({nodeMap.get(id)?.review_status})</span>;
                  })}
                </li>)}</ol>}
              <p>Showing up to 25 complete paths. Missing or disconnected facts remain visible below.</p>
            </section>
            <section className="gp-panel"><h3>Facts</h3><div className="gp-items">{graph.nodes.map((node) => <article key={node.id}>
              <strong>{node.node_type}: {node.label}</strong><p>{details(node.properties)}</p>{sourceLink(node.source_url)}
              {reviewControls("node", node.id, node.review_status)}
            </article>)}</div></section>
            <section className="gp-panel"><h3>Connections</h3><div className="gp-items">{graph.edges.map((edge) => <article key={edge.id}>
              <strong>{nodeMap.get(edge.source_id)?.label} — {edge.relation_type} → {nodeMap.get(edge.target_id)?.label}</strong>
              <p>{details(edge.properties)}</p>{sourceLink(edge.source_url)}
              {reviewControls("edge", edge.id, edge.review_status)}
            </article>)}</div></section>
            <section className="gp-panel"><h3>Review history</h3>{graph.reviews.length === 0 ? <p>No reviews yet.</p> : <ul>{graph.reviews.map((entry, index) => <li key={`${entry.target_id}-${entry.reviewed_at}-${index}`}>
              {entry.reviewer_email} {entry.decision} {entry.target_type} {entry.target_id} · {new Date(entry.reviewed_at).toLocaleString()}
            </li>)}</ul>}</section>
          </>}
        </>}
    </section>
  </div>;
}
