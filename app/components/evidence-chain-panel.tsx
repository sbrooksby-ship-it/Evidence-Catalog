"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { formCompatibilityLabel, groupLabelConnections, matchedTrialDoses, summarizeEvidenceChain } from "./evidence-chain-summary";
import { claimFacts, marketingPathCOptions, type DualTrack } from "./dossier-utils";
import { isConventionalFood, productCategory } from "../../product-registry";
import { classifyClaimOption } from "../../claim-classification";
import { nutrientsFromLabelExtractions, type LabelNutrient } from "../../supplement-nutrients";
import SubmissionClaimButton from "./submission-claim-button";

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

function sourceLink(url: string | null, label = "View source") {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return <a href={parsed.toString()} target="_blank" rel="noreferrer">{label}</a>;
  } catch {
    return null;
  }
}

function details(properties: Record<string, unknown>): string {
  return Object.entries(properties)
    .filter(([name, value]) => name !== "label_observations" && name !== "source_image_url" && value !== null && value !== "" && value !== undefined)
    .map(([name, value]) => `${name.replaceAll("_", " ")}: ${String(value)}`).join(" · ");
}

function OptionFooter({ copy, label, selected, onToggle }: {
  copy: string; label: string; selected: boolean; onToggle: (copy: string) => void;
}) {
  return <div className="gp-copy-footer">
    <span>{selected ? "✓ Staged in Send Submission Form" : "Ready to stage for submission"}</span>
    <SubmissionClaimButton copy={copy} optionLabel={label} selected={selected} onToggle={onToggle} />
  </div>;
}

export function DualTrackOptions({ track, graph, product = null, selectedSubmissionClaims = [], onToggleSubmissionClaim }: {
  track: DualTrack; graph: GraphResult | null; product?: string | null;
  selectedSubmissionClaims?: string[]; onToggleSubmissionClaim?: (copy: string) => void;
}) {
  const conventional = isConventionalFood(product);
  if (track.pre_approved) {
    const selected = selectedSubmissionClaims.includes(track.path_c.copy.trim());
  return <div className="gp-copy-options">
      <article className={`gp-copy-card${selected ? " is-selected" : ""}`}>
        <div className="gp-copy-header"><span className="gp-copy-badges"><span className="gp-copy-kicker">Pre-Approved · Approved &amp; Locked</span></span></div>
        <h4>Already approved — no new study search needed</h4>
        <p className="gp-copy-headline">{track.path_c.copy}</p>
        <p className="gp-copy-explanation">{track.path_c.why}</p>
        {onToggleSubmissionClaim && <OptionFooter copy={track.path_c.copy} label="Approved Claim" selected={selected} onToggle={onToggleSubmissionClaim} />}
      </article>
    </div>;
  }
  const classify = (option: { copy: string }) =>
    classifyClaimOption({ claimText: option.copy, productCategory: productCategory(product), storedNutritionFacts: claimFacts(track) });
  const general = classify(track.path_c);
  const targeted = classify(track.path_a);
  const originalLabelClaim = targeted.path === "C";
  const nutrientClaim = targeted.claim_type === "Nutrient Content Claim";
  const nutrition = track.conventional_nutrition?.facts;
  const ingredients = nutrition?.ingredients ?? [];
  const addedSugarClaim = /\b(?:no|zero|0\s*g(?:rams?)?(?:\s+of)?)\s+added\s+sugars?\b/i.test(track.path_a.copy);
  const labelVerified = nutrientClaim && originalLabelClaim && track.conventional_nutrition?.source_kind === "manual" && ingredients.length > 0
    && (!addedSugarClaim || (nutrition?.variety === "Bananas" && ingredients.length === 1 && /^bananas?$/i.test(ingredients[0])));
  const doses = graph && targeted.claim_type === "Structure/Function Claim" ? matchedTrialDoses(graph.nodes, graph.edges) : [];
  const { allowedCopy, alternatives, withheld, primaryAvailable, showAlternatives } = marketingPathCOptions(track, product);
  const isSelected = (copy: string) => selectedSubmissionClaims.includes(copy.trim());
  const labelAvailable = graph?.edges.some((edge) => edge.relation_type === "HAS_LABEL_INGREDIENT" && edge.review_status !== "rejected"
    && graph.nodes.some((node) => node.id === edge.source_id && node.node_type === "Product" && node.review_status !== "rejected")
    && graph.nodes.some((node) => node.id === edge.target_id && node.node_type === "Ingredient" && node.review_status !== "rejected"));
  const generalReady = track.path_c_status !== "label_unavailable" && track.path_c_status !== "copy_unavailable"
    && (allowedCopy(track.path_c.copy) || alternatives.length > 0)
    && (conventional ? Boolean(track.conventional_nutrition) : labelAvailable && track.general_search_status === "completed" && track.general_sources.length > 0);
  const doseList = (studies: typeof doses) => <ul className="gp-dose-list">{studies.map((study) => <li key={study.id}>
    <span className="gp-dose-pill">{study.ingredients.join(" + ")} — {study.form} · Trial dose: {study.dose}</span>
    <span className={`gp-form-badge gp-form-${study.compatibility}`}>
      {formCompatibilityLabel(study.compatibility)}
    </span>
    <span className="gp-dose-source">{sourceLink(study.sourceUrl, study.title) || study.title}</span>
  </li>)}</ul>;
  const marketBox = (copy: string) => {
  const group = !conventional && track.general_search_status === "completed" && track.general_sources.length === 0
    ? track.market_references?.find((entry) => entry.copy === copy.trim()) : undefined;
  if (!group) return null;
  return <div className="gp-market-examples">
    <strong>Here is where others say something similar</strong>
    <small>Market references only. These are not studies and do not substantiate this claim.</small>
    {group.examples.length
      ? <ul>{group.examples.map((example) => <li key={example.url}><a href={example.url} target="_blank" rel="noreferrer">{example.title}</a>{example.snippet && <span>{example.snippet}</span>}</li>)}</ul>
      : <p>No similar market claims were found for this wording.</p>}
  </div>;
};
  return <div className="gp-copy-options">
    <article className={`gp-copy-card${primaryAvailable && isSelected(track.path_c.copy) ? " is-selected" : ""}`} data-path={general.path}>
      <div className="gp-copy-header">
        <span className="gp-copy-badges"><span className="gp-copy-kicker">Option 1A · Path {general.path}</span>
          {primaryAvailable && <span className="gp-copy-type">{general.claim_type}</span>}</span>
      </div>
      <h4>{general.path === "A" ? "Needs Academic Studies review" : generalReady ? "Ready to advance to review" : "Evidence review needed"}</h4>
      {track.path_c_status === "copy_unavailable"
        ? <p className="gp-copy-availability">Marketing copy could not be generated or pass compliance screening. Retry the audit or ask Ivy for a revised draft.</p>
        : track.path_c_status === "label_unavailable" && /^Product label facts could not be verified/.test(track.path_c.copy)
        ? <p className="gp-copy-availability">Headline unavailable until label facts can be checked.</p>
        : <>{allowedCopy(track.path_c.copy) && <><p className="gp-copy-headline">{track.path_c.copy}</p>
          <p className="gp-copy-explanation"><strong>Why this works:</strong> {track.path_c.why}</p></>}
          {withheld > 0 && <p className="gp-copy-availability">{withheld} saved Path C {withheld === 1 ? "option needs" : "options need"} revision under the current compliance wording rules. Ask Ivy for a revised option.</p>}</>}
      {!conventional && track.general_search_status === "failed" && <p className="gp-copy-availability">General nutrition search unavailable.</p>}
      {!conventional && track.general_search_status === "completed" && track.general_sources.length === 0 && <p className="gp-copy-availability">No general nutrition sources were found.</p>}
      {marketBox(track.path_c.copy)}
      {track.path_c_status === "label_unavailable" && !/^Product label facts could not be verified/.test(track.path_c.copy) && <p className="gp-copy-availability">Label facts could not be read, so confirm any figures against the official label.</p>}
      {!conventional && !labelAvailable && track.path_c_status !== "label_unavailable" && <p className="gp-copy-availability">Label evidence is unavailable in the graph.</p>}
      {conventional && track.conventional_nutrition && <p className="gp-copy-availability">Stored Nutrition Facts {track.conventional_nutrition.source_kind === "manual" ? "were entered manually" : "are AI-extracted"}; Compliance must verify the label, applicable FDA conditions and disclosures.</p>}
      {primaryAvailable && onToggleSubmissionClaim && <OptionFooter copy={track.path_c.copy} label="Option 1A" selected={isSelected(track.path_c.copy)} onToggle={onToggleSubmissionClaim} />}
    </article>
    {showAlternatives && alternatives.length > 0 && <details className="gp-alternatives">
      <summary>Show {alternatives.length} more Path C {alternatives.length === 1 ? "option" : "options"}</summary>
      <div className="gp-alternatives-list">
        {alternatives.map((alt, index) => {
          const classification = classify(alt);
          return <article className={`gp-copy-card${isSelected(alt.copy) ? " is-selected" : ""}`} data-path={classification.path} key={alt.copy}>
            <div className="gp-copy-header">
              <span className="gp-copy-badges"><span className="gp-copy-kicker">Option 1{String.fromCharCode(66 + index)} · Path {classification.path}</span>
                <span className="gp-copy-type">{classification.claim_type}</span></span>
            </div>
            <p className="gp-copy-headline">{alt.copy}</p>
            <p className="gp-copy-explanation"><strong>Why this works:</strong> {alt.why}</p>
            {marketBox(alt.copy)}
            {onToggleSubmissionClaim && <OptionFooter copy={alt.copy} label={`Option 1${String.fromCharCode(66 + index)}`} selected={isSelected(alt.copy)} onToggle={onToggleSubmissionClaim} />}
          </article>;
        })}
      </div>
    </details>}
    <article className={`gp-copy-card${isSelected(track.path_a.copy) ? " is-selected" : ""}`} data-path={targeted.path}>
      <div className="gp-copy-header">
        <span className="gp-copy-badges"><span className="gp-copy-kicker">Option 2 · Path {targeted.path}</span>
          <span className="gp-copy-type">{targeted.claim_type}</span></span>
      </div>
      <h4>{nutrientClaim ? labelVerified ? "Label-verified" : "Label review needed" : originalLabelClaim ? "Ready for review" : "Needs Academic Studies review"}</h4>
      <p className="gp-copy-headline">{track.path_a.copy}</p>
      {!nutrientClaim && <p className="gp-copy-explanation"><strong>Proposed rationale:</strong> {track.path_a.why}</p>}
      {nutrientClaim ? <p className="gp-copy-explanation">{!claimFacts(track) || (nutrition ? !ingredients.length : !labelAvailable)
        ? "Upload or link the official Nutrition Facts Panel and ingredient list to verify this nutrient claim"
        : labelVerified
        ? "The stored label supports this nutrient threshold. Confirm the current label, processing, applicable FDA conditions and disclosures before use."
        : "Review the official Nutrition Facts Panel and ingredient list against this claim. Confirm applicable FDA conditions and disclosures before use."}</p>
        : originalLabelClaim ? <p className="gp-copy-explanation">Confirm product facts and all applicable FDA conditions and disclosures before use.</p> : <>{graph ? doses.length > 0 ? <>
        {doseList(doses.slice(0, 3))}
        {doses.length > 3 && <details className="gp-more-trials"><summary>Show {doses.length - 3} more matched trials</summary>{doseList(doses.slice(3))}</details>}
      </> : <p className="gp-copy-availability">No ingredient-matched human trials found.</p>
        : <p className="gp-copy-availability">Trial matches are unavailable until the graph is loaded.</p>}
      <p className="gp-copy-explanation">Academic Studies must compare the private formulation and ingredient forms with each trial dose.</p></>}
      {onToggleSubmissionClaim && <OptionFooter copy={track.path_a.copy} label="Option 2" selected={isSelected(track.path_a.copy)} onToggle={onToggleSubmissionClaim} />}
    </article>
  </div>;
}

export default function EvidenceChainPanel({ supabase, submissionId, claimStatus, dualTrack, product = null, showTechnical = true, onLabelNutrients, selectedSubmissionClaims, onToggleSubmissionClaim, headerAction }: {
  supabase: SupabaseClient | null;
  submissionId: string;
  claimStatus: string;
  dualTrack: DualTrack | null;
  product?: string | null;
  showTechnical?: boolean;
  onLabelNutrients?: (submissionId: string, nutrients: LabelNutrient[]) => void;
  selectedSubmissionClaims?: string[];
  onToggleSubmissionClaim?: (copy: string) => void;
  headerAction?: ReactNode;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [graph, setGraph] = useState<GraphResult | null>(null);
  const [state, setState] = useState("loading");
  const [stateError, setStateError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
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
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, nextSession) => setSession(nextSession));
    return () => { active = false; subscription.subscription.unsubscribe(); };
  }, [supabase]);

  const api = useCallback(async (path: string, init?: RequestInit): Promise<Record<string, unknown>> => {
    if (!supabase) throw new Error("Supabase is not configured.");
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !data.session) throw new Error("Your session is unavailable. Sign in again.");
    const result = await fetch(path, {
      ...init,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session.access_token}`, ...init?.headers },
    });
    const payload: unknown = await result.json();
    if (!result.ok || !isRecord(payload)) throw new Error(isRecord(payload) && typeof payload.error === "string" ? payload.error : "The evidence chain request failed.");
    return payload;
  }, [supabase]);

  const load = useCallback(async () => {
    const payload = await api(`/api/prototype/graphs?submissionId=${encodeURIComponent(submissionId)}`);
    if (payload.status === "completed") {
      if (typeof payload.runId !== "string" || !Array.isArray(payload.nodes) || !Array.isArray(payload.edges)
        || !Array.isArray(payload.paths) || !Array.isArray(payload.warnings) || !Array.isArray(payload.labels)
        || !Array.isArray(payload.reviews)) throw new Error("The evidence chain service returned an invalid response.");
      setGraph(payload as GraphResult);
      onLabelNutrients?.(submissionId, nutrientsFromLabelExtractions(payload.labels));
    } else {
      setGraph(null);
    }
    setState(typeof payload.status === "string" ? payload.status : "none");
    setStateError(typeof payload.error === "string" ? payload.error : "");
  }, [api, submissionId, onLabelNutrients]);

  // Poll while the audit pipeline is still producing the graph.
  const waiting = state === "loading" || state === "processing" || (state === "none" && claimStatus !== "failed");
  useEffect(() => {
    setGraph(null);
    setState("loading");
    setError("");
  }, [submissionId]);
  useEffect(() => {
    if (!session) return;
    let active = true;
    const run = () => load().catch((caught) => {
      if (active) setError(caught instanceof Error ? caught.message : "Could not load the evidence chain.");
    });
    void run();
    const timer = waiting ? window.setInterval(() => void run(), 8000) : undefined;
    return () => { active = false; if (timer) window.clearInterval(timer); };
  }, [session, load, waiting]);

  async function review(targetId: string, decision: "approved" | "rejected") {
    if (!graph) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/prototype/review", {
        method: "POST",
        body: JSON.stringify({ runId: graph.runId, targetType: "edge", targetId, decision }),
      });
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save your review.");
    } finally { setBusy(false); }
  }

  async function regenerate() {
    setBusy(true);
    setError("");
    try {
      await api("/api/prototype/graphs", { method: "POST", body: JSON.stringify({ submissionId }) });
      setState("processing");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not restart the evidence chain.");
    } finally { setBusy(false); }
  }

  const nodeMap = new Map(graph?.nodes.map((node) => [node.id, node]) ?? []);
  const edgeMap = new Map(graph?.edges.map((edge) => [edge.id, edge]) ?? []);
  const completePaths = graph?.paths.filter((path) => path.hops === 4 && nodeMap.get(path.node_ids[4])?.node_type === "Product") ?? [];
  const connections = graph ? groupLabelConnections(graph.edges, graph.nodes) : [];
  const nutrientClaim = dualTrack && classifyClaimOption({ claimText: dualTrack.path_a.copy,
    productCategory: productCategory(product), storedNutritionFacts: claimFacts(dualTrack) }).claim_type === "Nutrient Content Claim";
  const summary = graph && !nutrientClaim ? summarizeEvidenceChain(graph.nodes, graph.edges, graph.warnings) : null;
  const hasLegacyRejections = graph?.nodes.some((node) => node.review_status === "rejected")
    || graph?.edges.some((edge) => edge.review_status === "rejected"
      && edge.relation_type !== "MEASURED_OUTCOME" && edge.relation_type !== "TESTED_INGREDIENT");
  const reviewControls = (id: string, status: string) => <div className="gp-actions">
    <span className={`gp-status gp-status-${status}`}>{status}</span>
    <button type="button" disabled={busy || status === "approved"} onClick={() => void review(id, "approved")}>Approve</button>
    <button type="button" disabled={busy || status === "rejected"} onClick={() => void review(id, "rejected")}>Reject</button>
  </div>;

  return <section className="gp-embedded" aria-labelledby="evidence-chain-heading">
    <div className="gp-embedded-header"><h4 id="evidence-chain-heading">Evidence chain</h4>{headerAction}</div>
    {error && <p className="gp-error" role="alert">{error}</p>}
    {supabase && !authLoading && session && state === "failed" && <div><p className="gp-error" role="alert">{stateError || "The evidence chain could not be generated."}</p>
      <button type="button" disabled={busy} onClick={() => void regenerate()}>Try again</button></div>}
    {(dualTrack || graph) && <section className="gp-summary" aria-labelledby="gp-summary-heading">
      <div className="gp-summary-heading">
        <h3 id="gp-summary-heading">Marketing Summary</h3>
        {summary && !nutrientClaim && <span className={`gp-summary-badge ${summary.status === "Needs Academic Studies Study Match" ? "is-needs-match" : "is-ready"}`}>{summary.status}</span>}
      </div>
      {dualTrack && <p className="gp-summary-helper">Select one or more claim options below to add them to the Send Submission Form on the right.</p>}
      {graph?.nodes.filter((node) => node.node_type === "Product" && node.review_status !== "rejected")
        .flatMap((node) => Array.isArray(node.properties.label_warnings) ? node.properties.label_warnings.filter((warning): warning is string => typeof warning === "string" && Boolean(warning.trim())) : [])
        .filter((warning, index, warnings) => warnings.indexOf(warning) === index)
        .map((warning) => <p className="gp-label-warning" role="status" key={warning}>{warning}</p>)}
      {dualTrack?.conventional_nutrition && <p className="gp-summary-note">
        {dualTrack.conventional_nutrition.facts.variety} Nutrition Facts: {Object.entries(dualTrack.conventional_nutrition.facts.dv)
          .map(([nutrient, value]) => `${nutrient} ${value}% DV`).join(", ") || "No %DV values available"}.
        {" "}{dualTrack.conventional_nutrition.source_kind === "manual" ? "Manually entered" : "AI-extracted"}; verify the {sourceLink(dualTrack.conventional_nutrition.source_url, "official label") || "official label"} and applicable FDA conditions.
      </p>}
      {dualTrack ? <DualTrackOptions track={dualTrack} graph={graph} product={product} selectedSubmissionClaims={selectedSubmissionClaims} onToggleSubmissionClaim={onToggleSubmissionClaim} />
        : <p className="gp-summary-note">Recommended copy options are unavailable for this dossier.</p>}
      <ol className="gp-checklist" aria-label="Review steps">
        <li><span>1</span> Label check</li>
        <li><span>2</span> {nutrientClaim ? "Ingredient and label conditions check" : "Academic Studies dose & form check"}</li>
        <li><span>3</span> Legal sign-off</li>
      </ol>
      <p className="gp-summary-footer">AI-generated summary — verify label facts and obtain {nutrientClaim ? "Compliance/Legal" : "Academic Studies/Legal"} sign-off before publishing.</p>
    </section>}
    {!supabase ? <p>Supabase is not configured.</p> : authLoading ? <p role="status">Checking your session…</p> : !session
      ? <p>Sign in with an authorized Google account (button at the top of the page) to view and review the evidence chain.</p>
      : <>
        {state === "none" && claimStatus === "failed" && <div><p>No evidence chain was generated because the audit failed.</p>
          <button type="button" disabled={busy} onClick={() => void regenerate()}>Generate evidence chain</button></div>}
        {waiting && <p role="status">The AI is building the evidence chain for this claim. It will appear here automatically.</p>}
        {graph && summary && <>
          {showTechnical && <details className="gp-technical">
            <summary>View Full Technical Evidence Graph (Academic Studies / Legal)</summary>
          <div>
            <p>{hasLegacyRejections ? "This older graph contains rejected facts. " : ""}Regenerating uses the dossier's studies and creates a new graph without carrying over previous reviews.</p>
            <button type="button" disabled={busy} onClick={() => void regenerate()}>Refresh evidence matches</button>
          </div>
          <section className="gp-panel"><h3>Gaps for human review</h3><ul>{graph.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></section>
          <section className="gp-panel"><h3>Official label sources</h3>{graph.labels.map((label) => <div key={label.product_page_url}>
            {sourceLink(label.product_page_url)} · Extracted {new Date(label.extracted_at).toLocaleString()}
            <ul>{label.image_urls.map((url, index) => <li key={url}><a href={url} target="_blank" rel="noreferrer">Supplement Facts image {index + 1}</a></li>)}</ul>
          </div>)}</section>
          <section className="gp-panel"><h3>Walked paths from claim</h3>
            <p>Paths are candidate connections, including unverified and rejected items. Inspect each fact and link below.</p>
            {completePaths.length === 0
              ? <p>No complete four-hop claim-to-product path was found.</p>
              : <ol>{completePaths.slice(0, 25).map((path) => <li key={path.edge_ids.join(":")}>
                {path.node_ids.map((id, index) => {
                  const edge = index > 0 ? edgeMap.get(path.edge_ids[index - 1]) : null;
                  return <span key={id}>{edge && <> {edge.target_id === id ? "—" : "←"} {edge.relation_type}{["MEASURED_OUTCOME", "TESTED_INGREDIENT"].includes(edge.relation_type) ? ` (${edge.review_status})` : ""} {edge.target_id === id ? "→" : "—"} </>}{nodeMap.get(id)?.label}</span>;
                })}
              </li>)}</ol>}
            <p>Showing up to 25 complete paths. Missing or disconnected facts remain visible below.</p>
          </section>
          <section className="gp-panel"><h3>Facts</h3><div className="gp-items">{graph.nodes.map((node) => <article key={node.id}>
            <strong>{node.node_type}: {node.label}</strong><p>{details(node.properties)}</p>{sourceLink(node.source_url)}
            {node.review_status === "rejected" && <span className="gp-status gp-status-rejected">Previously rejected</span>}
          </article>)}</div></section>
          <section className="gp-panel"><h3>Connections</h3><div className="gp-items">{connections.map((group) => {
            const edge = group[0];
            return <article key={edge.id}>
            <strong>{nodeMap.get(edge.source_id)?.label} — {edge.relation_type} → {nodeMap.get(edge.target_id)?.label}</strong>
            {edge.relation_type === "HAS_LABEL_INGREDIENT"
              ? group.flatMap((label) => {
                const observations = Array.isArray(label.properties.label_observations)
                  ? label.properties.label_observations.filter(isRecord) : [];
                return observations.length ? observations.map((observation, index) => <div key={`${label.id}-${index}`}>
                  <p>{details(observation)}</p>{sourceLink(typeof observation.source_image_url === "string" ? observation.source_image_url : label.source_url)}
                </div>) : [<div key={label.id}><p>{details(label.properties)}</p>{sourceLink(label.source_url)}</div>];
              })
              : <><p>{details(edge.properties)}</p>{sourceLink(edge.source_url)}</>}
            {(edge.relation_type === "MEASURED_OUTCOME" || edge.relation_type === "TESTED_INGREDIENT") && reviewControls(edge.id, edge.review_status)}
            {edge.relation_type !== "MEASURED_OUTCOME" && edge.relation_type !== "TESTED_INGREDIENT"
              && group.some((label) => label.review_status === "rejected")
              && <span className="gp-status gp-status-rejected">Previously rejected</span>}
          </article>; })}</div></section>
          <section className="gp-panel"><h3>Review history</h3>{graph.reviews.length === 0 ? <p>No reviews yet.</p> : <ul>{graph.reviews.map((entry, index) => <li key={`${entry.target_id}-${entry.reviewed_at}-${index}`}>
            {entry.reviewer_email} {entry.decision} {entry.target_type} {entry.target_id} · {new Date(entry.reviewed_at).toLocaleString()}
          </li>)}</ul>}</section>
          </details>}
        </>}
      </>}
  </section>;
}
