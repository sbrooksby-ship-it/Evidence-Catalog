"use client";

import { useEffect, useRef, useState } from "react";
import { claimFacts, marketingOptionLabels, parsePastedSubmissionClaims, type DualTrack } from "./dossier-utils";
import { REVIEW_CHANNELS, hasProductIdentity, prohibitedCopyTerms } from "../../compliance-policy";
import { isConventionalFood, productCategory } from "../../product-registry";
import { classifyClaimOption, type ClaimClassification, type ClaimFacts } from "../../claim-classification";
import type { ApprovedClaimOption } from "./approved-claim-options";
import { resolveVariety } from "../../conventional-food";

type Props = {
  submissionId: string;
  track: DualTrack | null;
  product?: string | null;
  selectedSubmissionClaims: string[];
  onRemoveClaim: (copy: string) => void;
  onAddClaims: (copies: string[]) => void;
  onRemoveClaims: (copies: string[]) => void;
  storedFacts?: ClaimFacts | null;
  headers: () => Promise<Record<string, string>>;
  defaultName?: string;
  defaultDepartment?: string;
  onOpenSharedClaim?: (id: string) => void;
  onViewPipeline?: () => void;
  approvedClaims?: ApprovedClaimOption[];
};

type Screening = { path: "A" | "C"; copy: string; verdict: "related" | "new_search"; explanation: string };
type SimilarClaim = { copy: string; status: string };
type DuplicateWarning = { signature: string; confirmation: string; claims: SimilarClaim[]; checked: boolean[] };

export function DuplicateClaimWarning({ product, claims, checked, onCheck, onTrack, trackingCopy = null, tracked = [] }: {
  product: string | null; claims: SimilarClaim[]; checked: boolean[]; onCheck: (index: number, checked: boolean) => void;
  onTrack?: (copy: string) => void; trackingCopy?: string | null; tracked?: string[];
}) {
  return <div className="fd-duplicate-warning" role="alert">
    {claims.map((claim, index) => <div key={`${index}-${claim.copy}`}>
      <p>A similar claim for {product} is currently <strong className="fd-duplicate-status">{claim.status === "approved" ? "Approved & Locked" : "In Review"}</strong>: “{claim.copy}”</p>
      {onTrack && <button type="button" className="fd-track-claim" disabled={trackingCopy !== null || tracked.includes(claim.copy)} onClick={() => onTrack(claim.copy)}>
        {tracked.includes(claim.copy) ? "✓ Tracking in my pipeline" : trackingCopy === claim.copy ? "Adding…" : "+ Track this claim in my pipeline"}</button>}
      <label><input type="checkbox" checked={checked[index] ?? false} required
        onChange={(event) => onCheck(index, event.target.checked)} /> I acknowledge a similar claim is already in review and confirm my wording is distinct enough to push through.</label>
    </div>)}
  </div>;
}

export function SubmissionFeedback({ submitted, message, screening, classify, onStartAnother, onViewPipeline, linkedOnly = false, channelApprovalCount = 0 }: {
  submitted: boolean;
  message: string;
  screening: Screening[];
  classify: (copy: string) => ClaimClassification;
  onStartAnother: () => void;
  onViewPipeline?: () => void;
  linkedOnly?: boolean;
  channelApprovalCount?: number;
}) {
  if (submitted) return <>
    <p role="status">{linkedOnly ? "Linked to the existing claim." : channelApprovalCount > 0
      ? "Sent to Compliance via Path C for channel approval only. Any other new claims remain drafts pending admin routing."
      : "Created as a draft, admin routing is pending."}</p>
    {onViewPipeline && <>
      <p className="fd-pipeline-hint">You can follow this claim as it moves through review in the Claims Pipeline.</p>
      <button type="button" className="fd-view-pipeline" onClick={onViewPipeline}>View in Claims Pipeline →</button>
    </>}
    <button type="button" onClick={onStartAnother}>Start another package</button>
  </>;
  return <>
    {message && <p role="status">{message}</p>}
    {screening.length > 0 && <ul>{screening.map((item, index) => <li key={index}><strong>Path {item.path}: {item.copy}</strong> · {classify(item.copy).claim_type} — {item.verdict === "new_search" ? "Flagged for reviewers: new search or different path may be needed. " : "Within dossier scope; review required. "}{item.explanation}</li>)}</ul>}
  </>;
}

function parseScreening(value: unknown): Screening[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const entry: Record<string, unknown> = Object.fromEntries(Object.entries(item));
    if ((entry.path !== "A" && entry.path !== "C") || typeof entry.copy !== "string"
      || (entry.verdict !== "related" && entry.verdict !== "new_search") || typeof entry.explanation !== "string") return [];
    return [{ path: entry.path, copy: entry.copy, verdict: entry.verdict, explanation: entry.explanation }];
  });
}

export default function ReviewPackageForm({ submissionId, track, product = null, selectedSubmissionClaims, onRemoveClaim, onAddClaims, onRemoveClaims, storedFacts, headers, defaultName = "", defaultDepartment = "", onOpenSharedClaim, onViewPipeline, approvedClaims = [] }: Props) {
  const classify = (copy: string) => ({ copy, ...classifyClaimOption({ claimText: copy, productCategory: productCategory(product), storedNutritionFacts: storedFacts ?? claimFacts(track) }) });
  const variations = selectedSubmissionClaims.map(classify);
  const optionLabels = marketingOptionLabels(track, product);
  const previousClaims = useRef(new Set(selectedSubmissionClaims));
  const listRef = useRef<HTMLUListElement>(null);
  const [handoff, setHandoff] = useState<{ sequence: number; copies: string[] } | null>(null);
  useEffect(() => {
    const added = selectedSubmissionClaims.filter((copy) => !previousClaims.current.has(copy));
    previousClaims.current = new Set(selectedSubmissionClaims);
    if (added.length) setHandoff((previous) => ({ sequence: (previous?.sequence ?? 0) + 1, copies: added }));
  }, [selectedSubmissionClaims]);
  useEffect(() => {
    if (handoff && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [handoff]);
  const [name, setName] = useState(defaultName);
  const [department, setDepartment] = useState(defaultDepartment);
  const [channels, setChannels] = useState<string[]>([]);
  useEffect(() => { setName((current) => current || defaultName); }, [defaultName]);
  useEffect(() => { setDepartment((current) => current || defaultDepartment); }, [defaultDepartment]);
  const [rawInput, setRawInput] = useState("");
  const [additional, setAdditional] = useState("");
  const [screening, setScreening] = useState<Screening[]>([]);
  const [message, setMessage] = useState("");
  const [trackingCopy, setTrackingCopy] = useState<string | null>(null);
  const [trackedCopies, setTrackedCopies] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [linkedOnly, setLinkedOnly] = useState(false);
  const [channelApprovalCount, setChannelApprovalCount] = useState(0);
  const [checkedApprovals, setCheckedApprovals] = useState<{ key: string; claims: ApprovedClaimOption[] } | null>(null);
  const [duplicateWarning, setDuplicateWarning] = useState<DuplicateWarning | null>(null);
  const requestId = useRef<{ id: string; signature: string } | null>(null);
  const channel = REVIEW_CHANNELS.filter((item) => channels.includes(item)).join(", ");
  const signature = JSON.stringify({ submissionId, name, department, channel, rawInput, variations });
  const warning = duplicateWarning?.signature === signature ? duplicateWarning : null;
  useEffect(() => { setDuplicateWarning(null); }, [signature]);
  const approvalLookupKey = JSON.stringify({ product, copies: selectedSubmissionClaims, channels, variety: track?.conventional_variety });
  useEffect(() => {
    if (!product || !selectedSubmissionClaims.length || selectedSubmissionClaims.length > 10) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        const response = await fetch("/api/approved-claim-options?exact=1", { method: "POST", headers: await headers(),
          signal: controller.signal, body: JSON.stringify({ product, copies: selectedSubmissionClaims, channels,
            variety: track?.conventional_variety ?? resolveVariety(...selectedSubmissionClaims) }) });
        const data: unknown = await response.json();
        if (!response.ok || !data || typeof data !== "object" || !("matches" in data) || !Array.isArray(data.matches)) {
          throw new Error("Approved claim channel status could not be checked.");
        }
        const claims: ApprovedClaimOption[] = data.matches.map((entry: unknown) => {
          if (!entry || typeof entry !== "object" || !("id" in entry) || typeof entry.id !== "string"
            || !("copy" in entry) || typeof entry.copy !== "string"
            || !("path_type" in entry) || (entry.path_type !== "Path A" && entry.path_type !== "Path C")
            || !("source" in entry) || (entry.source !== "pipeline" && entry.source !== "legacy_approved")
            || !("approved_channels" in entry) || !(entry.approved_channels === null || Array.isArray(entry.approved_channels)
              && entry.approved_channels.every((channel: unknown) => typeof channel === "string"))) {
            throw new Error("Approved claim channel status returned invalid data.");
          }
          return { id: entry.id, copy: entry.copy, path_type: entry.path_type, source: entry.source, approved_channels: entry.approved_channels };
        });
        if (!controller.signal.aborted) setCheckedApprovals({ key: approvalLookupKey, claims });
      })().catch((error) => { if (!controller.signal.aborted) console.warn("Approved claim channel status lookup failed.", error); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  // The key captures the request values without restarting for identical cart arrays.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approvalLookupKey, headers]);
  const normalize = (copy: string) => copy.toLowerCase().trim().replace(/[\s.,;:!?'"()]+$/g, "");
  const currentApprovals = checkedApprovals?.key === approvalLookupKey ? checkedApprovals.claims : approvedClaims;

  function addPasted(text: string): boolean {
    const copies = parsePastedSubmissionClaims(text);
    if (!copies) {
      setMessage("Enter one or more variations, each up to 500 characters.");
      return false;
    }
    onAddClaims(copies);
    setAdditional("");
    setMessage("");
    return true;
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (additional.trim()) {
      setMessage("Add the entered variations to the submission before sending.");
      return;
    }
    if (!variations.length || variations.length > 10 || variations.some((variation) => variation.copy.length > 500)) {
      setMessage("Select or enter 1–10 variations, each up to 500 characters.");
      return;
    }
    if (!channels.length) { setMessage("Select at least one channel."); return; }
    if (warning && !warning.checked.every(Boolean)) return;
    setBusy(true);
    setMessage("");
    setScreening([]);
    let sent = false;
    try {
      const auth = await headers();
      sent = true;
      if (!requestId.current || requestId.current.signature !== signature) requestId.current = { id: crypto.randomUUID(), signature };
      const response = await fetch("/api/review-package", {
        method: "POST", headers: auth,
        body: JSON.stringify({ requestId: requestId.current.id, submissionId, name, department, channel, rawInput, variations,
          ...(warning ? { similarAcknowledged: true, similarConfirmation: warning.confirmation } : {}) }),
      });
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new Error("Unreadable response. Check the sheet before retrying to avoid duplicates."); }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Unreadable response. Check the sheet before retrying.");
      const result = payload as { error?: unknown; screening?: unknown; confirmationRequired?: unknown; confirmation?: unknown; similar?: unknown; linked?: unknown; created?: unknown; channelApprovalCount?: unknown };
      if (result.confirmationRequired === true) {
        if (typeof result.confirmation !== "string" || !Array.isArray(result.similar) || !result.similar.length
          || !result.similar.every((entry: unknown) => entry && typeof entry === "object" && !Array.isArray(entry)
            && "copy" in entry && typeof entry.copy === "string" && "status" in entry
            && typeof entry.status === "string" && ["rd_review", "compliance_review", "ia_review", "approved"].includes(entry.status))) {
          throw new Error("The duplicate claim check returned an invalid response. Nothing was submitted.");
        }
        const claims: SimilarClaim[] = result.similar.map((entry: { copy: string; status: string }) => ({ copy: entry.copy, status: entry.status }));
        setDuplicateWarning({ signature, confirmation: result.confirmation, claims, checked: claims.map(() => false) });
        return;
      }
      setScreening(parseScreening(result.screening));
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Submission failed. Check the sheet before retrying.");
      if (!Array.isArray(result.linked) || !result.linked.every((id: unknown) => typeof id === "string")
        || typeof result.created !== "boolean") throw new Error("Unreadable response. Check the pipeline before retrying.");
      onRemoveClaims(variations.map((variation) => variation.copy));
      setDuplicateWarning(null);
      setLinkedOnly(!result.created && result.linked.length > 0);
      setChannelApprovalCount(typeof result.channelApprovalCount === "number" ? result.channelApprovalCount : 0);
      setSubmitted(true);
      if (result.linked.length) onOpenSharedClaim?.(result.linked[0]);
    } catch (error) {
      setMessage(error instanceof TypeError && sent ? "Connection lost. Check the sheet before retrying to avoid duplicates."
        : error instanceof Error ? error.message : "Could not send the review package.");
    } finally {
      setBusy(false);
    }
  }

  async function trackSimilar(copy: string) {
    setTrackingCopy(copy);
    setMessage("");
    try {
      const response = await fetch("/api/review-package", {
        method: "POST", headers: await headers(),
        body: JSON.stringify({ requestId: crypto.randomUUID(), submissionId, name, department, channel, rawInput, variations, trackSimilar: true, trackCopy: copy }),
      });
      const payload: unknown = await response.json().catch(() => null);
      const tracked = payload && typeof payload === "object" && "tracked" in payload && Array.isArray(payload.tracked)
        ? payload.tracked.filter((id: unknown): id is string => typeof id === "string") : [];
      if (!response.ok || !tracked.length) throw new Error(payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string" ? payload.error : "The claim could not be added to your pipeline.");
      setTrackedCopies((current) => [...current, copy]);
      setMessage("Added to your pipeline. Look for the red 1 on the claim and click it to follow its progress.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The claim could not be added to your pipeline.");
    } finally {
      setTrackingCopy(null);
    }
  }

  return <form className="fd-review-package" onSubmit={submit}>
    <h4>Send Submission Form <span aria-live="polite"><span key={handoff?.sequence ?? 0} className={`fd-submission-count${handoff ? " is-handoff" : ""}`}>{variations.length} selected</span></span></h4>
    <p>Choose the potential claim you want reviewed. Automated categories and routing are drafts, not regulatory approval; reviewers must verify the copy and label.</p>
    {isConventionalFood(product) && <p>At submission, Ivy assigns each claim to Path C for identity or label-threshold content, or Path A for physiological or unverified nutrient claims. An admin routes the resulting drafts.</p>}
    {track?.path_c_status === "label_unavailable" && <p role="status">Label facts could not be verified. Confirm the current label before using any copy.</p>}
    <fieldset disabled={busy}>
      <legend>Selected claims</legend>
      <div key={handoff?.sequence ?? 0} className={`fd-submission-cart${handoff ? " is-handoff" : ""}`}>
      {variations.length === 0 ? <p className="fd-submission-empty">Add claims from Marketing Summary, Ivy, or pasted variations.</p>
        : <ul ref={listRef} className="fd-submission-list">{variations.map((option) => {
          const needsRevision = option.path === "C" && (prohibitedCopyTerms(option.copy, product).length > 0 || !hasProductIdentity(option.copy, product));
          const label = optionLabels.get(option.copy.trim());
          const approved = currentApprovals.find((item) => normalize(item.copy) === normalize(option.copy));
          return <li className={`fd-submission-item${handoff?.copies.includes(option.copy) ? " is-new" : ""}`} key={option.copy}>
            <div>{label && <span className="fd-submission-option">{label}</span>}<strong>{option.copy}</strong><span className="fd-claim-path" data-path={option.path}>Path {option.path} · {option.claim_type}</span>
              {approved && <span className="fd-claim-path">Approved &amp; Locked{approved.approved_channels?.length
                ? ` · ${approved.approved_channels.join(", ")}` : " · Channel approval unknown"}</span>}
              {approved && channels.length > 0
                && (!approved.approved_channels?.length || channels.some((channel) => !approved.approved_channels?.includes(channel)))
                && <span className="fd-submission-warning">This is an approved claim — send submission form for channel approval</span>}
              {needsRevision && !approved && <span className="fd-submission-warning">Path C wording or product identity needs revision before submission.</span>}</div>
            <button type="button" onClick={() => onRemoveClaim(option.copy)} aria-label={`Remove ${option.copy} from submission`}>× Remove</button>
          </li>;
        })}</ul>}
      </div>
      <details className="fd-review-extra">
        <summary>Paste additional variations</summary>
        <label className="fd-field"><span className="fd-field-label">Additional variations — one per line</span>
          <textarea value={additional} onChange={(event) => setAdditional(event.target.value)} maxLength={5000} placeholder="Paste claim variations from the discussion"
            onPaste={(event) => { event.preventDefault(); const text = event.clipboardData.getData("text"); if (!addPasted(text)) setAdditional(text); }} /></label>
        <button className="fd-add-submission" type="button" onClick={() => addPasted(additional)}>+ Add pasted variations</button>
      </details>
      <div className="fd-review-fields">
        <label className="fd-field"><span className="fd-field-label">Submitter name</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength={150} required /></label>
        <label className="fd-field"><span className="fd-field-label">Division</span><input value={department} onChange={(event) => setDepartment(event.target.value)} maxLength={150} required /></label>
        <fieldset className="fd-field fd-channel-group"><legend className="fd-field-label">Channels (select one or more)</legend>
          <div className="fd-channel-pills">{REVIEW_CHANNELS.map((item) => <label key={item} className={channels.includes(item) ? "is-on" : ""}>
            <input type="checkbox" checked={channels.includes(item)} onChange={(event) => setChannels((previous) => event.target.checked ? [...previous, item] : previous.filter((value) => value !== item))} />{item}
          </label>)}</div></fieldset>
      </div>
      <label className="fd-field"><span className="fd-field-label">Original submission theme (optional)</span>
        <textarea value={rawInput} onChange={(event) => setRawInput(event.target.value)} maxLength={3000}
          placeholder={track?.marketing_context?.trim() ? "Add a separate submission theme if helpful." : "The original idea is not saved with this dossier; add it here if available."} /></label>
      <p className="fd-review-intent-note">{track?.marketing_context?.trim()
        ? "Your Workshop description will be summarized for reviewers; any theme added here is saved separately."
        : "If you add a theme, it will be summarized for reviewers."}</p>
      {warning && <DuplicateClaimWarning product={product} claims={warning.claims} checked={warning.checked} onTrack={(copy) => void trackSimilar(copy)} trackingCopy={trackingCopy} tracked={trackedCopies}
        onCheck={(index, checked) => setDuplicateWarning((current) => current && current.signature === signature
          ? { ...current, checked: current.checked.map((value, position) => position === index ? checked : value) } : current)} />}
      <button className="fd-find-studies" type="submit" disabled={submitted || Boolean(warning && !warning.checked.every(Boolean))}>
        {busy ? "Checking and sending…" : warning ? "Confirm & Push Through" : "Send Submission Form"}</button>
    </fieldset>
    <SubmissionFeedback submitted={submitted} message={message} screening={screening} classify={classify} linkedOnly={linkedOnly} channelApprovalCount={channelApprovalCount} onViewPipeline={onViewPipeline}
      onStartAnother={() => { requestId.current = null; setSubmitted(false); setLinkedOnly(false); setChannelApprovalCount(0); setDuplicateWarning(null); setAdditional(""); setScreening([]); setMessage(""); }} />
  </form>;
}
