const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  module._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
};
const { handleClaimReview, handlePipeline, handleSheetReview, processReviewOutbox } = require("../review-pipeline.ts");
const token = (method) => `header.${Buffer.from(JSON.stringify({ amr: [{ method }] })).toString("base64url")}.signature`;
const itemId = "11111111-1111-4111-8111-111111111111";
const packageId = "22222222-2222-4222-8222-222222222222";
const reviewToken = "33333333-3333-4333-8333-333333333333";
const requestId = "44444444-4444-4444-8444-444444444444";
const stage = "2026-01-01T00:00:00Z";
const item = { id: itemId, package_id: packageId, item_code: "CLM-1-C1", path_type: "Path C",
  assigned_team: "Compliance", proposed_copy: "Fruit-powder supplements", status: "compliance_review",
  stage_entered_at: stage, review_token: reviewToken, created_at: stage };
const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", SHEET_REVIEW_WEBHOOK_SECRET: "secret" };

test("review links require a verified assigned-team session and sheet edits verify their editor", async () => {
  const originalFetch = global.fetch;
  let team = "R&D";
  const decisions = [];
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "person@example.test", email_confirmed_at: "yes",
      app_metadata: { provider: "email", providers: ["email"] } });
    if (target.includes("/review_team_memberships?")) {
      const filter = new URL(target).searchParams.get("team");
      return Response.json(!filter || team === "Compliance" || team === "Admin" ? [{ team }] : []);
    }
    if (target.includes("/claim_items?")) {
      return Response.json(new URL(target).searchParams.get("review_token") === `eq.${reviewToken}` || !target.includes("review_token=") ? [item] : []);
    }
    if (target.includes("/rpc/record_claim_review")) { decisions.push(JSON.parse(init.body)); return Response.json(requestId); }
    throw new Error(`Unexpected request: ${target}`);
  };
  const body = { request_id: requestId, decision: "approved", revised_copy: "", feedback_notes: "", expected_stage: stage };
  const review = (jwt, linkToken = reviewToken) => handleClaimReview(new Request(`https://portal.test/api/claim-review?itemCode=CLM-1-C1&token=${linkToken}`,
    { method: "POST", headers: { authorization: `Bearer ${jwt}` }, body: JSON.stringify(body) }), env);
  const sheet = (secret, editor = "person@example.test") => handleSheetReview(new Request("https://portal.test/api/webhooks/sheet-review",
    { method: "POST", headers: { "x-sheet-secret": secret }, body: JSON.stringify({ ...body, item_code: item.item_code, editor_email: editor }) }), env);
  try {
    assert.equal((await review(token("password"))).status, 403);
    assert.equal((await review(token("magiclink"))).status, 403);
    assert.equal((await sheet("wrong")).status, 401);
    assert.equal((await sheet("secret")).status, 403);
    team = "Compliance";
    assert.equal((await review(token("magiclink"), itemId)).status, 404);
    assert.equal((await review(token("magiclink"))).status, 200);
    assert.equal((await sheet("secret")).status, 200);
    team = "Admin";
    assert.equal((await review(token("magiclink"))).status, 200);
    assert.equal((await sheet("secret")).status, 200);
    assert.deepEqual(decisions.map((value) => [value.p_role, value.p_source]),
      [["Compliance", "portal"], ["Compliance", "sheet"], ["Compliance", "portal"], ["Compliance", "sheet"]]);
    assert.ok(decisions.every((value) => value.p_email === "person@example.test" && value.p_expected_stage === stage));
  } finally { global.fetch = originalFetch; }
});

test("board and drawer enforce ownership and team visibility, including siblings and resubmission", async () => {
  const originalFetch = global.fetch;
  const a = { ...item, id: "55555555-5555-4555-8555-555555555555", item_code: "CLM-1-A1", path_type: "Path A",
    assigned_team: "R&D", status: "revisions_requested" };
  const pkg = { id: packageId, package_code: "PKG-1", source_submission_id: itemId, sku: "Fruits",
    original_marketing_input: "", dossier_snapshot: { screening: [{ path: "A", copy: "A" }, { path: "C", copy: "C" }],
      legacy_sheet_row: ["A", "C"] }, google_doc_url: null, submitter_name: "Test", submitter_email: "owner@example.test",
    department: "Marketing", channel: "Web", created_at: stage };
  let email = "owner@example.test";
  let teams = [];
  let listBody;
  let resubmitted = false;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email, email_confirmed_at: "yes",
      app_metadata: { provider: "google", providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json(teams.map((team) => ({ team })));
    if (target.includes("/rpc/list_visible_claim_items")) {
      listBody = JSON.parse(init.body);
      return Response.json([a, item].filter((entry) => email === pkg.submitter_email
        || (!listBody.p_mine && (teams.includes("Admin") || teams.includes(entry.assigned_team)))));
    }
    if (target.includes("/review_packages?") || target.includes("/rpc/list_claim_pipeline_packages")) return Response.json([pkg]);
    if (target.includes("/rpc/list_claim_pipeline_sync")) return Response.json([]);
    if (target.includes("/claim_items?")) {
      const params = new URL(target).searchParams;
      return Response.json(params.has("id") ? [params.get("id") === `eq.${a.id}` ? a : item] : [a, item]);
    }
    if (target.includes("/claim_reviews?") || target.includes("/claim_item_revisions?")
      || target.includes("/claim_stage_logs?") || target.includes("/claim_review_drafts?")) return Response.json([]);
    if (target.includes("/rpc/resubmit_claim_item")) { resubmitted = true; return Response.json(requestId); }
    throw new Error(`Unexpected request: ${target}`);
  };
  const request = (url, body) => handlePipeline(new Request(`https://portal.test/api/claim-pipeline${url}`, {
    method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token("oauth")}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), env);
  const revision = { request_id: requestId, proposed_copy: "Supports digestion", notes: "", expected_stage: stage };
  try {
    let response = await request("");
    assert.deepEqual((await response.json()).items.map((entry) => entry.path_type), ["Path A", "Path C"]);
    assert.equal(listBody.p_email, "owner@example.test");
    response = await request(`?id=${a.id}`, revision);
    assert.equal(response.status, 200);
    assert.equal(resubmitted, true);
    email = "rd@example.test"; teams = ["R&D"]; resubmitted = false;
    response = await request("");
    assert.deepEqual((await response.json()).items.map((entry) => entry.path_type), ["Path A"]);
    response = await request(`?id=${a.id}`);
    const detail = await response.json();
    assert.deepEqual(detail.siblings.map((entry) => entry.path_type), ["Path A"]);
    assert.deepEqual(detail.package.dossier_snapshot.screening.map((entry) => entry.path), ["A"]);
    assert.equal(detail.package.dossier_snapshot.legacy_sheet_row, undefined);
    assert.equal(detail.canResubmit, false);
    assert.equal((await request(`?id=${item.id}`)).status, 404);
    assert.equal((await request(`?id=${a.id}`, revision)).status, 403);
    assert.equal(resubmitted, false);
    email = "compliance@example.test"; teams = ["Compliance"];
    response = await request("");
    assert.deepEqual((await response.json()).items.map((entry) => entry.path_type), ["Path C"]);
    assert.equal((await request(`?id=${a.id}`)).status, 404);
    email = "outsider@example.test"; teams = [];
    assert.equal((await request(`?id=${item.id}`)).status, 404);
    assert.equal((await request(`?id=${a.id}`, revision)).status, 403);
    email = "marketing@example.test"; teams = ["Marketing"];
    assert.equal((await request(`?id=${a.id}`, revision)).status, 200);
    email = "admin@example.test"; teams = ["Admin"];
    response = await request("?scope=mine");
    assert.deepEqual((await response.json()).items, []);
    assert.equal(listBody.p_mine, true);
    response = await request("");
    assert.equal((await response.json()).items.length, 2);
    response = await request(`?id=${item.id}`);
    assert.equal((await response.json()).item.review_token, reviewToken);
    assert.equal((await request(`?id=${a.id}`, revision)).status, 200);
  } finally { global.fetch = originalFetch; }
});

test("decision sync ingests the correct item and links its package, SKU and decision", async () => {
  const originalFetch = global.fetch;
  const job = { id: 1, kind: "decision_rag", package_id: packageId, claim_item_id: itemId,
    claim_review_id: requestId, attempts: 1 };
  const pkg = { id: packageId, package_code: "PKG-1", source_submission_id: itemId, sku: "Fruits",
    original_marketing_input: "", dossier_snapshot: {}, google_doc_url: null, submitter_name: "Test",
    submitter_email: "marketing@example.test", department: "Marketing", channel: "Web", created_at: stage };
  const writes = [];
  let leased = false;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/rpc/claim_review_sync_jobs")) {
      if (leased) return Response.json([]);
      leased = true;
      return Response.json([job]);
    }
    if (target.includes("/review_packages?")) return Response.json([pkg]);
    if (target.includes("/claim_items?")) return Response.json([item]);
    if (target.includes("/claim_reviews?")) return Response.json([{ claim_item_id: itemId, decision: "revisions_requested",
      proposed_copy: item.proposed_copy, revised_copy: "A rewrite", feedback_notes: "Check wording" }]);
    if (target.includes("/review_graph_nodes?") || target.includes("/review_graph_edges?")
      || target.includes("/review_decision_vectors?") || target.includes("/review_sync_outbox?")) {
      writes.push({ target, data: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    let text = "";
    await processReviewOutbox({ ...env, GEMINI_API_KEY: "test" }, {
      googleToken: async () => { throw new Error("Not needed for RAG"); },
      embedding: async (value) => { text = value; return Array(768).fill(1); },
    });
    assert.match(text, /Check wording/);
    const nodes = writes.find((entry) => entry.target.includes("/review_graph_nodes?")).data;
    const edges = writes.find((entry) => entry.target.includes("/review_graph_edges?")).data;
    assert.deepEqual(nodes.map((node) => node.node_type), ["ClaimItem", "Package", "SKU", "ReviewerDecision"]);
    assert.ok(edges.some((edge) => edge.source_key === `review-sku:Fruits` && edge.target_key === `review-decision:${requestId}`));
    assert.equal(writes.find((entry) => entry.target.includes("/review_decision_vectors?")).data[0].claim_review_id, requestId);
    assert.ok(writes.find((entry) => entry.target.includes("/review_sync_outbox?")).data.completed_at);
  } finally { global.fetch = originalFetch; }
});
