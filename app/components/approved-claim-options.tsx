"use client";

export type ApprovedClaimOption = {
  id: string;
  copy: string;
  path_type: "Path A" | "Path C";
  source: "pipeline" | "legacy_approved";
  approved_channels: string[] | null;
};

export function ApprovedClaimOptions({ options, onUse }: { options: ApprovedClaimOption[]; onUse: (copy: string) => void }) {
  return <>{options.map((option) => <div className="fd-approved-option" key={option.id}>
    <strong>✓ Pre-Approved Option Already on File</strong>
    <span>Approved &amp; Locked · {option.path_type}</span>
    <p>“{option.copy}”</p>
    <small>{option.approved_channels?.length
      ? `Approved channels: ${option.approved_channels.join(", ")}`
      : "Channel approval not recorded."}</small>
    <small>This is an approved claim — send submission form for channel approval</small>
    <button type="button" onClick={() => onUse(option.copy)}>Use Approved Claim ↓</button>
  </div>)}</>;
}
