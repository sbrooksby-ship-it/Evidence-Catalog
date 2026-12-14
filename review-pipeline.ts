import { hasProductIdentity, pathCRulesFor, prohibitedCopyTerms } from "./compliance-policy";
import { parseStudySources } from "./app/components/dossier-utils";
import { REVIEW_HEADERS } from "./review-package";

type Team = "Marketing" | "R&D" | "Compliance" | "Admin";
type Environment = {
  SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SHEET_REVIEW_WEBHOOK_SECRET?: string;
  GOOGLE_SERVICE_ACCOUNT_EMAIL?: string;
  GOOGLE_PRIVATE_KEY?: string;
  RD_SHEET_ID?: string;
  PORTAL_ORIGIN?: string;
  GEMINI_API_KEY?: string;
};
type Dependencies = {
  googleToken(email: string, key: string): Promise<string>;
  embedding(text: string, key: string): Promise<number[] | null>;
};
type Actor = { email: string; teams: Team[]; google: boolean };
type Item = {
  id: string; package_id: string; item_code: string; path_type: "Path A" | "Path C";
  assigned_team: "R&D" | "Compliance"; proposed_copy: string; status: string;
  stage_entered_at: string; review_token: string; created_at: string;
};
type Package = {
  id: string; package_code: string; source_submission_id: string; sku: string;
  original_marketing_input: string; dossier_snapshot: unknown; google_doc_url: string | null;
  submitter_name: string; submitter_email: string; department: string; channel: string; created_at: string;
};
type Job = { id: number; kind: "package_sheet" | "item_sheet" | "decision_rag"; package_id: string; claim_item_id: string | null; claim_review_id: string | null; attempts: number };

export const ITEM_SHEET_HEADERS = ["Item_Code", "Package_Code", "SKU", "Path", "Assigned_Team", "Proposed_Copy",
  "Status", "Stage_Entered_At", "Submitter_Name", "Review_Link", "Revised_Copy", "Feedback_Notes",
  "Reviewer_Email", "Reviewed_At", "Sync_Status"] as const;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const itemCode = /^CLM-\d+-[AC]\d+$/;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

export class PipelineError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function dbConfig(env: Environment): { url: string; key: string } {
  const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url || !env.SUPABASE_SERVICE_ROLE_KEY) throw new PipelineError("Review pipeline database is not configured.", 503);
  return { url, key: env.SUPABASE_SERVICE_ROLE_KEY };
}

async function db(env: Environment, path: string, init: RequestInit = {}): Promise<unknown> {
  const { url, key } = dbConfig(env);
  const response = await fetch(new URL(`/rest/v1/${path}`, url), {
    ...init,
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...init.headers },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1000);
    console.error("Review pipeline database request failed.", { path: path.split("?")[0], status: response.status, detail });
    throw new PipelineError(response.status === 409 || response.status === 400
      ? "The item changed or this action is not permitted. Refresh and try again."
      : "The review pipeline database is unavailable.", response.status === 409 || response.status === 400 ? 409 : 502);
  }
  if (response.status === 204) return null;
  try { return await response.json(); } catch { throw new PipelineError("The review pipeline database returned invalid data.", 502); }
}

function query(table: string, filters: Record<string, string>): string {
  return `${table}?${new URLSearchParams(filters)}`;
}

function requireRows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.every(record)) throw new PipelineError("The review pipeline returned invalid records.", 502);
  return value;
}

function parseItem(value: unknown): Item {
  if (!record(value) || typeof value.id !== "string" || !uuid.test(value.id)
    || typeof value.package_id !== "string" || !uuid.test(value.package_id)
    || typeof value.item_code !== "string" || !itemCode.test(value.item_code)
    || (value.path_type !== "Path A" && value.path_type !== "Path C")
    || (value.assigned_team !== "R&D" && value.assigned_team !== "Compliance")
    || typeof value.proposed_copy !== "string" || typeof value.status !== "string"
    || typeof value.stage_entered_at !== "string" || typeof value.review_token !== "string"
    || !uuid.test(value.review_token) || typeof value.created_at !== "string") {
    throw new PipelineError("The review item is malformed.", 502);
  }
  return { id: value.id, package_id: value.package_id, item_code: value.item_code, path_type: value.path_type,
    assigned_team: value.assigned_team, proposed_copy: value.proposed_copy, status: value.status,
    stage_entered_at: value.stage_entered_at, review_token: value.review_token, created_at: value.created_at };
}

function parsePackage(value: unknown): Package {
  if (!record(value) || typeof value.id !== "string" || typeof value.package_code !== "string"
    || typeof value.source_submission_id !== "string" || typeof value.sku !== "string"
    || typeof value.original_marketing_input !== "string" || typeof value.submitter_name !== "string"
    || typeof value.submitter_email !== "string" || typeof value.department !== "string"
    || typeof value.channel !== "string" || typeof value.created_at !== "string"
    || !(value.google_doc_url === null || typeof value.google_doc_url === "string")) {
    throw new PipelineError("The review package is malformed.", 502);
  }
  return { id: value.id, package_code: value.package_code, source_submission_id: value.source_submission_id,
    sku: value.sku, original_marketing_input: value.original_marketing_input, dossier_snapshot: value.dossier_snapshot,
    google_doc_url: value.google_doc_url, submitter_name: value.submitter_name, submitter_email: value.submitter_email,
    department: value.department, channel: value.channel, created_at: value.created_at };
}

async function getItem(env: Environment, filter: Record<string, string>): Promise<Item> {
  const rows = requireRows(await db(env, query("claim_items", { ...filter, select: "*", limit: "1" })));
  if (!rows.length) throw new PipelineError("Review item not found.", 404);
  return parseItem(rows[0]);
}

async function getPackage(env: Environment, id: string): Promise<Package> {
  const rows = requireRows(await db(env, query("review_packages", { id: `eq.${id}`, select: "*", limit: "1" })));
  if (!rows.length) throw new PipelineError("Review package not found.", 404);
  return parsePackage(rows[0]);
}

function safeItem(item: Item): Omit<Item, "review_token"> {
  const { review_token: _token, ...safe } = item;
  return safe;
}

function sessionMethods(authorization: string): string[] {
  try {
    const parts = authorization.slice(7).split(".");
    if (parts.length !== 3) return [];
    const encoded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims: unknown = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "=")));
    if (!record(claims) || !Array.isArray(claims.amr)) return [];
    return claims.amr.flatMap((item: unknown) => record(item) && typeof item.method === "string" ? [item.method] : []);
  } catch {
    return [];
  }
}

export async function pipelineActor(request: Request, env: Environment): Promise<Actor> {
  const { url, key } = dbConfig(env);
  const authorization = request.headers.get("authorization");
  if (!authorization || !/^Bearer \S+$/i.test(authorization)) throw new PipelineError("Sign in to the review pipeline.", 401);
  const response = await fetch(new URL("/auth/v1/user", url), {
    headers: { apikey: key, authorization }, signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 401 || response.status === 403) throw new PipelineError("Your session could not be verified. Sign in again.", 401);
  if (!response.ok) throw new PipelineError("The identity service is unavailable.", 503);
  const user: unknown = await response.json();
  const methods = sessionMethods(authorization);
  const google = record(user) && record(user.app_metadata)
    && Array.isArray(user.app_metadata.providers) && user.app_metadata.providers.includes("google")
    && user.app_metadata.providers.every((provider: unknown) => provider === "google" || provider === "email")
    && methods.includes("oauth");
  if (!record(user) || typeof user.email !== "string" || typeof user.email_confirmed_at !== "string"
    || (!google && !methods.includes("magiclink"))) {
    throw new PipelineError("Use a verified Google or email magic-link session.", 403);
  }
  const email = user.email.trim().toLowerCase();
  const memberships = requireRows(await db(env, query("review_team_memberships", { email: `eq.${email}`, select: "team" })));
  const teams = memberships.flatMap((entry): Team[] => entry.team === "Marketing" || entry.team === "R&D" || entry.team === "Compliance" || entry.team === "Admin" ? [entry.team] : []);
  if (!google && !teams.length) throw new PipelineError("Your account is not assigned to a review team.", 403);
  return { email, teams, google };
}

function canReview(actor: Actor, item: Item): boolean {
  return actor.teams.includes("Admin") || actor.teams.includes(item.assigned_team);
}

function canView(actor: Actor, item: Item, pkg: Package): boolean {
  return pkg.submitter_email.toLowerCase() === actor.email || canReview(actor, item);
}

function canResubmit(actor: Actor, pkg: Package): boolean {
  return pkg.submitter_email.toLowerCase() === actor.email || actor.teams.includes("Marketing") || actor.teams.includes("Admin");
}

async function bodyJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (new TextEncoder().encode(text).length > 32_000) throw new PipelineError("Review request is too large.", 413);
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new PipelineError("Send a valid JSON review request.", 400); }
  if (!record(value)) throw new PipelineError("Send a valid JSON review request.", 400);
  return value;
}

function requireText(value: unknown, name: string, max: number, optional = false): string {
  if (typeof value !== "string" || value.length > max || (!optional && !value.trim())) {
    throw new PipelineError(`Provide ${name} (${max} characters maximum).`, 400);
  }
  return value.trim();
}

function requestId(value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) throw new PipelineError("A valid request ID is required.", 400);
  return value;
}

async function itemDetail(env: Environment, item: Item, pkg: Package, actor: Actor, includeToken: boolean): Promise<Record<string, unknown>> {
  const [reviewRows, revisionRows, stageRows, siblingRows, draftRows] = await Promise.all([
    db(env, query("claim_reviews", { claim_item_id: `eq.${item.id}`, select: "id,reviewer_role,reviewer_email,decision,proposed_copy,revised_copy,feedback_notes,source,created_at", order: "created_at.asc" })),
    db(env, query("claim_item_revisions", { claim_item_id: `eq.${item.id}`, select: "id,actor_email,previous_copy,revised_copy,notes,created_at", order: "created_at.asc" })),
    db(env, query("claim_stage_logs", { claim_item_id: `eq.${item.id}`, select: "from_status,to_status,duration_seconds,changed_at", order: "changed_at.asc" })),
    db(env, query("claim_items", { package_id: `eq.${item.package_id}`, select: "*", order: "created_at.asc" })),
    db(env, query("claim_review_drafts", { claim_item_id: `eq.${item.id}`, select: "revised_copy,feedback_notes,reviewer_email", limit: "1" })),
  ]);
  const snapshot = record(pkg.dossier_snapshot) ? { ...pkg.dossier_snapshot } : pkg.dossier_snapshot;
  if (record(snapshot) && pkg.submitter_email.toLowerCase() !== actor.email && !actor.teams.includes("Admin")) {
    delete snapshot.legacy_sheet_row;
    if (Array.isArray(snapshot.screening)) snapshot.screening = snapshot.screening.filter((entry: unknown) =>
      record(entry) && (entry.path === "A" && actor.teams.includes("R&D") || entry.path === "C" && actor.teams.includes("Compliance")));
    if (record(snapshot.claim) && record(snapshot.claim.dual_track)) {
      const dualTrack = { ...snapshot.claim.dual_track };
      if (!actor.teams.includes("R&D")) { delete dualTrack.path_a; delete dualTrack.path_a_title; }
      if (!actor.teams.includes("Compliance")) { delete dualTrack.path_c; delete dualTrack.path_c_alternatives; }
      snapshot.claim = { ...snapshot.claim, dual_track: dualTrack };
    }
  }
  return { item: includeToken ? item : safeItem(item), package: { ...pkg, dossier_snapshot: snapshot },
    canResubmit: canResubmit(actor, pkg), reviews: requireRows(reviewRows),
    revisions: requireRows(revisionRows), stages: requireRows(stageRows),
    siblings: requireRows(siblingRows).map(parseItem).filter((sibling) => canView(actor, sibling, pkg)).map(safeItem),
    draft: requireRows(draftRows)[0] ?? null };
}

async function applyDecision(env: Environment, item: Item, email: string, body: Record<string, unknown>, source: "portal" | "sheet"): Promise<void> {
  const decision = body.decision;
  if (decision !== "approved" && decision !== "revisions_requested" && decision !== "rejected") throw new PipelineError("Choose a valid review decision.", 400);
  const revised = requireText(body.revised_copy ?? "", "suggested rewrite", 500, true);
  const notes = requireText(body.feedback_notes ?? "", "feedback notes", 5000, true);
  if (decision === "revisions_requested" && !revised && !notes) throw new PipelineError("Add a suggested rewrite or feedback for the requested revision.", 400);
  const expected = requireText(body.expected_stage, "stage timestamp", 80);
  await db(env, "rpc/record_claim_review", { method: "POST", body: JSON.stringify({
    p_item_id: item.id, p_request_id: requestId(body.request_id), p_role: item.assigned_team, p_email: email,
    p_decision: decision, p_revised_copy: revised, p_notes: notes, p_source: source, p_expected_stage: expected,
  }) });
}

export async function handlePipeline(request: Request, env: Environment): Promise<Response> {
  try {
    const actor = await pipelineActor(request, env);
    const url = new URL(request.url);
    const id = url.searchParams.get("id");
    if (request.method === "GET" && !id && url.searchParams.get("teams") === "1") return json({ teams: actor.teams });
    if (request.method === "GET" && !id) {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) throw new PipelineError("Invalid pipeline page.", 400);
      const mine = url.searchParams.get("scope") === "mine";
      const rows = requireRows(await db(env, "rpc/list_visible_claim_items", { method: "POST", body: JSON.stringify({
        p_email: actor.email, p_mine: mine, p_limit: 501, p_offset: offset,
      }) }));
      const items = rows.slice(0, 500).map(parseItem);
      const packageIds = Array.from(new Set(items.map((item) => item.package_id)));
      const packages = packageIds.length ? requireRows(await db(env, "rpc/list_claim_pipeline_packages", {
        method: "POST", body: JSON.stringify({ p_package_ids: packageIds }),
      })) : [];
      const pending = items.length ? requireRows(await db(env, "rpc/list_claim_pipeline_sync", {
        method: "POST", body: JSON.stringify({ p_item_ids: items.map((item) => item.id), p_package_ids: packageIds }),
      })) : [];
      return json({ items: items.map(safeItem), packages, teams: actor.teams,
        pendingSync: pending,
        nextOffset: rows.length > 500 ? offset + 500 : null });
    }
    if (!id || !uuid.test(id)) throw new PipelineError("A valid review item is required.", 400);
    const item = await getItem(env, { id: `eq.${id}` });
    const pkg = await getPackage(env, item.package_id);
    if (request.method === "GET") {
      if (!canView(actor, item, pkg)) throw new PipelineError("Review item not found.", 404);
      return json(await itemDetail(env, item, pkg, actor, canReview(actor, item)));
    }
    if (request.method !== "POST") throw new PipelineError("Method not allowed.", 405);
    if (!canResubmit(actor, pkg)) throw new PipelineError("Only the submitter, Marketing, or an Admin can resubmit this item.", 403);
    const body = await bodyJson(request);
    const copy = requireText(body.proposed_copy, "revised copy", 500);
    if (item.path_type === "Path C" && (prohibitedCopyTerms(copy, pkg.sku).length || !hasProductIdentity(copy, pkg.sku))) {
      throw new PipelineError("The revised Path C copy does not meet the current wording rules.", 422);
    }
    await db(env, "rpc/resubmit_claim_item", { method: "POST", body: JSON.stringify({
      p_item_id: item.id, p_request_id: requestId(body.request_id), p_email: actor.email, p_copy: copy,
      p_notes: requireText(body.notes ?? "", "revision notes", 5000, true),
      p_expected_stage: requireText(body.expected_stage, "stage timestamp", 80),
    }) });
    return json({ ok: true, sync: "queued" });
  } catch (error) {
    if (error instanceof PipelineError) return json({ error: error.message }, error.status);
    console.error("Review pipeline request failed.", error);
    return json({ error: "The review pipeline request failed." }, 502);
  }
}

export async function handleClaimReview(request: Request, env: Environment): Promise<Response> {
  try {
    const actor = await pipelineActor(request, env);
    const url = new URL(request.url);
    const code = url.searchParams.get("itemCode");
    const token = url.searchParams.get("token");
    if (!code || !itemCode.test(code) || !token || !uuid.test(token)) throw new PipelineError("The review link is invalid.", 400);
    const item = await getItem(env, { item_code: `eq.${code}`, review_token: `eq.${token}` });
    if (!canReview(actor, item)) throw new PipelineError("This item is assigned to another team.", 403);
    if (request.method === "GET") return json(await itemDetail(env, item, await getPackage(env, item.package_id), actor, false));
    if (request.method !== "POST") throw new PipelineError("Method not allowed.", 405);
    await applyDecision(env, item, actor.email, await bodyJson(request), "portal");
    return json({ ok: true, sync: "queued" });
  } catch (error) {
    if (error instanceof PipelineError) return json({ error: error.message }, error.status);
    console.error("Claim review request failed.", error);
    return json({ error: "The review could not be saved." }, 502);
  }
}

async function sameSecret(supplied: string, expected: string): Promise<boolean> {
  const [left, right] = await Promise.all([supplied, expected].map((value) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
  const a = new Uint8Array(left); const b = new Uint8Array(right);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function handleSheetReview(request: Request, env: Environment): Promise<Response> {
  try {
    if (request.method !== "POST") throw new PipelineError("Method not allowed.", 405);
    if (!env.SHEET_REVIEW_WEBHOOK_SECRET) throw new PipelineError("Sheet review sync is not configured.", 503);
    if (!await sameSecret(request.headers.get("x-sheet-secret") ?? "", env.SHEET_REVIEW_WEBHOOK_SECRET)) throw new PipelineError("Unauthorized.", 401);
    const body = await bodyJson(request);
    const code = requireText(body.item_code, "item code", 80);
    if (!itemCode.test(code)) throw new PipelineError("Invalid item code.", 400);
    const email = requireText(body.editor_email, "verified sheet editor", 254).toLowerCase();
    const item = await getItem(env, { item_code: `eq.${code}` });
    const memberships = requireRows(await db(env, query("review_team_memberships", { email: `eq.${email}`, team: `in.("${item.assigned_team}","Admin")`, select: "team" })));
    if (!memberships.length) throw new PipelineError("The sheet editor is not assigned to this team.", 403);
    if (body.decision === "draft") {
      await db(env, "rpc/save_claim_review_draft", { method: "POST", body: JSON.stringify({
        p_item_id: item.id, p_role: item.assigned_team, p_email: email,
        p_revised_copy: requireText(body.revised_copy ?? "", "suggested rewrite", 500, true),
        p_notes: requireText(body.feedback_notes ?? "", "feedback notes", 5000, true),
        p_expected_stage: requireText(body.expected_stage, "stage timestamp", 80),
      }) });
    } else {
      await applyDecision(env, item, email, body, "sheet");
    }
    return json({ ok: true, sync: "queued" });
  } catch (error) {
    if (error instanceof PipelineError) return json({ error: error.message }, error.status);
    console.error("Sheet review webhook failed.", error);
    return json({ error: "The sheet review could not be saved." }, 502);
  }
}

export async function createPipelinePackage(
  env: Environment, actor: Actor, id: string, data: Record<string, unknown>, variations: Array<{ path: "A" | "C"; copy: string }>,
): Promise<Package> {
  if (!actor.google && !actor.teams.includes("Marketing") && !actor.teams.includes("Admin")) {
    throw new PipelineError("Use a verified Google account to submit a review package.", 403);
  }
  const packageId = await db(env, "rpc/create_review_package", { method: "POST", body: JSON.stringify({
    p_request_id: id, p_data: { ...data, submitter_email: actor.email }, p_variations: variations,
  }) });
  if (typeof packageId !== "string" || !uuid.test(packageId)) throw new PipelineError("The review package could not be created.", 502);
  return getPackage(env, packageId);
}

function googleRange(id: string, range: string): string {
  return `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}`;
}

async function googleJson(url: string, token: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(url, { ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...init.headers },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`Google Sheets request failed (HTTP ${response.status}): ${detail}`);
  }
  try { return await response.json(); } catch { throw new Error("Google Sheets returned invalid JSON."); }
}

function sheetRows(value: unknown): unknown[][] {
  if (!record(value) || (value.values !== undefined && (!Array.isArray(value.values) || !value.values.every(Array.isArray)))) {
    throw new Error("Google Sheets returned invalid rows.");
  }
  return Array.isArray(value.values) ? value.values : [];
}

async function ensureItemSheet(id: string, token: string): Promise<void> {
  const metadata = await googleJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}?fields=sheets.properties.title`, token);
  if (!record(metadata) || !Array.isArray(metadata.sheets)) throw new Error("Could not read spreadsheet tabs.");
  const exists = metadata.sheets.some((sheet: unknown) => record(sheet) && record(sheet.properties) && sheet.properties.title === "Claim Items");
  if (!exists) {
    await googleJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}:batchUpdate`, token, {
      method: "POST", body: JSON.stringify({ requests: [{ addSheet: { properties: { title: "Claim Items" } } }] }),
    });
  }
  const headers = sheetRows(await googleJson(googleRange(id, "'Claim Items'!A1:O1"), token))[0] ?? [];
  if (!headers.length) {
    await googleJson(`${googleRange(id, "'Claim Items'!A1:O1")}?valueInputOption=RAW`, token, {
      method: "PUT", body: JSON.stringify({ majorDimension: "ROWS", values: [ITEM_SHEET_HEADERS] }),
    });
  } else if (headers.length !== ITEM_SHEET_HEADERS.length || ITEM_SHEET_HEADERS.some((header, index) => headers[index] !== header)) {
    throw new Error("Claim Items headers do not match the required columns.");
  }
}

function portalOrigin(env: Environment): string {
  if (!env.PORTAL_ORIGIN) throw new Error("PORTAL_ORIGIN is not configured.");
  const url = new URL(env.PORTAL_ORIGIN);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("PORTAL_ORIGIN must be an HTTPS origin without a path.");
  }
  return url.origin;
}

function reviewLink(env: Environment, item: Item): string {
  const link = new URL(`/review/${item.item_code}`, portalOrigin(env));
  link.searchParams.set("token", item.review_token);
  return link.toString();
}

async function packageLinks(env: Environment, pkg: Package): Promise<string[]> {
  const items = requireRows(await db(env, query("claim_items", { package_id: `eq.${pkg.id}`, select: "*", order: "created_at.asc,item_code.asc" }))).map(parseItem);
  if (!items.length) throw new Error("The review package has no claim items.");
  return items.map((item) => reviewLink(env, item));
}

async function writePackageLinks(id: string, token: string, rowNumber: number, links: string[]): Promise<void> {
  const metadata = await googleJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}?fields=sheets.properties(sheetId,title)`, token);
  if (!record(metadata) || !Array.isArray(metadata.sheets)) throw new Error("Could not read spreadsheet tabs.");
  const sheet = metadata.sheets.find((entry: unknown) => record(entry) && record(entry.properties) && entry.properties.title === "Review Template");
  if (!record(sheet) || !record(sheet.properties) || typeof sheet.properties.sheetId !== "number") throw new Error("Review Template tab not found.");
  let index = 0;
  const runs = links.map((url) => {
    const run = { startIndex: index, format: { link: { uri: url } } };
    index += url.length + 1;
    return run;
  });
  await googleJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}:batchUpdate`, token, {
    method: "POST", body: JSON.stringify({ requests: [{ updateCells: {
      start: { sheetId: sheet.properties.sheetId, rowIndex: rowNumber - 1, columnIndex: 27 },
      rows: [{ values: [{ userEnteredValue: { stringValue: links.join("\n") }, textFormatRuns: runs }] }],
      fields: "userEnteredValue,textFormatRuns",
    } }] }),
  });
}

async function ensurePackageSheet(id: string, token: string): Promise<void> {
  const metadata = await googleJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}?fields=sheets.properties(sheetId,title,gridProperties.columnCount)`, token);
  if (!record(metadata) || !Array.isArray(metadata.sheets)) throw new Error("Could not read spreadsheet tabs.");
  const sheet = metadata.sheets.find((entry: unknown) => record(entry) && record(entry.properties) && entry.properties.title === "Review Template");
  if (!record(sheet) || !record(sheet.properties) || typeof sheet.properties.sheetId !== "number"
    || !record(sheet.properties.gridProperties) || typeof sheet.properties.gridProperties.columnCount !== "number") {
    throw new Error("Could not read Review Template dimensions.");
  }
  if (sheet.properties.gridProperties.columnCount < 28) {
    await googleJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}:batchUpdate`, token, {
      method: "POST", body: JSON.stringify({ requests: [{ appendDimension: {
        sheetId: sheet.properties.sheetId, dimension: "COLUMNS", length: 28 - sheet.properties.gridProperties.columnCount,
      } }] }),
    });
  }
  const headers = sheetRows(await googleJson(googleRange(id, "'Review Template'!A1:AB1"), token))[0] ?? [];
  if (REVIEW_HEADERS.some((header, index) => headers[index] !== header) || (headers[27] && headers[27] !== "Review_Links")) {
    throw new Error("Review Template headers do not match the required columns.");
  }
  if (!headers[27]) {
    const column = sheetRows(await googleJson(`${googleRange(id, "'Review Template'!AB2:AB")}?valueRenderOption=FORMULA`, token));
    if (column.some((row) => row.some((value) => value !== "" && value !== null))) {
      throw new Error("Review Template column AB already contains data.");
    }
    await googleJson(`${googleRange(id, "'Review Template'!AB1")}?valueInputOption=RAW`, token, {
      method: "PUT", body: JSON.stringify({ values: [["Review_Links"]] }),
    });
  }
}

async function syncPackageSheet(env: Environment, pkg: Package, token: string): Promise<void> {
  const id = env.RD_SHEET_ID;
  if (!id) throw new Error("RD_SHEET_ID is not configured.");
  await ensurePackageSheet(id, token);
  const links = await packageLinks(env, pkg);
  const existing = sheetRows(await googleJson(googleRange(id, "'Review Template'!A2:B"), token));
  const positions = existing.flatMap((row, index) => row[0] === pkg.source_submission_id && row[1] === pkg.created_at ? [index + 2] : []);
  if (positions.length > 1) throw new Error(`Review Template has duplicate rows for ${pkg.package_code}.`);
  if (positions.length) {
    await writePackageLinks(id, token, positions[0], links);
    return;
  }
  if (!record(pkg.dossier_snapshot) || !Array.isArray(pkg.dossier_snapshot.legacy_sheet_row)
    || pkg.dossier_snapshot.legacy_sheet_row.length !== REVIEW_HEADERS.length
    || !pkg.dossier_snapshot.legacy_sheet_row.every((entry: unknown) => typeof entry === "string")) {
    throw new Error("The package does not contain a valid Review Template row.");
  }
  const row = [...pkg.dossier_snapshot.legacy_sheet_row];
  row[0] = pkg.source_submission_id;
  row[1] = pkg.created_at;
  const result = await googleJson(`${googleRange(id, "'Review Template'!A:AB")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, token, {
    method: "POST", body: JSON.stringify({ majorDimension: "ROWS", values: [[...row, links.join("\n")]] }),
  });
  if (!record(result) || !record(result.updates) || result.updates.updatedRows !== 1) throw new Error("The package sheet append was not confirmed.");
  const updatedRange = result.updates.updatedRange;
  const match = typeof updatedRange === "string" ? updatedRange.match(/!A(\d+):AB\1$/) : null;
  if (!match) throw new Error("The package sheet append did not report its row.");
  await writePackageLinks(id, token, Number(match[1]), links);
}

async function syncItemSheet(env: Environment, item: Item, pkg: Package, token: string, reviewId: string | null = null): Promise<void> {
  const id = env.RD_SHEET_ID;
  if (!id) throw new Error("RD_SHEET_ID is not configured.");
  await ensureItemSheet(id, token);
  const [reviews, drafts] = await Promise.all([
    db(env, query("claim_reviews", { claim_item_id: `eq.${item.id}`, select: "reviewer_email,revised_copy,feedback_notes,created_at", order: "created_at.desc", limit: "1" })),
    db(env, query("claim_review_drafts", { claim_item_id: `eq.${item.id}`, select: "reviewer_email,revised_copy,feedback_notes,updated_at", limit: "1" })),
  ]);
  const review = requireRows(reviews)[0];
  const draft = requireRows(drafts)[0];
  const current = item.status === "rd_review" || item.status === "compliance_review" ? draft : review;
  const row = [item.item_code, pkg.package_code, pkg.sku, item.path_type, item.assigned_team, item.proposed_copy,
    item.status, item.stage_entered_at, pkg.submitter_name, reviewLink(env, item), current?.revised_copy ?? "",
    current?.feedback_notes ?? "", current?.reviewer_email ?? "", current?.created_at ?? "", "Synced"];
  const existing = sheetRows(await googleJson(googleRange(id, "'Claim Items'!A2:O"), token));
  const positions = existing.flatMap((entry, index) => entry[0] === item.item_code ? [index + 2] : []);
  if (positions.length > 1) throw new Error(`Claim Items has duplicate rows for ${item.item_code}.`);
  const range = positions.length ? `'Claim Items'!A${positions[0]}:O${positions[0]}` : "'Claim Items'!A:O";
  const suffix = positions.length ? "?valueInputOption=RAW" : ":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS";
  const result = await googleJson(`${googleRange(id, range)}${suffix}`, token, {
    method: positions.length ? "PUT" : "POST", body: JSON.stringify({ majorDimension: "ROWS", values: [row] }),
  });
  const updates = positions.length ? result : record(result) ? result.updates : null;
  if (!record(updates) || updates.updatedRows !== 1) throw new Error("The item sheet update was not confirmed.");
  const packageRows = sheetRows(await googleJson(googleRange(id, "'Review Template'!A2:B"), token));
  const packagePositions = packageRows.flatMap((entry, index) => entry[0] === pkg.source_submission_id && entry[1] === pkg.created_at ? [index + 2] : []);
  if (packagePositions.length > 1) throw new Error(`Review Template has duplicate rows for ${pkg.package_code}.`);
  if (packagePositions.length) {
    await ensurePackageSheet(id, token);
    await writePackageLinks(id, token, packagePositions[0], await packageLinks(env, pkg));
  }
  if (item.status === "approved" && reviewId) await syncClaimsMatrix(env, item, pkg, reviewId, token);
}

export const CLAIMS_MATRIX_HEADERS = ["Claim ID", "Product", "Claim Type", "Exact Approved Wording", "Supporting Evidence IDs",
  "Required Context & Limitations", "Required Disclaimer", "Approved Channels", "Brand Policy Reference",
  "Scientific Reviewer", "Compliance Reviewer", "Verification Status"] as const;
const DSHEA_DISCLAIMER = "*These statements have not been evaluated by the Food and Drug Administration. This product is not intended to diagnose, treat, cure, or prevent any disease.";

async function ensureMatrixSheet(id: string, token: string): Promise<void> {
  const metadata = await googleJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}?fields=sheets.properties.title`, token);
  if (!record(metadata) || !Array.isArray(metadata.sheets)) throw new Error("Could not read spreadsheet tabs.");
  if (!metadata.sheets.some((sheet: unknown) => record(sheet) && record(sheet.properties) && sheet.properties.title === "Claims Matrix")) {
    await googleJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}:batchUpdate`, token, {
      method: "POST", body: JSON.stringify({ requests: [{ addSheet: { properties: { title: "Claims Matrix" } } }] }),
    });
  }
  const headers = sheetRows(await googleJson(googleRange(id, "'Claims Matrix'!A1:L1"), token))[0] ?? [];
  if (!headers.length) {
    await googleJson(`${googleRange(id, "'Claims Matrix'!A1:L1")}?valueInputOption=RAW`, token, {
      method: "PUT", body: JSON.stringify({ majorDimension: "ROWS", values: [CLAIMS_MATRIX_HEADERS] }),
    });
  } else if (CLAIMS_MATRIX_HEADERS.some((header, index) => headers[index] !== header)) {
    throw new Error("Claims Matrix headers do not match the required columns.");
  }
}

function nextMatrixClaimId(codes: unknown[], code: string): string {
  let highest = 0;
  for (const value of codes) {
    if (typeof value !== "string") continue;
    if (value === code) highest = Math.max(highest, 1);
    else if (value.startsWith(`${code}-v`) && /^\d+$/.test(value.slice(code.length + 2))) highest = Math.max(highest, Number(value.slice(code.length + 2)));
  }
  return highest ? `${code}-v${highest + 1}` : code;
}

async function syncClaimsMatrix(env: Environment, item: Item, pkg: Package, reviewId: string, token: string): Promise<void> {
  const id = env.RD_SHEET_ID;
  if (!id) throw new Error("RD_SHEET_ID is not configured.");
  const reviews = requireRows(await db(env, query("claim_reviews", { claim_item_id: `eq.${item.id}`, decision: "eq.approved", select: "id,reviewer_role,reviewer_email,revised_copy,feedback_notes,created_at", order: "created_at.desc" })));
  const approval = reviews.find((review) => review.id === reviewId);
  if (!approval) throw new Error("Approval event is missing or is not an approval.");
  if (item.status !== "approved") return;
  await ensureMatrixSheet(id, token);
  const existing = requireRows(await db(env, query("claims_matrix_exports", { claim_review_id: `eq.${reviewId}`, select: "claim_id", limit: "1" })))[0];
  const codes = sheetRows(await googleJson(googleRange(id, "'Claims Matrix'!A2:A"), token)).map((row) => row[0]);
  let claimId: string;
  if (existing && typeof existing.claim_id === "string") {
    if (codes.includes(existing.claim_id)) return;
    claimId = existing.claim_id;
  } else {
    claimId = nextMatrixClaimId(codes, item.item_code);
    await db(env, "claims_matrix_exports", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify({ claim_review_id: reviewId, claim_item_id: item.id, claim_id: claimId }) });
    const saved = requireRows(await db(env, query("claims_matrix_exports", { claim_review_id: `eq.${reviewId}`, select: "claim_id", limit: "1" })))[0];
    if (!saved || typeof saved.claim_id !== "string") throw new Error("The Claims Matrix reservation could not be saved.");
    if (saved.claim_id !== claimId) { if (codes.includes(saved.claim_id)) return; claimId = saved.claim_id; }
  }
  const pathLetter = item.path_type === "Path A" ? "A" : "C";
  const wording = (typeof approval.revised_copy === "string" && approval.revised_copy.trim()) || item.proposed_copy;
  const snapshot = record(pkg.dossier_snapshot) ? pkg.dossier_snapshot : {};
  const claim = record(snapshot.claim) ? snapshot.claim : {};
  const studies = Array.from(new Set(parseStudySources(typeof claim.supporting_study === "string" ? claim.supporting_study : null, null)
    .map((study) => study.evidenceId || study.title).filter(Boolean)));
  const firstRevision = requireRows(await db(env, query("claim_item_revisions", { claim_item_id: `eq.${item.id}`, select: "previous_copy", order: "created_at.asc", limit: "1" })))[0];
  const copies = new Set([item.proposed_copy, wording, typeof firstRevision?.previous_copy === "string" ? firstRevision.previous_copy : ""]);
  const screening = (Array.isArray(snapshot.screening) ? snapshot.screening : []).filter((entry): entry is Record<string, unknown> =>
    record(entry) && entry.path === pathLetter && typeof entry.copy === "string" && copies.has(entry.copy) && typeof entry.explanation === "string" && entry.explanation.trim() !== "");
  const notes = typeof approval.feedback_notes === "string" ? approval.feedback_notes.trim() : "";
  const context = [notes && `Reviewer notes: ${notes}`, ...screening.map((entry) => `Screening: ${String(entry.explanation).trim()}`)].filter(Boolean).join("\n");
  const identity = pathLetter === "C" ? pathCRulesFor(pkg.sku)?.identities : null;
  const normalized = wording.toLowerCase().replace(/[‐‑‒–—]/g, "-").replace(/\s+/g, " ");
  const policy = identity ? `Statement of Identity: "${identity.find((value) => normalized.includes(value)) ?? identity.join('" or "')}"` : "DSHEA / FTC Substantiation Policy";
  const approver = (role: "R&D" | "Compliance") => {
    const match = reviews.find((review) => review.reviewer_role === role && typeof review.reviewer_email === "string");
    return typeof match?.reviewer_email === "string" ? match.reviewer_email : item.assigned_team === role && typeof approval.reviewer_email === "string" ? approval.reviewer_email : "N/A";
  };
  const approvedAt = typeof approval.created_at === "string" && !Number.isNaN(Date.parse(approval.created_at)) ? approval.created_at.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const row = [claimId, pkg.sku, pathLetter === "A" ? "Path A — Structure/Function" : "Path C — Routine / Identity", wording,
    studies.length ? studies.join("; ") : pathLetter === "C" ? "None (Path C routine claim)" : "See R&D Dossier", context,
    pathLetter === "A" ? DSHEA_DISCLAIMER : "Standard label identity required", pkg.channel, policy,
    approver("R&D"), approver("Compliance"), `Approved & Locked (${approvedAt})`];
  const fresh = sheetRows(await googleJson(googleRange(id, "'Claims Matrix'!A2:A"), token)).map((entry) => entry[0]);
  if (fresh.includes(claimId)) return;
  const result = await googleJson(`${googleRange(id, "'Claims Matrix'!A:L")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, token, {
    method: "POST", body: JSON.stringify({ majorDimension: "ROWS", values: [row] }),
  });
  if (!record(result) || !record(result.updates) || result.updates.updatedRows !== 1) throw new Error("The Claims Matrix append was not confirmed.");
}

async function upsert(env: Environment, table: string, conflict: string, rows: Array<Record<string, unknown>>): Promise<void> {
  await db(env, `${table}?${new URLSearchParams({ on_conflict: conflict })}`, {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(rows),
  });
}

async function syncDecisionRag(env: Environment, deps: Dependencies, item: Item, pkg: Package, reviewId: string): Promise<void> {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not configured.");
  const reviews = requireRows(await db(env, query("claim_reviews", { id: `eq.${reviewId}`, select: "*", limit: "1" })));
  const review = reviews[0];
  if (!review || review.claim_item_id !== item.id || item.package_id !== pkg.id
    || (review.decision !== "approved" && review.decision !== "revisions_requested")
    || typeof review.proposed_copy !== "string" || typeof review.feedback_notes !== "string"
    || !(review.revised_copy === null || typeof review.revised_copy === "string")) throw new Error("Decision is invalid or ineligible for ingestion.");
  const content = JSON.stringify({ sku: pkg.sku, path_type: item.path_type, assigned_team: item.assigned_team,
    decision: review.decision, proposed_copy: review.proposed_copy, revised_copy: review.revised_copy, feedback_notes: review.feedback_notes });
  const embedding = await deps.embedding(content, env.GEMINI_API_KEY);
  if (!embedding || embedding.length !== 768 || !embedding.every(Number.isFinite)) throw new Error("The decision embedding could not be generated.");
  const itemKey = `claim-item:${item.id}`; const packageKey = `review-package:${pkg.id}`;
  const skuKey = `review-sku:${pkg.sku}`; const decisionKey = `review-decision:${reviewId}`;
  await upsert(env, "review_graph_nodes", "node_key", [
    { node_key: itemKey, node_type: "ClaimItem", label: item.item_code, properties: { path: item.path_type, team: item.assigned_team } },
    { node_key: packageKey, node_type: "Package", label: pkg.package_code, properties: {} },
    { node_key: skuKey, node_type: "SKU", label: pkg.sku, properties: {} },
    { node_key: decisionKey, node_type: "ReviewerDecision", label: String(review.decision), properties: { claim_review_id: reviewId } },
  ]);
  await upsert(env, "review_graph_edges", "source_key,target_key,relation_type", [
    { source_key: itemKey, target_key: packageKey, relation_type: "BELONGS_TO" },
    { source_key: packageKey, target_key: skuKey, relation_type: "FOR_SKU" },
    { source_key: skuKey, target_key: decisionKey, relation_type: "HAS_DECISION" },
    { source_key: itemKey, target_key: decisionKey, relation_type: "HAS_DECISION" },
  ]);
  await upsert(env, "review_decision_vectors", "claim_review_id", [{ claim_review_id: reviewId, embedding }]);
}

export async function processReviewOutbox(env: Environment, deps: Dependencies): Promise<void> {
  for (let batch = 0; batch < 10; batch++) {
    const jobs = requireRows(await db(env, "rpc/claim_review_sync_jobs", { method: "POST", body: JSON.stringify({ p_limit: 1 }) }));
    if (!jobs.length) return;
    const raw = jobs[0];
    if (typeof raw.id !== "number" || (raw.kind !== "package_sheet" && raw.kind !== "item_sheet" && raw.kind !== "decision_rag")
      || typeof raw.package_id !== "string" || typeof raw.attempts !== "number"
      || !(raw.claim_item_id === null || typeof raw.claim_item_id === "string")
      || !(raw.claim_review_id === null || typeof raw.claim_review_id === "string")) {
      console.error("Invalid review outbox job.", { id: raw.id });
      continue;
    }
    const job: Job = { id: raw.id, kind: raw.kind, package_id: raw.package_id, claim_item_id: raw.claim_item_id, claim_review_id: raw.claim_review_id, attempts: raw.attempts };
    try {
      const pkg = await getPackage(env, job.package_id);
      if (job.kind === "decision_rag") {
        if (!job.claim_item_id || !job.claim_review_id) throw new Error("Decision job is missing its item or review.");
        await syncDecisionRag(env, deps, await getItem(env, { id: `eq.${job.claim_item_id}` }), pkg, job.claim_review_id);
      } else {
        if (!env.GOOGLE_SERVICE_ACCOUNT_EMAIL || !env.GOOGLE_PRIVATE_KEY) throw new Error("Google service account is not configured.");
        const token = await deps.googleToken(env.GOOGLE_SERVICE_ACCOUNT_EMAIL, env.GOOGLE_PRIVATE_KEY);
        if (job.kind === "package_sheet") await syncPackageSheet(env, pkg, token);
        else {
          if (!job.claim_item_id) throw new Error("Sheet job is missing its item.");
          const item = await getItem(env, { id: `eq.${job.claim_item_id}` });
          if (item.package_id !== pkg.id) throw new Error("Sheet job item does not belong to its package.");
          await syncItemSheet(env, item, pkg, token, job.claim_review_id);
        }
      }
      await db(env, query("review_sync_outbox", { id: `eq.${job.id}` }), {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ completed_at: new Date().toISOString(), lease_until: null, last_error: null }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown synchronization error.";
      console.error("Review synchronization failed; it will retry.", { jobId: job.id, kind: job.kind, error: message });
      await db(env, query("review_sync_outbox", { id: `eq.${job.id}` }), {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ lease_until: null, last_error: message.slice(0, 1000),
          next_attempt_at: new Date(Date.now() + Math.min(3600, 30 * 2 ** Math.min(job.attempts, 7)) * 1000).toISOString() }),
      });
    }
  }
}
