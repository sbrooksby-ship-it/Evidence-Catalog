"use client";

export type SubmittedClaim = {
  id: string;
  item_code: string;
  proposed_copy: string;
  path_type: "Path A" | "Path C";
  status: string;
  sku: string;
};

const stages: Record<string, { label: string; a: number | null; c: number | null }> = {
  draft: { label: "Draft", a: 15, c: 20 },
  rd_review: { label: "In Academic Studies Review", a: 35, c: null },
  compliance_review: { label: "In Compliance Review", a: 60, c: 50 },
  ia_review: { label: "In IA Review", a: 85, c: 80 },
  revisions_requested: { label: "Revisions Requested", a: 50, c: 50 },
  approved: { label: "Approved & Locked", a: 100, c: 100 },
  rejected: { label: "Rejected", a: null, c: null },
};

export function claimProgress(status: string, path: SubmittedClaim["path_type"]) {
  const stage = stages[status];
  return { label: stage?.label ?? "Unknown stage", percent: stage ? (path === "Path A" ? stage.a : stage.c) : null };
}

export default function SubmittedClaimsSidebar({ claims, loading, error, isOpen, canLocate, onToggle, onLocate, onRetry }: {
  claims: SubmittedClaim[];
  loading: boolean;
  error: string;
  isOpen: boolean;
  canLocate: boolean;
  onToggle: () => void;
  onLocate: (id: string) => void;
  onRetry: () => void;
}) {
  return <aside className={`fd-recent-sidebar cp-my-claims${isOpen ? "" : " is-collapsed"}`} aria-label="My submitted claims">
    <div className="fd-recent-header">
      {isOpen && <div className="fd-recent-title"><h2>My Submitted Claims</h2><span className="fd-recent-count">{loading ? "—" : claims.length}</span></div>}
      <button className="fd-recent-toggle" type="button" onClick={onToggle} aria-expanded={isOpen} aria-controls="my-submitted-claims-list"
        aria-label={isOpen ? "Collapse my submitted claims" : "Expand my submitted claims"}><span aria-hidden="true">{isOpen ? "«" : "»"}</span></button>
    </div>
    <div id="my-submitted-claims-list" className="fd-recent-list" hidden={!isOpen}>
      {loading && <p className="fd-recent-empty">Loading your submitted claims…</p>}
      {error && <div role="alert" className="fd-recent-empty">{error} <button type="button" className="cp-my-retry" onClick={onRetry}>Retry</button></div>}
      {!loading && !error && !claims.length && <p className="fd-recent-empty">You haven’t submitted any claims yet.</p>}
      {!error && claims.map((claim) => {
        const progress = claimProgress(claim.status, claim.path_type);
        return <button type="button" key={claim.id} className="fd-recent-item cp-my-claim" disabled={!canLocate}
          onClick={() => onLocate(claim.id)} aria-label={`Locate ${claim.item_code} on the board`}>
          <strong>{claim.item_code}</strong>
          <span className="fd-recent-claim" title={claim.proposed_copy}>{claim.proposed_copy}</span>
          <span className="cp-my-meta">
            <span className="cp-my-product">{claim.sku}</span>
            <span className={`cp-my-stage${claim.status === "revisions_requested" ? " is-revision" : ""}`}>{progress.label}</span>
          </span>
          {progress.percent !== null ? <>
            <span className="cp-my-progress-label"><span>{claim.path_type}</span><strong>{progress.percent}%</strong></span>
            <span className="cp-my-progress" role="progressbar" aria-label={`${claim.item_code} completion`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
              <span className={claim.status === "revisions_requested" ? "is-revision" : ""} style={{ width: `${progress.percent}%` }} />
            </span>
          </> : <span className="cp-my-unavailable">{claim.path_type} · Progress unavailable</span>}
        </button>;
      })}
    </div>
  </aside>;
}
