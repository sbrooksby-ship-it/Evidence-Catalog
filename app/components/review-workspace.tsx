"use client";
import { teamLabel } from "./team-label";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, ClipboardCheck, Download, FileText, FlaskConical, Leaf, Link2, Printer, RotateCcw, ShieldCheck, Upload, X } from "lucide-react";
import PrintDossier, { claimIntentDescription, claimIntentSummary, type PrintableDossier } from "./print-dossier";
import { authoritativeEvidenceScore, isBlockedEvidenceSource, parseStudySources, reportField, splitStudySources } from "./dossier-utils";
import { hasProductIdentity, pathCRulesFor, prohibitedCopyTerms } from "../../compliance-policy";
import { formCompatibilityLabel, matchedTrialDoses, type SummaryEdge, type SummaryNode } from "./evidence-chain-summary";
import { parseNutritionFacts } from "../../conventional-food";
import { isConventionalFood } from "../../product-registry";
import MarketReferences from "./market-references";
import { isHumanRct } from "./study-design";

export type Attachment = { id: string; kind: "file" | "link"; name: string; url?: string; content_type?: string; size?: number; note?: string; added_by: string; added_at: string };
type Item = { id: string; item_code: string; path_type: string; assigned_team: string; proposed_copy: string; status: string; stage_entered_at: string; review_token?: string; substantiation_attachments?: Attachment[]; similar_to_claim_id?: string; channel_approval_only?: boolean };
export type Substantiation = { canEdit: boolean; onUpload: (file: File) => Promise<void>; onLink: (title: string, url: string, note: string) => Promise<void>; onDownload: (id: string, name: string) => Promise<void> };
type Event = { created_at: string; decision?: string; reviewer_role?: string; reviewer_email?: string; proposed_copy?: string; revised_copy?: string | null; feedback_notes?: string; actor_email?: string; previous_copy?: string; notes?: string };
type Stage = { changed_at: string; from_status: string; to_status: string };
export type ReviewDetail = PrintableDossier & { item: Item; package: PrintableDossier["package"] & { department: string; original_marketing_input: string; google_doc_url?: string | null };
  reviews: Event[]; revisions: Event[]; stages: Stage[]; siblings: Item[]; canResubmit: boolean };
type Decision = "approved" | "revisions_requested" | "rejected";
type Props = { data: ReviewDetail; onBack: () => void; onSibling: (id: string) => void; onNext?: () => void; onDecision?: (decision: Decision, copy: string, notes: string, requestId: string) => Promise<void>;
  onResubmit?: (copy: string, notes: string, requestId: string) => Promise<void>; substantiation?: Substantiation; error?: string; busy?: boolean };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => typeof value === "string" && value.trim() ? value.trim() : "Not reported";
const records = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter(isRecord) : [];
const uniqueBy = <T,>(list: T[], keys: (entry: T) => unknown[]): T[] => {
  const seen = new Set<string>(); const out: T[] = [];
  for (const entry of list) {
    const ids = keys(entry).filter((value): value is string => typeof value === "string" && value.trim() !== "").map((value) => value.trim().toLowerCase());
    if (ids.some((id) => seen.has(id))) continue;
    ids.forEach((id) => seen.add(id)); out.push(entry);
  }
  return out;
};
const statusText = (value: string) => value.replaceAll("_", " ");

function sourceUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) ? url.toString() : null; } catch { return null; }
}

const approveLabel: Record<string, string> = { rd_review: "Approve & Send to Compliance", compliance_review: "Approve & Send to IA", ia_review: "Approve & Lock" };
const sizeText = (bytes?: number) => bytes ? bytes > 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB` : "";

function SubstantiationPanel({ attachments, tools, status, busy }: { attachments: Attachment[]; tools?: Substantiation; status: string; busy?: boolean }) {
  const [title, setTitle] = useState(""); const [url, setUrl] = useState(""); const [note, setNote] = useState("");
  const [over, setOver] = useState(false); const [working, setWorking] = useState(false); const [problem, setProblem] = useState("");
  const editable = Boolean(tools?.canEdit) && status === "rd_review";
  if (!editable && !attachments.length) return null;
  async function run(task: () => Promise<void>) {
    setWorking(true); setProblem("");
    try { await task(); } catch (reason) { setProblem(reason instanceof Error ? reason.message : "That did not save."); } finally { setWorking(false); }
  }
  const files = (list: FileList | null) => { const file = list?.[0]; if (file && tools) void run(() => tools.onUpload(file)); };
  return <section className="rw-card rw-substantiation"><SectionTitle icon={FlaskConical} eyebrow="ACADEMIC STUDIES EVIDENCE" title="Academic Studies Substantiation & Study Upload" />
    {editable && tools && <div className="rw-sub-form">
      <label className={`rw-dropzone${over ? " is-over" : ""}`} onDragOver={(event) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(event) => { event.preventDefault(); setOver(false); files(event.dataTransfer.files); }}>
        <Upload size={20} /><strong>Drop a study or document here</strong><small>PDF, Word, Excel, text, CSV, PNG or JPEG · 10 MB maximum</small>
        <input type="file" disabled={busy || working} accept=".pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,.png,.jpg,.jpeg" onChange={(event) => { files(event.target.files); event.target.value = ""; }} /></label>
      <div className="rw-sub-link"><input value={title} maxLength={200} placeholder="Citation or study title" onChange={(event) => setTitle(event.target.value)} />
        <input value={url} maxLength={2000} placeholder="https://study-link" onChange={(event) => setUrl(event.target.value)} />
        <input value={note} maxLength={1000} placeholder="Note for Compliance and IA (optional)" onChange={(event) => setNote(event.target.value)} />
        <button type="button" disabled={busy || working || !url.trim()} onClick={() => void run(async () => { await tools.onLink(title.trim(), url.trim(), note.trim()); setTitle(""); setUrl(""); setNote(""); })}><Link2 size={14} /> Add link</button></div>
      {problem && <p className="rw-error" role="alert">{problem}</p>}</div>}
    {attachments.length ? <div className="rw-sub-list">{attachments.map((entry) => { const link = entry.kind === "link" ? sourceUrl(entry.url) : null;
      return <article key={entry.id} className="rw-sub-card"><span className="rw-section-icon">{entry.kind === "file" ? <FileText size={16} /> : <Link2 size={16} />}</span>
        <div><strong>{entry.name}</strong><small>{entry.kind === "file" ? `File ${sizeText(entry.size)}`.trim() : "Study link"} · added by {entry.added_by}</small>{entry.note && <p>{entry.note}</p>}</div>
        {entry.kind === "file" ? <button type="button" disabled={!tools} onClick={() => tools && void run(() => tools.onDownload(entry.id, entry.name))}><Download size={14} /> Download</button>
          : link ? <a href={link} target="_blank" rel="noreferrer">Open <ArrowUpRight size={13} /></a> : null}</article>; })}</div>
      : <p className="rw-empty">No substantiation has been attached yet. Add files, links or notes before approving.</p>}
    {!editable && problem && <p className="rw-error" role="alert">{problem}</p>}</section>;
}

function SectionTitle({ icon: Icon, eyebrow, title }: { icon: typeof FileText; eyebrow: string; title: string }) {
  return <div className="rw-section-title"><span className="rw-section-icon"><Icon size={18} /></span><div><span className="rw-eyebrow">{eyebrow}</span><h2>{title}</h2></div></div>;
}

export default function ReviewWorkspace({ data, onBack, onSibling, onNext, onDecision, onResubmit, substantiation, error, busy }: Props) {
  const [copy, setCopy] = useState(data.item.proposed_copy);
  const [notes, setNotes] = useState("");
  const [localError, setLocalError] = useState("");
  const request = useRef<{ key: string; id: string } | null>(null);
  const submitting = useRef(false);
  const shell = useRef<HTMLDivElement>(null);
  const back = useRef(onBack);
  back.current = () => { if (!submitting.current) onBack(); };
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    shell.current?.querySelector<HTMLElement>("button")?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") { event.preventDefault(); back.current(); return; }
      if (event.key !== "Tab" || !shell.current) return;
      const controls = Array.from(shell.current.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], textarea:not(:disabled), summary, input:not(:disabled)")).filter((control) => control.getClientRects().length > 0);
      if (!controls.length) return;
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("keydown", onKeyDown); document.body.style.overflow = overflow; previous?.focus(); };
  }, []);
  useEffect(() => { setCopy(data.item.proposed_copy); setNotes(""); setLocalError(""); request.current = null; }, [data.item.id, data.item.stage_entered_at, data.item.proposed_copy]);
  const snapshot = isRecord(data.package.dossier_snapshot) ? data.package.dossier_snapshot : {};
  const intentDescription = claimIntentDescription(snapshot);
  const claim = isRecord(snapshot.claim) ? snapshot.claim : {};
  const graph = isRecord(snapshot.graph) ? snapshot.graph : {};
  const report = typeof claim.ai_evaluation === "string" ? claim.ai_evaluation : "";
  const supporting = typeof claim.supporting_study === "string" ? claim.supporting_study : null;
  const parsedStudies = splitStudySources(
    uniqueBy(parseStudySources(supporting, null), (study) => [study.url, study.title]),
  );
  const excerpts = uniqueBy(records(snapshot.retrievedStudyExcerpts), (entry) => [entry.sourceUrl, entry.url, entry.title])
    .filter((entry) => {
      const url = sourceUrl(entry.sourceUrl || entry.url);
      return url !== null && authoritativeEvidenceScore(url) !== null
        && !isBlockedEvidenceSource(url, text(entry.title), text(entry.content));
    });
  const nodes = records(graph.nodes).filter((node) => typeof node.id === "string" && typeof node.node_type === "string" && typeof node.label === "string" && isRecord(node.properties) && typeof node.review_status === "string") as SummaryNode[];
  const edges = records(graph.edges).filter((edge) => typeof edge.id === "string" && typeof edge.source_id === "string" && typeof edge.target_id === "string" && typeof edge.relation_type === "string" && isRecord(edge.properties) && typeof edge.review_status === "string") as SummaryEdge[];
  const doses = matchedTrialDoses(nodes, edges);
  const graphStudies = uniqueBy(nodes.filter((node) => node.node_type === "Study" && node.review_status !== "rejected"
    && ![...parsedStudies.featured, ...parsedStudies.remaining].some((study) => node.source_url && study.url === node.source_url)
    && !excerpts.some((entry) => node.source_url && (entry.sourceUrl === node.source_url || entry.url === node.source_url))), (node) => [node.source_url, node.label]);
  const clinicalCandidates = [
    ...[...parsedStudies.featured, ...parsedStudies.remaining].map((study) => {
      const design = study.design || "";
      const human = study.studyType?.toLowerCase() === "human"
        || (/\bhuman\b/i.test(design) && !/\bnon[-\s]?human\b/i.test(design));
      return { key: study.url, score: study.authoritativeScore ?? 0, humanRct: isHumanRct(design, human) };
    }),
    ...excerpts.map((entry) => {
      const design = text(entry.design);
      const human = String(entry.studyType).toLowerCase() === "human" || /\bhuman\b/i.test(design);
      return { key: String(entry.sourceUrl || entry.url), score: authoritativeEvidenceScore(String(entry.sourceUrl || entry.url)) ?? 0,
        humanRct: isHumanRct(design, human) };
    }),
    ...graphStudies.map((node) => {
      const design = String(node.properties.design ?? "");
      const human = String(node.properties.study_kind ?? "").toLowerCase() === "human" || /\bhuman\b/i.test(design);
      return { key: String(node.source_url), score: authoritativeEvidenceScore(String(node.source_url)) ?? 0,
        humanRct: isHumanRct(design, human) };
    }),
  ].sort((a, b) => Number(b.humanRct) - Number(a.humanRct) || b.score - a.score);
  const clinicalKeys = new Set(clinicalCandidates.slice(0, 3).map((entry) => entry.key));
  const studies = [...parsedStudies.featured, ...parsedStudies.remaining].filter((study) => clinicalKeys.has(study.url));
  const visibleExcerpts = excerpts.filter((entry) => clinicalKeys.has(String(entry.sourceUrl || entry.url)));
  const visibleGraphStudies = graphStudies.filter((node) => clinicalKeys.has(String(node.source_url)));
  const track = isRecord(claim.dual_track) ? claim.dual_track : {};
  const generalSources = uniqueBy(records(track.general_sources), (entry) => [entry.url, entry.title]).filter((entry) => sourceUrl(entry.url)
    && authoritativeEvidenceScore(String(entry.url)) !== null && !isBlockedEvidenceSource(String(entry.url), text(entry.title))
    && !studies.some((study) => study.url === entry.url) && !excerpts.some((excerpt) => excerpt.sourceUrl === entry.url || excerpt.url === entry.url)
    && !visibleGraphStudies.some((node) => node.source_url === entry.url))
    .sort((a, b) => (authoritativeEvidenceScore(String(b.url)) ?? 0) - (authoritativeEvidenceScore(String(a.url)) ?? 0))
    .slice(0, 3);
  const labels = records(graph.labels);
  const panels = Array.from(labels.flatMap((label) => records(label.extracted_facts).map((panel) => ({ panel, label }))).reduce((unique, entry) => {
    const key = text(entry.panel.name).toLowerCase();
    if (!unique.has(key)) unique.set(key, { ...entry, panel: { ...entry.panel, ingredients: uniqueBy(records(entry.panel.ingredients), (item) => [item.name]) } });
    return unique;
  }, new Map<string, { panel: Record<string, unknown>; label: Record<string, unknown> }>()).values());
  const firstRevision = [...data.revisions].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
  const originalCopy = firstRevision?.previous_copy || data.item.proposed_copy;
  const nutritionEntry = records(snapshot.conventional_nutrition).find((entry) => entry.copy === originalCopy && entry.path === data.item.path_type.slice(-1));
  const nutritionLabel = nutritionEntry && isRecord(nutritionEntry.label) ? nutritionEntry.label : null;
  const nutrition = nutritionLabel && typeof nutritionEntry?.variety === "string" ? parseNutritionFacts(nutritionLabel.facts, nutritionEntry.variety) : null;
  const nutritionSource = sourceUrl(nutritionLabel?.source_url);
  const screening = records(snapshot.screening).filter((entry) => entry.copy === originalCopy && entry.path === data.item.path_type.slice(-1));
  const currentScreening = originalCopy === data.item.proposed_copy;
  const documentUrl = sourceUrl(data.package.google_doc_url);
  const googleDoc = documentUrl && new URL(documentUrl).protocol === "https:" && new URL(documentUrl).hostname === "docs.google.com" ? documentUrl : null;
  const risk = reportField(report, ["Substantiation Risk", "Regulatory risk"]);
  const classification = reportField(report, ["Classification"]);
  const flagged = (currentScreening && screening.some((entry) => entry.verdict === "new_search")) || /high|disease|violation/i.test(`${risk} ${classification}`);
  const assessed = risk !== "Not specified in audit report" || classification !== "Not specified in audit report" || (currentScreening && screening.length > 0);
  const timeline = [
    ...data.reviews.map((event) => ({ time: event.created_at, title: `${teamLabel(event.reviewer_role) || "Reviewer"} · ${statusText(event.decision || "decision")}`, actor: event.reviewer_email, copy: event.revised_copy, notes: event.feedback_notes })),
    ...data.revisions.map((event) => ({ time: event.created_at, title: "Revision resubmitted", actor: event.actor_email, copy: event.revised_copy, notes: event.notes })),
    ...data.stages.map((stage) => ({ time: stage.changed_at, title: `${statusText(stage.from_status)} → ${statusText(stage.to_status)}`, actor: undefined, copy: undefined, notes: undefined })),
  ].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  const pathA = data.item.path_type === "Path A";
  const identityRequired = pathCRulesFor(data.package.sku)?.identities ?? null;
  const identityOk = hasProductIdentity(data.item.proposed_copy, data.package.sku);
  const banned = prohibitedCopyTerms(data.item.proposed_copy, data.package.sku);
  const needsRedline = !identityOk || banned.length > 0;
  const reviewable = data.item.status === "rd_review" || data.item.status === "compliance_review" || data.item.status === "ia_review";
  const returnTeam = [...data.reviews].reverse().find((event) => event.decision === "revisions_requested")?.reviewer_role ?? (pathA ? "R&D" : "Compliance");
  const returnTeamLabel = teamLabel(returnTeam);
  async function submit(decision: Decision | "resubmit") {
    if (submitting.current) return;
    const changed = copy.trim() !== data.item.proposed_copy.trim();
    if (decision === "revisions_requested" && !changed && !notes.trim()) { setLocalError("Add a rewrite or notes before requesting revisions."); return; }
    if (decision === "resubmit" && !copy.trim()) { setLocalError("Enter revised copy before resubmitting."); return; }
    setLocalError("");
    const key = JSON.stringify([decision, copy, notes, data.item.stage_entered_at]);
    if (!request.current || request.current.key !== key) request.current = { key, id: crypto.randomUUID() };
    submitting.current = true;
    try {
      if (decision === "resubmit") await onResubmit?.(copy, notes, request.current.id);
      else await onDecision?.(decision, changed ? copy : "", notes, request.current.id);
    } catch (reason) { setLocalError(reason instanceof Error ? reason.message : "Could not save your changes."); }
    finally { submitting.current = false; }
  }
  return <div ref={shell} className="rw-shell" role="dialog" aria-modal="true" aria-label={`Review workspace ${data.item.item_code}`}>
    <PrintDossier data={data} />
    <header className="rw-topbar"><button className="rw-back" type="button" disabled={busy} onClick={onBack}><ArrowLeft size={16} /> Back to Pipeline</button>
      <div className="rw-crumb"><span>{data.package.package_code}</span><span>/</span><strong>{data.item.item_code}</strong></div>
      <span className={`rw-status is-${data.item.status}`}>{statusText(data.item.status)}</span>
      {onNext && <button className="rw-next" type="button" disabled={busy} onClick={onNext}>Next in queue <ArrowRight size={15} /></button>}
      <button className="rw-print" type="button" onClick={() => window.print()}><Printer size={16} /> Export / Print Dossier</button></header>
    <div className="rw-content"><div className="rw-intro"><div><p className="rw-eyebrow">CLAIM REVIEW WORKSPACE <span> / </span> {data.item.path_type.toUpperCase()}</p>
      <h1>Review the details.<br /><em>Make the call.</em></h1><p>A clear view of the claim, evidence and decisions in one place.</p></div>
      <div className="rw-intro-mark"><ClipboardCheck size={25} /><span>Evidence<br />before action</span></div></div>
      {data.item.similar_to_claim_id && <p>Similar claim reference: {data.item.similar_to_claim_id}</p>}
      {data.item.channel_approval_only && <p role="status">Channel approval only · Existing approved wording · Path C · Academic Studies skipped.</p>}
      <div className="rw-layout"><main className="rw-main">
        <section className="rw-card rw-claim"><SectionTitle icon={FileText} eyebrow="THE CLAIM" title="Claim under review" />
          <blockquote>“{data.item.proposed_copy}”</blockquote><div className="rw-context"><span>SUBMITTER&apos;S CLAIM INTENT · AI SUMMARY</span>
            <p>{claimIntentSummary(snapshot) || "Not available."}</p><p>AI summary of the submitter&apos;s description; not evidence of substantiation.</p>
            {intentDescription && intentDescription !== data.package.original_marketing_input.trim()
              && <details><summary>Original description to Ivy</summary><p>{intentDescription}</p></details>}
            <details><summary>Original submission theme</summary><p>{data.package.original_marketing_input || "Not provided."}</p></details></div>
          <dl className="rw-metadata"><div><dt>Channel</dt><dd className="rw-channels">{data.package.channel ? data.package.channel.split(",").map((value) => value.trim()).filter(Boolean).map((value) => <span key={value}>{value}</span>) : "Not reported"}</dd></div>{[["Product", data.package.sku], ["Division", data.package.department], ["Submitted by", data.package.submitter_name]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "Not reported"}</dd></div>)}</dl>
          {googleDoc && <a className="rw-doc-link" href={googleDoc} target="_blank" rel="noreferrer">Open existing Google Doc <ArrowUpRight size={13} /></a>}</section>
        {pathA ? <>
        <section className="rw-card"><div className="rw-title-row"><SectionTitle icon={ShieldCheck} eyebrow="IVY'S ASSESSMENT" title="Substantiation & Scope Assessment" />
          <span className={`rw-assessment ${flagged && currentScreening ? "is-flag" : ""}`}>{!currentScreening ? "Review required" : !assessed ? "Not assessed" : flagged ? "Flag" : screening.some((entry) => entry.verdict === "related") ? "In scope" : "Review required"}</span></div>
          <p className="rw-disclaimer">Saved dossier assessment · not an approval or proof of substantiation. Revisions may require a new assessment.</p>
          <dl className="rw-facts">{[["Classification", classification], ["Substantiation risk", risk], ["Study design", reportField(report, ["Study design"])], ["Sample size", reportField(report, ["Sample size (n)", "Sample size"])], ["Clinical outcomes", reportField(report, ["Clinical Outcomes"])]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          {pathA && doses.some((entry) => ["different", "route_mismatch", "route_review", "unspecified"].includes(entry.compatibility)) && <div className="rw-warning" role="note"><strong>Form / dose discrepancy</strong>{doses.filter((entry) => entry.compatibility !== "match").map((entry) => <p key={entry.id}>{entry.ingredients.join(", ") || "Study ingredient"} · {entry.dose || "dose not reported"} — {formCompatibilityLabel(entry.compatibility)}. Compare against the product's proprietary blend ratios.</p>)}</div>}
          {screening.map((entry, index) => <p className="rw-screening" key={index}><strong>Pre-flight screening{currentScreening ? "" : " of original copy"}:</strong> {text(entry.explanation)}</p>)}
          {report && <details className="rw-report"><summary>Read full assessment <ChevronDown size={15} /></summary><p>{report.replace(/\*\*/g, "")}</p></details>}</section>
        <section className="rw-card"><SectionTitle icon={FlaskConical} eyebrow="THE RESEARCH" title="Clinical studies & evidence" />
          <p className="rw-disclaimer">Source details are extracted from the saved dossier and require review.</p>
          {studies.length || visibleExcerpts.length || visibleGraphStudies.length || generalSources.length ? <div className="rw-studies">{studies.map((study, index) => {
            const dose = doses.find((entry) => entry.sourceUrl === study.url);
            return <article className="rw-study" key={`${study.url}-${index}`}><div className="rw-study-head"><span className="rw-study-num">{String(index + 1).padStart(2, "0")}</span><div><h3>{study.title}</h3>{sourceUrl(study.url) && <a href={sourceUrl(study.url) || undefined} target="_blank" rel="noreferrer">View source <ArrowUpRight size={13} /></a>}</div></div>
              <p><strong>Design / n</strong> {study.design || "Not reported"} · {study.sampleSize || "Not reported"}</p><p><strong>Ingredient / dose</strong> {study.testedIngredients || dose?.ingredients.join(", ") || "Not reported"} · {study.dose || dose?.dose || "Not reported"}</p>
              <span className="rw-form-badge">{dose ? formCompatibilityLabel(dose.compatibility) : study.form ? `${study.form} · Form needs review` : "Form needs review"}</span></article>;
          })}{visibleExcerpts.filter((entry) => !studies.some((study) => study.url === entry.url || study.url === entry.sourceUrl)).map((entry, index) => <article className="rw-study" key={`excerpt-${index}`}><h3>{text(entry.title)}</h3>{sourceUrl(entry.sourceUrl || entry.url) && <a href={sourceUrl(entry.sourceUrl || entry.url) || undefined} target="_blank" rel="noreferrer">View source <ArrowUpRight size={13} /></a>}<p>{text(entry.content)}</p></article>)}
            {visibleGraphStudies.map((node) => { const dose = doses.find((entry) => entry.id === node.id); const url = sourceUrl(node.source_url); return <article className="rw-study" key={node.id}><h3>{node.label}</h3>{url && <a href={url} target="_blank" rel="noreferrer">View source <ArrowUpRight size={13} /></a>}
              <p><strong>Design / n</strong> {text(node.properties.design)} · {text(node.properties.sample_size)}</p><p><strong>Ingredient / dose</strong> {dose?.ingredients.join(", ") || "Not reported"} · {text(node.properties.dose)}</p><span className="rw-form-badge">{dose ? formCompatibilityLabel(dose.compatibility) : "Form needs review"}</span></article>; })}
            {generalSources.map((entry, index) => <article className="rw-study" key={`general-${index}`}><h3>{text(entry.title)}</h3><a href={sourceUrl(entry.url) || undefined} target="_blank" rel="noreferrer">View source <ArrowUpRight size={13} /></a><p>General study source · Details not reported</p></article>)}</div>
            : supporting ? <div className="rw-study"><h3>Supporting study notes</h3><p className="rw-supporting">{supporting}</p></div> : <div className="rw-empty"><FlaskConical size={18} /> No matching clinical studies retrieved — Academic Studies formulation review required.</div>}</section>
        </> : data.item.channel_approval_only ? <section className="rw-card rw-compliance">
          <SectionTitle icon={ShieldCheck} eyebrow="COMPLIANCE REVIEW" title="Path C · Channel approval only" />
          <p>Review the requested channels for the existing approved wording. Academic Studies substantiation review is not required. Any wording changes must be submitted as a new claim.</p>
        </section> : <section className="rw-card rw-compliance"><div className="rw-title-row"><SectionTitle icon={ShieldCheck} eyebrow="COMPLIANCE REVIEW" title="Path C Compliance & Identity Check" />
          <span className={`rw-assessment ${needsRedline ? "is-flag" : ""}`}>{needsRedline ? "Needs Redline" : "In Scope"}</span></div>
          <p className="rw-disclaimer">Automated check of the copy under review against company Path C redlines · not an approval.</p>
          <dl className="rw-facts"><div><dt>Statement of Identity</dt><dd>{identityRequired ? `${identityOk ? "Verified" : "Missing"} — ${identityRequired.join(" / ")}` : "No SKU identity rule applies"}</dd></div>
            <div><dt>Prohibited-term check</dt><dd>{banned.length ? `Found: ${banned.join(", ")}` : "No prohibited terms found"}</dd></div>
            <div><dt>Claim type</dt><dd>{isConventionalFood(data.package.sku) ? "Food identity, process or label-based content — confirm all applicable requirements" : "Routine / identity claim — no clinical substantiation required"}</dd></div></dl>
          {screening.length ? screening.map((entry, index) => <p className="rw-screening" key={index}><strong>Path C screening{currentScreening ? "" : " of original copy"}:</strong> {text(entry.explanation)}</p>) : <p className="rw-screening"><strong>Path C screening:</strong> No saved screening rationale for this copy.</p>}</section>}
        {!pathA && <section className="rw-card rw-market-references">
          <SectionTitle icon={Link2} eyebrow="MARKET CONTEXT" title="Similar market wording" />
          <MarketReferences references={track.market_references} copy={data.item.proposed_copy} brief />
        </section>}
        <section className="rw-card"><SectionTitle icon={Leaf} eyebrow="PRODUCT FACTS" title="Label & blend breakdown" />
          <p className="rw-disclaimer">AI-extracted label information · confirm against the source label.</p>
          {nutrition && <div className="rw-label-body">
            <h3>{nutrition.variety} Nutrition Facts</h3>
            <p>Stored AI extraction; confirm the current label and all applicable FDA requirements. For no-added-sugar claims, check the ingredient, processing and disclosure requirements of 21 CFR 101.60(c)(2).</p>
            {!currentScreening && <p>These values were attached to the original copy; reassess the revised claim and current label.</p>}
            <p>Serving size: {nutrition.serving_size || "Not reported"} · Calories: {nutrition.calories ?? "Not reported"} · Added sugars: {nutrition.added_sugars_g === null ? "Not reported" : `${nutrition.added_sugars_g} g`} · Dietary fiber: {nutrition.dietary_fiber_g === null ? "Not reported" : `${nutrition.dietary_fiber_g} g`}</p>
            <ul>{Object.entries(nutrition.dv).map(([name, value]) => {
              const row = nutrition.nutrients?.find((item) => item.nutrient_name.toLowerCase() === name);
              return <li key={name}>{name}: {value}% DV{row?.amount !== null && row?.amount !== undefined ? ` (${row.amount} ${row.unit ?? ""})` : ""}</li>;
            })}</ul>
            {nutritionSource && <a href={nutritionSource} target="_blank" rel="noreferrer">Nutrition source <ArrowUpRight size={13} /></a>}
            {typeof nutritionLabel?.scraped_at === "string" && <p>Stored extraction date: {nutritionLabel.scraped_at}</p>}
          </div>}
          {panels.length ? panels.map(({ panel, label }, index) => <details className="rw-label" key={index}><summary><span><Leaf size={15} /> <strong>{text(panel.name)}</strong></span><span>{text(panel.blend_total)} <ChevronDown size={15} /></span></summary>
            <div className="rw-label-body"><p>Serving size: {text(panel.serving_size)} · {panel.proprietary_blend === true ? "Proprietary blend" : panel.proprietary_blend === false ? "Not a proprietary blend" : "Blend status not reported"}</p>
              <p>{records(panel.ingredients).map((ingredient) => text(ingredient.name)).join(", ") || "Ingredients not reported."}</p>
              {[panel.source_image_url, ...(Array.isArray(label.image_urls) ? label.image_urls : [])].filter((value, i, all) => all.indexOf(value) === i).map((value, i) => { const url = sourceUrl(value); return url ? <a href={url} target="_blank" rel="noreferrer" key={url}>Label image {i + 1} <ArrowUpRight size={13} /></a> : null; })}</div></details>)
            : !nutrition && <div className="rw-empty"><Leaf size={18} /> Label panels are unavailable in this dossier.</div>}</section>
        <SubstantiationPanel attachments={data.item.substantiation_attachments ?? []} tools={substantiation} status={data.item.status} busy={busy} />
        {!pathA && <details className="rw-technical rw-reference"><summary>Original Package Context (Path A Assessment &amp; Studies — Reference Only) <ChevronDown size={15} /></summary>
          <div className="rw-reference-body"><p className="rw-disclaimer">Path C routine claims do not rely on clinical studies. This Path A material is shown for context only.</p>
            <dl className="rw-facts">{[["Classification", classification], ["Substantiation risk", risk]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
            {studies.length || visibleExcerpts.length ? <ul>{studies.map((study, index) => <li key={`${study.url}-${index}`}>{study.title}{sourceUrl(study.url) && <> · <a href={sourceUrl(study.url) || undefined} target="_blank" rel="noreferrer">source</a></>}</li>)}{visibleExcerpts.filter((entry) => !studies.some((study) => study.url === entry.url || study.url === entry.sourceUrl)).map((entry, index) => <li key={`excerpt-${index}`}>{text(entry.title)}</li>)}</ul> : <p>No studies were retrieved.</p>}</div></details>}
        <details className="rw-technical"><summary>Raw technical snapshot (JSON) <ChevronDown size={15} /></summary><pre>{JSON.stringify(snapshot, null, 2)}</pre></details>
      </main><aside className="rw-aside">
        <section className="rw-side-card"><span className="rw-eyebrow">IN THIS PACKAGE</span><h2>Sibling items</h2><p>Each claim moves independently.</p>
          <div className="rw-siblings">{data.siblings.map((sibling) => <button key={sibling.id} type="button" disabled={busy} className={sibling.id === data.item.id ? "is-current" : ""} onClick={() => onSibling(sibling.id)}><span><strong>{sibling.item_code}</strong><small>{sibling.path_type}</small></span><span className={`rw-status is-${sibling.status}`}>{statusText(sibling.status)}</span></button>)}</div></section>
        <section className="rw-side-card rw-action"><span className="rw-eyebrow">REVIEW & SIGN-OFF</span><h2>{reviewable && onDecision ? "Your decision" : data.item.status === "revisions_requested" && onResubmit ? "Revise this claim" : "Review status"}</h2>
          <p>{reviewable && onDecision ? `This item is assigned to ${teamLabel(data.item.assigned_team)}. Your decision will be recorded in the audit history.` : data.item.status === "revisions_requested" && onResubmit ? `Return your revision to ${returnTeamLabel} for review.` : "No action is available to your account at this stage."}</p>
          {(reviewable && onDecision || data.item.status === "revisions_requested" && onResubmit) && <><label>Revised copy / redline<textarea value={copy} disabled={busy} maxLength={500} onChange={(event) => setCopy(event.target.value)} /></label>
            {reviewable && onDecision && <p className="rw-redline-note">A redline is recorded in the review history; it does not replace the current claim. Request revisions to have the submitter update it.</p>}
            <label>Review notes / rationale<textarea value={notes} disabled={busy} maxLength={5000} onChange={(event) => setNotes(event.target.value)} placeholder="Share context for the next reviewer…" /></label>
            {reviewable && onDecision ? <div className="rw-actions"><button disabled={busy} className="rw-approve" type="button" onClick={() => void submit("approved")}><Check size={16} /> {approveLabel[data.item.status] ?? "Approve"}</button><button disabled={busy} type="button" onClick={() => void submit("revisions_requested")}><RotateCcw size={15} /> Request revisions</button><button disabled={busy} className="rw-reject" type="button" onClick={() => void submit("rejected")}><X size={15} /> Reject</button></div>
              : <div className="rw-actions"><button disabled={busy} className="rw-approve" type="button" onClick={() => void submit("resubmit")}><RotateCcw size={15} /> Resubmit revision</button></div>}</>}
          {(localError || error) && <p className="rw-error" role="alert">{localError || error}</p>}</section>
        <section className="rw-side-card"><span className="rw-eyebrow">THE PAPER TRAIL</span><h2>Discussion & history</h2>
          {timeline.length ? <ol className="rw-timeline">{timeline.map((event, index) => <li key={`${event.time}-${index}`}><strong>{event.title}</strong><small>{event.actor ? `${event.actor} · ` : ""}{new Date(event.time).toLocaleString()}</small>{event.copy && <p>{event.copy}</p>}{event.notes && <p>{event.notes}</p>}</li>)}</ol> : <p>No review activity yet.</p>}</section>
      </aside></div>
    </div>
  </div>;
}
