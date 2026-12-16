"use client";

export default function SubmissionClaimButton({ copy, selected, onToggle, disabled = false }: {
  copy: string;
  selected: boolean;
  onToggle: (copy: string) => void;
  disabled?: boolean;
}) {
  return <button className="fd-add-submission" type="button" disabled={disabled} aria-pressed={selected}
    aria-label={`${selected ? "Remove" : "Add"} ${copy} ${selected ? "from" : "to"} submission`}
    onClick={() => onToggle(copy)}>
    {selected ? <><span>✓ Added</span><span className="fd-remove-action"> · Remove</span></> : "+ Add to Submission"}
  </button>;
}
