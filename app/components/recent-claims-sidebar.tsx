"use client";

import { AlertCircle, Clock, FileCheck2, X } from "lucide-react";
import type { Ref } from "react";
import type { DualTrack } from "./dossier-utils";

type RecentClaim = {
  id: string;
  topic_title: string | null;
  proposed_claim: string;
  product: string | null;
  status: "pending" | "processing" | "completed" | "failed";
  dual_track: DualTrack | null;
};

type Props = {
  claims: RecentClaim[];
  loading: boolean;
  maxClaims: number;
  selectedId: string;
  newlyFiledId?: string;
  listRef?: Ref<HTMLDivElement>;
  unreadIds: Set<string>;
  isOpen: boolean;
  onToggle: () => void;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
};

export default function RecentClaimsSidebar({ claims, loading, maxClaims, selectedId, newlyFiledId, listRef, unreadIds, isOpen, onToggle, onSelect, onRemove }: Props) {
  return <aside className={`fd-recent-sidebar${isOpen ? "" : " is-collapsed"}`} aria-label="Recent claims">
    <div className="fd-recent-header">
      {isOpen && <div className="fd-recent-title"><h2>Recent claims</h2><span className="fd-recent-count">{loading ? "—" : `${claims.length}/${maxClaims}`}</span></div>}
      <button className="fd-recent-toggle" type="button" onClick={onToggle} aria-expanded={isOpen} aria-controls="recent-claims-list"
        aria-label={isOpen ? "Collapse recent claims" : "Expand recent claims"} title={isOpen ? "Collapse recent claims" : "Expand recent claims"}>
        <span aria-hidden="true">{isOpen ? "«" : "»"}</span>
      </button>
    </div>
    <div ref={listRef} id="recent-claims-list" className="fd-recent-list" hidden={!isOpen}>
      {loading && <p className="fd-recent-empty">Loading audit threads…</p>}
      {!loading && claims.length === 0 && <p className="fd-recent-empty">No recent claims. Reopen one from the claim folders.</p>}
      {claims.map((claim) => {
        const processing = claim.status === "pending" || claim.status === "processing";
        const selectedPath = claim.dual_track?.selected_track;
        const paths = selectedPath ? [selectedPath === "path_a" ? "A" : "C"] : [
          ...(claim.dual_track?.path_a.copy ? ["A"] : []),
          ...(claim.dual_track?.path_c.copy && claim.dual_track.path_c_status !== "copy_unavailable"
            && !/^Product label facts could not be verified\./.test(claim.dual_track.path_c.copy) ? ["C"] : []),
        ];
        const title = claim.topic_title || claim.proposed_claim || "Claim audit";
        return <div className="fd-recent-entry" key={claim.id}>
          <button className={`fd-recent-item${selectedId === claim.id ? " is-active" : ""}${newlyFiledId === claim.id ? " is-newly-filed" : ""}`} type="button"
            onClick={() => onSelect(claim.id)} aria-current={selectedId === claim.id ? "page" : undefined} title={title}>
            {newlyFiledId === claim.id && <span className="fd-recent-filed">✓ Just filed</span>}
            <span className="fd-recent-claim">{claim.proposed_claim || title}</span>
            <span className="fd-recent-product">{claim.product || "Product not specified"}</span>
            <span className="fd-recent-meta">
              {paths.length ? <span className="fd-recent-paths" aria-label={selectedPath ? "Selected path" : "Available paths"}>
                {paths.map((path) => <span className="fd-recent-path" key={path}>Path {path}</span>)}
              </span> : <span className="fd-recent-no-path">Path not assigned</span>}
              <span className={`fd-recent-status is-${claim.status}`}>
                {processing ? <Clock className="is-spinning" aria-hidden="true" /> : claim.status === "failed" ? <AlertCircle aria-hidden="true" /> : <FileCheck2 aria-hidden="true" />}
                {claim.status}
              </span>
            </span>
            {unreadIds.has(claim.id) && <span className="fd-unread-badge" aria-label="New audit result">1</span>}
          </button>
          <button className="fd-recent-remove" type="button" onClick={() => onRemove(claim.id)} aria-label={`Remove ${title} from recent claims`} title={`Remove ${title} from recent claims`}>
            <X aria-hidden="true" />
          </button>
        </div>;
      })}
    </div>
  </aside>;
}
