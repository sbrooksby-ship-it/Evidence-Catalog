"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import MarketReferences from "./market-references";
import { authoritativeEvidenceScore, isBlockedEvidenceSource, parseStudySources, splitStudySources } from "./dossier-utils";

type ReviewEvent = { created_at: string; reviewer_role?: string; reviewer_email?: string; decision?: string;
  proposed_copy?: string; revised_copy?: string | null; feedback_notes?: string };
type RevisionEvent = { created_at: string; actor_email?: string; previous_copy?: string; revised_copy?: string | null; notes?: string };
export type PrintableDossier = {
  item: { item_code: string; path_type: string; proposed_copy: string; status: string };
  package: { package_code: string; sku: string; channel: string; submitter_name: string; created_at: string; dossier_snapshot: unknown; original_marketing_input?: string };
  reviews: ReviewEvent[];
  revisions: RevisionEvent[];
  stages?: { changed_at: string; from_status: string; to_status: string }[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function claimIntentSummary(snapshot: unknown): string | null {
  return isRecord(snapshot) && typeof snapshot.claim_intent_summary === "string" && snapshot.claim_intent_summary.trim()
    ? snapshot.claim_intent_summary.trim() : null;
}

export function claimIntentDescription(snapshot: unknown): string | null {
  if (!isRecord(snapshot) || snapshot.claim_intent_source !== "ivy_conversation" || !isRecord(snapshot.claim)
    || !isRecord(snapshot.claim.dual_track) || typeof snapshot.claim.dual_track.marketing_context !== "string") return null;
  return snapshot.claim.dual_track.marketing_context.trim() || null;
}

function label(key: string): string {
  return key.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (letter) => letter.toUpperCase());
}

function EvidenceValue({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === "") return <span>Not available</span>;
  if (Array.isArray(value)) return value.length
    ? <ol>{value.map((entry, index) => <li key={index}><EvidenceValue value={entry} /></li>)}</ol>
    : <span>None recorded</span>;
  if (isRecord(value)) return <dl>{Object.entries(value).map(([key, entry]) =>
    <div key={key}><dt>{label(key)}</dt><dd><EvidenceValue value={entry} /></dd></div>)}</dl>;
  return <span>{String(value)}</span>;
}

export function DossierContent({ data }: { data: PrintableDossier }) {
  const snapshot = isRecord(data.package.dossier_snapshot) ? data.package.dossier_snapshot : {};
  const intentDescription = claimIntentDescription(snapshot);
  const claim = isRecord(snapshot.claim) ? snapshot.claim : {};
  const track = isRecord(claim.dual_track) ? claim.dual_track : {};
  const supportingStudies = splitStudySources(parseStudySources(
    typeof claim.supporting_study === "string" ? claim.supporting_study : null, null,
  ));
  const generalSources = Array.isArray(track.general_sources) ? track.general_sources.filter(isRecord).flatMap((entry) => {
    const url = typeof entry.url === "string" ? entry.url : "";
    const title = typeof entry.title === "string" ? entry.title : url;
    const score = authoritativeEvidenceScore(url);
    return score === null || isBlockedEvidenceSource(url, title) ? [] : [{ ...entry, authoritativeScore: score }];
  }).sort((a, b) => Number(b.authoritativeScore) - Number(a.authoritativeScore)).slice(0, 3) : [];
  const timeline = [
    ...data.reviews.map((event) => ({ time: event.created_at, title: `${event.reviewer_role || "Reviewer"} (${event.reviewer_email || "unknown"}): ${(event.decision || "decision").replaceAll("_", " ")}`,
      proposed: event.proposed_copy, copy: event.revised_copy, notes: event.feedback_notes })),
    ...data.revisions.map((event) => ({ time: event.created_at, title: `${event.actor_email || "Submitter"} resubmitted`,
      proposed: event.previous_copy, copy: event.revised_copy, notes: event.notes })),
    ...(data.stages ?? []).map((stage) => ({ time: stage.changed_at, title: `${stage.from_status.replaceAll("_", " ")} → ${stage.to_status.replaceAll("_", " ")}`,
      proposed: undefined, copy: undefined, notes: undefined })),
  ].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  return <article className="dossier-print">
    <h1>Claim Review Dossier</h1>
    <dl className="dossier-print-meta">
      <div><dt>Package</dt><dd>{data.package.package_code}</dd></div>
      <div><dt>Item</dt><dd>{data.item.item_code}</dd></div>
      <div><dt>SKU</dt><dd>{data.package.sku}</dd></div>
      <div><dt>Channel</dt><dd>{data.package.channel}</dd></div>
      <div><dt>Path</dt><dd>{data.item.path_type}</dd></div>
      <div><dt>Submitter</dt><dd>{data.package.submitter_name}</dd></div>
      <div><dt>Submitted</dt><dd>{data.package.created_at}</dd></div>
      <div><dt>Status</dt><dd>{data.item.status.replaceAll("_", " ")}</dd></div>
    </dl>
    <h2>Current proposed / revised copy</h2><p>{data.item.proposed_copy}</p>
    <h2>Submitter&apos;s claim intent (AI summary)</h2>
    <p>{claimIntentSummary(snapshot) || "Not available."}</p>
    <p>AI summary of the submitter&apos;s description; not evidence of substantiation.</p>
    {intentDescription && intentDescription !== data.package.original_marketing_input?.trim()
      && <><h3>Original description to Ivy</h3><p>{intentDescription}</p></>}
    {data.package.original_marketing_input && <><h3>Original submission theme</h3><p>{data.package.original_marketing_input}</p></>}
    <h2>Evidence chain and studies</h2>
    <h3>Audit report</h3><EvidenceValue value={claim.ai_evaluation} />
    {data.item.path_type === "Path A" && <><h3>Retrieved studies and evidence</h3><EvidenceValue value={[...supportingStudies.featured, ...supportingStudies.remaining]} /></>}
    {data.item.path_type === "Path C" && <>
      <h3>Market references</h3>
      <MarketReferences references={track.market_references} copy={data.item.proposed_copy} brief />
    </>}
    {data.item.path_type === "Path C" && <><h3>Top general evidence sources</h3><EvidenceValue value={generalSources} /></>}
    {snapshot.conventional_nutrition !== undefined && <><h3>Nutrition Facts attached for review</h3><p>AI-extracted; verify the current label and all applicable FDA conditions and disclosures.</p><EvidenceValue value={snapshot.conventional_nutrition} /></>}
    <h2>Review and revision history</h2>
    {timeline.length ? <ol>{timeline.map((event, index) => <li key={index}>
      <strong>{event.title}</strong><p>{event.time}</p>
      {event.proposed && <p>Previous / reviewed copy: {event.proposed}</p>}
      {event.copy && <p>Revised copy: {event.copy}</p>}
      {event.notes && <p>Notes: {event.notes}</p>}
    </li>)}</ol> : <p>No review decisions or revisions recorded.</p>}
  </article>;
}

export default function PrintDossier({ data }: { data: PrintableDossier }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  return mounted ? createPortal(<DossierContent data={data} />, document.body) : null;
}
