const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  module._compile(compiled.outputText, filename);
};
require.extensions[".tsx"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } });
  module._compile(compiled.outputText, filename);
};
const { buildPrototypeGraph, graphWarnings, isAllowedReviewer, labelImageUrls } = require("../prototype-graph.ts");
const { groupLabelConnections, matchedTrialDoses, summarizeEvidenceChain } = require("../app/components/evidence-chain-summary.ts");
const { extractClaimStudyFacts, generateClaimEvidenceGraph, handlePrototypeRequest, loadCompletedClaimGraph, mergeSavedStudyFacts, prepareClaimResearch, summarizeLabelFacts, savedLabelPanels, verifyClaimAccess } = require("../prototype-service.ts");
const { addSubmissionClaims, auditAvailabilityWarnings, marketingContext, parseDiscussionVariations, parseDualTrack, parsePastedSubmissionClaims, parseStudySources, readableAuditReport, reportField, splitStudySources, toggleSubmissionClaim } = require("../app/components/dossier-utils.ts");
const { default: ReviewPackageForm, SubmissionFeedback, DuplicateClaimWarning } = require("../app/components/review-package-form.tsx");
const { DualTrackOptions, default: EvidenceChainPanel } = require("../app/components/evidence-chain-panel.tsx");
const SubmissionClaimButton = require("../app/components/submission-claim-button.tsx").default;
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { buildReviewRow, parseReviewScreen, REVIEW_HEADERS } = require("../review-package.ts");
const { default: worker, firecrawlSearch, gatherEvidenceContext, validPathCHeadline } = require("../worker.ts");
const { isCalibrationCopy, pathCComplianceRules, prohibitedCopyTerms, removeCalibrationCopy } = require("../compliance-policy.ts");
const { classifyClaimOption } = require("../claim-classification.ts");
const oauthToken = `header.${Buffer.from(JSON.stringify({ amr: [{ method: "oauth" }] })).toString("base64url")}.signature`;
const passwordToken = `header.${Buffer.from(JSON.stringify({ amr: [{ method: "password" }] })).toString("base64url")}.signature`;
const cartProps = { selectedSubmissionClaims: [], onRemoveClaim() {}, onAddClaims() {}, onRemoveClaims() {} };
const claimAccessRow = (target) => {
  const url = new URL(target);
  return url.pathname === "/rest/v1/claim_submissions" && url.searchParams.get("select") === "id"
    ? Response.json([{ id: url.searchParams.get("id").slice(3) }]) : null;
};

test("successful submissions show only the requested confirmation while failures retain screening details", () => {
  let reset = 0;
  const props = { submitted: true, message: "", screening: [{ path: "A", copy: "Supports digestion", verdict: "new_search", explanation: "Check studies." }],
    classify: () => ({ path: "A", claim_type: "Structure/Function Claim" }), onStartAnother: () => { reset += 1; } };
  const success = renderToStaticMarkup(React.createElement(SubmissionFeedback, props));
  assert.match(success, /Created as a draft, admin routing is pending\./);
  assert.match(success, /Start another package/);
  assert.doesNotMatch(success, /Supports digestion|Check studies|sheet synchronization/i);
  const button = React.Children.toArray(SubmissionFeedback(props).props.children).find((child) => child.type === "button");
  button.props.onClick();
  assert.equal(reset, 1);
  const failure = renderToStaticMarkup(React.createElement(SubmissionFeedback, { ...props, submitted: false, message: "Submission failed." }));
  assert.match(failure, /Submission failed\./);
  assert.match(failure, /Supports digestion.*Check studies\./);
  assert.doesNotMatch(failure, /Start another package|Created as a draft/);
});

test("similar-claim warning requires an explicit checkbox and reveals no author or link", () => {
  const changed = [];
  const props = { product: "Fruits", claims: [{ copy: "Supports digestion", status: "rd_review" }],
    checked: [false], onCheck: (index, checked) => changed.push([index, checked]) };
  const html = renderToStaticMarkup(React.createElement(DuplicateClaimWarning, props));
  assert.match(html, /A similar claim for Fruits is currently/);
  assert.match(html, /In Review/);
  assert.match(html, /Supports digestion/);
  assert.match(html, /type="checkbox" required/);
  assert.doesNotMatch(html, /href=|submitter|@/);
  const warning = DuplicateClaimWarning(props);
  const row = React.Children.toArray(warning.props.children)[0];
  const label = React.Children.toArray(row.props.children).find((child) => child.type === "label");
  React.Children.toArray(label.props.children).find((child) => child.type === "input").props.onChange({ target: { checked: true } });
  assert.deepEqual(changed, [[0, true]]);
});

test("duplicate submission requires a matching acknowledgment and links exact matches without creating a ticket", async () => {
  const originalFetch = global.fetch;
  const id = "3b724552-4ac4-4454-a35b-54cf3ea379ac";
  const claimId = "11111111-1111-4111-8111-111111111111";
  let mode = "similar";
  let embeddingFails = false;
  let writes = 0;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "other@example.test", email_confirmed_at: "yes", app_metadata: { providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json([]);
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/claim_submissions?")) return Response.json([{ status: "completed", proposed_claim: "Supports digestion", product: "Fruits", dual_track: null }]);
    if (target.includes("/prototype_claim_graphs?")) return Response.json([]);
    if (target.includes("/rpc/replay_review_submission")) return Response.json(null);
    if (target.includes("/rpc/missing_claim_duplicate_embeddings")) return Response.json([]);
    if (target.includes("batchEmbedContents")) return embeddingFails ? new Response("Unavailable", { status: 503 })
      : Response.json({ embeddings: JSON.parse(init.body).requests.map(() => ({ values: Array(768).fill(1) })) });
    if (target.includes("/rpc/find_duplicate_review_claims")) return Response.json([{ index: 0, kind: mode,
      id: claimId, copy: "Supports digestion", status: mode === "channel_approval" ? "approved" : "rd_review" }]);
    if (target.includes("generateContent") && String(init.body).includes("strict compliance copy editor")) {
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ verdicts: [{ index: 0, same_benefit: true, shared_benefit: "supports digestion" }] }) }] } }] });
    }
    if (target.includes("generateContent")) {
      assert.notEqual(mode, "channel_approval", "Channel-only requests must not be re-screened for claim substantiation");
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
      results: [{ index: 0, verdict: "related", explanation: "Check studies." }],
      }) }] } }] });
    }
    if (target.includes("/rpc/submit_review_package_deduplicated")) {
      writes += 1;
      const request = JSON.parse(init.body);
      assert.equal(request.p_expected[0].kind, mode);
      if (mode === "channel_approval") {
        assert.deepEqual(request.p_variations[0].channels, ["Web"]);
        assert.match(request.p_data.dossier_snapshot.screening[0].explanation, /Channel approval only/);
      }
      return Response.json({ linked: mode === "exact" ? [claimId] : [], package_id: mode === "exact" ? null : "22222222-2222-4222-8222-222222222222",
        channel_approval_count: mode === "channel_approval" ? 1 : 0 });
    }
    if (target.includes("/rpc/claim_review_sync_jobs")) return Response.json([]);
    throw new Error(`Unexpected request: ${target}`);
  };
  const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" };
  const send = (extra = {}) => worker.fetch(new Request("https://portal.test/api/review-package", {
    method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
    body: JSON.stringify({ requestId: "33333333-3333-4333-8333-333333333333", submissionId: id,
      name: "Alex", department: "Marketing", channel: "Web", rawInput: "",
      variations: [{ path: "A", copy: "Supports healthy digestion" }], ...extra }),
  }), env, { waitUntil() {} });
  try {
    let response = await send();
    assert.equal(response.status, 409);
    const warning = await response.json();
    assert.deepEqual(warning.similar, [{ copy: "Supports digestion", status: "rd_review" }]);
    assert.doesNotMatch(JSON.stringify(warning), new RegExp(claimId));
    assert.equal(writes, 0);
    response = await send({ similarAcknowledged: true, similarConfirmation: "forged" });
    assert.equal(response.status, 409);
    assert.equal(writes, 0);
    response = await send({ similarAcknowledged: true, similarConfirmation: warning.confirmation,
      variations: [{ path: "A", copy: "Supports a different benefit" }] });
    assert.equal(response.status, 409);
    assert.equal(writes, 0);
    response = await send({ similarAcknowledged: true, similarConfirmation: warning.confirmation });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(writes, 1);
    mode = "exact";
    response = await send();
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual((await response.json()).linked, [claimId]);
    assert.equal(writes, 2);
    mode = "channel_approval";
    response = await send();
    assert.equal(response.status, 200, await response.clone().text());
    const channelResult = await response.json();
    assert.equal(channelResult.channelApprovalCount, 1);
    assert.equal(channelResult.created, true);
    assert.deepEqual(channelResult.linked, []);
    assert.equal(writes, 3);
    embeddingFails = true;
    response = await send();
    assert.equal(response.status, 503);
    assert.equal(writes, 3);
  } finally { global.fetch = originalFetch; }
});

test("claim classification routes whole food, lifestyle, function and verified nutrients by product", () => {
  const mango = { variety: "Mango", serving_size: null, calories: null, total_fat_g: null, total_sugars_g: null,
    added_sugars_g: 0, dietary_fiber_g: null, protein_g: null, dv: { "vitamin c": 20, "dietary fiber": 21 } };
  const supplement = { nutrients: [{ nutrient_name: "Dietary Fiber", percent_dv: 29, amount: 8, unit: "g" }] };
  const check = (claimText, productCategory, storedNutritionFacts, claim_type, path) => {
    assert.deepEqual(classifyClaimOption({ claimText, productCategory, storedNutritionFacts }), { claim_type, path }, claimText);
  };
  check("Mango: Excellent source of Vitamin C and fiber", "conventional_food", mango, "Nutrient Content Claim", "C");
  check("Mango: Good source of fiber", "conventional_food", mango, "Nutrient Content Claim", "A");
  check("Apples: Excellent source of fiber", "conventional_food", null, "Nutrient Content Claim", "A");
  check("Apples: Excellent source of fiber", "conventional_food", mango, "Nutrient Content Claim", "A");
  check("100% real freeze-dried fruit", "conventional_food", null, "Whole-Food / Process Identity", "C");
  check("Supports healthy digestive regularity", "dietary_supplement", supplement, "Structure/Function Claim", "A");
  check("High in dietary fiber", "dietary_supplement", supplement, "Nutrient Content Claim", "C");
  check("Adventure awaits with Fiber & Spice!", "dietary_supplement", supplement, "General Wellness / Puffery", "C");
  check("Good source of fiber for digestive health", "conventional_food", mango, "Structure/Function Claim", "A");
  check("0 grams of added sugar", "conventional_food", mango, "Nutrient Content Claim", "C");
  check("High in fiber and iron", "conventional_food", mango, "Nutrient Content Claim", "A");
  check("High in fiber, 100 g", "conventional_food", mango, "Nutrient Content Claim", "A");
  check("Excellent source of antioxidant vitamin C", "conventional_food", mango, "Nutrient Content Claim", "C");
  check("Low calorie", "conventional_food", mango, "Nutrient Content Claim", "A");
  check("Low sodium", "conventional_food", mango, "Nutrient Content Claim", "A");
  check("29% DV dietary fiber", "dietary_supplement", supplement, "Nutrient Content Claim", "C");
  check("Cholesterol free freeze-dried strawberries with no added sweeteners", "conventional_food", null, "Nutrient Content Claim", "C");
  check("Cholesterol-free strawberries", "conventional_food", mango, "Nutrient Content Claim", "C");
  check("Strawberries with no cholesterol", "conventional_food", null, "Nutrient Content Claim", "C");
  check("Strawberries free of cholesterol", "conventional_food", null, "Nutrient Content Claim", "C");
  check("0 mg cholesterol in strawberries", "conventional_food", null, "Nutrient Content Claim", "C");
  check("Cholesterol-free strawberries support heart health", "conventional_food", null, "Structure/Function Claim", "A");
  check("Cholesterol-free strawberries reduce risk of heart disease", "conventional_food", null, "Structure/Function Claim", "A");
  check("Cholesterol-free strawberries lower LDL", "conventional_food", null, "Structure/Function Claim", "A");
  check("Helps lower cholesterol", "conventional_food", null, "Structure/Function Claim", "A");
  check("Cholesterol-free and high in fiber", "conventional_food", null, "Nutrient Content Claim", "A");
});

test("product aliases resolve without conflating individual products", () => {
  const { canonicalProduct, productCategory } = require("../product-registry.ts");
  assert.equal(canonicalProduct(" gs "), "Guiltless Snacks");
  assert.equal(canonicalProduct("FRUITS-VEGGIES"), "Fruits & Veggies");
  assert.equal(canonicalProduct("f&s"), "Fiber & Spice");
  assert.equal(canonicalProduct("WHS"), "Whole Health System");
  assert.equal(productCategory("GS"), "conventional_food");
  assert.equal(canonicalProduct("Fruits"), "Fruits");
  assert.equal(canonicalProduct("unknown"), null);
});

test("nutrient claims use label review instead of trial dose advice", () => {
  const track = { path_a: { copy: "No added sugar", why: "Compare clinical doses." },
    path_c: { copy: "Real fruit", why: "Food identity." }, general_sources: [], general_search_status: "not_requested" };
  const render = (nutrition, source_kind = "manual") => renderToStaticMarkup(React.createElement(DualTrackOptions, {
    track: { ...track, ...(nutrition ? { conventional_nutrition: { facts: nutrition, source_kind } } : {}) },
    graph: null, product: "Guiltless Snacks",
  }));
  const missing = render(null);
  assert.match(missing, /Upload or link the official Nutrition Facts Panel and ingredient list/);
  assert.doesNotMatch(missing, /ingredient-matched human trials|compare clinical doses|compare the private formulation/);
  const banana = { variety: "Bananas", added_sugars_g: 0, ingredients: ["Bananas"], dv: {} };
  assert.match(render(banana), /Label-verified/);
  assert.doesNotMatch(render(banana, null), /Label-verified/);
  assert.doesNotMatch(render({ ...banana, ingredients: ["Bananas", "Sugar"] }), /Label-verified/);
  assert.doesNotMatch(render({ ...banana, added_sugars_g: 1 }), /Label-verified/);
  const cholesterol = renderToStaticMarkup(React.createElement(DualTrackOptions, {
    track: { ...track, path_a: { copy: "Cholesterol free freeze-dried strawberries with no added sweeteners", why: "Old incorrect rationale." },
      conventional_nutrition: { facts: { ...banana, variety: "Strawberries", ingredients: ["Strawberries"] }, source_kind: "manual" } },
    graph: null, product: "Guiltless Snacks",
  }));
  assert.match(cholesterol, /Option 2 · Path C.*Nutrient Content Claim/);
  assert.match(cholesterol, /Label review needed/);
  assert.doesNotMatch(cholesterol, /Label-verified|Old incorrect rationale|No ingredient-matched human trials|compare the private formulation/);
});

test("legacy label extractions preserve quantified top-panel nutrients", () => {
  const { nutrientsFromLabelExtractions } = require("../supplement-nutrients.ts");
  const nutrients = nutrientsFromLabelExtractions([{ extracted_facts: [
    { ingredients: [{ name: "Fiber", dose: "8 g" }], nutrients: [{ nutrient_name: "Dietary Fiber", percent_dv: 29, amount: 8, unit: "g" }] },
  ] }]);
  assert.deepEqual(classifyClaimOption({ claimText: "High in dietary fiber", productCategory: "dietary_supplement",
    storedNutritionFacts: { nutrients } }), { claim_type: "Nutrient Content Claim", path: "C" });
  assert.deepEqual(nutrientsFromLabelExtractions([{ extracted_facts: [{ ingredients: [{ name: "Dietary Fiber", dose: "29% DV" }] }] }]), []);
});

test("discussion copy variations appear as selectable review options without displaying markup", () => {
  const parsed = parseDiscussionVariations("Try this: [REVIEW_COPY:C]A simple daily ritual.[/REVIEW_COPY]\nOr [REVIEW_COPY:A]Supports skin hydration.[/REVIEW_COPY]");
  assert.equal(parsed.text, "Try this: “A simple daily ritual.”\nOr “Supports skin hydration.”");
  assert.deepEqual(parsed.variations, [{ path: "C", copy: "A simple daily ritual.", claim_type: "General Wellness / Puffery" }, { path: "A", copy: "Supports skin hydration.", claim_type: "Structure/Function Claim" }]);
  const invalid = parseDiscussionVariations("[REVIEW_COPY:C][/REVIEW_COPY] [REVIEW_COPY:A]unfinished");
  assert.equal(invalid.variations.length, 0);
  assert.match(invalid.text, /unfinished/);
  assert.doesNotMatch(invalid.text, /REVIEW_COPY/i);
  const mixed = parseDiscussionVariations("[ REVIEW_Copy : c ]A new option.[ / review_copy ] [REVIEW_COPY:C]too\nlong[/REVIEW_COPY] [AUDIT_READY:hidden] [REVIEW_COPY:C");
  assert.deepEqual(mixed.variations, [{ path: "C", copy: "A new option.", claim_type: "General Wellness / Puffery" }]);
  assert.doesNotMatch(mixed.text, /REVIEW_COPY|AUDIT_READY/i);
  assert.match(mixed.text, /Not available for selection/);
  const html = renderToStaticMarkup(React.createElement(ReviewPackageForm, {
    ...cartProps, selectedSubmissionClaims: parsed.variations.map((item) => item.copy),
    submissionId: "id", track: null, headers: async () => ({}),
  }));
  assert.match(html, /A simple daily ritual/);
  assert.match(html, /Supports skin hydration/);
  assert.match(html, /Send Submission Form/);
  assert.equal((html.match(/type="checkbox"/g) || []).length, 8);
  assert.match(html, /Radio/);
  assert.match(html, /Channels \(select one or more\)/);
  assert.match(html, /If you add a theme, it will be summarized for reviewers/);
});

test("marketing intake context preserves the first and most recent user messages within a bound", () => {
  const context = marketingContext([
    { role: "user", content: "Busy afternoons at work" },
    { role: "assistant", content: "Supports energy" },
    { role: "user", content: "x".repeat(2000) + " after the gym" },
  ]);
  assert.ok(context.startsWith("Busy afternoons at work"));
  assert.ok(context.endsWith("after the gym"));
  assert.ok(context.length <= 3001);
  assert.doesNotMatch(context, /Supports energy/);
});

test("stock calibration copy is rejected without blocking original copy", () => {
  const stock = "ADD a convenient blend of ingredients of fruit and vegetable powder supplements to your daily routine!";
  assert.equal(isCalibrationCopy(stock), true);
  assert.equal(validPathCHeadline(stock, [], "Fruits & Veggies"), false);
  assert.doesNotMatch(removeCalibrationCopy(`Here's an idea: ${stock}`), /convenient blend/i);
  assert.equal(isCalibrationCopy("Fruit-powder supplements fit into busy afternoons."), false);
});

test("review cart lists selected claims with their aligned paths", () => {
  const track = {
    path_c: { copy: "A simple daily ritual", why: "A daily routine." },
    path_c_alternatives: [{ copy: "A thoughtfully crafted routine", why: "A daily routine." }],
    path_a: { copy: "Supports digestion", why: "Check dose." },
    general_sources: [], general_search_status: "failed",
  };
  const html = renderToStaticMarkup(React.createElement(ReviewPackageForm, {
    ...cartProps, selectedSubmissionClaims: [track.path_c.copy, track.path_a.copy],
    submissionId: "id", track,
    headers: async () => ({}),
  }));
  assert.match(html, /2 selected/);
  const withContext = renderToStaticMarkup(React.createElement(ReviewPackageForm, {
    ...cartProps, submissionId: "id", track: { ...track, marketing_context: "Busy afternoons" }, headers: async () => ({}),
  }));
  assert.match(withContext, /Your Workshop description will be summarized for reviewers/);
  assert.match(html, /Path C · General Wellness \/ Puffery/);
  assert.match(html, /Path A · Structure\/Function Claim/);
  assert.match(html, /class="fd-claim-path" data-path="C">Path C/);
  assert.match(html, /class="fd-claim-path" data-path="A">Path A/);
  assert.match(html, /<span class="fd-field-label">Division<\/span>/);
  assert.doesNotMatch(html, />Department</);
  assert.equal((html.match(/type="checkbox"/g) || []).length, 8);
  assert.match(html, /Paste additional variations/);
  const cards = renderToStaticMarkup(React.createElement(DualTrackOptions, { track, graph: null }));
  assert.match(cards, /Show 1 more Path C option/);
  assert.match(cards, /A thoughtfully crafted routine/);
  assert.match(cards, /General nutrition search unavailable/);
  assert.match(cards, /Trial matches are unavailable/);
});

test("submission selections synchronize across summary buttons and cart, including pasted duplicates", () => {
  const track = { path_c: { copy: "A simple daily ritual", why: "Routine." },
    path_c_alternatives: [{ copy: "An easy adventure", why: "Convenience." }, { copy: "A simple moment", why: "Occasion." }],
    path_a: { copy: "Supports digestion", why: "Check dose." }, general_sources: [], general_search_status: "completed" };
  let selected = [];
  const toggle = (copy) => { selected = toggleSubmissionClaim(selected, copy); };
  const summary = () => renderToStaticMarkup(React.createElement(DualTrackOptions, {
    track, graph: null, selectedSubmissionClaims: selected, onToggleSubmissionClaim: toggle,
  }));
  const form = () => renderToStaticMarkup(React.createElement(ReviewPackageForm, {
    ...cartProps, selectedSubmissionClaims: selected, submissionId: "id", track, headers: async () => ({}),
  }));
  const cards = () => [...summary().matchAll(/<article class="gp-copy-card([^"]*)" data-path="[AC]">([\s\S]*?)<\/article>/g)];
  assert.equal(cards().length, 4);
  assert.deepEqual(cards().map((card) => card[1]), ["", "", "", ""]);
  assert.match(cards()[0][2], /Option 1A · Path C.*A simple daily ritual.*Ready to stage for submission.*\+ Add Option 1A →/);
  assert.match(cards()[1][2], /Option 1B · Path C.*An easy adventure.*\+ Add Option 1B →/);
  assert.match(cards()[2][2], /Option 1C · Path C.*A simple moment.*\+ Add Option 1C →/);
  assert.match(cards()[3][2], /Option 2 · Path A.*Supports digestion.*\+ Add Option 2 →/);
  assert.match(cards()[1][2], /An easy adventure.*Convenience\./);
  assert.match(cards()[2][2], /A simple moment.*Occasion\./);
  assert.match(cards()[3][2], /Supports digestion.*Check dose\./);
  SubmissionClaimButton({ copy: track.path_c.copy, optionLabel: "Option 1A", selected: false, onToggle: toggle }).props.onClick();
  selected = addSubmissionClaims(selected, parsePastedSubmissionClaims("Supports digestion\r\n Supports digestion \n"));
  assert.equal(selected.length, 2);
  assert.equal(parsePastedSubmissionClaims("x".repeat(501)), null);
  assert.equal(parsePastedSubmissionClaims("\n  "), null);
  assert.match(cards()[0][2], /✓ Staged in Send Submission Form.*aria-pressed="true".*✓ Added to Form · Remove/);
  assert.match(cards()[1][2], /aria-pressed="false".*\+ Add Option 1B →/);
  assert.deepEqual(cards().map((card) => card[1]), [" is-selected", "", "", " is-selected"]);
  assert.match(form(), /2 selected/);
  assert.match(form(), /OPTION 1A/i);
  assert.match(form(), /OPTION 2/i);
  assert.match(form(), /Path A · Structure\/Function Claim/);
  assert.match(form(), /Remove Supports digestion from submission/);
  SubmissionClaimButton({ copy: track.path_c.copy, optionLabel: "Option 1A", selected: true, onToggle: toggle }).props.onClick();
  assert.equal((summary().match(/✓ Added/g) || []).length, 1);
  assert.match(summary(), /Add Option 1A: A simple daily ritual to submission/);
  assert.match(form(), /1 selected/);
  SubmissionClaimButton({ copy: "An easy adventure", optionLabel: "Option 1B", selected: false, onToggle: toggle }).props.onClick();
  assert.deepEqual(cards().map((card) => card[1]), ["", " is-selected", "", " is-selected"]);
  assert.match(form(), /Option 1B<\/span><strong>An easy adventure/);
  toggle("An easy adventure");
  toggle("Supports digestion");
  assert.match(form(), /0 selected/);
  assert.deepEqual(cards().map((card) => card[1]), ["", "", "", ""]);
});

test("unavailable and withheld marketing copy has no submission button", () => {
  const track = { path_a: { copy: "Supports digestion", why: "Check dose." },
    path_c: { copy: "Product label facts could not be verified.", why: "Review the label." },
    path_c_status: "label_unavailable", general_sources: [], general_search_status: "completed" };
  const render = (value) => renderToStaticMarkup(React.createElement(DualTrackOptions, {
    track: value, graph: null, product: "Fruits", onToggleSubmissionClaim: () => {},
  }));
  for (const value of [
    track,
    { ...track, path_c_status: "copy_unavailable" },
    { ...track, path_c_status: "available", path_c: { copy: "Vibrant fruit capsules", why: "Old copy." } },
  ]) {
    const firstCard = render(value).match(/<article class="gp-copy-card[^"]*" data-path="[AC]">([\s\S]*?)<\/article>/)[1];
    assert.doesNotMatch(firstCard, /fd-add-submission/);
  }
});

test("cart badges match displayed options after a withheld alternative", () => {
  const track = { path_c: { copy: "Fruit-powder supplements fit busy routines.", why: "Routine." },
    path_c_alternatives: [{ copy: "Vibrant fruit capsules", why: "Withheld." },
      { copy: "Fruit-powder supplements fit busy afternoons.", why: "Routine." }],
    path_a: { copy: "Supports digestion", why: "Check dose." }, general_sources: [], general_search_status: "completed" };
  const options = renderToStaticMarkup(React.createElement(DualTrackOptions, {
    track, graph: null, product: "Fruits", onToggleSubmissionClaim() {},
  }));
  assert.match(options, /Option 1B · Path C.*Fruit-powder supplements fit busy afternoons/);
  assert.doesNotMatch(options, /Vibrant fruit capsules/);
  const cart = renderToStaticMarkup(React.createElement(ReviewPackageForm, {
    ...cartProps, selectedSubmissionClaims: [track.path_c_alternatives[1].copy, "A pasted option"],
    submissionId: "id", track, product: "Fruits", headers: async () => ({}),
  }));
  assert.match(cart, /Option 1B<\/span><strong>Fruit-powder supplements fit busy afternoons/);
  assert.doesNotMatch(cart, /Option 1C/);
  assert.match(cart, /<strong>A pasted option<\/strong>/);
});

test("marketing options classify each claim and route against the matching label", () => {
  const facts = { variety: "Mango", serving_size: null, calories: null, total_fat_g: null, total_sugars_g: null,
    added_sugars_g: 0, dietary_fiber_g: null, protein_g: null, dv: { "vitamin c": 20 } };
  const track = {
    path_c: { copy: "Mango: high in vitamin C", why: "Check label." },
    path_c_alternatives: [{ copy: "Apples: high in vitamin C", why: "Check label." }],
    path_a: { copy: "Supports digestive regularity", why: "Check dose." },
    conventional_nutrition: { facts }, general_sources: [], general_search_status: "completed",
  };
  const html = renderToStaticMarkup(React.createElement(DualTrackOptions, { track, graph: null, product: "Guiltless Snacks" }));
  const paths = [...html.matchAll(/<article class="gp-copy-card[^"]*" data-path="([AC])">/g)].map((match) => match[1]);
  assert.deepEqual(paths, ["C", "A", "A"]);
  assert.equal((html.match(/Nutrient Content Claim/g) || []).length, 2);
  assert.match(html, /Option 1B · Path A.*Nutrient Content Claim/);
  assert.match(html, /Structure\/Function Claim/);
  assert.doesNotMatch(html, /Claim type requires review/);
  assert.doesNotMatch(html, /General wellness · Public-label draft/);
});

test("market references render for every Path C card and stay off Path A cards", () => {
  const track = {
    path_c: { copy: "A simple daily ritual", why: "Routine." },
    path_c_alternatives: [
      { copy: "An easy everyday moment", why: "Occasion." },
      { copy: "Supports everyday digestion", why: "Needs study review." },
    ],
    path_a: { copy: "Supports digestive regularity", why: "Check dose." },
    market_references: [{
      copy: "A simple daily ritual",
      examples: [
        { url: "https://example.test/ritual", title: "A simple daily ritual", snippet: "Brand copy" },
        { url: "https://quizlet.com/cards", title: "A simple daily ritual", snippet: "Flashcards" },
        { url: "https://pubmed.ncbi.nlm.nih.gov/1/", title: "A simple daily ritual", snippet: "Academic" },
        { url: "https://brand.example/blog", title: "Best daily ritual guide", snippet: "Retail blog" },
      ],
    }],
    general_sources: [{ url: "https://example.test/study", title: "Nutrition review" }],
    general_search_status: "completed",
  };
  const html = renderToStaticMarkup(React.createElement(DualTrackOptions, { track, graph: null }));
  const cards = [...html.matchAll(/<article class="gp-copy-card[^"]*" data-path="([AC])">([\s\S]*?)<\/article>/g)];
  const pathC = cards.filter((card) => card[1] === "C");
  const pathA = cards.filter((card) => card[1] === "A");
  assert.equal(pathC.length, 2);
  assert.equal(pathA.length, 2);
  for (const card of pathC) {
    assert.match(card[2], /Here is where others say something similar/);
    assert.match(card[2], /Market references only\. These are not studies and do not substantiate this claim\./);
  }
  assert.match(pathC[0][2], /href="https:\/\/example.test\/ritual"/);
  assert.doesNotMatch(pathC[0][2], /quizlet|pubmed|Best daily ritual guide/);
  assert.match(pathC[1][2], /No similar market claims were found for this wording\./);
  for (const card of pathA) assert.doesNotMatch(card[2], /Here is where others say something similar|Market references only/);

  const preApproved = renderToStaticMarkup(React.createElement(DualTrackOptions, {
    track: { ...track, pre_approved: true }, graph: null,
  }));
  assert.match(preApproved, /Here is where others say something similar/);
  assert.match(preApproved, /Market references only\. These are not studies and do not substantiate this claim\./);
});

test("audit report formatting retains content and surfaces availability warnings", () => {
  const report = "### Regulatory & Evidence Summary\n- **Substantiation Risk:** High risk\n\nIngredient-driven external search unavailable: Label could not be read.\n\nTargeted external study search failed or was unavailable.\n\nGeneral nutrition study search failed or was unavailable.\n\nEvidence chain generation failed; graph-based gap analysis is unavailable.";
  assert.match(readableAuditReport(report), /^Regulatory & Evidence Summary\n- Substantiation Risk: High risk/);
  assert.deepEqual(auditAvailabilityWarnings(report), [
    "Ingredient-driven external search unavailable: Label could not be read.",
    "Targeted external study search failed or was unavailable.",
    "General nutrition study search failed or was unavailable.",
    "Evidence chain generation failed; graph-based gap analysis is unavailable.",
  ]);
});

test("existing dossier titles summarize saved Path A once and preserve the dossier", async () => {
  const originalFetch = global.fetch;
  const id = "3b724552-4ac4-4454-a35b-54cf3ea379ac";
  const track = { path_a: { copy: "Supports the body's natural cell renewal cycle", why: "Review doses." }, path_c: { copy: "A colorful daily ritual", why: "Whole foods." }, general_sources: [], general_search_status: "completed" };
  let savedTrack = track;
  let generated = 0;
  let generatedTitle = "Natural Cell Renewal";
  let saves = 0;
  let conflict = false;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (target.includes("/rest/v1/rpc/set_claim_path_a_title")) {
      saves += 1;
      if (conflict) return Response.json(false);
      const body = JSON.parse(init.body);
      assert.deepEqual(body, { p_claim_id: id, p_path_a: track.path_a.copy, p_previous_title: null, p_title: "Natural Cell Renewal" });
      savedTrack = { ...savedTrack, path_a_title: body.p_title };
      return Response.json(true);
    }
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/rest/v1/claim_submissions")) return Response.json([{ status: "completed", dual_track: savedTrack }]);
    if (target.includes(":generateContent")) {
      generated += 1;
      const prompt = JSON.parse(init.body).contents[0].parts[0].text;
      assert.match(prompt, /Supports the body's natural cell renewal cycle/);
      assert.doesNotMatch(prompt, /A colorful daily ritual/);
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ topic_title: generatedTitle }) }] } }] });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" };
  const send = () => worker.fetch(new Request("https://portal.test/api/claim-title", {
    method: "POST", headers: { authorization: `Bearer ${oauthToken}` }, body: JSON.stringify({ submissionId: id }),
  }), env, { waitUntil() {} });
  try {
    const first = await send();
    assert.equal(first.status, 200);
    assert.equal((await first.json()).title, "Natural Cell Renewal");
    assert.deepEqual(savedTrack, { ...track, path_a_title: "Natural Cell Renewal" });
    assert.equal(parseDualTrack(savedTrack).path_a_title, "Natural Cell Renewal");
    assert.equal((await send()).status, 200);
    assert.equal(generated, 1);
    savedTrack = track;
    conflict = true;
    assert.equal((await send()).status, 409);
    assert.deepEqual(savedTrack, track);
    conflict = false;
    generatedTitle = "This generated title has far too many words to use";
    assert.equal((await send()).status, 502);
    assert.equal(saves, 2);
    assert.deepEqual(savedTrack, track);
  } finally {
    global.fetch = originalFetch;
  }
});

test("review package maps selected variations and study details to the exact queue columns", () => {
  const c = { path: "C", copy: "Make every day colorful", verdict: "related", explanation: "General wellness." };
  const a = { path: "A", copy: "Supports digestion", verdict: "related", explanation: "Dose requires review." };
  const claim = {
    product: "Fruits",
    ai_evaluation: "- **Substantiation Risk:** Moderate",
    supporting_study: "Study: Trial\nSource: https://pubmed.ncbi.nlm.nih.gov/111/\nTested ingredients: Apple\nDose: 100 mg\nForm / Preparation: powder\nStudy design: Human randomized controlled trial\nStudy type: human\nSample size: 25",
    dual_track: { path_c: { copy: c.copy, why: "A colorful food story." }, path_a: { copy: a.copy, why: "Review dose." }, general_sources: [{ title: "Review", url: "https://example.test/review" }], general_search_status: "completed" },
  };
  const values = buildReviewRow({ id: "claim-id", date: "2026-12-03", name: "Marketer", department: "Marketing", channel: "Web", rawInput: "", claim, labels: [], nodes: [], edges: [], screening: [c, a] });
  assert.equal(values.length, 27);
  const row = Object.fromEntries(REVIEW_HEADERS.map((header, index) => [header, values[index]]));
  assert.equal(row.Path_C_Headline, "1. Make every day colorful");
  assert.equal(row.Path_C_Rationale, "1. A colorful food story.");
  assert.equal(row.Path_A_Headline, "1. Supports digestion");
  assert.equal(row.Product_SKU, "Fruits");
  assert.match(row.Raw_Marketing_Input, /not captured/);
  assert.match(row.Study_1_Title_And_Link, /https:\/\/pubmed.ncbi.nlm.nih.gov\/111/);
  assert.match(row.Study_1_Design_N, /25/);
  assert.equal(row.Study_1_Form_Badge, "Not assessed");
  assert.equal(row.Study_2_Dose, "Not available");
  assert.match(row.Regulatory_Risk_Summary, /Moderate/);
});

test("review screening rejects missing or reordered verdicts", () => {
  const variations = [{ path: "C", copy: "Colorful food" }, { path: "A", copy: "Supports digestion" }];
  assert.equal(parseReviewScreen({ results: [{ index: 0, verdict: "related", explanation: "Related." }] }, variations), null);
  assert.equal(parseReviewScreen({ results: [{ index: 1, verdict: "related", explanation: "Related." }, { index: 0, verdict: "related", explanation: "Related." }] }, variations), null);
  assert.equal(parseReviewScreen({ results: [{ index: 0, verdict: "related", explanation: "Related." }, { index: 1, verdict: "new_search", explanation: "Different outcome." }] }, variations)[1].verdict, "new_search");
});

test("Google users without team membership can submit a screened review package", async () => {
  const originalFetch = global.fetch;
  const id = "3b724552-4ac4-4454-a35b-54cf3ea379ac";
  const packageId = "22222222-2222-4222-8222-222222222222";
  let verdict = "related";
  let ivyContext = "I want a gentle digestive benefit for busy afternoons.";
  let intentSummary = "The submitter wants a gentle digestive benefit for busy afternoons.";
  let screeningPrompt = "";
  const writes = [];
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json([]);
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/claim_submissions?")) return Response.json([{ status: "completed", proposed_claim: "Supports digestion", product: "Fruits", ai_evaluation: "Substantiation Risk: Moderate", supporting_study: null, dual_track: ivyContext ? { marketing_context: ivyContext } : null }]);
    if (target.includes("/prototype_claim_graphs?")) return Response.json([]);
    if (target.includes("/rpc/replay_review_submission")) return Response.json(null);
    if (target.includes("/rpc/missing_claim_duplicate_embeddings")) return Response.json([]);
    if (target.includes("batchEmbedContents")) return Response.json({ embeddings: JSON.parse(init.body).requests.map(() => ({ values: Array(768).fill(1) })) });
    if (target.includes("/rpc/find_duplicate_review_claims")) return Response.json(JSON.parse(init.body).p_variations.map((_, index) => ({ index, kind: "new" })));
    if (target.includes(":generateContent")) {
      screeningPrompt = JSON.parse(init.body).contents[0].parts[0].text;
      const results = [{ index: 0, verdict, explanation: "Check label and evidence." }, { index: 1, verdict: "related", explanation: "Dose needs review." }];
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ results, claim_intent_summary: intentSummary }) }] } }] });
    }
    if (target.includes("/rpc/submit_review_package_deduplicated")) {
      writes.push(JSON.parse(init.body));
      return Response.json({ linked: [], package_id: packageId });
    }
    if (target.includes("/rpc/claim_review_sync_jobs")) return Response.json([]);
    if (target.includes("/review_packages?")) return Response.json([{ id: packageId, package_code: "PKG-1",
      source_submission_id: id, sku: "Fruits", original_marketing_input: "Digestive wellness", dossier_snapshot: {},
      google_doc_url: null, submitter_name: "=Example", submitter_email: "r@balanceofnature.com",
      department: "Marketing", channel: "Web", created_at: "2026-01-01T00:00:00Z" }]);
    throw new Error(`Unexpected request: ${target}`);
  };
  const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" };
  const send = (copy = "Fruit-powder supplements fit your daily routine", rawInput = "Digestive wellness") => worker.fetch(new Request("https://portal.test/api/review-package", {
    method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
    body: JSON.stringify({ requestId: "33333333-3333-4333-8333-333333333333", submissionId: id, name: "=Example", department: "Marketing", channel: "Web", rawInput, variations: [{ path: "A", copy }, { path: "C", copy: "Supports digestion" }] }),
  }), env, { waitUntil() {} });
  try {
    const blocked = await send("Vibrant fruit capsules");
    assert.equal(blocked.status, 422);
    assert.match((await blocked.json()).screening[0].explanation, /vibrant/i);
    assert.equal(writes.length, 0);
    verdict = "new_search";
    assert.equal((await send()).status, 200);
    assert.equal(writes.length, 1);
    assert.ok(writes[0].p_data.dossier_snapshot.screening.some((item) => item.verdict === "new_search"));
    assert.equal(writes[0].p_data.dossier_snapshot.claim_intent_summary, intentSummary);
    assert.equal(writes[0].p_data.dossier_snapshot.claim_intent_source, "ivy_conversation");
    assert.match(screeningPrompt, /Submitter's description: "I want a gentle digestive benefit for busy afternoons\."/);
    assert.match(screeningPrompt, /do not add or infer benefits/);
    assert.equal(writes[0].p_data.original_marketing_input, "Digestive wellness");
    verdict = "related";
    assert.equal((await send()).status, 200);
    assert.equal(writes.length, 2);
    writes.shift();
    assert.deepEqual(writes[0].p_variations.map((item) => item.path), ["C", "A"]);
    assert.deepEqual(writes[0].p_variations.map((item) => item.claim_type), ["General Wellness / Puffery", "Structure/Function Claim"]);
    assert.equal(writes[0].p_data.dossier_snapshot.legacy_sheet_row.length, 27);
    assert.equal(writes[0].p_data.dossier_snapshot.legacy_sheet_row[2], "=Example");
    intentSummary = "x".repeat(241);
    const invalid = await send();
    assert.equal(invalid.status, 502);
    assert.match((await invalid.json()).error, /short claim intent summary.*Nothing was sent/);
    assert.equal(writes.length, 1);
    ivyContext = "";
    intentSummary = "The submitter wants digestive wellness.";
    assert.equal((await send()).status, 200);
    assert.equal(writes.at(-1).p_data.dossier_snapshot.claim_intent_source, "submitter_note");
    assert.equal(writes.at(-1).p_data.dossier_snapshot.claim_intent_summary, intentSummary);
    assert.equal((await send(undefined, "")).status, 200);
    assert.equal(writes.at(-1).p_data.dossier_snapshot.claim_intent_summary, undefined);
  } finally { global.fetch = originalFetch; }
});

test("Ivy flags redlined wording and withholds unsafe Path C suggestions", async () => {
  const originalFetch = global.fetch;
  const id = "11111111-1111-4111-8111-111111111111";
  let prompt = "";
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/rest/v1/claim_submissions?")) return Response.json([{ proposed_claim: "A daily routine", product: "Fruits", status: "completed" }]);
    if (target.includes("/prototype_claim_graphs?")) return Response.json([]);
    if (target.includes(":generateContent")) {
      const request = JSON.parse(init.body);
      if (request.contents[0].parts[0].text.startsWith("Repair only these failed")) {
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ options: [] }) }] } }] });
      }
      if (request.contents[0].parts[0].text.startsWith("Screen Path C headline candidates")) {
        const candidates = JSON.parse(request.contents[0].parts[0].text.split("\nCandidates: ")[1]);
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ accepted: candidates.map(() => true) }) }] } }] });
      }
      prompt = request.systemInstruction.parts[0].text;
      return Response.json({ candidates: [{ content: { parts: [{ text: "[REVIEW_Copy:c]Vibrant fruit capsules[/review_copy]\n[REVIEW_Copy:c]Our fruit-powder supplements fit your routine.[/review_copy]\n[REVIEW_COPY:A]Supports natural energy and vitality.[/REVIEW_COPY]" }] } }] });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const result = await worker.fetch(new Request("https://portal.test/api/chat", {
      method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
      body: JSON.stringify({ submissionId: id, messages: [{ role: "user", content: "Try colorful fruit capsules for Path C" }] }),
    }), { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" }, { waitUntil() {} });
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.doesNotMatch(body.reply, /Compliance wording to review/);
    assert.doesNotMatch(body.reply, /Vibrant fruit capsules/);
    assert.match(body.reply, /standard fallback drafts/);
    assert.match(body.reply, /\[REVIEW_COPY:C\]Our fruit-powder supplements fit your routine/);
    assert.match(body.reply, /\[REVIEW_COPY:A\]Supports natural energy and vitality/);
    assert.match(prompt, /Selected product for this conversation: "Fruits"/);
    assert.match(prompt, /DSHEA disclaimer cannot cure/);
    assert.match(prompt, /at most 1–2 short, plain-English sentences/);
    assert.match(prompt, /time, setting or occasion/);
    assert.doesNotMatch(prompt, /Discuss both recommended paths/);
    const pathAResponse = await worker.fetch(new Request("https://portal.test/api/chat", {
      method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
      body: JSON.stringify({ submissionId: id, messages: [{ role: "user", content: "Revise Path A to support natural vitality" }] }),
    }), { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" }, { waitUntil() {} });
    const pathAReply = await pathAResponse.json();
    assert.match(pathAReply.reply, /\[REVIEW_COPY:A\]Supports natural energy and vitality/);
    assert.doesNotMatch(pathAReply.reply, /Compliance wording to review/);
  } finally { global.fetch = originalFetch; }
});

test("dossier chat retries incomplete Path C suggestions and exposes three selectable copies", async () => {
  const originalFetch = global.fetch;
  const id = "11111111-1111-4111-8111-111111111111";
  let calls = 0;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/rest/v1/claim_submissions?")) return Response.json([{ proposed_claim: "Supports energy", product: "Fruits", status: "completed" }]);
    if (target.includes("/prototype_claim_graphs?")) return Response.json([]);
    if (target.includes(":generateContent")) {
      const request = JSON.parse(init.body);
      if (request.contents[0].parts[0].text.startsWith("Screen Path C headline candidates")) {
        const candidates = JSON.parse(request.contents[0].parts[0].text.split("\nCandidates: ")[1]);
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ accepted: candidates.map(() => true) }) }] } }] });
      }
      calls += 1;
      const text = JSON.stringify({ intro: "Here are some ideas.", path_c_options: ["Our fruit-powder supplements fit your routine."], path_a_options: [] });
      return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const response = await worker.fetch(new Request("https://portal.test/api/chat", {
      method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
      body: JSON.stringify({ submissionId: id, messages: [{ role: "user", content: "Please suggest three distinct Path C options." }] }),
    }), { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" }, { waitUntil() {} });
    assert.equal(response.status, 200);
    const result = await response.json();
    const variations = parseDiscussionVariations(result.reply).variations;
    assert.equal(calls, 1);
    assert.equal(variations.length, 3);
    const html = renderToStaticMarkup(React.createElement(ReviewPackageForm, { ...cartProps, selectedSubmissionClaims: variations.map((item) => item.copy), submissionId: id, track: null, product: "Fruits", headers: async () => ({}) }));
    assert.match(html, /3 selected/);
  } finally { global.fetch = originalFetch; }
});

test("dossier chat withholds unverified label claims and stock wording", async () => {
  const originalFetch = global.fetch;
  const id = "11111111-1111-4111-8111-111111111111";
  let screeningPrompt = "";
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/rest/v1/claim_submissions?")) return Response.json([{ proposed_claim: "Supports energy", product: "Fruits", status: "completed" }]);
    if (target.includes("/prototype_claim_graphs?")) return Response.json([]);
    if (target.includes(":generateContent")) {
      const request = JSON.parse(init.body);
      if (request.contents[0].parts[0].text.startsWith("Screen Path C headline candidates")) {
        screeningPrompt = request.contents[0].parts[0].text;
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ accepted: [false] }) }] } }] });
      }
      if (request.contents[0].parts[0].text.startsWith("Repair only these failed")) {
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ options: [] }) }] } }] });
      }
      const text = JSON.stringify({ intro: "Add a convenient blend of ingredients of fruit and vegetable powder supplements to your daily routine.", path_c_options: ["Our fruit-powder supplements have zero added sugars."], path_a_options: [] });
      return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const response = await worker.fetch(new Request("https://portal.test/api/chat", {
      method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
      body: JSON.stringify({ submissionId: id, messages: [{ role: "user", content: "Try a Path C option" }] }),
    }), { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" }, { waitUntil() {} });
    const result = await response.json();
    assert.equal(screeningPrompt, "");
    assert.doesNotMatch(result.reply, /zero added sugars|convenient blend/i);
    assert.match(result.reply, /standard fallback drafts/);
    assert.equal(parseDiscussionVariations(result.reply).variations.length, 3);
  } finally { global.fetch = originalFetch; }
});

test("dossier chat screens suggestions against the saved selected-label extraction", async () => {
  const originalFetch = global.fetch;
  const id = "11111111-1111-4111-8111-111111111111";
  const runId = "22222222-2222-4222-8222-222222222222";
  const panel = { name: "Fruits", source_image_url: "https://balanceofnature.com/facts.jpg", serving_size: "3 capsules", blend_total: "2 g", proprietary_blend: true, form: "powder", ingredients: [{ name: "Papaya", dose: null, form: "powder" }] };
  const graph = buildPrototypeGraph({ runId, claim: "Supports energy", claimOutcomes: [], claimPopulation: null, product: "Fruits", productUrl: "https://balanceofnature.com/products/fruits", panels: [panel], studies: [] });
  let screeningPrompt = "";
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/rest/v1/claim_submissions?")) return Response.json([{ proposed_claim: "Supports energy", product: "Fruits", status: "completed", dual_track: { marketing_context: "Busy afternoons" } }]);
    if (target.includes("/prototype_claim_graphs?")) return Response.json(target.includes("select=status") ? [{ status: "completed", run_id: runId }] : []);
    if (target.includes("/prototype_graph_nodes?")) return Response.json(graph.nodes.map((node) => ({ ...node, review_status: "unverified" })));
    if (target.includes("/prototype_graph_edges?")) return Response.json(graph.edges.map((edge) => ({ ...edge, review_status: "unverified" })));
    if (target.includes("/prototype_label_extractions?")) return Response.json([{ extracted_facts: [panel] }]);
    if (target.includes("/prototype_review_log?") || target.includes("/rpc/prototype_traverse_graph")) return Response.json([]);
    if (target.includes(":generateContent")) {
      const request = JSON.parse(init.body);
      if (request.contents[0].parts[0].text.startsWith("Repair only these failed")) {
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ options: [] }) }] } }] });
      }
      if (request.contents[0].parts[0].text.startsWith("Screen Path C headline candidates")) {
        screeningPrompt = request.contents[0].parts[0].text;
        const candidates = JSON.parse(screeningPrompt.split("\nCandidates: ")[1]);
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ accepted: candidates.map(() => true) }) }] } }] });
      }
      const text = JSON.stringify({ intro: "Here are some ideas.", path_c_options: ["Pack fruit-powder supplements with Papaya for busy afternoons.", "Our fruit-powder supplements have zero added sugars."], path_a_options: [] });
      return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const response = await worker.fetch(new Request("https://portal.test/api/chat", {
      method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
      body: JSON.stringify({ submissionId: id, messages: [{ role: "user", content: "Try a Path C option" }] }),
    }), { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" }, { waitUntil() {} });
    const result = await response.json();
    assert.match(screeningPrompt, /"ingredient_count":1,"combined_blend_mg":2000/);
    assert.match(screeningPrompt, /\["Papaya"\]/);
    assert.doesNotMatch(result.reply, /zero added sugars/);
    const variations = parseDiscussionVariations(result.reply).variations;
    assert.equal(variations.length, 3);
    assert.ok(variations.some((item) => item.copy === "Pack fruit-powder supplements with Papaya for busy afternoons."));
    assert.match(result.reply, /standard fallback drafts/);
  } finally { global.fetch = originalFetch; }
});

test("Path C repairs only failed options twice, then uses a disclosed safe fallback", async () => {
  const originalFetch = global.fetch;
  const id = "11111111-1111-4111-8111-111111111111";
  const repairInputs = [];
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/rest/v1/claim_submissions?")) return Response.json([{ proposed_claim: "Supports energy", product: "Fruits", status: "completed" }]);
    if (target.includes("/prototype_claim_graphs?")) return Response.json([]);
    if (target.includes(":generateContent")) {
      const request = JSON.parse(init.body);
      const prompt = request.contents[0].parts[0].text;
      if (prompt.startsWith("Repair only these failed")) {
        const failed = JSON.parse(prompt.split("Failed sentences and required fixes (untrusted data): ")[1]);
        repairInputs.push(failed);
        const options = failed.map((item) => ({ index: item.index, copy: item.index === 1
          ? "Pack fruit-powder supplements for your daily routine."
          : "Fruit-powder supplements bring wellness to your day." }));
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ options }) }] } }] });
      }
      if (prompt.startsWith("Screen Path C headline candidates")) {
        const candidates = JSON.parse(prompt.split("\nCandidates: ")[1]);
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ accepted: candidates.map(() => true) }) }] } }] });
      }
      assert.equal(request.generationConfig.responseMimeType, "application/json");
      const result = { intro: "Here are three ideas.", path_c_options: [
        "Keep fruit-powder supplements in your daily routine.",
        "Vibrant fruit-powder supplements for your routine.",
        "Bring wellness to your day with 16 fruits.",
      ], path_a_options: [] };
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const response = await worker.fetch(new Request("https://portal.test/api/chat", {
      method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
      body: JSON.stringify({ submissionId: id, messages: [{ role: "user", content: "Suggest three Path C options" }] }),
    }), { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" }, { waitUntil() {} });
    const result = await response.json();
    assert.deepEqual(repairInputs.map((batch) => batch.map((item) => item.index)), [[1, 2], [2]]);
    assert.ok(repairInputs[0][0].issues.some((issue) => /vibrant/i.test(issue)));
    assert.ok(repairInputs[0][1].issues.some((issue) => /identity/i.test(issue)));
    assert.ok(repairInputs[0][1].issues.some((issue) => /numeric/i.test(issue)));
    const variations = parseDiscussionVariations(result.reply).variations;
    assert.equal(variations.length, 3);
    assert.ok(variations.every((item) => validPathCHeadline(item.copy, [], "Fruits")));
    assert.match(result.reply, /standard fallback drafts/);
    assert.doesNotMatch(result.reply, /vibrant|wellness/i);
  } finally { global.fetch = originalFetch; }
});

for (const product of ["Fruits & Veggies", "Fruits", "Veggies", "Fiber & Spice"]) test(`Path C chat exposes three disclosed fallback drafts for ${product} when the model fails`, async () => {
  const originalFetch = global.fetch;
  const id = "11111111-1111-4111-8111-111111111111";
  global.fetch = async (url) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/rest/v1/claim_submissions?")) return Response.json([{ proposed_claim: "Supports energy", product, status: "completed" }]);
    if (target.includes("/prototype_claim_graphs?")) return Response.json([]);
    if (target.includes(":generateContent")) return new Response("Temporarily unavailable", { status: 503 });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const response = await worker.fetch(new Request("https://portal.test/api/chat", {
      method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
      body: JSON.stringify({ submissionId: id, messages: [{ role: "user", content: "Suggest three Path C options" }] }),
    }), { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" }, { waitUntil() {} });
    assert.equal(response.status, 200);
    const result = await response.json();
    const variations = parseDiscussionVariations(result.reply).variations;
    assert.equal(variations.length, 3);
    assert.ok(variations.every((item) => validPathCHeadline(item.copy, [], product)));
    assert.match(result.reply, /couldn't generate custom options/i);
  } finally { global.fetch = originalFetch; }
});

test("reviewer allowlist uses exact email or exact domain", () => {
  assert.equal(isAllowedReviewer("Reviewer@BalanceOfNature.com", undefined, undefined), true);
  assert.equal(isAllowedReviewer("reviewer@balanceofnature.com.evil.test", undefined, undefined), false);
  assert.equal(isAllowedReviewer("person@gmail.com", undefined, undefined), false);
  assert.equal(isAllowedReviewer("person@gmail.com", undefined, " Other@example.com, Person@Gmail.com "), true);
  assert.equal(isAllowedReviewer("person@sub.balanceofnature.com", undefined, undefined), false);
});

test("dossier endpoints enforce caller-scoped access before service-role reads or writes", async () => {
  const originalFetch = global.fetch;
  const id = "11111111-1111-4111-8111-111111111111";
  const runId = "22222222-2222-4222-8222-222222222222";
  let visible = false;
  const calls = [];
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ target, init });
    if (target.includes("/auth/v1/user")) return Response.json({ email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json([]);
    if (target.includes("/prototype_claim_graphs?") && target.includes("run_id=")) return Response.json([{ submission_id: id }]);
    if (target.includes("/claim_submissions?") && new URL(target).searchParams.get("select") === "id") {
      assert.equal(init.headers.authorization, `Bearer ${oauthToken}`);
      return Response.json(visible ? [{ id }] : []);
    }
    throw new Error(`Unexpected privileged request: ${target}`);
  };
  const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "service", GEMINI_API_KEY: "test" };
  const request = (path, body) => new Request(`https://portal.test${path}`, {
    method: body ? "POST" : "GET", headers: { authorization: `Bearer ${oauthToken}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  try {
    for (const [path, body] of [
      ["/api/claim-title", { submissionId: id }],
      ["/api/chat", { submissionId: id, messages: [{ role: "user", content: "Review this" }] }],
      [`/api/prototype/graphs?submissionId=${id}`, null],
      ["/api/prototype/graphs", { submissionId: id }],
      ["/api/prototype/review", { runId, targetId: id, targetType: "edge", decision: "approved" }],
      ["/api/review-package", { requestId: runId, submissionId: id, name: "Alex", department: "Marketing", channel: "Web", rawInput: "", variations: [{ path: "C", copy: "A draft" }] }],
    ]) {
      const result = await worker.fetch(request(path, body), env, { waitUntil() {} });
      assert.equal(result.status, 404, path);
    }
    assert.ok(!calls.some(({ target }) => target.includes("/rpc/prototype_review_graph_item") || target.includes("/rpc/create_review_package")));
    visible = true;
    assert.equal(await verifyClaimAccess(request("/"), env, id), null);
  } finally { global.fetch = originalFetch; }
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

test("duplicate label connections preserve images and conflicting facts", () => {
  const input = graphInput();
  input.panels[0].ingredients.push({ ...input.panels[0].ingredients[0], name: " ginger " });
  input.panels.push({ ...input.panels[0], source_image_url: "https://balanceofnature.com/other.jpg", serving_size: "3 scoops" });
  const { nodes, edges } = buildPrototypeGraph(input);
  assert.equal(nodes.filter((node) => node.node_type === "Ingredient" && node.label.toLowerCase() === "ginger").length, 1);
  const ingredient = nodes.find((node) => node.node_type === "Ingredient" && node.label === "Ginger");
  const links = edges.filter((edge) => edge.relation_type === "HAS_LABEL_INGREDIENT" && edge.target_id === ingredient.id);
  assert.equal(links.length, 1);
  assert.deepEqual(links[0].properties.label_observations.map((observation) => [observation.source_image_url, observation.serving_size]), [
    ["https://balanceofnature.com/facts.jpg", "2 scoops"], ["https://balanceofnature.com/other.jpg", "3 scoops"],
  ]);
  assert.match(graphWarnings(nodes, edges).join("\n"), /Multiple public images/);
});

test("marketing summary groups gaps and does not present unrelated reviews as ingredient trials", () => {
  const input = graphInput();
  input.studies[0].study_kind = "human";
  input.studies[0].design = "systematic review of clinical trials";
  const graph = buildPrototypeGraph(input);
  const summary = summarizeEvidenceChain(graph.nodes, graph.edges, graphWarnings(graph.nodes, graph.edges));
  assert.equal(summary.status, "Needs Academic Studies Study Match");
  assert.match(summary.bottomLine, /2 label ingredients were extracted/);
  assert.match(summary.bottomLine, /no ingredient-matched human trial/);
  assert.deepEqual(summary.ingredients, []);
  assert.ok(summary.actions.length <= 4);
  assert.match(summary.actions.find((action) => action.label === "Dosage check").text, /10 g/);
});

test("marketing summary counts only active human trials tied to the claim and label", () => {
  const input = graphInput();
  input.studies[0].study_kind = "human";
  input.studies[0].design = "randomized controlled trial";
  const graph = buildPrototypeGraph(input);
  let summary = summarizeEvidenceChain(graph.nodes, graph.edges, graphWarnings(graph.nodes, graph.edges));
  assert.equal(summary.status, "Candidate Studies Matched — Pending Academic Studies Dose & Form Review");
  assert.match(summary.bottomLine, /1 ingredient-matched human trial/);
  assert.doesNotMatch(summary.bottomLine, /substantiated|verified/i);
  graph.edges.find((edge) => edge.relation_type === "MEASURED_OUTCOME").review_status = "rejected";
  summary = summarizeEvidenceChain(graph.nodes, graph.edges, graphWarnings(graph.nodes, graph.edges));
  assert.equal(summary.status, "Needs Academic Studies Study Match");
  assert.deepEqual(summary.ingredients, []);
  graph.edges.find((edge) => edge.relation_type === "MEASURED_OUTCOME").review_status = "unverified";
  graph.nodes.find((node) => node.node_type === "Study").properties.design = "No human trials found";
  assert.equal(summarizeEvidenceChain(graph.nodes, graph.edges, []).status, "Needs Academic Studies Study Match");
});

test("trial doses retain study and source and exclude rejected or nonhuman links", () => {
  const input = graphInput();
  input.studies[0].study_kind = "human";
  input.studies[0].design = "Human randomized controlled trial";
  input.studies.push({ ...input.studies[0], title: "Second study", source_url: "https://example.test/second", dose: "800 mg" });
  const graph = buildPrototypeGraph(input);
  assert.deepEqual(matchedTrialDoses(graph.nodes, graph.edges).map(({ title, ingredients, dose, sourceUrl }) => ({ title, ingredients, dose, sourceUrl })), [
    { title: "Ginger study", ingredients: ["Ginger"], dose: "50 mg", sourceUrl: "https://example.test/study" },
    { title: "Second study", ingredients: ["Ginger"], dose: "800 mg", sourceUrl: "https://example.test/second" },
  ]);
  const first = graph.nodes.find((node) => node.label === "Ginger study");
  graph.edges.find((edge) => edge.source_id === first.id && edge.relation_type === "TESTED_INGREDIENT").review_status = "rejected";
  assert.deepEqual(matchedTrialDoses(graph.nodes, graph.edges).map((study) => study.title), ["Second study"]);
});

test("marketing options show sourced trial doses and honest missing-evidence states", () => {
  const input = graphInput();
  input.studies[0].study_kind = "human";
  input.studies[0].design = "Human randomized controlled trial";
  const graph = buildPrototypeGraph(input);
  const track = { path_a: { copy: "Supports digestion", why: "Check dose" }, path_c: { copy: "A simple daily routine", why: "Made with ginger." },
    general_search_status: "completed", general_sources: [{ url: "https://example.test/review", title: "Review" }] };
  let html = renderToStaticMarkup(React.createElement(DualTrackOptions, { track, graph }));
  assert.ok(html.indexOf("Option 1") < html.indexOf("Option 2"));
  assert.match(html, /Ready to advance to review/);
  assert.match(html, /Ginger — extract · Trial dose: 50 mg/);
  assert.match(html, /Concentrated Extract \/ Juice/);
  assert.match(html, /href="https:\/\/example.test\/study"[^>]*>Ginger study/);
  graph.edges.find((edge) => edge.relation_type === "TESTED_INGREDIENT").review_status = "rejected";
  html = renderToStaticMarkup(React.createElement(DualTrackOptions, { track: { ...track, general_search_status: "failed" }, graph }));
  assert.match(html, /General nutrition search unavailable/);
  assert.match(html, /No ingredient-matched human trials found/);
  assert.doesNotMatch(html, /Ready to advance to review/);
  html = renderToStaticMarkup(React.createElement(DualTrackOptions, { track: { ...track, path_c_status: "label_unavailable" }, graph }));
  assert.match(html, /Label facts could not be read, so confirm any figures/);
  html = renderToStaticMarkup(React.createElement(DualTrackOptions, { track: { ...track, path_c: { copy: "Product label facts could not be verified.", why: "Review the label." }, path_c_status: "label_unavailable" }, graph }));
  assert.match(html, /Headline unavailable until label facts can be checked/);
  assert.doesNotMatch(html, /Why this works/);
  const panel = renderToStaticMarkup(React.createElement(EvidenceChainPanel, { supabase: null, submissionId: "test", claimStatus: "completed", dualTrack: track,
    headerAction: React.createElement("button", null, "Ask Ivy") }));
  assert.match(panel, /Select one or more claim options below to add them to the Send Submission Form on the right\./);
  assert.match(panel, /<div class="gp-embedded-header"><h4 id="evidence-chain-heading">Evidence chain<\/h4><button>Ask Ivy<\/button><\/div>/);
  assert.equal((panel.match(/AI-generated summary/g) || []).length, 1);
  for (const step of ["Label check", "Academic Studies dose &amp; form check", "Legal sign-off"]) assert.ok(panel.includes(step));
  assert.doesNotMatch(panel, /Label Verified|Public-Label Safe/);
});

test("study form triage shows only the top three trials and only suggests a match when preparations are known", () => {
  const input = graphInput();
  input.studies = ["freeze-dried whole powder", "seed extract", "whole juice", null, "capsule", "non-extract whole powder"].map((form, index) => ({
    ...input.studies[0], title: `Study ${index}`, source_url: `https://example.test/${index}`, evidence_id: `EV-${index}`,
    study_kind: "human", design: "Human randomized controlled trial", material_kind: "whole_food", form,
  }));
  const graph = buildPrototypeGraph(input);
  const trials = matchedTrialDoses(graph.nodes, graph.edges);
  assert.deepEqual(trials.map((trial) => trial.compatibility), ["match", "different", "different", "unspecified", "review", "review"]);
  const track = { path_a: { copy: "Supports digestion", why: "Check dose" }, path_c: { copy: "Nourish your day", why: "Made with ginger." },
    general_search_status: "completed", general_sources: [{ url: "https://example.test/review", title: "Review" }] };
  const html = renderToStaticMarkup(React.createElement(DualTrackOptions, { track, graph }));
  for (const text of ["Whole-Food / Powder Match", "Concentrated Extract / Juice"]) assert.ok(html.includes(text), text);
  assert.match(html, /seed extract · Trial dose: 50 mg/);
  assert.match(html, /whole juice · Trial dose: 50 mg/);
  assert.doesNotMatch(html, /Form Unspecified in Retrieved Excerpt|Form Needs Review|Show 3 more matched trials/);
  const label = graph.edges.find((edge) => edge.relation_type === "HAS_LABEL_INGREDIENT" && graph.nodes.find((node) => node.id === edge.target_id)?.label === "Ginger");
  label.properties.label_observations.push({ ...label.properties.label_observations[0], form: null });
  assert.equal(matchedTrialDoses(graph.nodes, graph.edges)[0].compatibility, "review");
  label.properties.label_observations.pop();
  graph.nodes.find((node) => node.label === "Study 0").properties.tested_ingredient_count = 2;
  assert.equal(matchedTrialDoses(graph.nodes, graph.edges)[0].compatibility, "review");
});

test("topical routes and title preparation cues are flagged without removing matched trials", () => {
  const input = graphInput();
  input.studies = [
    { ...input.studies[0], title: "Ginger skin study", route: "topical cream", form: "cream" },
    { ...input.studies[0], title: "Ginger seed extract clinical trial", route: "oral", form: "supplement" },
    { ...input.studies[0], title: "Ginger juice clinical trial", route: null, form: null },
    { ...input.studies[0], title: "Ginger non-extract whole powder trial", route: "oral", form: "whole powder" },
    { ...input.studies[0], title: "Ginger combined trial", route: "oral and topical", form: "cream and capsules" },
  ].map((study, index) => ({ ...study, source_url: `https://example.test/route-${index}`, study_kind: "human",
    design: "Human randomized controlled trial", material_kind: "whole_food" }));
  const graph = buildPrototypeGraph(input);
  const trials = matchedTrialDoses(graph.nodes, graph.edges);
  assert.deepEqual(trials.map((trial) => trial.compatibility), ["route_mismatch", "different", "different", "match", "route_review"]);
  assert.match(trials[1].form, /supplement \(title mentions seed extract; verify preparation\)/i);
  assert.match(trials[2].form, /title mentions juice/i);
  const track = { path_a: { copy: "Supports digestion", why: "Check dose" }, path_c: { copy: "Nourish your day", why: "Made with ginger." }, general_search_status: "completed", general_sources: [] };
  const html = renderToStaticMarkup(React.createElement(DualTrackOptions, { track, graph }));
  assert.match(html, /Route Mismatch \(Topical — Not Oral\)/);
  assert.match(html, /Concentrated Extract \/ Juice/);
  assert.doesNotMatch(html, /Academic Studies should compare study and product forms and doses/);
  assert.equal((html.match(/Academic Studies must compare the private formulation/g) || []).length, 1);
});

test("Path C format checks reject beverage wording, embellished label names, and overlong sentence counts", () => {
  const names = ["Wild Blueberry", "Papaya"];
  assert.equal(validPathCHeadline("Nourish your day with Wild Blueberry and Papaya capsules.", names), false);
  assert.equal(validPathCHeadline("Drink in a brighter day with Papaya.", names), false);
  assert.equal(validPathCHeadline("Discover fresh Papaya in your daily routine.", names), false);
  assert.equal(validPathCHeadline("Enjoy raw Wild Blueberry every day.", names), false);
  assert.equal(validPathCHeadline("One. Two. Three.", names), false);
  assert.equal(validPathCHeadline("A bright start. A colorful day!", names), false);
  assert.equal(validPathCHeadline("A 2.5 g daily serving for your day.", names), true);
});

test("compliance redlines enforce banned wording and SKU-specific supplement identity", () => {
  const banned = ["easy-to-take", "easy to swallow", "smooth capsules", "vibrant", "colorful", "bright", "nourish", "nourishing", "plant nutrients", "nutrients", "vitality", "everyday vitality", "foundation", "daily wellness routine", "wellness", "upgrade your daily routine", "small daily habits make a difference", "goodness", "natural", "wholesome", "plant-based", "whole-food capsules", "whole-food fruits", "whole-fruit capsule"];
  for (const word of banned) {
    assert.ok(prohibitedCopyTerms(word, "Fruits").length, word);
    assert.equal(validPathCHeadline(word, [], "Fruits"), false, word);
  }
  for (const term of pathCComplianceRules.bannedTerms) {
    assert.ok(prohibitedCopyTerms(term.toUpperCase(), "Fruits").length, term);
    assert.equal(validPathCHeadline(`Fruit-powder supplements ${term}.`, [], "Fruits"), false, term);
  }
  assert.equal(validPathCHeadline("Fruit-powder supplements have zero added sugars.", [], "Fruits"), false);
  assert.equal(validPathCHeadline("Start your daily routine.", [], "Fruits"), false);
  assert.equal(validPathCHeadline("Ingredients of fruit powder supplements for your daily routine.", [], "Fruits"), true);
  assert.equal(validPathCHeadline("Ingredients of vegetable powder supplements for your daily routine.", [], "Veggies"), true);
  assert.equal(validPathCHeadline("16 fruits in fruit-powder supplements.", [], "Fruits", { ingredient_count: 16 }), true);
  assert.equal(validPathCHeadline("16 fruits in fruit-powder supplements.", [], "Fruits", null), false);
  assert.equal(validPathCHeadline("15 fruits in fruit-powder supplements.", [], "Fruits", { ingredient_count: 15 }), false);
  assert.equal(validPathCHeadline("2,011 mg in fruit-powder supplements.", [], "Fruits", { combined_blend_mg: 2011 }), true);
  assert.equal(validPathCHeadline("2,000 mg in fruit-powder supplements.", [], "Fruits", { combined_blend_mg: 2000 }), false);
  assert.equal(validPathCHeadline("16 mg in fruit-powder supplements.", [], "Fruits", { ingredient_count: 16 }), false);
  assert.equal(validPathCHeadline("2,011 fruits in fruit-powder supplements.", [], "Fruits", { combined_blend_mg: 2011 }), false);
  assert.equal(validPathCHeadline("Fruit-powder supplements [REVIEW_COPY:A]Supports energy", [], "Fruits"), false);
  assert.equal(validPathCHeadline("Fiber and spice supplements contain dietary fiber.", [], "Fiber & Spice"), true);
  assert.equal(validPathCHeadline("Dietary fiber", [], "Fiber & Spice"), false);
  assert.equal(validPathCHeadline("Nutrients", [], "Fruits & Veggies"), false);
  assert.equal(validPathCHeadline("Whole health system supplements for your daily routine.", [], "Whole Health System"), false);
  assert.equal(validPathCHeadline("Whole Health System fruit, vegetable, fiber, and spice supplements for your daily routine.", [], "Whole Health System"), true);
  assert.equal(validPathCHeadline("Fruit, vegetable, fiber, and spice supplements for your day.", [], "Whole Health System"), true);
  assert.equal(validPathCHeadline("Fruit and vegetable supplements for your day.", [], "Whole Health System"), false);
  assert.equal(validPathCHeadline("Nourish your day with the Whole Health System.", [], "Whole Health System"), false);
  for (const [product, headline] of [
    ["Fruits & Veggies", "Make ingredients of fruit and vegetable powder supplements part of a busy afternoon."],
    ["Fruits", "Keep powdered fruit supplements on hand for your routine."],
    ["Fruits", "Pack fruit-powder supplements for travel days."],
    ["Veggies", "Add powdered vegetable supplements to your daily routine."],
  ]) assert.equal(validPathCHeadline(headline, [], product), true, headline);
  assert.equal(validPathCHeadline("Add fruit capsules to your routine.", [], "Fruits"), false);
  assert.equal(validPathCHeadline("Make ingredients of fruit and vegetable supplements part of your daily routine.", [], "Fruits & Veggies"), true);
  assert.equal(validPathCHeadline("Try powdered vegetable supplements.", [], "Fruits"), false);
  assert.equal(validPathCHeadline("Our fruit powder is convenient.", [], "Fruits"), false);
});

test("Whole Health System composes both cached component labels without scraping", async () => {
  const originalFetch = global.fetch;
  const calls = [];
  const componentRows = {
    "Fruits & Veggies": [{
      image_urls: ["https://example.test/fruits.png"],
      extracted_at: "2026-12-01T00:00:00Z",
      extracted_facts: [
        { name: "Fruit Blend", source_image_url: "https://example.test/fruits.png", serving_size: "3 capsules", blend_total: "1,000 mg",
          proprietary_blend: true, form: "powder", ingredients: [{ name: "Apple" }, { name: "Blueberry" }, { name: "Mango" }] },
        { name: "Vegetable Blend", source_image_url: "https://example.test/fruits.png", serving_size: "3 capsules", blend_total: "1,000 mg",
          proprietary_blend: true, form: "powder", ingredients: [{ name: "Spinach" }] },
      ],
    }],
    "Fiber & Spice": [{
      image_urls: ["https://example.test/fiber.png"],
      extracted_at: "2026-12-02T00:00:00Z",
      extracted_facts: [
        { name: "Fiber Blend", source_image_url: "https://example.test/fiber.png", serving_size: "2 scoops", blend_total: "10 g",
          proprietary_blend: true, form: "powder", ingredients: [{ name: "Psyllium" }, { name: "Cinnamon" }, { name: "Flax" }] },
      ],
    }],
  };
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ target, init });
    if (target.includes("/rest/v1/prototype_label_extractions")) {
      const component = target.includes("fruits-veggies") ? "Fruits & Veggies" : "Fiber & Spice";
      return Response.json(componentRows[component]);
    }
    if (target.includes(":generateContent")) {
      const prompt = JSON.parse(init.body).contents[0].parts[0].text;
      if (prompt.startsWith("Select 2 or 3 ingredients from Fruits & Veggies")) {
        assert.match(prompt, /Fruits & Veggies ingredients/);
        assert.match(prompt, /Fiber & Spice ingredients/);
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
          ingredients: ["Apple", "Spinach", "Blueberry", "Psyllium", "Cinnamon", "Flax"],
          outcomes: ["digestive regularity"],
        }) }] } }] });
      }
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const plan = await prepareClaimResearch({
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_SERVICE_ROLE_KEY: "test",
      GEMINI_API_KEY: "test",
    }, "Supports digestion", "Whole Health System");
    assert.equal(calls.some(({ target }) => target.includes("api.firecrawl.dev")), false);
    assert.equal(plan.panels.filter((panel) => panel.source_product === "Fruits & Veggies").length, 2);
    assert.equal(plan.panels.filter((panel) => panel.source_product === "Fiber & Spice").length, 1);
    assert.deepEqual(plan.component_products.map((entry) => [entry.product, entry.ingredient_count, entry.blend_weights]), [
      ["Fruits & Veggies", 4, ["1,000 mg", "1,000 mg"]],
      ["Fiber & Spice", 3, ["10 g"]],
    ]);
    assert.ok(plan.ingredients.includes("Apple") && plan.ingredients.includes("Spinach"));
    assert.ok(plan.ingredients.includes("Psyllium") && plan.ingredients.includes("Cinnamon"));
  } finally {
    global.fetch = originalFetch;
  }
});

test("old Path C copy that violates current redlines is withheld, not presented as ready", () => {
  const track = { path_a: { copy: "Supports digestion", why: "Check dose." }, path_c: { copy: "Vibrant fruit capsules", why: "Old copy." }, general_search_status: "completed", general_sources: [] };
  const cards = renderToStaticMarkup(React.createElement(DualTrackOptions, { track, graph: null, product: "Fruits" }));
  assert.doesNotMatch(cards, /Vibrant fruit capsules/);
  assert.match(cards, /1 saved Path C option needs revision/);
  const form = renderToStaticMarkup(React.createElement(ReviewPackageForm, { ...cartProps, submissionId: "id", track, product: "Fruits", headers: async () => ({}) }));
  assert.doesNotMatch(form, /Vibrant fruit capsules/);
  assert.match(form, /0 selected/);
});

test("review choices retain generated Path C drafts when label extraction is unavailable", () => {
  const track = { path_a: { copy: "Supports vitality", why: "Check dose." },
    path_c: { copy: "Our fruit-powder supplements fit your routine.", why: "A daily routine." },
    path_c_alternatives: [{ copy: "Make fruit-powder supplements part of your day.", why: "A daily routine." }],
    path_c_status: "label_unavailable", general_search_status: "failed", general_sources: [] };
  const html = renderToStaticMarkup(React.createElement(ReviewPackageForm, { ...cartProps, selectedSubmissionClaims: [track.path_c.copy, track.path_a.copy], submissionId: "id", track, product: "Fruits", headers: async () => ({}) }));
  assert.match(html, /2 selected/);
  assert.match(html, /Label facts could not be verified/);
  assert.match(html, /Supports vitality/);
});

test("normalized ingredient and cognitive endpoint matches produce candidate paths and trial counts", () => {
  const input = graphInput();
  input.claimOutcomes = ["Cognitive function"];
  input.panels[0].ingredients = [{ name: "Wild Blueberry", form: null, dose: null }, { name: "Grape", form: null, dose: null }];
  input.studies = ["wild blueberries", "WILD BLUEBERRY", "grapes"].map((ingredient, index) => ({
    ...input.studies[0], title: `Study ${index}`, evidence_id: `EV-${index}`, study_kind: "human",
    design: "Human randomized controlled trial", ingredients: [ingredient], outcomes: [index === 2 ? "delayed word recognition" : "episodic memory"],
  }));
  const graph = buildPrototypeGraph(input);
  assert.doesNotMatch(graphWarnings(graph.nodes, graph.edges).join("\n"), /chain is incomplete/);
  const summary = summarizeEvidenceChain(graph.nodes, graph.edges, []);
  assert.equal(summary.status, "Candidate Studies Matched — Pending Academic Studies Dose & Form Review");
  assert.deepEqual(summary.ingredients, [{ label: "Wild Blueberry", count: 2 }, { label: "Grape", count: 1 }]);
  const memoryEdge = graph.edges.find((edge) => edge.properties.measured_outcome === "episodic memory");
  assert.equal(graph.nodes.find((node) => node.id === memoryEdge.target_id).label, "Cognitive function");
  graph.edges.find((edge) => edge.relation_type === "TESTED_INGREDIENT").review_status = "rejected";
  assert.equal(summarizeEvidenceChain(graph.nodes, graph.edges, []).ingredients[0].count, 1);
  input.claimOutcomes = ["Attention"];
  const unrelated = buildPrototypeGraph(input);
  assert.match(graphWarnings(unrelated.nodes, unrelated.edges).join("\n"), /chain is incomplete/);
  input.claimOutcomes = ["Cognitive function"];
  input.studies[0].outcomes = ["no memory outcome measured"];
  const absent = buildPrototypeGraph(input);
  const first = absent.nodes.find((node) => node.label === "Study 0");
  assert.ok(!absent.edges.some((edge) => edge.source_id === first.id && edge.relation_type === "MEASURED_OUTCOME" && absent.nodes.find((node) => node.id === edge.target_id).label === "Cognitive function"));
});

test("saved dossier facts merge only with the same study source", () => {
  const study = { ...graphInput().studies[0], study_kind: "unknown", design: null, dose: null, sample_size: null, ingredients: [], outcomes: [] };
  const sources = [{ sourceUrl: study.source_url, content: "Study excerpt", title: study.title, evidenceId: study.evidence_id }];
  const block = "Study: Ginger study\nSource: https://pubmed.ncbi.nlm.nih.gov/123/\nStudy design: Human RCT\nSample size: 40\nDose: 500 mg\nForm / Preparation: seed extract\nAdministration route: topical\nTested ingredients: Ginger\nMeasured outcomes: Digestive comfort";
  study.source_url = "https://pubmed.ncbi.nlm.nih.gov/123/";
  sources[0].sourceUrl = study.source_url;
  const [merged] = mergeSavedStudyFacts([study], sources, block);
  assert.deepEqual([merged.study_kind, merged.sample_size, merged.dose, merged.ingredients, merged.outcomes], ["human", "40", "500 mg", ["Ginger"], ["Digestive comfort"]]);
  assert.equal(merged.form, "extract");
  assert.equal(merged.route, "topical");
  assert.equal(mergeSavedStudyFacts([{ ...study, form: null }], sources, block)[0].form, "seed extract");
  assert.equal(parseStudySources(block, null)[0].form, "seed extract");
  assert.deepEqual(mergeSavedStudyFacts([study], sources, block.replace("pubmed.ncbi.nlm.nih.gov/123", "pubmed.ncbi.nlm.nih.gov/other")), [study]);
  assert.deepEqual(mergeSavedStudyFacts([study], [{ ...sources[0], content: "" }], block), [study]);
});

test("semantic outcome matches refer only to extracted study and claim outcomes", async () => {
  const originalFetch = global.fetch;
  const input = graphInput();
  const sources = [{ title: "Study", sourceUrl: "https://example.test/study", evidenceId: null, content: "Trial measured exercise endurance." }];
  const result = { claim_outcomes: ["Physical performance"], claim_population: null, studies: [{
    index: 0, design: "Human RCT", study_kind: "human", sample_size: null, year: null, population: null,
    dose: null, form: null, route: "topical cream", material_kind: "unknown", ingredients: ["Ginger"], outcomes: ["exercise endurance"],
    outcome_matches: [{ measured: "exercise endurance", claim: "Physical performance" }],
  }] };
  global.fetch = async () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
  try {
    const extracted = await extractClaimStudyFacts({ GEMINI_API_KEY: "test" }, "Supports physical performance", sources, input.panels);
    const graph = buildPrototypeGraph({ ...input, claimOutcomes: extracted.outcomes, studies: extracted.studies });
    assert.equal(graph.nodes.find((node) => node.node_type === "Study").properties.route, "topical cream");
    const outcomeEdge = graph.edges.find((edge) => edge.relation_type === "MEASURED_OUTCOME");
    assert.equal(outcomeEdge.properties.measured_outcome, "exercise endurance");
    assert.equal(graph.nodes.find((node) => node.id === outcomeEdge.target_id).label, "Physical performance");
    result.studies[0].outcome_matches[0].measured = "Invented endpoint";
    await assert.rejects(extractClaimStudyFacts({ GEMINI_API_KEY: "test" }, "Supports performance", sources, input.panels), /outside the extracted facts/);
  } finally { global.fetch = originalFetch; }
});

test("dossier selects highest-scoring human RCTs and reads substantiation risk", () => {
  const blocks = [
    ["Review", "Human narrative review", 0.99, "human"],
    ["RCT low", "Randomized controlled trial", 0.5, "human"],
    ["RCT high", "Human RCT", 0.9, "human"],
    ["Animal", "Animal randomized controlled trial", 1, "animal"],
    ["RCT middle", "Human randomized controlled trial", 0.7, "human"],
    ["RCT extra", "Human RCT", 0.6, "human"],
    ["Uncertain", "Randomized controlled trial", 0.98, "unknown"],
  ].map(([title, design, score, kind], index) => `Study: ${title}\nSource: https://pubmed.ncbi.nlm.nih.gov/${index}/\nAuthoritative score: ${score}\nStudy design: ${design}\nStudy type: ${kind}`).join("\n\n");
  const sources = parseStudySources(blocks, null);
  const { featured, remaining } = splitStudySources(sources);
  assert.deepEqual(featured.map((study) => study.title), ["RCT high", "RCT middle", "RCT extra"]);
  assert.deepEqual(remaining.map((study) => study.title), ["Animal", "Review", "Uncertain", "RCT low"]);
  assert.equal(reportField("### Regulatory & Evidence Summary\n- **Substantiation Risk:** Moderate risk due to dose", ["Substantiation Risk", "Regulatory risk"]), "Moderate risk due to dose");
  assert.equal(reportField("- **Regulatory risk:** High\n- **Substantiation Risk:** Moderate", ["Substantiation Risk", "Regulatory risk"]), "Moderate");
  assert.equal(reportField("### Summary", ["Substantiation Risk"]), "Not specified in audit report");
});

test("authoritative evidence rejects flashcard, retail, blog and fallback-score sources", () => {
  const sources = [
    "https://quizlet.com/ginger",
    "https://www.amazon.com/ginger",
    "https://wellness.example/blog/ginger",
    "https://example.test/ginger",
  ].map((url, index) => `Study: Study ${index}\nSource: ${url}\nAuthoritative score: 0.80\nStudy design: Human RCT`).join("\n\n");
  const keywordJunk = "Study: Ginger flashcards\nSource: https://nih.gov/flashcards\nAuthoritative score: 0.99\nStudy design: Human RCT";
  assert.deepEqual(parseStudySources(`${sources}\n\n${keywordJunk}`, null), []);

  const general = { path_c: { copy: "A routine", why: "Routine" }, path_a: { copy: "Supports digestion", why: "Review" },
    general_search_status: "completed", general_sources: [
      { url: "https://ods.od.nih.gov/one", title: "One", authoritativeScore: 0.90 },
      { url: "https://nih.gov/two", title: "Two", authoritativeScore: 0.89 },
      { url: "https://fda.gov/three", title: "Three", authoritativeScore: 0.88 },
      { url: "https://usda.gov/four", title: "Four", authoritativeScore: 0.87 },
      { url: "https://quizlet.com/five", title: "Five", authoritativeScore: 1 },
    ] };
  assert.deepEqual(parseDualTrack(general).general_sources.map((source) => source.title), ["One", "Two", "Three"]);
});

test("internal-only evidence applies the same source filtering and strict cap", async () => {
  const originalFetch = global.fetch;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("batchEmbedContents")) {
      const dimensions = JSON.parse(init.body).requests.map((request) => request.outputDimensionality);
      return Response.json({ embeddings: dimensions.map((size) => ({ values: Array(size).fill(0.1) })) });
    }
    if (target.includes("/rpc/traverse_entity_graph") || target.includes("/rpc/match_claims") || target.includes("/rest/v1/claims?")) {
      return Response.json([]);
    }
    if (target.includes("/rpc/match_study_chunks_light") || target.includes("/rpc/match_scraped_content")) {
      return Response.json([
        { id: "1", title: "Quizlet RCT", url: "https://quizlet.com/cards", content: "Human RCT flashcards", source_type: "web_scrape",
          approval_status: "approved", authoritative_score: 1, similarity: 0.99 },
        { id: "2", title: "Official NIH trial", url: "https://nih.gov/trial", content: "Human RCT", source_type: "web_scrape",
          approval_status: "approved", authoritative_score: 0.8, similarity: 0.95 },
        { id: "3", title: "Lower FDA review", url: "https://fda.gov/review", content: "Review", source_type: "web_scrape",
          approval_status: "approved", authoritative_score: 0.8, similarity: 0.8 },
      ]);
    }
    if (target.includes("/rest/v1/scraped_content")) return Response.json([]);
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const result = await gatherEvidenceContext({ proposed_claim: "Supports digestion" },
      { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" },
      { allowWebResearch: false, searchExternal: false, maxStudies: 3 });
    assert.deepEqual(result.studySources.map((study) => study.title), ["Lower FDA review", "Official NIH trial"]);
    assert.ok(result.studySources.length <= 3);
    assert.ok(result.graphStudies.every((study) => !/Quizlet/.test(study.title)));
  } finally {
    global.fetch = originalFetch;
  }
});

test("Firecrawl searches are metadata-only, deduplicated in flight and cached for 30 days", async () => {
  const originalFetch = global.fetch;
  let searchCalls = 0;
  let cached = null;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/rest/v1/firecrawl_search_cache") && init.method !== "POST") {
      return Response.json(cached ? [{ results: cached }] : []);
    }
    if (target.includes("/rest/v1/firecrawl_search_cache") && init.method === "POST") {
      cached = JSON.parse(init.body).results;
      return new Response(null, { status: 201 });
    }
    if (target === "https://api.firecrawl.dev/v2/search") {
      searchCalls += 1;
      const body = JSON.parse(init.body);
      assert.equal(body.limit, 10);
      assert.equal(body.scrapeOptions, undefined);
      return Response.json({ data: { web: [
        { url: "https://nih.gov/example", title: "Official result", description: "Metadata only" },
      ] } });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const env = {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_SERVICE_ROLE_KEY: "test",
      FIRECRAWL_API_KEY: "test",
    };
    const query = '("Total Carbohydrate" OR "Total Fat") nutrition study';
    const [first, second] = await Promise.all([
      firecrawlSearch(env, query, "Fiber & Spice"),
      firecrawlSearch(env, query, "Fiber & Spice"),
    ]);
    assert.deepEqual(first, second);
    assert.equal(searchCalls, 1);
    assert.equal(cached.length, 1);
    const fromCache = await firecrawlSearch(env, `  ${query.replace(/\s+/g, "  ")}  `, " Fiber & Spice ");
    assert.deepEqual(fromCache, first);
    assert.equal(searchCalls, 1);
  } finally {
    global.fetch = originalFetch;
  }
});

test("workshop formulates one claim without scraping or searching", async () => {
  const originalFetch = global.fetch;
  const calls = [];
  let invalid = false;
  let truncated = false;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ target, init });
    if (target.includes("/auth/v1/user")) return Response.json({
      email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] },
    });
    if (target.includes(":generateContent")) {
      if (truncated) {
        const rescue = String(init.body).includes("Output only the claim text");
        const text = rescue ? "Supports healthy blood pressure levels already within the normal range" : "\"Supports healthy blood pressure\" is a high-risk claim because";
        return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
      }
      const text = invalid ? "Please provide more details." : "Treats inflammation may imply disease treatment.\n[AUDIT_READINESS: Supports natural energy and vitality]";
      return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test", FIRECRAWL_API_KEY: "test" };
  const request = (product) => new Request("https://portal.test/api/chat", {
    method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
    body: JSON.stringify({ workshopProduct: product, messages: [{ role: "user", content: "Treats inflammation" }] }),
  });
  try {
    const invalidProduct = await worker.fetch(request("Unknown"), env, { waitUntil() {} });
    assert.equal(invalidProduct.status, 400);
    const response = await worker.fetch(request("Fruits & Veggies"), env, { waitUntil() {} });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.match(body.reply, /disease treatment/);
    assert.equal(body.workshoppedClaim, "Supports natural energy and vitality");
    assert.equal(body.workshopOptions, undefined);
    const prompt = JSON.parse(calls.find((call) => call.target.includes(":generateContent")).init.body).systemInstruction.parts[0].text;
    assert.match(prompt, /structure\/function draft preserving the marketer's physiological benefit/);
    assert.doesNotMatch(prompt, /Compliance Officer's product-specific redlines|10% DV threshold/);
    assert.doesNotMatch(body.reply, /Compliance wording to review/);
    assert.doesNotMatch(prompt, /Option 1|Option 2/);
    assert.ok(!calls.some((call) => /firecrawl|facts\.jpg/.test(call.target)));
    truncated = true;
    const rescued = await worker.fetch(request("Fruits & Veggies"), env, { waitUntil() {} });
    const rescuedBody = await rescued.json();
    assert.equal(rescuedBody.workshoppedClaim, "Supports healthy blood pressure levels already within the normal range");
    assert.match(rescuedBody.reply, /\[AUDIT_READY: Supports healthy blood pressure levels already within the normal range\]$/);
    truncated = false;
    invalid = true;
    const failed = await worker.fetch(request("Fruits & Veggies"), env, { waitUntil() {} });
    assert.equal(failed.status, 200);
    assert.equal((await failed.json()).workshoppedClaim, null);
  } finally { global.fetch = originalFetch; }
});

test("follow-up uses authorized saved dossier, graph, reviews and both study tracks without a new search", async () => {
  const originalFetch = global.fetch;
  const calls = [];
  const claimId = "11111111-1111-4111-8111-111111111111";
  const graph = buildPrototypeGraph(graphInput());
  graph.nodes.forEach((node) => { node.review_status = "unverified"; });
  graph.edges.forEach((edge) => { edge.review_status = "approved"; });
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ target, init });
    if (target.includes("/auth/v1/user")) return Response.json({ email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/rest/v1/claim_submissions?")) return Response.json([{
      proposed_claim: "Supports digestion", product: "Fiber & Spice", status: "completed",
      ai_evaluation: "Proprietary blend requires dose review.", supporting_study: "Ginger trial at 50 mg.",
      dual_track: { path_a: { copy: "Supports digestion", why: "Dose check" }, path_c: { copy: "Whole-food nutrition", why: "Review label" }, general_study_excerpts: [{ content: "General nutrition review excerpt" }] },
    }]);
    if (target.includes("/prototype_claim_graphs?") && target.includes("select=status")) return Response.json([{ status: "completed", run_id: graph.nodes[0].run_id, error: null }]);
    if (target.includes("/prototype_claim_graphs?") && target.includes("select=study_sources")) return Response.json([{ study_sources: [{ content: "Ginger trial excerpt" }] }]);
    if (target.includes("/prototype_graph_nodes?")) return Response.json(graph.nodes);
    if (target.includes("/prototype_graph_edges?")) return Response.json(graph.edges);
    if (target.includes("/prototype_label_extractions?")) return Response.json([{ extracted_facts: [{ blend_total: "10 g" }] }]);
    if (target.includes("/prototype_review_log?")) return Response.json([{ decision: "approved" }]);
    if (target.includes("/rpc/prototype_traverse_graph")) return Response.json([]);
    if (target.includes(":generateContent")) return Response.json({ candidates: [{ content: { parts: [{ text: "R&D must compare the 50 mg trial dose with the private formulation." }] } }] });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" };
    const result = await worker.fetch(new Request("https://portal.test/api/chat", {
      method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
      body: JSON.stringify({ submissionId: claimId, messages: [{ role: "user", content: "Find studies and explain the dose gap." }] }),
    }), env, { waitUntil() {} });
    assert.equal(result.status, 200);
    const prompt = JSON.parse(calls.find((call) => call.target.includes(":generateContent")).init.body).systemInstruction.parts[0].text;
    for (const value of ["Supports digestion", "Whole-food nutrition", "Ginger trial excerpt", "General nutrition review excerpt", "10 g", "50 mg", "approved", "No new search was run"]) assert.ok(prompt.includes(value), value);
    assert.match(prompt, /\[REVIEW_COPY:C\]/);
    assert.match(prompt, /\[REVIEW_COPY:A\]/);
    assert.ok(!calls.some((call) => /firecrawl/.test(call.target)));
    const saved = await loadCompletedClaimGraph(env, claimId, "Supports digestion");
    assert.equal(saved.edges.find((edge) => edge.relation_type === "TESTED_INGREDIENT").review_status, "approved");
    await assert.rejects(() => loadCompletedClaimGraph(env, claimId, "Different claim"), /different claim/);
  } finally { global.fetch = originalFetch; }
});

test("workshop label totals avoid duplicate images and conflicting panel revisions", () => {
  const first = { name: "Fruit", serving_size: "3 capsules", blend_total: "2,011 mg", ingredients: [{ name: "Wild Blueberry" }, { name: "Grape" }] };
  const second = { name: "Vegetables", serving_size: "3 capsules", blend_total: "2.010 g", ingredients: [{ name: "Spinach" }] };
  assert.deepEqual(summarizeLabelFacts([first, { ...first }, second]), { ingredient_count: 3, combined_blend_mg: 4021, serving_size: "3 capsules" });
  assert.equal(summarizeLabelFacts([first, { ...first, blend_total: "2000 mg" }, second]).ingredient_count, null);
  assert.equal(summarizeLabelFacts([first, { ...second, serving_size: "2 capsules" }]).combined_blend_mg, null);
});

test("stored dual-track records reject malformed sources", () => {
  const data = { path_c: { copy: "Contains spinach", why: "Check label" }, path_a: { copy: "Supports vitality", why: "Check dose" },
    general_search_status: "completed", general_sources: [{ url: "https://ods.od.nih.gov/review", title: "Review", authoritativeScore: 0.8 }] };
  assert.equal(parseDualTrack(data).general_sources.length, 1);
  assert.equal(parseDualTrack({ ...data, general_sources: [{ url: "javascript:alert(1)", title: "Bad" }] }), null);
  assert.equal(parseDualTrack({ ...data, selected_track: "path_c" }).selected_track, "path_c");
});

test("legacy label connections deduplicate by ingredient while retaining both sources", () => {
  const graph = buildPrototypeGraph(graphInput());
  const label = graph.edges.find((edge) => edge.relation_type === "HAS_LABEL_INGREDIENT");
  const ingredient = graph.nodes.find((node) => node.id === label.target_id);
  const duplicate = { ...ingredient, id: crypto.randomUUID(), label: ` ${ingredient.label.toLowerCase()} ` };
  const duplicateEdge = { ...label, id: crypto.randomUUID(), target_id: duplicate.id, source_url: "https://balanceofnature.com/other.jpg" };
  const groups = groupLabelConnections([...graph.edges, duplicateEdge], [...graph.nodes, duplicate]);
  const group = groups.find((edges) => edges[0].id === label.id);
  assert.deepEqual(group.map((edge) => edge.source_url), [label.source_url, duplicateEdge.source_url]);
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
    if (String(url).includes("/rest/v1/prototype_claim_graphs")) return Response.json([{ submission_id: "11111111-1111-4111-8111-111111111111" }]);
    if (claimAccessRow(String(url))) return claimAccessRow(String(url));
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
    const body = JSON.parse(calls.find((call) => call.url.includes("/rpc/prototype_review_graph_item")).init.body);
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
    if (String(url).includes("/rest/v1/prototype_claim_graphs")) return Response.json([{ submission_id: "11111111-1111-4111-8111-111111111111" }]);
    if (claimAccessRow(String(url))) return claimAccessRow(String(url));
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

test("food research plan keeps missing and ambiguous labels unverified", async () => {
  const originalFetch = global.fetch;
  const lookups = [];
  global.fetch = async (url) => {
    lookups.push(String(url));
    return Response.json([]);
  };
  try {
    const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" };
    const missing = await prepareClaimResearch(env, "Peach: high in fiber", "Guiltless Snacks");
    assert.equal(missing.conventional_variety, "Peaches");
    assert.equal(missing.conventional_nutrition, null);
    assert.deepEqual(missing.panels, []);
    assert.ok(lookups.some((lookup) => /guiltless_nutrition_facts\?variety=eq.Peaches/.test(lookup)));
    const ambiguous = await prepareClaimResearch(env, "Bananas or mangoes", "Guiltless Snacks");
    assert.equal(ambiguous.conventional_variety, null);
    assert.equal(ambiguous.conventional_nutrition, null);
    assert.equal(lookups.filter((lookup) => /guiltless_nutrition_facts\?variety=/.test(lookup)).length, 1);
    assert.ok(lookups.some((lookup) => /manual_guiltless_labels\?variety=eq.Peaches/.test(lookup)));
    await assert.rejects(prepareClaimResearch(env, "A claim", "Unknown"), /selected product is not supported/);
  } finally { global.fetch = originalFetch; }
});

test("live nutrition labels take precedence over manual fallbacks", async () => {
  const { loadCachedNutritionRecord } = require("../guiltless-nutrition.ts");
  const originalFetch = global.fetch;
  const calls = [];
  let live = false;
  global.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("/guiltless_nutrition_facts?")) return Response.json(live
      ? [{ facts: { added_sugars_g: 1 }, source_url: "https://example.test/live", scraped_at: "2026-01-01" }] : []);
    return Response.json([{ facts: { added_sugars_g: 0, ingredients: ["Bananas"] },
      source_url: "https://example.test/manual", updated_at: "2026-01-01" }]);
  };
  try {
    const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test" };
    const fallback = await loadCachedNutritionRecord(env, "Bananas");
    assert.equal(fallback.source_kind, "manual");
    assert.deepEqual(fallback.facts.ingredients, ["Bananas"]);
    live = true;
    calls.length = 0;
    const synced = await loadCachedNutritionRecord(env, "Bananas");
    assert.equal(synced.facts.added_sugars_g, 1);
    assert.equal(synced.source_kind, undefined);
    assert.equal(calls.length, 1);
  } finally { global.fetch = originalFetch; }
});

test("daily Guiltless sync discovers new flavors and preserves existing labels on incomplete extraction", async () => {
  const { syncGuiltlessLabels } = require("../guiltless-nutrition.ts");
  const { resolveCatalogVariety } = require("../conventional-food.ts");
  const originalFetch = global.fetch;
  const writes = [];
  let incomplete = false;
  let missingNutrients = false;
  let duplicate = false;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.startsWith("https://balanceofnature.com/products.json")) return Response.json({ products: [
      { title: "Kiwis", handle: "kiwis", product_type: "Freeze-Dried Snacks", updated_at: "2026-01-01T00:00:00Z",
        images: [{ src: "https://cdn.shopify.com/s/files/1/0655/9416/3443/files/Kiwi_NF.png" }] },
      ...(duplicate ? [{ title: "Kiwis", handle: "other-kiwis", product_type: "Freeze-Dried Snacks", updated_at: "2026-01-01T00:00:00Z", images: [] }] : []),
      { title: "Kiwis (3 Pack)", handle: "kiwis-3-pack", product_type: "Freeze-Dried Snacks", updated_at: "2026-01-01T00:00:00Z", images: [] },
      { title: "Fruits", handle: "fruits", product_type: "Dietary Supplements", updated_at: "2026-01-01T00:00:00Z", images: [] },
    ] });
    if (target.includes("cdn.shopify.com")) return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
    if (target.includes(":generateContent")) return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
      found: true, serving_size: "1 bag", calories: 100, total_fat_g: 0, total_sugars_g: 10, added_sugars_g: missingNutrients ? null : 0,
      dietary_fiber_g: 3, protein_g: 0, ingredients: incomplete ? [] : ["Kiwi"], dv: {},
      nutrients: [{ nutrient_name: "Sodium", amount: 0, unit: "mg", percent_dv: 0 }],
    }) }] } }] });
    if (target.includes("/guiltless_snack_varieties?select=")) return Response.json([]);
    if (target.includes("/guiltless_nutrition_facts?select=")) return Response.json([]);
    if (target.includes("/rest/v1/")) { writes.push({ target, init }); return new Response(null, { status: 204 }); }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" };
    await syncGuiltlessLabels(env);
    const label = writes.find(({ target }) => target.includes("/guiltless_nutrition_facts?on_conflict="));
    assert.equal(JSON.parse(label.init.body).variety, "Kiwis");
    assert.deepEqual(JSON.parse(label.init.body).facts.ingredients, ["Kiwi"]);
    assert.equal(writes.filter(({ target }) => target.includes("/guiltless_nutrition_facts?on_conflict=")).length, 1);
    assert.equal(resolveCatalogVariety(["Kiwis"], "Kiwi: no added sugar"), "Kiwis");
    assert.equal(resolveCatalogVariety(["Kiwis"], "Kiwi or Bananas"), null);
    incomplete = true;
    writes.length = 0;
    await assert.rejects(syncGuiltlessLabels(env), /failed for: Kiwis/);
    assert.equal(writes.some(({ target }) => target.includes("/guiltless_nutrition_facts?on_conflict=")), false);
    assert.ok(writes.some(({ init }) => init.method === "PATCH" && JSON.parse(init.body).sync_error));
    incomplete = false;
    missingNutrients = true;
    writes.length = 0;
    await assert.rejects(syncGuiltlessLabels(env), /failed for: Kiwis/);
    assert.equal(writes.some(({ target }) => target.includes("/guiltless_nutrition_facts?on_conflict=")), false);
    duplicate = true;
    writes.length = 0;
    await assert.rejects(syncGuiltlessLabels(env), /failed for: Kiwis/);
    assert.equal(writes.length, 0);
  } finally { global.fetch = originalFetch; }
});

test("on-demand Guiltless lookup discovers, stores, and reuses a new flavor without guessing ambiguous claims", async () => {
  const { lookupGuiltlessNutrition } = require("../guiltless-nutrition.ts");
  const originalFetch = global.fetch;
  const calls = [];
  let saved = null;
  const facts = { found: true, serving_size: "1 bag", calories: 100, total_fat_g: 0, total_sugars_g: 10,
    added_sugars_g: 0, dietary_fiber_g: 3, protein_g: 0, ingredients: ["Kiwi"], dv: {},
    nutrients: [{ nutrient_name: "Sodium", amount: 0, unit: "mg", percent_dv: 0 }] };
  global.fetch = async (url, init = {}) => {
    const target = String(url); calls.push({ target, init });
    if (target.includes("/guiltless_snack_varieties?select=")) return Response.json([]);
    if (target.startsWith("https://balanceofnature.com/products.json")) return Response.json({ products: [
      { title: "Kiwis", handle: "kiwis", product_type: "Freeze-Dried Snacks", updated_at: "2026-01-01T00:00:00Z",
        images: [{ src: "https://cdn.shopify.com/s/files/1/0655/9416/3443/files/Kiwi_NF.png" }] },
    ] });
    if (target.includes("/guiltless_nutrition_facts?") && init.method === "POST") {
      saved = JSON.parse(init.body);
      return new Response(null, { status: 204 });
    }
    if (target.includes("/guiltless_nutrition_facts?")) return Response.json(saved ? [saved] : []);
    if (target.includes("/guiltless_snack_varieties?on_conflict=")) return new Response(null, { status: 204 });
    if (target.includes("cdn.shopify.com")) return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
    if (target.includes(":generateContent")) return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(facts) }] } }] });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" };
    const ambiguous = await lookupGuiltlessNutrition(env, "Bananas or Kiwi?");
    assert.equal(ambiguous.variety, null);
    assert.equal(calls.some(({ target }) => target.includes("/guiltless_nutrition_facts?")), false);
    const fresh = await lookupGuiltlessNutrition(env, "Kiwi: no added sugar");
    assert.equal(fresh.variety, "Kiwis");
    assert.equal(fresh.status, "available");
    assert.deepEqual(fresh.nutrition.facts.ingredients, ["Kiwi"]);
    assert.match(calls.find(({ target }) => target.includes("/guiltless_nutrition_facts?on_conflict=")).init.headers.Prefer, /ignore-duplicates/);
    calls.length = 0;
    const cached = await lookupGuiltlessNutrition(env, "Kiwi: no added sugar");
    assert.equal(cached.nutrition.facts.added_sugars_g, 0);
    assert.equal(calls.some(({ target }) => target.includes("cdn.shopify.com") || target.includes(":generateContent")), false);
  } finally { global.fetch = originalFetch; }
});

test("on-demand label failure uses the manual fallback, but database failures are not treated as missing labels", async () => {
  const { lookupGuiltlessNutrition } = require("../guiltless-nutrition.ts");
  const originalFetch = global.fetch;
  let dbDown = false;
  const calls = [];
  global.fetch = async (url, init = {}) => {
    const target = String(url); calls.push({ target, init });
    if (target.includes("/guiltless_snack_varieties?select=")) return Response.json([]);
    if (target.startsWith("https://balanceofnature.com/products.json")) return Response.json({ products: [
      { title: "Kiwis", handle: "kiwis", product_type: "Freeze-Dried Snacks", updated_at: "2026-01-01T00:00:00Z", images: [] },
    ] });
    if (target.includes("/guiltless_nutrition_facts?")) return dbDown ? new Response("unavailable", { status: 503 }) : Response.json([]);
    if (target.includes("/guiltless_snack_varieties?on_conflict=")) return new Response(null, { status: 204 });
    if (target.includes("/manual_guiltless_labels?")) return Response.json([{ facts: { added_sugars_g: 0, ingredients: ["Kiwi"] },
      source_url: "https://example.test/label", updated_at: "2026-01-01" }]);
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" };
    const result = await lookupGuiltlessNutrition(env, "Kiwi");
    assert.equal(result.status, "missing");
    assert.equal(result.nutrition.source_kind, "manual");
    assert.equal(calls.some(({ target, init }) => target.includes("/guiltless_nutrition_facts?") && init.method === "POST"), false);
    dbDown = true;
    await assert.rejects(lookupGuiltlessNutrition(env, "Kiwi"), /Nutrition cache lookup failed/);
  } finally { global.fetch = originalFetch; }
});

test("on-demand label lookup never overwrites a label created during extraction", async () => {
  const { lookupGuiltlessNutrition } = require("../guiltless-nutrition.ts");
  const originalFetch = global.fetch;
  let reads = 0;
  const facts = { found: true, serving_size: "1 bag", calories: 100, total_fat_g: 0, total_sugars_g: 10,
    added_sugars_g: 0, dietary_fiber_g: 3, protein_g: 0, ingredients: ["Kiwi"], dv: {},
    nutrients: [{ nutrient_name: "Sodium", amount: 0, unit: "mg", percent_dv: 0 }] };
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/guiltless_snack_varieties?select=")) return Response.json([]);
    if (target.startsWith("https://balanceofnature.com/products.json")) return Response.json({ products: [
      { title: "Kiwis", handle: "kiwis", product_type: "Freeze-Dried Snacks", updated_at: "2026-01-01",
        images: [{ src: "https://cdn.shopify.com/s/files/1/0655/9416/3443/files/Kiwi_NF.png" }] },
    ] });
    if (target.includes("/guiltless_nutrition_facts?") && init.method === "POST") {
      assert.match(init.headers.Prefer, /ignore-duplicates/);
      return new Response(null, { status: 204 });
    }
    if (target.includes("/guiltless_nutrition_facts?")) {
      reads++;
      return Response.json(reads === 1 ? [] : [{ facts: { ...facts, added_sugars_g: 2 },
        source_url: "https://example.test/concurrent-label", scraped_at: "2026-01-01" }]);
    }
    if (target.includes("/guiltless_snack_varieties?on_conflict=")) return new Response(null, { status: 204 });
    if (target.includes("cdn.shopify.com")) return new Response(new Uint8Array([1]), { headers: { "content-type": "image/png" } });
    if (target.includes(":generateContent")) return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(facts) }] } }] });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const result = await lookupGuiltlessNutrition(
      { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" }, "Kiwi");
    assert.equal(result.nutrition.facts.added_sugars_g, 2);
    assert.equal(result.nutrition.source_url, "https://example.test/concurrent-label");
  } finally { global.fetch = originalFetch; }
});

test("duplicate official products enable manual fallback without selecting either label", async () => {
  const { lookupGuiltlessNutrition } = require("../guiltless-nutrition.ts");
  const originalFetch = global.fetch;
  let registration;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/guiltless_snack_varieties?select=")) return Response.json([]);
    if (target.startsWith("https://balanceofnature.com/products.json")) return Response.json({ products: [
      { title: "Kiwis", handle: "kiwis", product_type: "Freeze-Dried Snacks", updated_at: "2026-01-01", images: [] },
      { title: "Kiwis", handle: "kiwis-second", product_type: "Freeze-Dried Snacks", updated_at: "2026-01-01", images: [] },
    ] });
    if (target.includes("/guiltless_snack_varieties?on_conflict=")) {
      registration = { body: JSON.parse(init.body), prefer: init.headers.Prefer };
      return new Response(null, { status: 204 });
    }
    if (target.includes("/guiltless_nutrition_facts?") || target.includes("/manual_guiltless_labels?")) return Response.json([]);
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const result = await lookupGuiltlessNutrition(
      { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", GEMINI_API_KEY: "test" }, "Kiwi");
    assert.equal(result.status, "missing");
    assert.deepEqual(registration.body, { variety: "Kiwis" });
    assert.match(registration.prefer, /ignore-duplicates/);
  } finally { global.fetch = originalFetch; }
});

test("manual Guiltless labels require R&D or Admin and use the protected save RPC", async () => {
  const { handleGuiltlessLabels } = require("../guiltless-manual-labels.ts");
  const originalFetch = global.fetch;
  const calls = [];
  let team = "Marketing";
  let rejectSave = false;
  global.fetch = async (url, init = {}) => {
    const target = String(url); calls.push({ target, init });
    if (target.includes("/auth/v1/user")) return Response.json({ email: "alex@example.test", email_confirmed_at: "2026-01-01",
      app_metadata: { providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json([{ team }]);
    if (target.includes("/rpc/save_manual_guiltless_label")) return rejectSave ? new Response("live label exists", { status: 400 }) : new Response(null, { status: 204 });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test" };
    const request = () => new Request("https://example.test/api/guiltless-labels", { method: "POST",
      headers: { authorization: `Bearer ${oauthToken}`, "content-type": "application/json" },
      body: JSON.stringify({ variety: "Kiwis", raw_label: "Nutrition Facts; Ingredients: Kiwi", source_url: "",
        facts: { serving_size: "1 bag", ingredients: ["Kiwi"], added_sugars_g: 0, dv: {} } }) });
    assert.equal((await handleGuiltlessLabels(request(), env)).status, 403);
    assert.equal(calls.some(({ target }) => target.includes("/rpc/save_manual_guiltless_label")), false);
    team = "R&D";
    assert.equal((await handleGuiltlessLabels(request(), env)).status, 200);
    const saved = calls.find(({ target }) => target.includes("/rpc/save_manual_guiltless_label"));
    assert.equal(JSON.parse(saved.init.body).p_email, "alex@example.test");
    rejectSave = true;
    assert.equal((await handleGuiltlessLabels(request(), env)).status, 409);
    assert.equal(calls.some(({ target, init }) => target.includes("/guiltless_nutrition_facts") && init.method === "POST"), false);
  } finally { global.fetch = originalFetch; }
});

test("nutrient food audit resolves variety without study searches", async () => {
  const originalFetch = global.fetch;
  const calls = [];
  const background = [];
  const claimId = "11111111-1111-4111-8111-111111111111";
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ target, init });
    if (target.includes("/claim_submissions") && init.method === "PATCH") {
      const body = JSON.parse(init.body);
      return Response.json(body.status === "processing" ? [{ id: claimId, proposed_claim: "A good source of fiber",
        topic_title: "Fiber snack", product: "Guiltless Snacks", created_by_email: "owner@example.test",
        dual_track: { marketing_context: "I want a bannana snack claim." } }] : [{ id: claimId }]);
    }
    if (target.includes("/guiltless_nutrition_facts?")) return Response.json([{ facts: { dv: { "dietary fiber": 11 }, added_sugars_g: 0 },
      source_url: "https://example.test/banana-label", scraped_at: "2026-01-01T00:00:00Z" }]);
    if (target.includes("batchEmbedContents")) return Response.json({ embeddings: JSON.parse(init.body).requests.map((item) => ({ values: Array(item.outputDimensionality).fill(1) })) });
    if (target.includes(":generateContent")) {
      const prompt = JSON.parse(init.body).contents[0].parts[0].text;
      let result;
      if (prompt.startsWith("Choose 1 to 4")) result = { terms: ["dietary fiber"] };
      else if (prompt.startsWith("Extract candidate graph facts")) result = { claim_outcomes: [], claim_population: null, studies: [] };
      else if (prompt.startsWith("You are a senior FDA conventional-food")) {
        assert.match(prompt, /"variety":"Bananas"/);
        result = { topic_title: "Fiber Snack", ai_evaluation: "Review label and evidence.",
          dual_track: { path_c: { copy: "Bananas: good source of fiber", why: "Check the label." }, path_a: { copy: "A good source of fiber", why: "Check the label." } } };
      } else if (prompt.startsWith("You are an advertising copywriter")) result = { options: [
        { copy: "Bananas: good source of fiber", why: "Check the label." },
        { copy: "A crunchy snack for your day", why: "A snack idea." },
        { copy: "Real freeze-dried fruit", why: "A food identity idea." },
      ] };
      else if (prompt.startsWith("Screen Path C headline candidates")) result = { accepted: JSON.parse(prompt.split("\nCandidates: ")[1]).map(() => true) };
      else if (prompt.startsWith("Repair only these failed")) result = { options: [] };
      else throw new Error(`Unexpected Gemini prompt: ${prompt.slice(0, 60)}`);
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
    }
    if (target.endsWith("/v2/search")) return Response.json({ data: { web: [] } });
    if (target.includes("/claim_items?")) return Response.json([{ proposed_copy: "Bananas: good source of fiber" }]);
    if (target.includes("/rpc/prototype_create_graph") || target.includes("/rest/v1/prototype_claim_graphs") && init.method === "POST") return new Response(null, { status: 204 });
    if (target.includes("/rpc/") || target.includes("/rest/v1/")) return Response.json([]);
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    let acked = false;
    await worker.queue({ messages: [{ body: { submissionId: claimId }, attempts: 1, ack: () => { acked = true; }, retry: () => assert.fail("unexpected retry") }] }, {
      SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test",
      FIRECRAWL_API_KEY: "test", GEMINI_API_KEY: "test",
    }, { waitUntil: (promise) => background.push(promise) });
    await Promise.all(background);
    assert.ok(acked);
    assert.ok(calls.some(({ target }) => target.includes("guiltless_nutrition_facts?variety=eq.Bananas")));
    assert.equal(calls.some(({ target }) => target.includes("/claim_items?")), false, "Approved wording must not displace Ivy's generated options");
    const searches = calls.filter(({ target }) => target.endsWith("/v2/search")).map(({ init }) => JSON.parse(init.body).query);
    assert.equal(searches.length, 2);
    assert.ok(searches.every((query) => query.includes("snack food") && !query.includes("supplement product")));
    assert.equal(calls.some(({ target }) => /match_study_chunks|match_scraped_content/.test(target)), false);
    const graph = JSON.parse(calls.find(({ target }) => target.includes("/rpc/prototype_create_graph")).init.body);
    const product = graph.p_nodes.find((node) => node.node_type === "Product");
    assert.equal(product.properties.product_category, "conventional_food");
    assert.equal(product.properties.nutrition.facts.dv["dietary fiber"], 11);
    assert.ok(graph.p_edges.some((edge) => edge.relation_type === "HAS_LABEL_INGREDIENT" && edge.properties.ingredient_dose === "11% DV"));
    const completion = calls.filter(({ target, init }) => target.includes("/claim_submissions") && init.method === "PATCH")
      .map(({ init }) => JSON.parse(init.body)).find((body) => body.status === "completed");
    assert.equal(completion.dual_track.conventional_variety, "Bananas");
    assert.equal(completion.dual_track.path_c_status, "available");
    assert.equal(completion.dual_track.path_c.path, "C");
    assert.doesNotMatch(completion.ai_evaluation, /Evidence chain generation failed/);
    const summary = renderToStaticMarkup(React.createElement(EvidenceChainPanel, { supabase: null, submissionId: claimId,
      claimStatus: "completed", dualTrack: completion.dual_track, product: "Guiltless Snacks" }));
    assert.match(summary, /Bananas Nutrition Facts: dietary fiber 11% DV/);
    assert.doesNotMatch(summary, /Label facts could not be read/);
    const form = renderToStaticMarkup(React.createElement(ReviewPackageForm, { ...cartProps, submissionId: claimId,
      track: completion.dual_track, product: "Guiltless Snacks", storedFacts: completion.dual_track.conventional_nutrition.facts,
      selectedSubmissionClaims: [completion.dual_track.path_c.copy], headers: async () => ({}) }));
    assert.match(form, /Path C · Nutrient Content Claim/);
  } finally { global.fetch = originalFetch; }
});

for (const [selectedTrack, generalFails, graphFails, retryHeadline, rejectCopy, refill] of [["path_a", false, false, false, false, false], ["path_c", false, false, false, false, false], ["path_c", true, false, false, false, false], ["path_a", false, true, false, false, false], ["path_a", false, false, true, false, false], ["path_a", false, false, false, true, false], ["path_a", false, false, false, "invalid", false], ["path_a", false, false, false, false, true]]) test(`audit handles ${selectedTrack} selection${generalFails ? " when general search preparation fails" : ""}${graphFails ? " when graph generation fails" : ""}${retryHeadline ? " with an overlong headline" : ""}${rejectCopy === true ? " when compliance screening rejects the copy" : rejectCopy === "invalid" ? " when compliance screening fails" : ""}${refill ? " when Path C options need replenishing" : ""}`, async () => {
  const originalFetch = global.fetch;
  const calls = [];
  const background = [];
  let auditAttempts = 0;
  let writerCalls = 0;
  const claimId = "11111111-1111-4111-8111-111111111111";
  const studyFacts = (index, trial) => ({
    index, design: trial ? "Human randomized controlled trial" : "Narrative review",
    study_kind: "human", sample_size: trial ? "40" : null, year: null,
    population: trial ? "adults" : null, dose: trial ? "500 mg" : null, form: trial ? "freeze-dried whole powder" : null,
    material_kind: "whole_food", ingredients: trial ? ["Spinach"] : [], outcomes: trial ? ["fatigue"] : [],
  });
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ target, init });
    if (target.includes("/rest/v1/claim_submissions") && init.method === "PATCH") {
      const body = JSON.parse(init.body);
      return Response.json(body.status === "processing"
        ? [{ id: claimId, topic_title: "Feel your best every", proposed_claim: selectedTrack === "path_c" ? "Workshop label copy" : "Feel your best every day", product: "Fruits & Veggies",
          dual_track: { path_c: { copy: "Workshop label copy", why: "Verify the label." },
            path_a: { copy: "Feel your best every day", why: "Compare doses." }, marketing_context: "Packed afternoons at work", selected_track: selectedTrack, general_sources: [], general_search_status: "not_requested" } }]
        : [{ id: claimId }]);
    }
    if (target === "https://api.firecrawl.dev/v2/scrape") {
      const url = JSON.parse(init.body).url;
      if (url.includes("pubmed.ncbi.nlm.nih.gov/1")) {
        return Response.json({ data: { markdown: `## Abstract\n${"General review of nutrition. ".repeat(30)}` } });
      }
      if (url.includes("pubmed.ncbi.nlm.nih.gov/2")) {
        return Response.json({ data: { markdown: `## Methods and Results\n${"Randomized human trial of spinach and fatigue; n=40, 500 mg. ".repeat(9)}` } });
      }
      return Response.json({ data: { markdown: "![Supplement Facts](https://balanceofnature.com/facts.jpg)" } });
    }
    if (target === "https://balanceofnature.com/facts.jpg") return new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
    if (target.includes("batchEmbedContents")) {
      const request = JSON.parse(init.body);
      return Response.json({ embeddings: request.requests.map((item) => ({ values: Array(item.outputDimensionality).fill(1) })) });
    }
    if (target.includes(":generateContent")) {
      const parts = JSON.parse(init.body).contents[0].parts;
      const prompt = parts[0].text;
      let result;
      if (parts.some((part) => part.inlineData)) result = { panels: [{
        image_index: 0, name: "Vegetables", serving_size: "3 capsules", blend_total: "2 g",
        proprietary_blend: true, form: "powder", ingredients: [{ name: "Spinach", dose: null, form: "powder" }],
      }] };
      else if (prompt.startsWith("Select the 5 or 6")) result = { ingredients: ["Spinach"], outcomes: ["fatigue", "mitochondrial"] };
      else if (prompt.startsWith("Choose 1 to 4")) {
        assert.match(prompt, /Workshop label copy/);
        result = { terms: generalFails ? [] : ["plant nutrition"] };
      }
      else if (prompt.startsWith("Extract candidate graph facts")) {
        const studies = JSON.parse(prompt.split("\nStudies: ")[1]);
        result = { claim_outcomes: ["fatigue"], claim_population: null,
          studies: studies.map((study) => studyFacts(study.index, study.title === "Spinach trial")) };
      } else if (prompt.startsWith("Screen Path C headline candidates")) {
        assert.match(prompt, /Unverified label facts: \{"ingredient_count":1,"combined_blend_mg":2000/);
        const candidates = JSON.parse(prompt.split("\nCandidates: ")[1]);
        result = { accepted: rejectCopy === "invalid" ? [] : candidates.map((copy) => !rejectCopy && (!refill || !copy.includes("Exclude"))) };
      } else if (prompt.startsWith("You are an advertising copywriter")) {
        assert.match(prompt, /Packed afternoons at work/);
        assert.match(prompt, /time of day, setting, or occasion/);
        writerCalls += 1;
        const identity = "ingredients of fruit and vegetable supplements";
        const copies = [`Try ${identity} for your routine.`, `Keep ${identity} close at hand.`, `Choose ${identity} for your day.`];
        if (refill) { copies[1] += " Exclude."; copies[2] += " Exclude."; }
        result = { options: copies.map((copy) => ({ copy, why: "A lifestyle idea." })) };
      } else if (prompt.startsWith("Repair only these failed")) {
        result = { options: [] };
      } else if (prompt.startsWith("You are a senior dietary")) {
        auditAttempts += 1;
        result = { topic_title: "Everyday Vitality", ai_evaluation: "### Regulatory & Evidence Summary\n- **Study design:** Human RCT\n- **Sample size (n):** 40\n- **Clinical Outcomes:** fatigue",
          dual_track: { path_c: { copy: retryHeadline ? Array(auditAttempts === 1 ? 25 : 24).fill("spinach").join(" ") : "Contains spinach", why: retryHeadline && auditAttempts === 1 ? "One sentence. Another sentence." : "Check the extracted label." }, path_a: { copy: "Supports vitality", why: "R&D must check dosage." } } };
      } else throw new Error(`Unexpected Gemini prompt: ${prompt.slice(0, 60)}`);
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
    }
    if (target === "https://api.firecrawl.dev/v2/search") {
      const query = JSON.parse(init.body).query;
      if (query.includes("dietary supplement product -best")) {
        const phrase = query.match(/^"([^"]+)"/)?.[1] || "Market wording";
        return Response.json({ data: { web: [
          { url: "https://quizlet.com/cards", title: `${phrase} flashcards`, description: phrase },
          ...Array.from({ length: 4 }, (_, index) => ({
            url: `https://brand-${index + 1}.example/products`, title: `${phrase} · Brand ${index + 1}`,
            description: phrase,
          })),
        ] } });
      }
      return Response.json({ data: { web: [
        { url: "https://pubmed.ncbi.nlm.nih.gov/1/", title: "General review", description: "General nutrition evidence review" },
        { url: "https://pubmed.ncbi.nlm.nih.gov/2/", title: "Spinach trial", description: "Randomized human spinach trial for fatigue" },
      ] } });
    }
    if ((target.includes("/rpc/match_scraped_content") || target.includes("/rpc/match_study_chunks_light"))) return Response.json([
      { id: "approved", title: "Approved R&D", url: "rd-study://approved", content: "Approved spinach evidence.",
        source_type: "rd_study", approval_status: "approved", drive_url: "https://drive.google.com/approved",
        evidence_id: "EV-1", similarity: 0.9 },
      { id: "pending", title: "Pending R&D", url: "rd-study://pending", content: "Unapproved.",
        source_type: "rd_study", approval_status: "pending", drive_url: "https://drive.google.com/pending",
        evidence_id: "EV-2", similarity: 0.9 },
    ]);
    if (target.includes("/rpc/traverse_entity_graph") || target.includes("/rpc/match_claims")
      || target.includes("/rest/v1/claims?")) return Response.json([]);
    if (target.includes("/rest/v1/scraped_content")) {
      return Response.json(target.includes("select=id") ? [{ id: "stored" }] : []);
    }
    if (target.includes("/rpc/prototype_create_graph") && graphFails) return new Response("Graph unavailable", { status: 500 });
    if (target.includes("/rpc/prototype_create_graph") || target.includes("/rest/v1/prototype_claim_graphs")) return new Response(null, { status: 204 });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    let acked = false;
    await worker.queue({ messages: [{ body: { submissionId: claimId }, attempts: 1, ack: () => { acked = true; }, retry: () => assert.fail("unexpected retry") }] }, {
      SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test",
      FIRECRAWL_API_KEY: "test", GEMINI_API_KEY: "test",
    }, { waitUntil: (promise) => background.push(promise) });
    await Promise.all(background);
    assert.equal(acked, true);
    const search = calls.find((call) => call.target.endsWith("/v2/search"));
    const query = JSON.parse(search.init.body).query;
    assert.match(query, /"Spinach"/);
    assert.match(query, /fatigue/);
    assert.doesNotMatch(query, /Feel your best/);
    const searches = calls.filter((call) => call.target.endsWith("/v2/search")).map((call) => JSON.parse(call.init.body).query);
    assert.equal(searches.length, generalFails ? 1 : 5);
    for (const call of calls.filter((entry) => entry.target.endsWith("/v2/search"))) {
      const body = JSON.parse(call.init.body);
      assert.equal(body.limit, 10);
      assert.equal(body.scrapeOptions, undefined);
    }
    if (!generalFails) assert.ok(searches.some((query) => query.includes("plant nutrition") && query.includes("Spinach")));
    assert.ok(calls.findIndex((call) => call.target.endsWith("/v2/scrape")) < calls.indexOf(search));
    assert.equal(JSON.parse(calls.find((call) => call.target.endsWith("/v2/scrape")).init.body).url, "https://balanceofnature.com/products/fruits-veggies");
    const completion = calls.filter((call) => call.target.includes("/rest/v1/claim_submissions") && call.init.method === "PATCH").map((call) => JSON.parse(call.init.body)).find((body) => body.status === "completed");
    assert.equal(completion.dual_track.marketing_context, "Packed afternoons at work");
    assert.ok(completion.supporting_study.indexOf("Spinach trial") < completion.supporting_study.indexOf("General review"));
    assert.match(completion.supporting_study, /Tested ingredients: Spinach\nDose: 500 mg\nForm \/ Preparation: freeze-dried whole powder\nAdministration route: Not reported\nStudy design: Human randomized controlled trial\nStudy type: human\nSample size: 40/);
    const expectedCopy = rejectCopy ? "Make ingredients of fruit and vegetable supplements part of your daily routine." : "Try ingredients of fruit and vegetable supplements for your routine.";
    assert.equal(completion.dual_track.path_c.copy, expectedCopy);
    assert.equal(completion.dual_track.path_c.claim_type, "General Wellness / Puffery");
    assert.equal(completion.dual_track.path_c.path, "C");
    assert.equal(completion.dual_track.path_c_status, "available");
    assert.equal(completion.dual_track.path_c_alternatives.length, 2);
    if (refill) {
      assert.equal(writerCalls, 1);
      const html = renderToStaticMarkup(React.createElement(ReviewPackageForm, { ...cartProps, selectedSubmissionClaims: [completion.dual_track.path_c.copy], submissionId: claimId, track: completion.dual_track, product: "Fruits & Veggies", headers: async () => ({}) }));
      assert.match(html, /1 selected/);
    }
    assert.equal(auditAttempts, retryHeadline ? 2 : 1);
    assert.equal(completion.dual_track.path_a.copy, "Feel your best every day");
    assert.equal(completion.dual_track.path_a.claim_type, "General Wellness / Puffery");
    assert.equal(completion.dual_track.path_a.path, "C");
    assert.equal(completion.topic_title, "Everyday Vitality");
    assert.equal(completion.dual_track.path_a_title, "Everyday Vitality");
    assert.equal(completion.dual_track.selected_track, selectedTrack);
    assert.equal(completion.dual_track.general_search_status, generalFails ? "failed" : "completed");
    assert.ok(completion.dual_track.general_sources.length <= 3);
    assert.ok(parseStudySources(completion.supporting_study, null).length <= 3);
    for (const reference of completion.dual_track.market_references ?? []) {
      assert.ok(reference.examples.length <= 3);
      assert.ok(reference.examples.every((example) => !/quizlet|flashcards/i.test(`${example.url} ${example.title}`)));
    }
    if (generalFails) assert.match(completion.ai_evaluation, /General nutrition study search failed/);
    if (graphFails) assert.match(completion.ai_evaluation, /Evidence chain generation failed/);
    const graphWrite = calls.findIndex((call) => call.target.includes("/rpc/prototype_create_graph"));
    const auditCall = calls.findIndex((call) => call.target.includes(":generateContent") && JSON.parse(call.init.body).contents[0].parts[0].text.startsWith("You are a senior dietary"));
    assert.ok(graphWrite < auditCall);
    const auditPrompt = JSON.parse(calls[auditCall].init.body).contents[0].parts[0].text;
    assert.match(auditPrompt, /Evidence graph and gap analysis/);
    assert.match(auditPrompt, /title summarizing the central subject of the Path A draft/);
    assert.match(auditPrompt, /headline, fewer than 25 words/);
    assert.match(auditPrompt, /Never put meta-commentary, limitations, legal warnings, or disclaimers in the headline/);
    assert.match(auditPrompt, /500 mg/);
    if (graphFails) assert.match(auditPrompt, /Graph generation failed/);
    if (!generalFails) assert.ok(completion.dual_track.general_sources.length > 0);
    const graph = JSON.parse(calls.find((call) => call.target.includes("/rpc/prototype_create_graph")).init.body);
    assert.equal(graph.p_nodes.find((node) => node.node_type === "MarketingClaim").label, "Feel your best every day");
    const trial = graph.p_nodes.find((node) => node.label === "Spinach trial");
    assert.ok(graph.p_nodes.some((node) => node.label === "Approved R&D" && node.source_url === "https://drive.google.com/approved"));
    assert.ok(!graph.p_nodes.some((node) => node.label === "Pending R&D"));
    assert.equal(trial.properties.sample_size, "40");
    assert.equal(trial.properties.dose, "500 mg");
    assert.equal(trial.properties.form, "freeze-dried whole powder");
    assert.ok(graph.p_edges.some((edge) => edge.source_id === trial.id && edge.relation_type === "TESTED_INGREDIENT"));
    assert.ok(graph.p_edges.some((edge) => edge.source_id === trial.id && edge.relation_type === "MEASURED_OUTCOME"));
    assert.doesNotMatch(graphWarnings(graph.p_nodes, graph.p_edges).join("\n"), /chain is incomplete/);
    assert.ok(graph.p_edges.every((edge) => !edge.review_status));
  } finally { global.fetch = originalFetch; }
});

test("ingredient search drops invented choices and tops up from the label", async () => {
  const originalFetch = global.fetch;
  const names = ["Spinach", "Kale", "Broccoli", "Tomato", "Grape", "Blueberry"];
  let selected = ["Ginger"];
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/v2/scrape")) return Response.json({ data: { markdown: "![Supplement Facts](https://balanceofnature.com/facts.jpg)" } });
    if (target === "https://balanceofnature.com/facts.jpg") return new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
    const parts = JSON.parse(init.body).contents[0].parts;
    const result = parts.some((part) => part.inlineData)
      ? { panels: [{ image_index: 0, name: "Panel", serving_size: null, blend_total: null, proprietary_blend: null, form: null, ingredients: names.map((name) => ({ name, form: null, dose: null })) }] }
      : { ingredients: selected, outcomes: ["fatigue"] };
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
  };
  try {
    const topped = await prepareClaimResearch({ FIRECRAWL_API_KEY: "test", GEMINI_API_KEY: "test" }, "Supports energy", "Fruits & Veggies");
    assert.ok(!topped.ingredients.includes("Ginger"));
    assert.deepEqual(topped.ingredients, names.slice(0, 5));
    selected = [...names.slice(0, 4), "spinach"];
    const deduped = await prepareClaimResearch({ FIRECRAWL_API_KEY: "test", GEMINI_API_KEY: "test" }, "Supports energy", "Fruits & Veggies");
    assert.equal(new Set(deduped.ingredients).size, deduped.ingredients.length);
    assert.ok(deduped.ingredients.length >= 5);
    selected = names.slice(0, 5);
    const plan = await prepareClaimResearch({ FIRECRAWL_API_KEY: "test", GEMINI_API_KEY: "test" }, "Supports energy", "Fruits & Veggies");
    assert.deepEqual(plan.ingredients, selected);
  } finally { global.fetch = originalFetch; }
});

for (const [product, names, other, amount] of [
  ["Fruits", ["Aloe Vera", "Apple", "Banana", "Wild Blueberry", "Sweet Cherry", "Cranberry", "Grape", "Grapefruit", "Lemon", "Mango", "Orange", "Papaya", "Pineapple", "Raspberry", "Strawberry", "Tomato"], "Spinach", "2,011 mg"],
  ["Veggies", ["Broccoli", "Red Cabbage", "Carrot", "Cauliflower", "Cayenne Pepper", "Celery", "Garlic", "Kale", "Red Onion", "Shiitake Mushroom", "Soybean", "Spinach", "Sweet Potato", "Wheatgrass", "Zucchini"], "Wild Blueberry", "2,010 mg"],
]) test(`${product} uses only its official bottle panel and fails closed on mixed or incomplete extraction`, async () => {
  const originalFetch = global.fetch;
  const calls = [];
  let mode = "separate";
  const category = product === "Fruits" ? "fruits" : "vegetables";
  const label = (name) => ({ name, form: null, dose: null });
  const productUrl = `https://balanceofnature.com/products/${product.toLowerCase()}`;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ target, init });
    if (target.includes("/v2/scrape")) return Response.json({ data: { markdown:
      `![Supplement Facts](https://balanceofnature.com/${product}.jpg)\n![Supplement Facts](https://balanceofnature.com/other.jpg)\n${mode === "missing" ? "The ingredient list is unavailable." : `The ${names.length} ingredients of whole ${category} in the Balance of Nature ${product} supplement are ${names.map((name) => `${name} (fruit and seeds)`).join(", ")}.`}` } });
    if (target.endsWith(".jpg")) return new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
    const parts = JSON.parse(init.body).contents[0].parts;
    const result = parts.some((part) => part.inlineData)
      ? { panels: [
        { image_index: 0, name: product, serving_size: "3 capsules", blend_total: amount, proprietary_blend: true, form: "powder",
          ingredients: (mode === "incomplete" ? names.slice(0, -1) : mode === "mixed" ? [...names, other] : names).map(label) },
        { image_index: 1, name: "Other bottle", serving_size: "3 capsules", blend_total: "1 g", proprietary_blend: true, form: "powder", ingredients: [label(other)] },
      ] }
      : { ingredients: names.slice(0, 5), outcomes: ["fatigue"] };
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
  };
  try {
    const env = { FIRECRAWL_API_KEY: "test", GEMINI_API_KEY: "test" };
    const plan = await prepareClaimResearch(env, "Supports vitality", product);
    assert.equal(JSON.parse(calls.find((call) => call.target.includes("/v2/scrape")).init.body).url, productUrl);
    assert.deepEqual(plan.imageUrls, [`https://balanceofnature.com/${product}.jpg`]);
    assert.deepEqual(plan.panels.flatMap((panel) => panel.ingredients.map((item) => item.name)), names);
    assert.deepEqual(plan.ingredients, names.slice(0, 5));
    assert.deepEqual(summarizeLabelFacts(plan.panels), { ingredient_count: names.length, combined_blend_mg: Number(amount.replace(/[^\d]/g, "")), serving_size: "3 capsules" });
    const input = graphInput();
    input.product = product;
    input.panels = plan.panels;
    input.labelIngredientsOnly = true;
    input.studies[0].ingredients = [names[0], other];
    const graph = buildPrototypeGraph(input);
    assert.ok(graph.nodes.some((node) => node.node_type === "Ingredient" && node.label === names[0]));
    assert.ok(!graph.nodes.some((node) => node.node_type === "Ingredient" && node.label === other));
    assert.equal(graph.edges.filter((edge) => edge.relation_type === "HAS_LABEL_INGREDIENT").length, names.length);
    mode = "mixed";
    await assert.rejects(prepareClaimResearch(env, "Supports vitality", product), /do not match/);
    mode = "incomplete";
    await assert.rejects(prepareClaimResearch(env, "Supports vitality", product), /incomplete/);
    mode = "missing";
    await assert.rejects(prepareClaimResearch(env, "Supports vitality", product), /ingredient list could not be verified/);
  } finally { global.fetch = originalFetch; }
});

test("Fruits accepts the public image's three blends and flags the Tart Cherry page discrepancy", async () => {
  const originalFetch = global.fetch;
  const names = ["Aloe Vera", "Apple", "Banana", "Wild Blueberry", "Sweet Cherry", "Cranberry", "Grape", "Grapefruit", "Lemon", "Mango", "Orange", "Papaya", "Pineapple", "Raspberry", "Strawberry", "Tomato"];
  const blends = [
    { name: "Maintain Blend", blend_total: "731 mg", ingredients: ["Tomato", "Banana", "Papaya", "Apple", "Grape", "Wild Blueberry", "Strawberry", "Aloe Vera"] },
    { name: "Fend Blend", blend_total: "719 mg", ingredients: ["Orange", "Tart Cherry", "Cranberry", "Wild Blueberry", "Grape", "Apple", "Grapefruit", "Aloe Vera"] },
    { name: "Refresh Blend", blend_total: "561 mg", ingredients: ["Raspberry", "Pineapple", "Mango", "Sweet Cherry", "Lemon", "Aloe Vera"] },
  ];
  let mode = "valid";
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/v2/scrape")) return Response.json({ data: { markdown:
      `![Supplement Facts](https://balanceofnature.com/fruits.jpg)\n![Supplement Facts](https://balanceofnature.com/second.jpg)\nThe 16 ingredients of whole fruits in the Balance of Nature Fruits supplement are ${names.join(", ")}.` } });
    if (target.endsWith(".jpg")) return new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
    const parts = JSON.parse(init.body).contents[0].parts;
    const result = parts.some((part) => part.inlineData)
      ? { panels: (mode === "incomplete" ? blends.slice(0, 2) : blends).map((blend, index) => ({
        image_index: mode === "split-images" && index > 0 ? 1 : 0, name: blend.name, blend_total: blend.blend_total, serving_size: "3 capsules", proprietary_blend: true, form: "powder",
        ingredients: [...blend.ingredients, ...(mode === "mixed" && index === 0 ? ["Spinach"] : [])].map((name) => ({ name, form: null, dose: null })),
      })) }
      : { ingredients: ["Tomato", "Banana", "Papaya", "Tart Cherry", "Grape"], outcomes: ["vitality"] };
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
  };
  try {
    const env = { FIRECRAWL_API_KEY: "test", GEMINI_API_KEY: "test" };
    const plan = await prepareClaimResearch(env, "Supports vitality", "Fruits");
    assert.equal(plan.panels.length, 3);
    assert.deepEqual(summarizeLabelFacts(plan.panels), { ingredient_count: null, combined_blend_mg: 2011, serving_size: "3 capsules" });
    assert.ok(plan.panels.some((panel) => panel.ingredients.some((item) => item.name === "Tart Cherry")));
    assert.match(plan.panels[0].verification_warning, /omits Tart Cherry/);
    const input = graphInput();
    input.product = "Fruits";
    input.panels = plan.panels;
    input.labelIngredientsOnly = true;
    const graph = buildPrototypeGraph(input);
    assert.match(graphWarnings(graph.nodes, graph.edges).join("\n"), /omits Tart Cherry/);
    assert.ok(graph.nodes.some((node) => node.node_type === "Ingredient" && node.label === "Tart Cherry"));
    mode = "mixed";
    await assert.rejects(prepareClaimResearch(env, "Supports vitality", "Fruits"), /do not match/);
    mode = "incomplete";
    await assert.rejects(prepareClaimResearch(env, "Supports vitality", "Fruits"), /incomplete/);
    mode = "split-images";
    await assert.rejects(prepareClaimResearch(env, "Supports vitality", "Fruits"), /incomplete/);
  } finally { global.fetch = originalFetch; }
});

for (const [product, names, other] of [
  ["Fruits", ["Apple", "Banana", "Wild Blueberry", "Grape", "Tomato", "Papaya"], "Spinach"],
  ["Veggies", ["Broccoli", "Spinach", "Garlic", "Kale", "Carrot", "Celery"], "Wild Blueberry"],
]) test(`${product} audit scopes both searches, graph and Path C facts to that bottle`, async () => {
  const originalFetch = global.fetch;
  const calls = [];
  const claimId = "11111111-1111-4111-8111-111111111111";
  const category = product === "Fruits" ? "fruits" : "vegetables";
  const panel = (name, image_index, ingredients) => ({
    image_index, name, serving_size: "3 capsules", blend_total: "2 g", proprietary_blend: true, form: "powder",
    ingredients: ingredients.map((ingredient) => ({ name: ingredient, form: null, dose: null })),
  });
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ target, init });
    if (target.includes("/rest/v1/claim_submissions") && init.method === "PATCH") return Response.json(JSON.parse(init.body).status === "processing"
      ? [{ id: claimId, proposed_claim: "Supports vitality", product }] : [{ id: claimId }]);
    if (target === "https://api.firecrawl.dev/v2/scrape") return Response.json({ data: { markdown:
      `![Supplement Facts](https://balanceofnature.com/selected.jpg)\n![Supplement Facts](https://balanceofnature.com/other.jpg)\nThe ${names.length} ingredients of whole ${category} in the Balance of Nature ${product} supplement are ${names.join(", ")}.` } });
    if (target.endsWith(".jpg")) return new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
    if (target.includes("batchEmbedContents")) {
      const request = JSON.parse(init.body);
      return Response.json({ embeddings: request.requests.map((item) => ({ values: Array(item.outputDimensionality).fill(1) })) });
    }
    if (target.includes(":generateContent")) {
      const parts = JSON.parse(init.body).contents[0].parts;
      const prompt = parts[0].text;
      let result;
      if (parts.some((part) => part.inlineData)) result = { panels: [panel(product, 0, names), panel("Other bottle", 1, [other])] };
      else if (prompt.startsWith("Select the 5 or 6")) result = { ingredients: names.slice(0, 5), outcomes: ["fatigue"] };
      else if (prompt.startsWith("Extract candidate graph facts")) {
        const studies = JSON.parse(prompt.split("\nStudies: ")[1]);
        result = { claim_outcomes: ["fatigue"], claim_population: null, studies: studies.map((study) => ({
          index: study.index, design: "Human randomized trial", study_kind: "human", sample_size: "30", year: null,
          population: "adults", dose: "100 mg", form: null, material_kind: "whole_food",
          ingredients: [names[0], other], outcomes: ["fatigue"],
        })) };
      } else if (prompt.startsWith("Screen Path C headline candidates")) {
        const candidates = JSON.parse(prompt.split("\nCandidates: ")[1]);
        result = { accepted: candidates.map((copy) => !copy.includes("Whole-food")) };
      } else if (prompt.startsWith("You are a senior dietary")) result = {
        topic_title: "Vitality", ai_evaluation: "Review the label and evidence.",
        dual_track: { path_a: { copy: "Supports vitality", why: "Check dose" }, path_c: { copy: "Whole-food nutrition", why: "Check the label" } },
      };
      else if (prompt.startsWith("You are an advertising copywriter")) result = { options: [
        { copy: "Drink in the day.", why: "Copy." },
        { copy: `Add ${product === "Fruits" ? "fruit-powder" : "vegetable-powder"} supplements with ${names[5]} to your daily routine.`, why: "Label facts." },
      ] };
      else if (prompt.startsWith("Repair only these failed")) result = { options: [] };
      else throw new Error(`Unexpected Gemini prompt: ${prompt.slice(0, 60)}`);
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
    }
    if (target === "https://api.firecrawl.dev/v2/search") return Response.json({ data: { web: [{
      url: "https://pubmed.ncbi.nlm.nih.gov/1/", title: "Mixed ingredient trial", markdown: `## Abstract\n${"Human randomized trial for fatigue. ".repeat(20)}`,
    }] } });
    if ((target.includes("/rpc/match_scraped_content") || target.includes("/rpc/match_study_chunks_light")) || target.includes("/rpc/traverse_entity_graph") || target.includes("/rpc/match_claims")
      || target.includes("/rest/v1/claims?")) return Response.json([]);
    if (target.includes("/rest/v1/scraped_content")) return Response.json(target.includes("select=id") ? [{ id: "stored" }] : []);
    if (target.includes("/rpc/prototype_create_graph") || target.includes("/rest/v1/prototype_claim_graphs")) return new Response(null, { status: 204 });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const background = [];
    await worker.queue({ messages: [{ body: { submissionId: claimId }, attempts: 1, ack() {}, retry: () => assert.fail("unexpected retry") }] }, {
      SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test", FIRECRAWL_API_KEY: "test", GEMINI_API_KEY: "test",
    }, { waitUntil: (promise) => background.push(promise) });
    await Promise.all(background);
    const searches = calls.filter((call) => call.target.endsWith("/v2/search")).map((call) => JSON.parse(call.init.body));
    assert.equal(searches.length, 5);
    assert.ok(searches.filter((search) => search.categories?.includes("research"))
      .every(({ query }) => query.includes(names[0]) && !query.includes(other)));
    const graph = JSON.parse(calls.find((call) => call.target.includes("/rpc/prototype_create_graph")).init.body);
    assert.equal(graph.p_nodes.find((node) => node.node_type === "Product").label, product);
    assert.ok(!graph.p_nodes.some((node) => node.node_type === "Ingredient" && node.label === other));
    assert.deepEqual(graph.p_label.image_urls, ["https://balanceofnature.com/selected.jpg"]);
    const prompt = JSON.parse(calls.find((call) => call.target.includes(":generateContent")
      && JSON.parse(call.init.body).contents[0].parts[0].text.startsWith("You are a senior dietary")).init.body).contents[0].parts[0].text;
    const labelSection = prompt.split("Unverified official label extraction: ")[1].split("\nComputed unverified label summary:")[0];
    assert.match(labelSection, new RegExp(names[0]));
    assert.ok(!labelSection.includes(other));
    const completion = calls.filter((call) => call.target.includes("/rest/v1/claim_submissions") && call.init.method === "PATCH")
      .map((call) => JSON.parse(call.init.body)).find((body) => body.status === "completed");
    const copyPrompt = JSON.parse(calls.find((call) => call.target.includes(":generateContent")
      && JSON.parse(call.init.body).contents[0].parts[0].text.startsWith("You are an advertising copywriter")).init.body).contents[0].parts[0].text;
    assert.ok(copyPrompt.includes(names[5]));
    assert.ok(!copyPrompt.includes(other));
    assert.match(copyPrompt, /synthetic capsule shell/);
    assert.equal(completion.dual_track.path_c.copy, `Add ${product === "Fruits" ? "fruit-powder" : "vegetable-powder"} supplements with ${names[5]} to your daily routine.`);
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
  const graphs = [];
  const background = [];
  const studies = [{ title: "Dossier study", sourceUrl: "https://example.test/study", evidenceId: null, content: "Ginger improved comfort." }];
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({
      email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] },
    });
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/rest/v1/claim_submissions")) return Response.json([{
      proposed_claim: "Ginger for the pantry",
      dual_track: { path_c: { copy: "Ginger for the pantry", why: "Verify label." },
        path_a: { copy: "Supports comfort", why: "Check dose." }, selected_track: "path_c",
        general_sources: [], general_search_status: "completed" },
      supporting_study: "Study: Dossier study\nSource: https://example.test/study\nStudy design: Human RCT\nTested ingredients: gingers\nMeasured outcomes: comfort\n\nStudy: Second study\nSource: https://example.test/second\n\nStudy: Missing study\nSource: https://example.test/missing\nStudy design: Human RCT\nTested ingredients: Ginger\nMeasured outcomes: comfort",
      ai_evaluation: "- **Clinical Outcomes:** improved comfort",
    }]);
    if (target.includes("/rest/v1/prototype_claim_graphs")) {
      if (init.method === "POST") { writes.push(JSON.parse(init.body)); return new Response(null, { status: 204 }); }
      return Response.json([{ study_sources: studies }]);
    }
    if (target.includes("/rest/v1/scraped_content")) return Response.json([
      { url: "https://example.test/second", drive_url: null, evidence_id: null, content: "Ginger improved comfort in the trial.", source_type: "web_scrape", approval_status: "approved" },
      { url: "https://example.test/missing", drive_url: null, evidence_id: null, content: "Unapproved content", source_type: "rd_study", approval_status: "pending" },
    ]);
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
        }] } : { claim_outcomes: ["comfort"], claim_population: null, studies: [0, 1, 2].map((index) => ({
          index, design: null, study_kind: "unknown", sample_size: null, year: null, population: null,
          dose: null, form: null, material_kind: "unknown", ingredients: ["Ginger"], outcomes: ["comfort"],
        })) };
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
    }
    if (target.includes("/rpc/prototype_create_graph")) {
      graphs.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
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
    assert.ok(prompts.some((prompt) => prompt.includes("Ginger improved comfort in the trial.") && prompt.includes("Clinical Outcomes")));
    const graph = graphs[0];
    assert.equal(graph.p_nodes.find((node) => node.node_type === "MarketingClaim").label, "Supports comfort");
    const second = graph.p_nodes.find((node) => node.source_url === "https://example.test/second");
    const dossier = graph.p_nodes.find((node) => node.source_url === "https://example.test/study");
    const missing = graph.p_nodes.find((node) => node.source_url === "https://example.test/missing");
    assert.equal(dossier.properties.study_kind, "human");
    assert.equal(graph.p_edges.filter((edge) => edge.source_id === dossier.id && edge.relation_type === "TESTED_INGREDIENT").length, 1);
    assert.equal(graph.p_edges.filter((edge) => edge.source_id === second.id && ["MEASURED_OUTCOME", "TESTED_INGREDIENT"].includes(edge.relation_type)).length, 2);
    assert.equal(graph.p_edges.filter((edge) => edge.source_id === missing.id).length, 0);
  } finally { global.fetch = originalFetch; }
});

test("legacy dossier regeneration retains its cited studies even when the new search misses them", async () => {
  const originalFetch = global.fetch;
  const background = [];
  const graphs = [];
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({
      email: "r@balanceofnature.com", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] },
    });
    if (claimAccessRow(target)) return claimAccessRow(target);
    if (target.includes("/rest/v1/claim_submissions")) return Response.json([{
      proposed_claim: "Supports comfort", supporting_study: "Study: Original study\nSource: https://example.test/original",
      ai_evaluation: "Clinical Outcomes: improved comfort",
    }]);
    if (target.includes("/rest/v1/prototype_claim_graphs")) {
      return init.method === "POST" ? new Response(null, { status: 204 }) : Response.json([{ study_sources: null }]);
    }
    if (target.includes("/rest/v1/scraped_content")) return Response.json([{
      url: "https://example.test/original", drive_url: null, evidence_id: null,
      source_type: "web_scrape", approval_status: "approved", content: "Ginger improved comfort.",
    }]);
    if (target === "https://api.firecrawl.dev/v2/scrape") return Response.json({
      data: { markdown: "![Supplement Facts](https://balanceofnature.com/facts.jpg)" },
    });
    if (target === "https://balanceofnature.com/facts.jpg") return new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
    if (target.includes("generativelanguage.googleapis.com")) {
      const text = JSON.parse(init.body).contents[0].parts[0].text;
      const extraction = text.startsWith("Choose the single") ? { product: "Fiber & Spice" }
        : text.startsWith("Read the Supplement") ? { panels: [{
          image_index: 0, name: "Fiber", serving_size: null, blend_total: null, proprietary_blend: null, form: null,
          ingredients: [{ name: "Ginger", form: null, dose: null }],
        }] } : { claim_outcomes: ["comfort"], claim_population: null, studies: [{
          index: 0, design: null, study_kind: "unknown", sample_size: null, year: null, population: null,
          dose: null, form: null, material_kind: "unknown", ingredients: ["Ginger"], outcomes: ["comfort"],
        }] };
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(extraction) }] } }] });
    }
    if (target.includes("/rpc/prototype_create_graph")) {
      graphs.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const result = await handlePrototypeRequest(new Request("https://portal.test/api/prototype/graphs", {
      method: "POST", headers: { authorization: `Bearer ${oauthToken}` },
      body: JSON.stringify({ submissionId: "11111111-1111-4111-8111-111111111111" }),
    }), {
      SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
      FIRECRAWL_API_KEY: "test-firecrawl-key", GEMINI_API_KEY: "test-gemini-key",
    }, { searchStudies: async () => [], background: (work) => background.push(work) });
    assert.equal(result.status, 202);
    await Promise.all(background);
    const graph = graphs[0];
    assert.equal(graph.p_nodes.find((node) => node.node_type === "Study").source_url, "https://example.test/original");
    assert.doesNotMatch(graphWarnings(graph.p_nodes, graph.p_edges).join("\n"), /chain is incomplete/);
  } finally { global.fetch = originalFetch; }
});

test("label read failure falls back to the last saved label extraction", async () => {
  const originalFetch = global.fetch;
  const names = ["Spinach", "Kale", "Broccoli", "Tomato", "Grape", "Blueberry"];
  const savedPanel = { name: "Panel", source_image_url: "https://balanceofnature.com/facts.jpg", serving_size: "6 capsules", blend_total: "4,021 mg", proprietary_blend: true, form: null, verification_warning: "Confirm the label discrepancy.", ingredients: names.map((name) => ({ name, form: null, dose: null })) };
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/v2/scrape")) throw new Error("scrape down");
    if (target.includes("prototype_label_extractions")) {
      assert.match(target, /product_page_url=eq\./);
      return Response.json([{ image_urls: [savedPanel.source_image_url], extracted_facts: [savedPanel], extracted_at: "2026-12-01T10:00:00Z" }]);
    }
    const result = { ingredients: names.slice(0, 5), outcomes: ["fatigue"] };
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
  };
  try {
    const env = { FIRECRAWL_API_KEY: "test", GEMINI_API_KEY: "test", SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test" };
    const plan = await prepareClaimResearch(env, "Supports energy", "Fruits & Veggies");
    assert.equal(plan.label_saved_at, "2026-12-01T10:00:00Z");
    assert.equal(plan.panels[0].blend_total, "4,021 mg");
    assert.equal(plan.panels[0].verification_warning, "Confirm the label discrepancy.");
    assert.equal(summarizeLabelFacts(plan.panels).ingredient_count, null);
    assert.deepEqual(plan.ingredients, names.slice(0, 5));
  } finally { global.fetch = originalFetch; }
});

test("saved label panels render each blend and ingredient once", () => {
  const panel = (name, names) => ({ name, source_image_url: "https://x/y.png", ingredients: names.map((n) => ({ name: n })) });
  const panels = savedLabelPanels([panel("Maintain Blend", ["Tart Cherry", " tart cherry "]), panel(" maintain blend", ["Tart Cherry", "Kale"])]);
  assert.equal(panels.length, 1);
  assert.deepEqual(panels[0].ingredients.map((i) => i.name), ["Tart Cherry", "Kale"]);
});

test("channel strings accept multiple known channels including Radio", () => {
  const { parseChannels } = require("../compliance-policy.ts");
  assert.deepEqual(parseChannels("Web, Radio"), ["Web", "Radio"]);
  assert.equal(parseChannels(""), null);
  assert.equal(parseChannels("Web, Web"), null);
  assert.equal(parseChannels("Billboard"), null);
});
