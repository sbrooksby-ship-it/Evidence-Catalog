"use client";

export default function SubmissionClaimButton({ copy, selected, onToggle, disabled = false, optionLabel }: {
  copy: string;
  selected: boolean;
  onToggle: (copy: string) => void;
  disabled?: boolean;
  optionLabel?: string;
}) {
  return <button className="fd-add-submission" type="button" disabled={disabled} aria-pressed={selected}
    aria-label={`${selected ? "Remove" : "Add"} ${optionLabel ? `${optionLabel}: ` : ""}${copy} ${selected ? "from" : "to"} submission`}
    onClick={() => onToggle(copy)}>
    {optionLabel
      ? selected ? "✓ Added to Form · Remove" : `+ Add ${optionLabel} →`
      : selected ? <><span>✓ Added</span><span className="fd-remove-action"> · Remove</span></> : "+ Add to Submission"}
  </button>;
}
