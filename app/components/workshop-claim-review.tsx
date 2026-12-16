"use client";

import type { Ref } from "react";
import { LoaderCircle } from "lucide-react";

export function IvyRecommendedClaim({ claim, selected, onUse }: {
  claim: string;
  selected: boolean;
  onUse: (claim: string) => void;
}) {
  return <div className={`fd-recommended-claim${selected ? " is-active" : ""}`}>
    <span>Ivy&apos;s recommended claim</span>
    <blockquote>{claim}</blockquote>
    <button type="button" aria-pressed={selected} onClick={() => onUse(claim)}>
      {selected ? "✓ Loaded below — Click Find Studies ↓" : "Use this claim ↓"}
    </button>
  </div>;
}

export type FiledClaimStatus = "pending" | "processing" | "completed" | "failed";

export default function WorkshopClaimReview({ claim, ivyLoaded, searching, productSelected, pulse, containerRef, filedStatus, onChange, onBlur, onFindStudies }: {
  claim: string;
  ivyLoaded: boolean;
  searching: boolean;
  productSelected: boolean;
  pulse: number;
  containerRef: Ref<HTMLDivElement>;
  filedStatus?: FiledClaimStatus;
  onChange: (claim: string) => void;
  onBlur: () => void;
  onFindStudies: () => void;
}) {
  const ready = Boolean(claim.trim()) && productSelected;
  return <div ref={containerRef} className="fd-form fd-claim-review">
    <label className="fd-field fd-claim-field">
      <span className="fd-field-head fd-claim-review-head">
        <span className="fd-field-label">Proposed claim</span>
        {ivyLoaded && <span className="fd-ivy-loaded" role="status">✓ Loaded from Ivy · Next step: hit Find Studies below ↓</span>}
        <span className="fd-field-meta">{claim.length} / 180</span>
      </span>
      <span className="fd-handoff-field">
        <textarea className={ivyLoaded ? "is-ivy-loaded" : ""}
          value={claim} onBlur={onBlur} onChange={(event) => onChange(event.target.value)} maxLength={180}
          placeholder="Type a claim, or let Ivy suggest one above..." required />
        {Boolean(pulse) && ivyLoaded && <span key={pulse} className="fd-handoff-pulse" aria-hidden="true" />}
      </span>
    </label>
    <div className="fd-find-studies-step">
      <span className="fd-handoff-button">
        <button className={`fd-find-studies${ready ? " is-ready" : ""}`}
          type="button" disabled={searching || !ready} onClick={onFindStudies}>
          {searching ? <>Filing claim... <LoaderCircle aria-hidden="true" /></> : filedStatus ? "File this claim again →" : "Find Studies & File Claim →"}
        </button>
        {Boolean(pulse) && ready && <span key={pulse} className="fd-handoff-pulse" aria-hidden="true" />}
      </span>
      {filedStatus ? <div className={`fd-filed-confirmation is-${filedStatus}`} role="status">
        <strong>✓ Claim filed</strong>
        <span>{filedStatus === "pending" ? "Queued for processing."
          : filedStatus === "processing" ? "Processing label and study evidence."
          : filedStatus === "completed" ? "Analysis complete."
          : "Analysis failed. Open the claim for details."} Follow its status in Recent claims.</span>
      </div> : <p>Step 2: Checks label &amp; study evidence and adds this claim to Recent claims</p>}
    </div>
  </div>;
}
