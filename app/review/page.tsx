"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useRef, useState } from "react";
import ReviewWorkspace, { type ReviewDetail } from "../components/review-workspace";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const supabase: SupabaseClient | null = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function reviewData(value: unknown): ReviewDetail {
  if (!isRecord(value) || !isRecord(value.item) || !isRecord(value.package)
    || !["id", "item_code", "path_type", "assigned_team", "proposed_copy", "status", "stage_entered_at"].every((key) => typeof (value.item as Record<string, unknown>)[key] === "string")
    || !["sku", "package_code", "channel", "department", "submitter_name", "created_at", "original_marketing_input"].every((key) => typeof (value.package as Record<string, unknown>)[key] === "string")
    || !Array.isArray(value.reviews) || !value.reviews.every((entry: unknown) => isRecord(entry) && typeof entry.created_at === "string")
    || !Array.isArray(value.revisions) || !value.revisions.every((entry: unknown) => isRecord(entry) && typeof entry.created_at === "string")
    || !Array.isArray(value.stages) || !value.stages.every((entry: unknown) => isRecord(entry) && typeof entry.changed_at === "string" && typeof entry.from_status === "string" && typeof entry.to_status === "string")
    || !Array.isArray(value.siblings) || !value.siblings.every((entry: unknown) => isRecord(entry) && typeof entry.id === "string" && typeof entry.item_code === "string" && typeof entry.status === "string" && typeof entry.path_type === "string")
    || typeof value.canResubmit !== "boolean") throw new Error("The review response was invalid.");
  return value as ReviewDetail;
}
async function payload(response: Response): Promise<unknown> {
  const result: unknown = await response.json();
  if (!response.ok) throw new Error(isRecord(result) && typeof result.error === "string" ? result.error : "The review request failed.");
  return result;
}

export default function ReviewerPage() {
  const [link, setLink] = useState<{ code: string; token: string } | null>(null);
  const [accessToken, setAccessToken] = useState("");
  const [email, setEmail] = useState("");
  const [item, setItem] = useState<ReviewDetail | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const code = window.location.pathname.split("/").filter(Boolean)[1] || "";
    const key = `claim-review:${code}`;
    const token = new URLSearchParams(window.location.search).get("token") || window.sessionStorage.getItem(key) || "";
    if (!/^CLM-\d+-[AC]\d+$/.test(code) || !/^[0-9a-f-]{36}$/i.test(token)) { setMessage("This review link is invalid or incomplete."); return; }
    window.sessionStorage.setItem(key, token);
    if (new URLSearchParams(window.location.search).has("token")) window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    setLink({ code, token });
    if (!supabase) { setMessage("Supabase authentication is not configured."); return; }
    void supabase.auth.getSession().then(({ data, error }) => { if (error) setMessage(error.message); setAccessToken(data.session?.access_token ?? ""); });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => setAccessToken(session?.access_token ?? ""));
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    setItem(null);
    if (!link || !accessToken) return;
    const current = ++request.current;
    const query = new URLSearchParams({ itemCode: link.code, token: link.token });
    void fetch(`/api/claim-review?${query}`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" })
      .then(payload).then(reviewData).then((detail) => {
        if (current === request.current) { setItem({ ...detail, item: { ...detail.item, review_token: link.token } }); setMessage(""); }
      }).catch((error: unknown) => { if (current === request.current) setMessage(error instanceof Error ? error.message : "Could not load this review."); });
    return () => { ++request.current; };
  }, [link, accessToken]);

  async function openSibling(id: string) {
    const current = ++request.current;
    try {
      const detail = reviewData(await payload(await fetch(`/api/claim-pipeline?id=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" })));
      if (current === request.current) { setItem(detail); setMessage(""); }
    } catch (error) { if (current === request.current) setMessage(error instanceof Error ? error.message : "Could not load this item."); }
  }
  function redirectUrl(): string {
    if (!link) throw new Error("A valid review link is required.");
    const url = new URL(`/review/${link.code}`, window.location.origin); url.searchParams.set("token", link.token); return url.toString();
  }
  async function signIn(kind: "email" | "google") {
    if (!supabase) return;
    setBusy(true);
    try {
      const result = kind === "email" ? await supabase.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: redirectUrl(), shouldCreateUser: false } })
        : await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: redirectUrl() } });
      if (result.error) throw result.error;
      if (kind === "email") setMessage("Check your email for the sign-in link. It must be an account assigned to this team.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not start sign-in."); }
    finally { setBusy(false); }
  }
  async function action(kind: "review" | "resubmit", values: Record<string, string>) {
    if (!item) throw new Error("The item is no longer available.");
    setBusy(true);
    try {
      const url = kind === "review" ? `/api/claim-review?${new URLSearchParams({ itemCode: item.item.item_code, token: item.item.review_token || "" })}`
        : `/api/claim-pipeline?id=${encodeURIComponent(item.item.id)}`;
      await payload(await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, expected_stage: item.item.stage_entered_at }) }));
      try {
        const updated = reviewData(await payload(await fetch(`/api/claim-pipeline?id=${encodeURIComponent(item.item.id)}`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" })));
        setItem(updated); setMessage("");
      } catch {
        setItem(null); setMessage("Decision saved, but the updated dossier could not be loaded. Refresh before continuing.");
      }
    } finally { setBusy(false); }
  }
  if (item) return <ReviewWorkspace data={item} busy={busy} error={message} onBack={() => { window.location.href = "/"; }} onSibling={(id) => void openSibling(id)}
    onDecision={item.item.review_token ? (decision, copy, notes, requestId) => action("review", { decision, revised_copy: copy, feedback_notes: notes, request_id: requestId }) : undefined}
    onResubmit={item.canResubmit ? (copy, notes, requestId) => action("resubmit", { proposed_copy: copy, notes, request_id: requestId }) : undefined} />;
  return <main className="cr-page"><section className="cr-card"><p className="rw-eyebrow">CLAIMS PORTAL</p><h1>Claim review</h1>
    {!accessToken && link && <section><p>Sign in with an account assigned to the reviewing team.</p><label>Email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <button type="button" disabled={busy || !email.trim()} onClick={() => void signIn("email")}>Email a sign-in link</button>{" "}
      <button type="button" disabled={busy} onClick={() => void signIn("google")}>Sign in with Google</button></section>}
    {accessToken && !message && <p>Loading review…</p>}{message && <p role="status">{message}</p>}</section></main>;
}
