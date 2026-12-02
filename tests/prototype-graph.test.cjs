const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  module._compile(compiled.outputText, filename);
};
const { buildPrototypeGraph, graphWarnings, isAllowedReviewer, labelImageUrls } = require("../prototype-graph.ts");
const { generateClaimEvidenceGraph, handlePrototypeRequest } = require("../prototype-service.ts");
const worker = require("../worker.ts").default;
const oauthToken = `header.${Buffer.from(JSON.stringify({ amr: [{ method: "oauth" }] })).toString("base64url")}.signature`;
const passwordToken = `header.${Buffer.from(JSON.stringify({ amr: [{ method: "password" }] })).toString("base64url")}.signature`;

test("reviewer allowlist uses exact email or exact domain", () => {
  assert.equal(isAllowedReviewer("Reviewer@BalanceOfNature.com", undefined, undefined), true);
  assert.equal(isAllowedReviewer("reviewer@balanceofnature.com.evil.test", undefined, undefined), false);
  assert.equal(isAllowedReviewer("person@gmail.com", undefined, undefined), false);
  assert.equal(isAllowedReviewer("person@gmail.com", undefined, " Other@example.com, Person@Gmail.com "), true);
  assert.equal(isAllowedReviewer("person@sub.balanceofnature.com", undefined, undefined), false);
});

test("label discovery only accepts official HTTPS facts images", () => {
  const markdown = [
    "![Supplement Facts](//balanceofnature.com/cdn/shop/facts.jpg?v=1)",
    "![](https://balanceofnature.com/cdn/shop/Supplement_Facts.webp)",
    "![Supplement Facts](https://evil.test/image.jpg)",
    "![Supplement Facts](http://balanceofnature.com/unsafe.jpg)",
    "![Product](https://balanceofnature.com/product.jpg)",
  ].join("\n");
  assert.deepEqual(labelImageUrls(markdown, "https://balanceofnature.com/products/fiber-spice"), [
    "https://balanceofnature.com/cdn/shop/facts.jpg?v=1",
    "https://balanceofnature.com/cdn/shop/Supplement_Facts.webp",
  ]);
});

function graphInput() {
  return {
    runId: crypto.randomUUID(), claim: "Supports digestion", claimOutcomes: ["Digestive comfort"],
    claimPopulation: "adults", product: "Fiber & Spice", productUrl: "https://balanceofnature.com/products/fiber-spice",
    panels: [{
      name: "Fiber & Spice", source_image_url: "https://balanceofnature.com/facts.jpg", serving_size: "2 scoops", blend_total: "10 g", proprietary_blend: true, form: "whole-food powder",
      ingredients: [{ name: "Ginger", form: "whole-food powder", dose: null }, { name: "Psyllium", form: "whole-food powder", dose: null }],
    }],
    studies: [{
      title: "Ginger study", source_url: "https://example.test/study", evidence_id: "EV-1",
      design: "animal trial", study_kind: "animal", sample_size: "20", year: "2023", population: "mice",
      dose: "50 mg", form: "extract", material_kind: "isolated", ingredients: ["Ginger"], outcomes: ["Digestive comfort"],
    }],
  };
}

test("graph joins exact fact names and flags proprietary, form, population and preclinical gaps", () => {
  const { nodes, edges } = buildPrototypeGraph(graphInput());
  const warnings = graphWarnings(nodes, edges).join("\n");
  assert.match(warnings, /Exact sub-ingredient dose undisclosed/);
  assert.match(warnings, /preclinical/);
  assert.match(warnings, /populations differ/);
  assert.match(warnings, /isolated compound/);
  assert.match(warnings, /forms differ/);
  assert.match(warnings, /unverified/);
  assert.doesNotMatch(warnings, /chain is incomplete/);
  const ingredient = nodes.find((node) => node.node_type === "Ingredient" && node.label === "Ginger");
  assert.equal(edges.filter((edge) => edge.target_id === ingredient.id).length, 2);
  assert.equal(edges.find((edge) => edge.relation_type === "HAS_LABEL_INGREDIENT").source_url, "https://balanceofnature.com/facts.jpg");
});

test("missing and rejected links cannot count as a complete chain", () => {
  const input = graphInput();
  input.studies[0].ingredients = ["Ginger extract"];
  const graph = buildPrototypeGraph(input);
  assert.match(graphWarnings(graph.nodes, graph.edges).join("\n"), /chain is incomplete/);
  input.studies[0].ingredients = ["Ginger"];
  const connected = buildPrototypeGraph(input);
  connected.edges.find((edge) => edge.relation_type === "MEASURED_OUTCOME").review_status = "rejected";
  assert.match(graphWarnings(connected.nodes, connected.edges).join("\n"), /chain is incomplete/);
});

test("duplicate label facts are collapsed without merging conflicting panel evidence", () => {
  const input = graphInput();
  input.panels[0].ingredients.push({ ...input.panels[0].ingredients[0], name: " ginger " });
  input.panels.push({ ...input.panels[0], source_image_url: "https://balanceofnature.com/other.jpg" });
  const { nodes, edges } = buildPrototypeGraph(input);
  assert.equal(nodes.filter((node) => node.node_type === "Ingredient" && node.label.toLowerCase() === "ginger").length, 1);
  const ingredient = nodes.find((node) => node.node_type === "Ingredient" && node.label === "Ginger");
  assert.equal(edges.filter((edge) => edge.relation_type === "HAS_LABEL_INGREDIENT" && edge.target_id === ingredient.id).length, 2);
});

test("non-randomized studies are not treated as human RCTs", () => {
  const input = graphInput();
  input.studies[0].study_kind = "human";
  input.studies[0].design = "non-randomized controlled trial";
  let graph = buildPrototypeGraph(input);
  assert.match(graphWarnings(graph.nodes, graph.edges).join("\n"), /human randomized trial is not established/);
  input.studies[0].design = "randomized controlled trial";
  graph = buildPrototypeGraph(input);
  assert.doesNotMatch(graphWarnings(graph.nodes, graph.edges).join("\n"), /human randomized trial is not established/);
});

test("review API checks Google identity and writes verified email, not user-supplied identity", async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("/auth/v1/user")) return Response.json({
      email: "Reviewer@balanceofnature.com", email_confirmed_at: "2026-01-01T00:00:00Z",
      app_metadata: { provider: "google", providers: ["google"] },
    });
    if (String(url).includes("/rest/v1/prototype_graph_edges")) return Response.json([{ relation_type: "TESTED_INGREDIENT" }]);
    return new Response(null, { status: 204 });
  };
  try {
    const runId = crypto.randomUUID();
    const targetId = crypto.randomUUID();
    const request = new Request("https://portal.test/api/prototype/review", {
      method: "POST", headers: { authorization: `Bearer ${oauthToken}`, "content-type": "application/json" },
      body: JSON.stringify({ runId, targetId, targetType: "edge", decision: "approved", reviewerEmail: "forged@gmail.com" }),
    });
    const result = await handlePrototypeRequest(request, {
      SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_test",
    }, { searchStudies: async () => [] });
    assert.equal(result.status, 200);
    assert.equal(calls[0].init.headers.authorization, `Bearer ${oauthToken}`);
    assert.equal(calls[0].init.headers.apikey, "test-service-key");
    const body = JSON.parse(calls[2].init.body);
    assert.equal(body.p_reviewer_email, "reviewer@balanceofnature.com");
    assert.equal(body.p_target_id, targetId);
  } finally { global.fetch = originalFetch; }
});

test("review API rejects non-substantiation edges and nodes", async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("/auth/v1/user")) return Response.json({
      email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] },
    });
    return Response.json([{ relation_type: "HAS_LABEL_INGREDIENT" }]);
  };
  try {
    for (const targetType of ["edge", "node"]) {
      const request = new Request("https://portal.test/api/prototype/review", {
        method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
        body: JSON.stringify({ runId: crypto.randomUUID(), targetId: crypto.randomUUID(), targetType, decision: "approved" }),
      });
      const result = await handlePrototypeRequest(request, {
        SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
      }, { searchStudies: async () => [] });
      assert.equal(result.status, 400);
    }
    assert.ok(!calls.some((url) => url.includes("/rpc/prototype_review_graph_item")));
  } finally { global.fetch = originalFetch; }
});

test("auth failures distinguish a rejected API key, rejected session and denied account", async () => {
  const originalFetch = global.fetch;
  const originalError = console.error;
  console.error = () => {};
  try {
    for (const [status, payload, expectedStatus, expectedMessage] of [
      [401, { message: "Invalid API key" }, 503, /API key is invalid/],
      [401, { code: "bad_jwt", message: "Invalid JWT" }, 401, /rejected your session/],
      [403, { message: "User is banned" }, 403, /denied access/],
    ]) {
      global.fetch = async () => Response.json(payload, { status });
      const request = new Request("https://portal.test/api/prototype/identity", {
        headers: { authorization: `Bearer ${oauthToken}` },
      });
      const result = await handlePrototypeRequest(request, {
        NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_test",
      }, { searchStudies: async () => [] });
      assert.equal(result.status, expectedStatus);
      assert.match((await result.json()).error, expectedMessage);
    }
  } finally { global.fetch = originalFetch; console.error = originalError; }
});

test("review API rejects unauthorized domains and non-Google identities before database access", async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  try {
    for (const [user, token] of [
      [{ email: "person@gmail.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } }, oauthToken],
      [{ email: "person@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "email", providers: ["email"] } }, oauthToken],
      [{ email: "person@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google", "github"] } }, oauthToken],
      [{ email: "person@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } }, passwordToken],
    ]) {
      global.fetch = async () => { calls += 1; return Response.json(user); };
      const request = new Request("https://portal.test/api/prototype/review", {
        method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}",
      });
      const result = await handlePrototypeRequest(request, {
        SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
      }, { searchStudies: async () => [] });
      assert.equal(result.status, 403);
    }
    assert.equal(calls, 4);
  } finally { global.fetch = originalFetch; }
});

test("mutating browser endpoints require a reviewer session and audit webhooks require their secret", async () => {
  const env = {
    SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
    AUDIT_WEBHOOK_SECRET: "audit-secret",
  };
  const ctx = { waitUntil() {} };
  for (const route of ["/api/rd-upload", "/api/sync-catalog", "/api/chat", "/api/prototype/review"]) {
    const result = await worker.fetch(new Request(`https://portal.test${route}`, {
      method: "POST", headers: { origin: "https://portal.test" },
    }), env, ctx);
    assert.equal(result.status, 401, route);
  }
  const audit = await worker.fetch(new Request("https://portal.test/api/audit", { method: "POST" }), env, ctx);
  assert.equal(audit.status, 401);
  const serviceAudit = await worker.fetch(new Request("https://portal.test/api/audit", {
    method: "POST", headers: { authorization: "Bearer audit-secret" }, body: "{}",
  }), env, ctx);
  assert.equal(serviceAudit.status, 200);
});

test("claim audits automatically generate and link an unverified evidence graph", async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ target, init });
    if (target.includes("/auth/v1/user")) return Response.json({
      email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] },
    });
    if (target === "https://api.firecrawl.dev/v2/scrape") return Response.json({
      data: { markdown: "![Supplement Facts](https://balanceofnature.com/cdn/shop/facts.jpg)" },
    });
    if (target === "https://balanceofnature.com/cdn/shop/facts.jpg") return new Response(new Uint8Array([1, 2, 3]), {
      headers: { "content-type": "image/jpeg" },
    });
    if (target.includes("generativelanguage.googleapis.com")) {
      if (target.includes("gemini-3.5-flash-lite")) {
        return Response.json({ error: { message: "model is unavailable" } }, { status: 404 });
      }
      const request = JSON.parse(init.body);
      const vision = request.contents[0].parts.some((part) => part.inlineData);
      if (request.contents[0].parts[0].text.startsWith("Choose the single")) {
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ product: "Fiber & Spice" }) }] } }] });
      }
      const extraction = vision ? { panels: [{
        image_index: 0, name: "Fiber", serving_size: "2 scoops", blend_total: "10 g", proprietary_blend: true, form: "powder",
        ingredients: [{ name: "Ginger", form: "powder", dose: null }],
      }] } : {
        claim_outcomes: ["comfort"], claim_population: null,
        studies: [{
          index: 0, design: "animal trial", study_kind: "animal", sample_size: "20", year: "2023",
          population: "mice", dose: "20 mg", form: "extract", material_kind: "isolated",
          ingredients: ["Ginger"], outcomes: ["comfort"],
        }],
      };
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(extraction) }] } }] });
    }
    if (target.includes("/rpc/prototype_create_graph") || target.includes("/rest/v1/prototype_claim_graphs")) return new Response(null, { status: 204 });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const dossierStudies = [{ title: "Study", sourceUrl: "https://example.test/study", evidenceId: "EV-1", content: "study" }];
    await generateClaimEvidenceGraph({
      SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
      FIRECRAWL_API_KEY: "test-firecrawl-key", GEMINI_API_KEY: "test-gemini-key",
    }, { searchStudies: async () => { throw new Error("Should use dossier studies"); } },
    "11111111-1111-4111-8111-111111111111", "Supports comfort", dossierStudies);
    assert.ok(!calls.some((call) => call.target.includes("/auth/v1/user")));
    const links = calls.filter((call) => call.target.includes("/rest/v1/prototype_claim_graphs")).map((call) => JSON.parse(call.init.body));
    assert.deepEqual(links.map((link) => link.status), ["processing", "completed"]);
    assert.deepEqual(links[0].study_sources, dossierStudies);
    assert.equal(links[1].product, "Fiber & Spice");
    const write = calls.find((call) => call.target.includes("/rpc/prototype_create_graph"));
    const saved = JSON.parse(write.init.body);
    assert.ok(saved.p_edges.some((edge) => edge.relation_type === "HAS_LABEL_INGREDIENT"));
    assert.ok(saved.p_edges.some((edge) => edge.relation_type === "TESTED_INGREDIENT"));
    const study = saved.p_nodes.find((node) => node.node_type === "Study");
    assert.equal(study.source_url, dossierStudies[0].sourceUrl);
    assert.equal(study.properties.evidence_id, "EV-1");
    assert.doesNotMatch(graphWarnings(saved.p_nodes, saved.p_edges).join("\n"), /chain is incomplete/);
    assert.ok(saved.p_nodes.every((node) => !("review_status" in node)));
    assert.equal(saved.p_label.image_urls[0], "https://balanceofnature.com/cdn/shop/facts.jpg");
  } finally { global.fetch = originalFetch; }
});

test("claim graph failures preserve the underlying error for diagnosis", async () => {
  const originalFetch = global.fetch;
  const writes = [];
  const originalError = console.error;
  console.error = () => {};
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/rest/v1/prototype_claim_graphs")) {
      writes.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    if (target.includes("generativelanguage.googleapis.com")) {
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ product: "Fiber & Spice" }) }] } }] });
    }
    if (target === "https://api.firecrawl.dev/v2/scrape") {
      return Response.json({ data: { markdown: "![Supplement Facts](https://balanceofnature.com/facts.jpg)" } });
    }
    if (target === "https://balanceofnature.com/facts.jpg") {
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    await generateClaimEvidenceGraph({
      SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
      FIRECRAWL_API_KEY: "test-firecrawl-key", GEMINI_API_KEY: "test-gemini-key",
    }, { searchStudies: async () => { throw new Error("Prototype study search failed with HTTP 500."); } },
    "11111111-1111-4111-8111-111111111111", "Supports comfort");
    assert.deepEqual(writes.map((write) => write.status), ["processing", "failed"]);
    assert.equal(writes[1].error, "Prototype study search failed with HTTP 500.");
  } finally { global.fetch = originalFetch; console.error = originalError; }
});

test("claim graph image downloads reject redirects using a supported fetch mode", async () => {
  const originalFetch = global.fetch;
  const writes = [];
  const originalError = console.error;
  console.error = () => {};
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/rest/v1/prototype_claim_graphs")) {
      writes.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    if (target.includes("generativelanguage.googleapis.com")) {
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ product: "Fiber & Spice" }) }] } }] });
    }
    if (target === "https://api.firecrawl.dev/v2/scrape") {
      return Response.json({ data: { markdown: "![Supplement Facts](https://balanceofnature.com/facts.jpg)" } });
    }
    if (target === "https://balanceofnature.com/facts.jpg") {
      assert.equal(init.redirect, "manual");
      return new Response(null, { status: 302, headers: { location: "https://untrusted.example/image.jpg" } });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    await generateClaimEvidenceGraph({
      SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
      FIRECRAWL_API_KEY: "test-firecrawl-key", GEMINI_API_KEY: "test-gemini-key",
    }, { searchStudies: async () => [] },
    "11111111-1111-4111-8111-111111111111", "Supports comfort");
    assert.deepEqual(writes.map((write) => write.status), ["processing", "failed"]);
    assert.equal(writes[1].error, "A Supplement Facts image could not be safely downloaded.");
  } finally { global.fetch = originalFetch; console.error = originalError; }
});

test("retry uses the saved dossier studies instead of a new search", async () => {
  const originalFetch = global.fetch;
  const writes = [];
  const prompts = [];
  const background = [];
  const studies = [{ title: "Dossier study", sourceUrl: "https://example.test/study", evidenceId: null, content: "Ginger improved comfort." }];
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({
      email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] },
    });
    if (target.includes("/rest/v1/claim_submissions")) return Response.json([{ proposed_claim: "Supports comfort" }]);
    if (target.includes("/rest/v1/prototype_claim_graphs")) {
      if (init.method === "POST") { writes.push(JSON.parse(init.body)); return new Response(null, { status: 204 }); }
      return Response.json([{ study_sources: studies }]);
    }
    if (target === "https://api.firecrawl.dev/v2/scrape") return Response.json({
      data: { markdown: "![Supplement Facts](https://balanceofnature.com/facts.jpg)" },
    });
    if (target === "https://balanceofnature.com/facts.jpg") {
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
    }
    if (target.includes("generativelanguage.googleapis.com")) {
      const request = JSON.parse(init.body);
      const text = request.contents[0].parts[0].text;
      prompts.push(text);
      const result = text.startsWith("Choose the single") ? { product: "Fiber & Spice" }
        : text.startsWith("Read the Supplement") ? { panels: [{
          image_index: 0, name: "Fiber", serving_size: null, blend_total: null, proprietary_blend: null, form: null,
          ingredients: [{ name: "Ginger", form: null, dose: null }],
        }] } : { claim_outcomes: ["comfort"], claim_population: null, studies: [{
          index: 0, design: null, study_kind: "unknown", sample_size: null, year: null, population: null,
          dose: null, form: null, material_kind: "unknown", ingredients: ["Ginger"], outcomes: ["comfort"],
        }] };
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
    }
    if (target.includes("/rpc/prototype_create_graph")) return new Response(null, { status: 204 });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const request = new Request("https://portal.test/api/prototype/graphs", {
      method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
      body: JSON.stringify({ submissionId: "11111111-1111-4111-8111-111111111111" }),
    });
    const result = await handlePrototypeRequest(request, {
      SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
      FIRECRAWL_API_KEY: "test-firecrawl-key", GEMINI_API_KEY: "test-gemini-key",
    }, { searchStudies: async () => { throw new Error("Unexpected new search"); }, background: (work) => background.push(work) });
    assert.equal(result.status, 202);
    await Promise.all(background);
    assert.deepEqual(writes.map((write) => write.status), ["processing", "processing", "completed"]);
    assert.ok(prompts.some((prompt) => prompt.includes("Ginger improved comfort.") && prompt.includes('Label ingredients: ["Ginger"]')));
  } finally { global.fetch = originalFetch; }
});
