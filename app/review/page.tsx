"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useRef, useState } from "react";
import PrintDossier, { type PrintableDossier } from "../components/print-dossier";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const supabase: SupabaseClient | null = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;
type ReviewData = PrintableDossier & {
  item: { item_code: string; path_type: string; assigned_team: string; proposed_copy: string; status: string; stage_entered_at: string };
  package: { sku: string; package_code: string; channel: string; submitter_name: string; created_at: string; google_doc_url: string | null; dossier_snapshot: unknown };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reviewData(value: unknown): ReviewData | null {
  if (!isRecord(value) || !isRecord(value.item) || !isRecord(value.package)) return null;
  const item = value.item; const pkg = value.package;
  if (typeof item.item_code !== "string" || typeof item.path_type !== "string" || typeof item.assigned_team !== "string"
    || typeof item.proposed_copy !== "string" || typeof item.status !== "string" || typeof item.stage_entered_at !== "string"
    || typeof pkg.sku !== "string" || typeof pkg.package_code !== "string" || typeof pkg.channel !== "string"
    || typeof pkg.submitter_name !== "string" || typeof pkg.created_at !== "string"
    || !Array.isArray(value.reviews) || !Array.isArray(value.revisions)
    || !value.reviews.every((entry: unknown) => isRecord(entry) && typeof entry.created_at === "string")
    || !value.revisions.every((entry: unknown) => isRecord(entry) && typeof entry.created_at === "string")
    || !(pkg.google_doc_url === null || typeof pkg.google_doc_url === "string")) return null;
  const text = (entry: Record<string, unknown>, key: string) => typeof entry[key] === "string" ? entry[key] : undefined;
  const reviews = value.reviews.map((entry: Record<string, unknown>) => ({
    created_at: text(entry, "created_at") || "", reviewer_role: text(entry, "reviewer_role"),
    reviewer_email: text(entry, "reviewer_email"), decision: text(entry, "decision"), proposed_copy: text(entry, "proposed_copy"),
    revised_copy: text(entry, "revised_copy"), feedback_notes: text(entry, "feedback_notes"),
  }));
  const revisions = value.revisions.map((entry: Record<string, unknown>) => ({
    created_at: text(entry, "created_at") || "", actor_email: text(entry, "actor_email"),
    previous_copy: text(entry, "previous_copy"), revised_copy: text(entry, "revised_copy"), notes: text(entry, "notes"),
  }));
  return { item: { item_code: item.item_code, path_type: item.path_type, assigned_team: item.assigned_team,
    proposed_copy: item.proposed_copy, status: item.status, stage_entered_at: item.stage_entered_at },
  package: { sku: pkg.sku, package_code: pkg.package_code, channel: pkg.channel, submitter_name: pkg.submitter_name,
    created_at: pkg.created_at, google_doc_url: pkg.google_doc_url, dossier_snapshot: pkg.dossier_snapshot }, reviews, revisions };
}

function docUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "docs.google.com" ? url.toString() : null;
  } catch { return null; }
}

export default function ReviewerPage() {
  const [link, setLink] = useState<{ code: string; token: string } | null>(null);
  const [accessToken, setAccessToken] = useState("");
  const [email, setEmail] = useState("");
  const [item, setItem] = useState<ReviewData | null>(null);
  const [message, setMessage] = useState("");
  const [decision, setDecision] = useState<"approved" | "revisions_requested" | "rejected">("approved");
  const [copy, setCopy] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const requestId = useRef<string | null>(null);

  useEffect(() => {
    const code = window.location.pathname.split("/").filter(Boolean)[1] || "";
    const key = `claim-review:${code}`;
    const token = new URLSearchParams(window.location.search).get("token") || window.sessionStorage.getItem(key) || "";
    if (!/^CLM-\d+-[AC]\d+$/.test(code) || !/^[0-9a-f-]{36}$/i.test(token)) {
      setMessage("This review link is invalid or incomplete.");
      return;
    }
    window.sessionStorage.setItem(key, token);
    if (new URLSearchParams(window.location.search).has("token")) window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    setLink({ code, token });
    if (!supabase) { setMessage("Supabase authentication is not configured."); return; }
    void supabase.auth.getSession().then(({ data, error }) => {
      if (error) setMessage(error.message);
      setAccessToken(data.session?.access_token ?? "");
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => setAccessToken(session?.access_token ?? ""));
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    setItem(null);
    if (!link || !accessToken) return;
    const query = new URLSearchParams({ itemCode: link.code, token: link.token });
    void fetch(`/api/claim-review?${query}`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" })
      .then(async (response) => {
        const payload: unknown = await response.json();
        if (!response.ok) throw new Error(isRecord(payload) && typeof payload.error === "string" ? payload.error : "Could not load this review.");
        const parsed = reviewData(payload);
        if (!parsed) throw new Error("The review response was invalid.");
        setItem(parsed); setMessage("");
      }).catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Could not load this review."));
  }, [link, accessToken]);

  function redirectUrl(): string {
    if (!link) throw new Error("A valid review link is required.");
    const url = new URL(`/review/${link.code}`, window.location.origin);
    url.searchParams.set("token", link.token);
    return url.toString();
  }

  async function signIn(kind: "email" | "google") {
    if (!supabase) return;
    setBusy(true);
    try {
      const result = kind === "email"
        ? await supabase.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: redirectUrl(), shouldCreateUser: false } })
        : await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: redirectUrl() } });
      if (result.error) throw result.error;
      if (kind === "email") setMessage("Check your email for the sign-in link. It must be an account assigned to this team.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not start sign-in."); }
    finally { setBusy(false); }
  }

  async function submit() {
    if (!link || !item) return;
    if (decision === "revisions_requested" && !copy.trim() && !notes.trim()) {
      setMessage("Add a suggested rewrite or feedback before requesting revisions."); return;
    }
    setBusy(true);
    try {
      requestId.current ??= crypto.randomUUID();
      const query = new URLSearchParams({ itemCode: link.code, token: link.token });
      const response = await fetch(`/api/claim-review?${query}`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: requestId.current, expected_stage: item.item.stage_entered_at,
          decision, revised_copy: copy, feedback_notes: notes }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(isRecord(payload) && typeof payload.error === "string" ? payload.error : "Could not save your decision.");
      setSubmitted(true);
      setMessage("Decision saved. Sheet and knowledge-base synchronization are queued.");
      try {
        const refreshed = await fetch(`/api/claim-review?${query}`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" });
        const updated: unknown = await refreshed.json();
        const parsed = refreshed.ok ? reviewData(updated) : null;
        if (!parsed) throw new Error("The updated dossier response was invalid.");
        setItem(parsed);
      } catch (error) {
        console.error("Could not reload the saved review.", error);
        setItem(null);
        setMessage("Decision saved, but the updated dossier could not be loaded. Refresh before printing.");
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not save your decision."); }
    finally { setBusy(false); }
  }

  const snapshot = item && isRecord(item.package.dossier_snapshot) ? item.package.dossier_snapshot : null;
  const claim = snapshot && isRecord(snapshot.claim) ? snapshot.claim : null;
  const report = claim && typeof claim.ai_evaluation === "string" ? claim.ai_evaluation : "Evidence summary unavailable.";
  const studies = claim && typeof claim.supporting_study === "string" ? claim.supporting_study : "Study details unavailable.";
  const documentUrl = item ? docUrl(item.package.google_doc_url) : null;
  const reviewable = item && (item.item.status === "rd_review" || item.item.status === "compliance_review");

  return <main className="cr-page"><section className="cr-card">
    <h1>Claim review</h1>
    {!accessToken && link && <section><p>Sign in with an account assigned to the reviewing team.</p>
      <label>Email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <button type="button" disabled={busy || !email.trim()} onClick={() => void signIn("email")}>Email a sign-in link</button>{" "}
      <button type="button" disabled={busy} onClick={() => void signIn("google")}>Sign in with Google</button>
    </section>}
    {item && <><button type="button" onClick={() => window.print()}>Export / Print Dossier</button><PrintDossier data={item} />
      <p>{item.item.item_code} · {item.package.package_code}</p><p><strong>{item.package.sku}</strong> · {item.item.path_type} · {item.item.assigned_team}</p>
      <h2>Proposed copy</h2><p>{item.item.proposed_copy}</p>
      <details><summary>Evidence chain summary</summary><p className="cr-pre">{report}</p><p className="cr-pre">{studies}</p></details>
      {documentUrl ? <p><a href={documentUrl} target="_blank" rel="noreferrer">Open Google Doc</a></p> : <p>Google Doc link not available yet.</p>}
      {!reviewable && <p>This item is {item.item.status.replaceAll("_", " ")} and cannot be reviewed in its current stage.</p>}
      {reviewable && !submitted && <section><h2>Decision</h2>
        <label>Decision<select value={decision} onChange={(event) => setDecision(event.target.value as typeof decision)}>
          <option value="approved">Approve</option><option value="revisions_requested">Request revisions</option><option value="rejected">Reject</option>
        </select></label>
        <label>Suggested rewrite<textarea value={copy} maxLength={500} onChange={(event) => setCopy(event.target.value)} /></label>
        <label>Feedback notes<textarea value={notes} maxLength={5000} onChange={(event) => setNotes(event.target.value)} /></label>
        <button type="button" disabled={busy} onClick={() => void submit()}>Submit decision</button>
      </section>}
    </>}
    {message && <p role="status">{message}</p>}
  </section></main>;
}
