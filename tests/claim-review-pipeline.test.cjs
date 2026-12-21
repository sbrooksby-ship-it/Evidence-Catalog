const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  module._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
};
require.extensions[".tsx"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  module._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, filename);
};
const { ITEM_SHEET_HEADERS, handleApprovedClaimOptions, handleClaimImport, handleClaimReview, handlePipeline, handleSheetReview, processReviewOutbox, claimOverlap } = require("../review-pipeline.ts");
const { REVIEW_HEADERS } = require("../review-package.ts");
const { DossierContent } = require("../app/components/print-dossier.tsx");
const ReviewWorkspace = require("../app/components/review-workspace.tsx").default;
const { detectProductMismatch } = require("../app/components/product-mismatch.ts");
const RecentClaimsSidebar = require("../app/components/recent-claims-sidebar.tsx").default;
const { default: SubmittedClaimsSidebar, claimProgress } = require("../app/components/submitted-claims-sidebar.tsx");
const { WorkspaceNavigation, ClaimsGuide } = require("../app/components/workspace-navigation.tsx");
const IvyPrompt = require("../app/components/ivy-prompt.tsx").default;
const ClaimProductSelect = require("../app/components/claim-product-select.tsx").default;
const { default: WorkshopClaimReview, IvyRecommendedClaim } = require("../app/components/workshop-claim-review.tsx");
const GlassEvidenceFolder = require("../app/components/glass-evidence-folder.tsx").default;
const { grassOverlapClip } = require("../app/components/grass-overlap.ts");
const { ApprovedClaimOptions } = require("../app/components/approved-claim-options.tsx");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const reviewTemplateHeaders = [
  "Claim_ID", "Submission_Date", "Submitter_Name", "Department", "Product_SKU", "Public_Label_Facts", "Channel",
  "Raw_Marketing_Input", "Path_C_Headline", "Path_C_Rationale", "Path_C_Study_1", "Path_C_Study_2", "Path_A_Headline",
  "Closest_Precedent", "Regulatory_Risk_Summary", "Study_1_Title_And_Link", "Study_1_Design_N", "Study_1_Ingredient",
  "Study_1_Dose", "Study_1_Form", "Study_1_Form_Badge", "Study_2_Title_And_Link", "Study_2_Design_N",
  "Study_2_Ingredient", "Study_2_Dose", "Study_2_Form", "Study_2_Form_Badge", "Review_Links",
];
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

test("submitted claim progress reflects each path and stage", () => {
  for (const [status, a, c] of [
    ["draft", 15, 20], ["rd_review", 35, null], ["compliance_review", 60, 50],
    ["ia_review", 85, 80], ["revisions_requested", 50, 50], ["approved", 100, 100],
    ["rejected", null, null],
  ]) {
    assert.equal(claimProgress(status, "Path A").percent, a, `${status} Path A`);
    assert.equal(claimProgress(status, "Path C").percent, c, `${status} Path C`);
  }
  assert.deepEqual(claimProgress("unknown", "Path A"), { label: "Unknown stage", percent: null });
});

test("submitted claims sidebar renders progress and locates the selected card", () => {
  const calls = [];
  const props = { claims: [{ id: "one", item_code: "CLM-3-A1", proposed_copy: "A fruit claim",
    sku: "Fruits & Veggies", status: "revisions_requested", path_type: "Path A" }],
    loading: false, error: "", isOpen: true, canLocate: true,
    onToggle: () => calls.push("toggle"), onLocate: (id) => calls.push(id), onRetry: () => calls.push("retry") };
  const html = renderToStaticMarkup(React.createElement(SubmittedClaimsSidebar, props));
  for (const text of ["My Submitted Claims", "CLM-3-A1", "A fruit claim", "Fruits &amp; Veggies", "Revisions Requested",
    'aria-valuenow="50"', "50%", "is-revision"]) assert.ok(html.includes(text), text);
  const buttons = [];
  const visit = (node) => {
    if (!React.isValidElement(node)) return;
    if (node.type === "button") buttons.push(node);
    React.Children.forEach(node.props.children, visit);
  };
  visit(SubmittedClaimsSidebar(props));
  buttons.forEach((button) => button.props.onClick());
  assert.deepEqual(calls, ["toggle", "one"]);
  const collapsed = renderToStaticMarkup(React.createElement(SubmittedClaimsSidebar, { ...props, isOpen: false }));
  assert.match(collapsed, /aria-expanded="false"/);
  const failed = renderToStaticMarkup(React.createElement(SubmittedClaimsSidebar, { ...props, error: "Could not load claims." }));
  assert.match(failed, /role="alert"/);
  assert.doesNotMatch(failed, /CLM-3-A1/);
});

test("workspace navigation exposes the current section and switches each view", () => {
  const selected = [];
  const props = { active: "workshop", onChange: (tab) => selected.push(tab) };
  const html = renderToStaticMarkup(React.createElement(WorkspaceNavigation, props));
  assert.match(html, /aria-current="page"[^>]*>Workshop/);
  assert.ok(html.includes("Review and Submit") && html.includes("Claim Education"));
  assert.doesNotMatch(html, /Recent Claims/i);
  React.Children.forEach(WorkspaceNavigation(props).props.children, (button) => button.props.onClick());
  assert.deepEqual(selected, ["workshop", "dossier", "guide"]);
  const dossier = renderToStaticMarkup(React.createElement(WorkspaceNavigation, { ...props, active: "dossier" }));
  assert.match(dossier, /aria-current="page"[^>]*>Review and Submit/);
  assert.match(dossier, />Claim Education</);
});

test("claim education explains routing and label and supplement safeguards", () => {
  const html = renderToStaticMarkup(React.createElement(ClaimsGuide));
  assert.match(html, /<h2[^>]*>Claim Education<\/h2>/);
  for (const text of ["Academic Studies → Compliance → IA", "Compliance → IA", "10% to less than 20%", "20% or more",
    "0 g added sugars", "101.60(c)(2)", "Structure/function", "Disease claims", "not exhaustive",
    "DSHEA disclaimer", "proprietary blends", "Guiltless Snacks", "21 CFR Part 101",
    "Drafts are created by claim", "IA is the final approval and lock step",
    "top three highest-scoring matched clinical studies", "top three authoritative sources",
    "up to three non-academic brand or product examples", "Market references are not shown on Path A cards",
    "Unrecognized domains receive no default authoritative score"]) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /src="\/images\/fruits-veggies\.png"/);
  assert.match(html, /src="\/images\/guiltless-snacks\.png"/);
  assert.match(html, /fd-guide-flow-row.*Path A.*Academic Studies.*Compliance.*IA Lock/s);
  assert.match(html, /fd-guide-product-badge is-food.*21 CFR Part 101 · Conventional Food/s);
  assert.match(html, /Path A<\/b> → Academic Studies/);
  assert.match(html, /Path C<\/b> → Compliance/);
  assert.match(html, /Path A starts with Academic Studies; Path C starts with Compliance\./);
});

test("workshop product dropdown restores the previous order and keeps individual bottles selectable", () => {
  const changes = [];
  const props = { value: "Fruits & Veggies", disabled: false, onChange: (product) => changes.push(product) };
  const html = renderToStaticMarkup(React.createElement(ClaimProductSelect, props));
  assert.match(html, /Fruits &amp; Veggies \(Set\)/);
  assert.deepEqual([...html.matchAll(/<option value="([^"]+)"/g)].map((match) => match[1]), [
    "Whole Health System", "Fruits &amp; Veggies", "Fiber &amp; Spice", "Guiltless Snacks", "Fruits", "Veggies",
  ]);
  const select = React.Children.toArray(ClaimProductSelect(props).props.children).find((child) => child.type === "select");
  select.props.onChange({ target: { value: "Fruits" } });
  select.props.onChange({ target: { value: "Guiltless Snacks" } });
  assert.deepEqual(changes, ["Fruits", "Guiltless Snacks"]);
  assert.match(renderToStaticMarkup(React.createElement(ClaimProductSelect, { ...props, disabled: true })), /<select[^>]*disabled/);
});

test("Ivy recommendation identifies its handoff and passes the chosen claim", () => {
  const chosen = [];
  const props = { claim: "A fruit claim", selected: false, onUse: (claim) => chosen.push(claim) };
  assert.match(renderToStaticMarkup(React.createElement(IvyRecommendedClaim, props)), /Use this claim ↓/);
  const button = React.Children.toArray(IvyRecommendedClaim(props).props.children).find((child) => child.type === "button");
  button.props.onClick();
  assert.deepEqual(chosen, ["A fruit claim"]);
  const selected = renderToStaticMarkup(React.createElement(IvyRecommendedClaim, { ...props, selected: true }));
  assert.match(selected, /aria-pressed="true"/);
  assert.match(selected, /✓ Loaded below — Click Find Studies ↓/);
});

test("workshop claim review signals an Ivy draft and gates study search", () => {
  const changes = [];
  const props = { claim: "A fruit claim", ivyLoaded: true, searching: false, productSelected: true, pulse: 1,
    containerRef: null, onChange: (claim) => changes.push(claim), onBlur() {}, onFindStudies: () => changes.push("search") };
  const html = renderToStaticMarkup(React.createElement(WorkshopClaimReview, props));
  assert.match(html, /✓ Loaded from Ivy · Next step: hit Find Studies below ↓/);
  assert.match(html, /class="is-ivy-loaded"/);
  assert.equal((html.match(/class="fd-handoff-pulse"/g) || []).length, 2);
  assert.match(html, /Find Studies &amp; File Claim →/);
  assert.match(html, /Step 2: Checks label &amp; study evidence and adds this claim to Recent claims/);
  const form = WorkshopClaimReview(props);
  const [label, step] = React.Children.toArray(form.props.children);
  const field = React.Children.toArray(label.props.children).find((child) => child.props.className === "fd-handoff-field");
  const textarea = React.Children.toArray(field.props.children).find((child) => child.type === "textarea");
  textarea.props.onChange({ target: { value: "Edited claim" } });
  const buttonWrap = React.Children.toArray(step.props.children).find((child) => child.props.className === "fd-handoff-button");
  React.Children.toArray(buttonWrap.props.children).find((child) => child.type === "button").props.onClick();
  assert.deepEqual(changes, ["Edited claim", "search"]);
  const edited = renderToStaticMarkup(React.createElement(WorkshopClaimReview, { ...props, claim: "Edited claim", ivyLoaded: false }));
  assert.doesNotMatch(edited, /Loaded from Ivy|is-ivy-loaded/);
  assert.equal((edited.match(/class="fd-handoff-pulse"/g) || []).length, 1);
  for (const overrides of [{ claim: " " }, { productSelected: false }, { searching: true }]) {
    assert.match(renderToStaticMarkup(React.createElement(WorkshopClaimReview, { ...props, ...overrides })), /<button[^>]*disabled/);
  }
});

test("Workshop detects product mismatch and component-combo switches", () => {
  assert.deepEqual(detectProductMismatch("This should describe Guiltless Snacks Mango.", "Fiber & Spice"), {
    detectedProduct: "Guiltless Snacks", selectedProduct: "Fiber & Spice",
    sourceText: "This should describe Guiltless Snacks Mango.", reason: "mismatch",
  });
  assert.equal(detectProductMismatch("Use Fiber & Spice to support regularity.", "Fiber & Spice"), null);
  assert.deepEqual(detectProductMismatch("Pair Fruits & Veggies with Fiber & Spice.", "Fruits & Veggies"), {
    detectedProduct: "Whole Health System", selectedProduct: "Fruits & Veggies",
    sourceText: "Pair Fruits & Veggies with Fiber & Spice.", reason: "combo",
  });
  assert.equal(detectProductMismatch("For WHS, keep the full system context.", "Fiber & Spice")?.detectedProduct, "Whole Health System");
  assert.equal(detectProductMismatch("A Bananas snack claim for this variety.", "Fruits & Veggies")?.detectedProduct, "Guiltless Snacks");
});

test("workshop filing confirmation reflects live status and makes repeat filing explicit", () => {
  const props = { claim: "A fruit claim", ivyLoaded: false, searching: false, productSelected: true, pulse: 0,
    containerRef: null, onChange() {}, onBlur() {}, onFindStudies() {} };
  for (const [filedStatus, text] of [
    ["pending", "Queued for processing."], ["processing", "Processing label and study evidence."],
    ["completed", "Analysis complete."], ["failed", "Analysis failed. Open the claim for details."],
  ]) {
    const html = renderToStaticMarkup(React.createElement(WorkshopClaimReview, { ...props, filedStatus }));
    assert.match(html, /✓ Claim filed/);
    assert.ok(html.includes(text), filedStatus);
    assert.match(html, /File this claim again →/);
    assert.match(html, /Follow its status in Recent claims/);
  }
  const filing = renderToStaticMarkup(React.createElement(WorkshopClaimReview, { ...props, searching: true }));
  assert.match(filing, /Filing claim\.\.\./);
  assert.doesNotMatch(filing, /✓ Claim filed/);
});

test("Ivy prompt opens without sending an empty message and sends typed text on submit", async () => {
  const calls = [];
  const props = { value: "", onChange() {}, onOpen: () => calls.push("open"),
    onSend: async (prompt) => calls.push(prompt), disabled: false, messageCount: 2, buttonRef: { current: null } };
  const html = renderToStaticMarkup(React.createElement(IvyPrompt, props));
  assert.match(html, /aria-label="Open Refine with Ivy"/);
  assert.match(html, /lucide-arrow-down/);
  assert.match(html, /2 messages/);
  await IvyPrompt(props).props.onSubmit({ preventDefault() {} });
  assert.deepEqual(calls, ["open"]);
  const typed = { ...props, value: "  Refine this claim  " };
  await IvyPrompt(typed).props.onSubmit({ preventDefault() {} });
  assert.deepEqual(calls, ["open", "open", "Refine this claim"]);
  const click = IvyPrompt(props).props.onClick;
  click({ target: { closest: () => null } });
  click({ target: { closest: (selector) => selector === "input" } });
  assert.deepEqual(calls, ["open", "open", "Refine this claim", "open"]);
});

test("claim folders open without a quick-add button", () => {
  const props = { files: [{ id: "one", title: "Fruit claim", meta: "Completed", fitScore: 1 }],
    category: "Guiltless Snacks", selectedId: "", onSelect() {}, open: true, onOpenChange() {} };
  const claims = renderToStaticMarkup(React.createElement(GlassEvidenceFolder, { ...props, itemLabel: "claim" }));
  assert.match(claims, /aria-label="Close Guiltless Snacks folder"/);
  assert.match(claims, /Fruit claim/);
  assert.doesNotMatch(claims, /gf-key-add/);
  const studies = renderToStaticMarkup(React.createElement(GlassEvidenceFolder, props));
  assert.match(studies, /gf-key-add/);
});

test("grass overlap follows the card edge and disappears outside the meadow", () => {
  const layer = { left: 0, top: 680, width: 1000, height: 320 };
  assert.equal(grassOverlapClip({ left: 100, right: 700, bottom: 700 }, layer), "inset(6px 300px 296px 100px)");
  assert.equal(grassOverlapClip({ left: 100, right: 700, bottom: 500 }, layer), "inset(100%)");
  assert.equal(grassOverlapClip({ left: -20, right: 1100, bottom: 1000 }, layer), "inset(306px 0px 0px 0px)");
  assert.equal(grassOverlapClip({ left: 100, right: 700, bottom: 1100 }, layer), "inset(100%)");
});

test("recent claims sidebar shows claim details, selected or available paths, and statuses", () => {
  const claims = [
    { id: "one", topic_title: "Fruit claim", proposed_claim: "A fruit claim", product: "Guiltless Snacks", status: "completed",
      dual_track: { path_a: { copy: "A" }, path_c: { copy: "C" }, selected_track: "path_c" } },
    { id: "two", topic_title: null, proposed_claim: "Another claim", product: null, status: "processing",
      dual_track: { path_a: { copy: "A" }, path_c: { copy: "C" } } },
    { id: "three", topic_title: null, proposed_claim: "Unrouted", product: null, status: "failed",
      dual_track: { path_a: { copy: "" }, path_c: { copy: "Product label facts could not be verified." }, path_c_status: "label_unavailable" } },
  ];
  const props = { claims, loading: false, maxClaims: 10, selectedId: "one", unreadIds: new Set(["one"]), isOpen: true,
    onToggle() {}, onSelect() {}, onRemove() {} };
  const html = renderToStaticMarkup(React.createElement(RecentClaimsSidebar, props));
  for (const text of ["3/10", "A fruit claim", "Guiltless Snacks", "Selected path", "Available paths", "Path A", "Path C",
    "Product not specified", "Path not assigned", "processing", "failed", "New audit result", 'aria-current="page"', 'aria-expanded="true"']) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(!html.slice(html.indexOf("A fruit claim"), html.indexOf("Another claim")).includes("Path A"));
  assert.match(html, /aria-label="Collapse recent claims"[^>]*>.*?«/);
  const filed = renderToStaticMarkup(React.createElement(RecentClaimsSidebar, { ...props, selectedId: "main", newlyFiledId: "two" }));
  assert.match(filed, /is-newly-filed[^>]*>.*?✓ Just filed.*?Another claim.*?processing/);
  assert.doesNotMatch(filed, /aria-current="page"/);
  const closed = renderToStaticMarkup(React.createElement(RecentClaimsSidebar, { ...props, isOpen: false }));
  assert.ok(closed.includes('aria-expanded="false"') && closed.includes("Expand recent claims") && closed.includes("hidden"));
  assert.match(closed, /aria-label="Expand recent claims"[^>]*>.*?»/);
  const empty = renderToStaticMarkup(React.createElement(RecentClaimsSidebar, { ...props, claims: [] }));
  assert.ok(empty.includes("0/10") && empty.includes("No recent claims."));
  const loading = renderToStaticMarkup(React.createElement(RecentClaimsSidebar, { ...props, claims: [], loading: true }));
  assert.ok(loading.includes("Loading audit threads") && !loading.includes("No recent claims."));
});

test("recent claims sidebar controls call the corresponding handlers", () => {
  const calls = [];
  const props = { claims: [{ id: "one", topic_title: "Fruit claim", proposed_claim: "Fruit", product: "Fruits",
    status: "completed", dual_track: null }], loading: false, maxClaims: 10, selectedId: "main", unreadIds: new Set(), isOpen: true,
    onToggle: () => calls.push("toggle"), onSelect: (id) => calls.push(`select:${id}`), onRemove: (id) => calls.push(`remove:${id}`) };
  const buttons = [];
  const visit = (node) => {
    if (!React.isValidElement(node)) return;
    if (node.type === "button") buttons.push(node);
    React.Children.forEach(node.props.children, visit);
  };
  visit(RecentClaimsSidebar(props));
  for (const button of buttons) button.props.onClick();
  assert.deepEqual(calls, ["toggle", "select:one", "remove:one"]);
});

test("print dossier includes all studies and chronologically interleaved feedback", () => {
  const html = renderToStaticMarkup(React.createElement(DossierContent, { data: {
    item: { item_code: "CLM-1-A1", path_type: "Path A", proposed_copy: "Current copy", status: "rd_review" },
    package: { package_code: "PKG-1", sku: "Fruits", channel: "Web", submitter_name: "Alex", created_at: stage,
      dossier_snapshot: { claim: { supporting_study: [
        "Study: Study one\nSource: https://pubmed.ncbi.nlm.nih.gov/111/\nStudy design: Human randomized controlled trial",
        "Study: Study two\nSource: https://pubmed.ncbi.nlm.nih.gov/222/\nStudy design: Human randomized controlled trial",
        "Study: Study three\nSource: https://pubmed.ncbi.nlm.nih.gov/333/\nStudy design: Human randomized controlled trial",
        "Study: Study four\nSource: https://pubmed.ncbi.nlm.nih.gov/444/\nStudy design: Human randomized controlled trial",
      ].join("\n\n"), ai_evaluation: "Dose needs review", dual_track: { general_sources: [] } },
        retrievedStudyExcerpts: [{ title: "Unbounded excerpt", content: "Full excerpt", url: "https://nih.gov/excerpt" }],
        graph: { nodes: [{ label: "Unbounded graph study" }], edges: [] } } },
    reviews: [{ created_at: "2026-01-03T00:00:00Z", reviewer_role: "R&D", decision: "approved", reviewer_email: "rd@example.test", proposed_copy: "Current copy" },
      { created_at: "2026-01-01T00:00:00Z", reviewer_role: "R&D", decision: "revisions_requested", revised_copy: "Suggested copy", feedback_notes: "Dose issue" }],
    revisions: [{ created_at: "2026-01-02T00:00:00Z", actor_email: "alex@example.test", previous_copy: "Old copy", revised_copy: "Current copy" }],
    stages: [{ changed_at: "2026-01-02T12:00:00Z", from_status: "revisions_requested", to_status: "rd_review" }],
  } }));
  for (const text of ["PKG-1", "CLM-1-A1", "Fruits", "Web", "Path A", "Alex", stage, "Study one", "Study two", "Study three", "Suggested copy", "Dose issue"]) assert.ok(html.includes(text), text);
  assert.ok(html.includes("Study four"));
  assert.doesNotMatch(html, /Unbounded excerpt|Unbounded graph study/);
  assert.ok(html.indexOf("revisions requested") < html.indexOf("resubmitted"));
  assert.ok(html.indexOf("resubmitted") < html.indexOf("approved"));
  assert.ok(html.indexOf("resubmitted") < html.indexOf("revisions requested → rd review"));
  assert.ok(html.indexOf("revisions requested → rd review") < html.indexOf("approved"));
});

test("review workspace renders saved evidence, label facts, screening and role-gated actions", () => {
  const detail = {
    item: { ...item, path_type: "Path A", assigned_team: "R&D", proposed_copy: "Supports comfort", status: "rd_review" },
    package: { package_code: "PKG-1", sku: "Fruits", channel: "Web", department: "Marketing", submitter_name: "Alex",
      original_marketing_input: "Comfort after exercise", created_at: stage, dossier_snapshot: {
        claim_intent_summary: "The submitter wants comfort after exercise.", claim_intent_source: "ivy_conversation",
        claim: { ai_evaluation: "- **Substantiation Risk:** High\n- **Study design:** Human RCT",
          dual_track: {
            marketing_context: "I want to describe comfort after an intense workout.",
            market_references: [{ copy: "Supports comfort", examples: [{ url: "https://example.test/market-a", title: "Market reference", snippet: "" }] }],
          },
          supporting_study: "Study: Apple trial\nSource: https://example.test/trial\nStudy design: Human RCT\nSample size: 40\nTested ingredients: Apple\nDose: 100 mg\nForm / Preparation: powder" },
        screening: [{ copy: "Supports comfort", path: "A", verdict: "related", explanation: "Check dose." }],
        graph: { nodes: [], edges: [], labels: [{ image_urls: ["https://example.test/label"], extracted_facts: [
          { name: "Maintain Blend", blend_total: "731 mg", serving_size: "3 capsules", proprietary_blend: true, ingredients: [{ name: "Apple" }] },
        ] }] },
      } },
    reviews: [], revisions: [], stages: [{ changed_at: stage, from_status: "draft", to_status: "rd_review" }],
    siblings: [item], canResubmit: false,
  };
  const props = { data: detail, onBack() {}, onSibling() {} };
  const readonly = renderToStaticMarkup(React.createElement(ReviewWorkspace, props));
  assert.match(readonly, /SUBMITTER&#x27;S CLAIM INTENT · AI SUMMARY/);
  assert.match(readonly, /The submitter wants comfort after exercise\./);
  assert.match(readonly, /Original description to Ivy.*I want to describe comfort after an intense workout\./);
  assert.match(readonly, /Original submission theme.*Comfort after exercise/);
  assert.doesNotMatch(readonly, /Similar market wording|Market references only/);
  const printable = renderToStaticMarkup(React.createElement(DossierContent, { data: detail }));
  assert.match(printable, /claim intent \(AI summary\).*The submitter wants comfort after exercise\./i);
  assert.match(printable, /Original description to Ivy.*intense workout/);
  assert.doesNotMatch(printable, /Market references only/);
  assert.match(readonly, /<dt>Division<\/dt><dd>Marketing<\/dd>/);
  assert.doesNotMatch(readonly, /<dt>Department<\/dt>/);
  for (const value of ["Apple trial", "100 mg", "Human RCT", "Maintain Blend", "731 mg", "Check dose.", "Flag", "draft → rd review", "No action is available"]) assert.ok(readonly.includes(value), value);
  assert.ok(!readonly.includes("Approve &amp; Send"));
  const reviewer = renderToStaticMarkup(React.createElement(ReviewWorkspace, { ...props, onDecision() {} }));
  assert.ok(reviewer.includes("Approve &amp; Send to Compliance"));
  assert.ok(reviewer.includes("Supports comfort"));
  assert.ok(reviewer.includes("Request revisions"));
});

test("review workspace does not mistake original screening for a revised claim assessment", () => {
  const data = {
    item: { ...item, path_type: "Path A", proposed_copy: "Revised claim", status: "revisions_requested" },
    package: { package_code: "PKG-1", sku: "Fruits", channel: "Web", department: "Marketing", submitter_name: "Alex",
      original_marketing_input: "", created_at: stage, dossier_snapshot: { screening: [{ path: "A", copy: "Original claim", verdict: "related", explanation: "Original rationale" }] } },
    reviews: [], revisions: [{ created_at: stage, previous_copy: "Original claim", revised_copy: "Revised claim" }], stages: [], siblings: [], canResubmit: true,
  };
  const html = renderToStaticMarkup(React.createElement(ReviewWorkspace, { data, onBack() {}, onSibling() {}, onResubmit() {} }));
  assert.match(html, /CLAIM INTENT · AI SUMMARY<\/span><p>Not available\./);
  assert.ok(html.includes("Pre-flight screening of original copy"));
  assert.ok(html.includes("Review required"));
  assert.ok(html.includes("No matching clinical studies retrieved"));
  assert.ok(html.includes("Resubmit revision"));
});

test("review workspace prioritizes matched human RCTs above higher-scoring excerpts", () => {
  const rcts = Array.from({ length: 3 }, (_, index) =>
    `Study: Matched RCT ${index + 1}\nSource: https://pubmed.ncbi.nlm.nih.gov/${index + 1}/\nAuthoritative score: 0.20\nStudy design: Human randomized controlled trial\nStudy type: human`);
  const detail = {
    item: { ...item, path_type: "Path A", proposed_copy: "Supports comfort", status: "rd_review" },
    package: { package_code: "PKG-1", sku: "Fruits", channel: "Web", department: "Marketing", submitter_name: "Alex",
      original_marketing_input: "", created_at: stage, dossier_snapshot: {
        claim: { supporting_study: rcts.join("\n\n") },
        retrievedStudyExcerpts: [{ title: "High-scoring review", sourceUrl: "https://fda.gov/review", content: "General review only" }],
        graph: { nodes: [], edges: [], labels: [] },
      } },
    reviews: [], revisions: [], stages: [], siblings: [], canResubmit: false,
  };
  const html = renderToStaticMarkup(React.createElement(ReviewWorkspace, { data: detail, onBack() {}, onSibling() {} }));
  for (const title of ["Matched RCT 1", "Matched RCT 2", "Matched RCT 3"]) assert.ok(html.includes(title), title);
  assert.doesNotMatch(html, /<h3>High-scoring review<\/h3>/);
});

test("Path C workspace shows a compliance check and keeps Path A studies as collapsed reference", () => {
  const studies = "Study: Trial of blueberry\nURL: https://example.test/trial";
  const data = {
    item: { ...item, path_type: "Path C", proposed_copy: "A wellness blend of ingredients of fruit and vegetable supplements" },
    package: { package_code: "PKG-1", sku: "Fruits & Veggies", channel: "Web", department: "Marketing", submitter_name: "Alex",
      original_marketing_input: "", created_at: stage, dossier_snapshot: { claim: { supporting_study: studies, dual_track: {
        market_references: [{
          copy: "A wellness blend of ingredients of fruit and vegetable supplements",
          examples: [{ url: "https://example.test/market", title: "Similar market wording", snippet: "Market copy" }],
        }],
        general_sources: [
          { url: "https://ods.od.nih.gov/one", title: "General one" },
          { url: "https://nih.gov/two", title: "General two" },
          { url: "https://fda.gov/three", title: "General three" },
          { url: "https://usda.gov/four", title: "General four" },
        ],
      } }, retrievedStudyExcerpts: [{ title: "Path A excerpt", content: "x", url: "https://example.test/a" }] } },
    reviews: [], revisions: [], stages: [], siblings: [], canResubmit: false,
  };
  const html = renderToStaticMarkup(React.createElement(ReviewWorkspace, { data, onBack() {}, onSibling() {} }));
  assert.ok(html.includes("Path C Compliance &amp; Identity Check"));
  assert.ok(html.includes("Needs Redline") && html.includes("Found: wellness") && html.includes("Verified"));
  assert.ok(!html.includes("Clinical studies &amp; evidence") && !html.includes("Substantiation &amp; Scope Assessment"));
  assert.ok(html.includes("Reference Only") && html.includes("Label &amp; blend breakdown"));
  assert.match(html, /Similar market wording/);
  assert.match(html, /Market references only\. These are not studies and do not substantiate this claim\./);
  const marketCard = html.match(/<section class="rw-card rw-market-references">([\s\S]*?)<\/section>/)?.[1] ?? "";
  assert.doesNotMatch(marketCard, /Market copy/);
  const printable = renderToStaticMarkup(React.createElement(DossierContent, { data }));
  assert.match(printable, /Market references/);
  assert.match(printable, /Similar market wording/);
  for (const title of ["General one", "General two", "General three"]) assert.ok(printable.includes(title), title);
  assert.doesNotMatch(printable, /General four/);
  const noMatches = renderToStaticMarkup(React.createElement(ReviewWorkspace, {
    data: { ...data, package: { ...data.package, dossier_snapshot: { ...data.package.dossier_snapshot,
      claim: { ...data.package.dossier_snapshot.claim, dual_track: { market_references: [] } } } } },
    onBack() {}, onSibling() {},
  }));
  assert.match(noMatches, /No similar market claims were found for this wording\./);
});

test("sheet sync writes item links and a replay-safe clickable link list without creating Docs", async () => {
  const originalFetch = global.fetch;
  const a = { ...item, id: "55555555-5555-4555-8555-555555555555", item_code: "CLM-1-A1", path_type: "Path A", assigned_team: "R&D" };
  const pkg = { id: packageId, package_code: "PKG-1", source_submission_id: itemId, sku: "Fruits",
    original_marketing_input: "", dossier_snapshot: { legacy_sheet_row: Array(27).fill("value") },
    google_doc_url: null, submitter_name: "Alex", submitter_email: "alex@example.test", department: "Marketing", channel: "Web", created_at: stage };
  const jobs = [{ id: 1, kind: "package_sheet", package_id: packageId, claim_item_id: null, claim_review_id: null, attempts: 1 },
    { id: 2, kind: "item_sheet", package_id: packageId, claim_item_id: itemId, claim_review_id: null, attempts: 1 },
    { id: 3, kind: "package_sheet", package_id: packageId, claim_item_id: null, claim_review_id: null, attempts: 2 }];
  const requests = [];
  let packageAppended = false;
  global.fetch = async (url, init = {}) => {
    const target = String(url); const decoded = decodeURIComponent(target);
    requests.push({ target, init });
    if (target.includes("/rpc/claim_review_sync_jobs")) return Response.json(jobs.length ? [jobs.shift()] : []);
    if (target.includes("/review_packages?")) return Response.json([pkg]);
    if (target.includes("/claim_items?")) return Response.json(new URL(target).searchParams.has("id") ? [item] : [a, item]);
    if (target.includes("/claim_reviews?") || target.includes("/claim_review_drafts?")) return Response.json([]);
    if (target.includes("/review_sync_outbox?")) return new Response(null, { status: 204 });
    if (decoded.includes("'Review Template'!A1:AB1")) return Response.json({ values: [reviewTemplateHeaders] });
    if (decoded.includes("'Review Template'!AB2:AB")) return Response.json({});
    if (decoded.includes("'Review Template'!AB1")) return Response.json({ updatedRows: 1 });
    if (decoded.includes("'Review Template'!A2:B")) return Response.json({ values: packageAppended ? [[itemId, stage]] : [] });
    if (decoded.includes("'Review Template'!A:AB") && target.includes(":append")) {
      packageAppended = true;
      return Response.json({ updates: { updatedRows: 1, updatedRange: "'Review Template'!A2:AB2" } });
    }
    if (target.includes("fields=sheets.properties(sheetId,title,gridProperties.columnCount)")) return Response.json({ sheets: [{ properties: { title: "Review Template", sheetId: 7, gridProperties: { columnCount: 28 } } }] });
    if (target.includes("fields=sheets.properties(sheetId,title)")) return Response.json({ sheets: [{ properties: { title: "Review Template", sheetId: 7 } }] });
    if (target.includes("fields=sheets.properties.title")) return Response.json({ sheets: [{ properties: { title: "Claim Items" } }] });
    if (decoded.includes("'Claim Items'!A1:P1")) return Response.json({ values: [["Item_Code", "Package_Code", "SKU", "Path", "Assigned_Team", "Proposed_Copy", "Status", "Stage_Entered_At", "Submitter_Name", "Review_Link", "Revised_Copy", "Feedback_Notes", "Reviewer_Email", "Reviewed_At", "Sync_Status"]] });
    if (decoded.includes("'Claim Items'!A2:P")) return Response.json({});
    if (decoded.includes("'Claim Items'!A:O") && target.includes(":append")) return Response.json({ updates: { updatedRows: 1 } });
    if (target.includes(":batchUpdate")) return Response.json({ replies: [{}] });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    await processReviewOutbox({ ...env, RD_SHEET_ID: "sheet", PORTAL_ORIGIN: "https://portal.test", GOOGLE_SERVICE_ACCOUNT_EMAIL: "test", GOOGLE_PRIVATE_KEY: "test" },
      { googleToken: async () => "test", embedding: async () => null });
    const append = requests.filter((call) => decodeURIComponent(call.target).includes("'Review Template'!A:AB") && call.target.includes(":append"));
    assert.equal(append.length, 1);
    const row = JSON.parse(append[0].init.body).values[0];
    assert.equal(row.length, 28);
    assert.match(row[27], /https:\/\/portal\.test\/review\/CLM-1-A1\?token=/);
    assert.match(row[27], /https:\/\/portal\.test\/review\/CLM-1-C1\?token=/);
    const itemAppend = requests.find((call) => decodeURIComponent(call.target).includes("'Claim Items'!A:O") && call.target.includes(":append"));
    assert.match(JSON.parse(itemAppend.init.body).values[0][9], /\/review\/CLM-1-C1\?token=/);
    const formatting = requests.filter((call) => call.target.includes(":batchUpdate")).map((call) => JSON.parse(call.init.body).requests[0].updateCells);
    assert.equal(formatting.length, 3);
    assert.equal(formatting[0].rows[0].values[0].textFormatRuns.length, 2);
    assert.equal(formatting[0].start.columnIndex, 27);
    assert.ok(!requests.some((call) => decodeURIComponent(call.target).includes("'Review Template'!AB1")));
    assert.ok(!requests.some((call) => /docs\.googleapis\.com|drive\.googleapis\.com/.test(call.target)));
    assert.equal(requests.filter((call) => call.target.includes("/review_sync_outbox?") && JSON.parse(call.init.body).completed_at).length, 3);
  } finally { global.fetch = originalFetch; }
});

test("approved items append to Claims Matrix once per approval event with versioned Claim IDs", async () => {
  const originalFetch = global.fetch;
  const approved = { ...item, status: "approved", path_type: "Path C", assigned_team: "Compliance", proposed_copy: "Draft copy" };
  const pkg = { id: packageId, package_code: "PKG-1", source_submission_id: itemId, sku: "Fruits & Veggies",
    original_marketing_input: "", dossier_snapshot: { screening: [{ path: "C", copy: "Draft copy", explanation: "Identity confirmed." }] },
    google_doc_url: null, submitter_name: "Alex", submitter_email: "alex@example.test", department: "Marketing", channel: "Web", created_at: stage };
  const reviews = [{ id: "r1", reviewer_role: "IA", reviewer_email: "brand@example.test", revised_copy: "Final ingredients of fruit and vegetable supplements", feedback_notes: "Keep label", created_at: "2026-01-02T00:00:00Z" },
    { id: "r2", reviewer_role: "IA", reviewer_email: "brand@example.test", revised_copy: null, feedback_notes: "", created_at: "2026-02-03T00:00:00Z" },
    { id: "rc", reviewer_role: "Compliance", reviewer_email: "legal@example.test", revised_copy: null, feedback_notes: "", created_at: "2026-01-01T00:00:00Z" }];
  const jobs = [["rc", 0], ["r1", 1], ["r1", 2], ["r2", 3]].map(([review, id]) => ({ id, kind: "item_sheet", package_id: packageId, claim_item_id: itemId, claim_review_id: review, attempts: 1 }));
  const matrix = []; const exportsTable = new Map(); const writes = [];
  let headers = []; let tab = false;
  global.fetch = async (url, init = {}) => {
    const target = String(url); const decoded = decodeURIComponent(target);
    if (target.includes("/rpc/claim_review_sync_jobs")) return Response.json(jobs.length ? [jobs.shift()] : []);
    if (target.includes("/review_packages?")) return Response.json([pkg]);
    if (target.includes("/claim_items?")) return Response.json([approved]);
    if (target.includes("/claim_reviews?")) return Response.json(reviews);
    if (target.includes("/claim_item_revisions?") || target.includes("/claim_review_drafts?")) return Response.json([]);
    if (target.includes("/claims_matrix_exports")) {
      if (init.method === "POST") { const body = JSON.parse(init.body); if (!exportsTable.has(body.claim_review_id)) exportsTable.set(body.claim_review_id, body.claim_id); return new Response(null, { status: 204 }); }
      const review = new URL(target).searchParams.get("claim_review_id").slice(3);
      return Response.json(exportsTable.has(review) ? [{ claim_id: exportsTable.get(review) }] : []);
    }
    if (target.includes("/review_sync_outbox?")) return new Response(null, { status: 204 });
    if (decoded.includes("'Review Template'!A1:AB1")) return Response.json({ values: [reviewTemplateHeaders] });
    if (decoded.includes("'Review Template'!AB2:AB")) return Response.json({});
    if (decoded.includes("'Review Template'!A2:B")) return Response.json({ values: [[itemId, stage]] });
    if (target.includes("fields=sheets.properties(sheetId,title,gridProperties.columnCount)")) return Response.json({ sheets: [{ properties: { title: "Review Template", sheetId: 7, gridProperties: { columnCount: 28 } } }] });
    if (target.includes("fields=sheets.properties(sheetId,title)")) return Response.json({ sheets: [{ properties: { title: "Review Template", sheetId: 7 } }] });
    if (target.includes("fields=sheets.properties.title")) return Response.json({ sheets: [{ properties: { title: "Claim Items" } }, ...(tab ? [{ properties: { title: "Claims Matrix" } }] : [])] });
    if (target.includes(":batchUpdate") && JSON.parse(init.body).requests[0].updateCells) return Response.json({ replies: [{}] });
    if (target.includes(":batchUpdate")) { tab = true; writes.push("addSheet"); return Response.json({ replies: [{}] }); }
    if (decoded.includes("'Claims Matrix'!A1:M1")) {
      if (init.method === "PUT") { headers = JSON.parse(init.body).values[0]; writes.push("headers"); return Response.json({}); }
      return Response.json(headers.length ? { values: [headers] } : {});
    }
    if (decoded.includes("'Claims Matrix'!A2:A")) return Response.json(matrix.length ? { values: matrix.map((row) => [row[0]]) } : {});
    if (decoded.includes("'Claims Matrix'!A:M") && target.includes(":append")) { matrix.push(JSON.parse(init.body).values[0]); return Response.json({ updates: { updatedRows: 1 } }); }
    if (decoded.includes("'Claim Items'!A1:P1")) return Response.json({ values: [["Item_Code", "Package_Code", "SKU", "Path", "Assigned_Team", "Proposed_Copy", "Status", "Stage_Entered_At", "Submitter_Name", "Review_Link", "Revised_Copy", "Feedback_Notes", "Reviewer_Email", "Reviewed_At", "Sync_Status"]] });
    if (decoded.includes("'Claim Items'!A2:P")) return Response.json({});
    if (decoded.includes("'Claim Items'!A:O") && target.includes(":append")) return Response.json({ updates: { updatedRows: 1 } });
    if (target.includes("fields=sheets.properties(sheetId,title")) return Response.json({ sheets: [] });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    await processReviewOutbox({ ...env, RD_SHEET_ID: "sheet", PORTAL_ORIGIN: "https://portal.test", GOOGLE_SERVICE_ACCOUNT_EMAIL: "test", GOOGLE_PRIVATE_KEY: "test" },
      { googleToken: async () => "test", embedding: async () => null });
    assert.deepEqual(writes, ["addSheet", "headers"]);
    assert.equal(matrix.length, 2);
    assert.deepEqual(matrix.map((row) => row[0]), [approved.item_code, `${approved.item_code}-v2`]);
    assert.equal(matrix[0].length, 13);
    assert.equal(matrix[0][12], "brand@example.test");
    assert.equal(matrix[0][3], "Final ingredients of fruit and vegetable supplements");
    assert.equal(matrix[0][4], "None (Path C routine claim)");
    assert.equal(matrix[0][6], "Standard label identity required");
    assert.equal(matrix[0][9], "N/A");
    assert.equal(matrix[0][10], "legal@example.test");
    assert.equal(matrix[0][11], "Approved & Locked (2026-01-02)");
  } finally { global.fetch = originalFetch; }
});

test("review template headers retain exact positions and names", () => {
  assert.deepEqual([...REVIEW_HEADERS, "Review_Links"], reviewTemplateHeaders);
});

test("sheet sync refuses to overwrite an occupied link column and queues a retry", async () => {
  const originalFetch = global.fetch;
  const pkg = { id: packageId, package_code: "PKG-1", source_submission_id: itemId, sku: "Fruits",
    original_marketing_input: "", dossier_snapshot: { legacy_sheet_row: Array(27).fill("value") },
    google_doc_url: null, submitter_name: "Alex", submitter_email: "alex@example.test", department: "Marketing", channel: "Web", created_at: stage };
  let leased = false;
  let retry;
  global.fetch = async (url, init = {}) => {
    const target = String(url); const decoded = decodeURIComponent(target);
    if (target.includes("/rpc/claim_review_sync_jobs")) {
      if (leased) return Response.json([]);
      leased = true;
      return Response.json([{ id: 1, kind: "package_sheet", package_id: packageId, claim_item_id: null, claim_review_id: null, attempts: 1 }]);
    }
    if (target.includes("/review_packages?")) return Response.json([pkg]);
    if (target.includes("fields=sheets.properties(sheetId,title,gridProperties.columnCount)")) return Response.json({ sheets: [{ properties: { title: "Review Template", sheetId: 7, gridProperties: { columnCount: 28 } } }] });
    if (decoded.includes("'Review Template'!A1:AB1")) return Response.json({ values: [[...REVIEW_HEADERS]] });
    if (decoded.includes("'Review Template'!AB2:AB")) return Response.json({ values: [['=IF(TRUE,"","")']] });
    if (target.includes("/review_sync_outbox?")) { retry = JSON.parse(init.body); return new Response(null, { status: 204 }); }
    throw new Error(`Unexpected request: ${target}`);
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    await processReviewOutbox({ ...env, RD_SHEET_ID: "sheet", PORTAL_ORIGIN: "https://portal.test", GOOGLE_SERVICE_ACCOUNT_EMAIL: "test", GOOGLE_PRIVATE_KEY: "test" },
      { googleToken: async () => "test", embedding: async () => null });
    assert.match(retry.last_error, /column AB already contains data/);
    assert.ok(retry.next_attempt_at);
    assert.equal(retry.completed_at, undefined);
  } finally { global.fetch = originalFetch; console.error = originalError; }
});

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
    assigned_team: "R&D", status: "rd_review" };
  const pkg = { id: packageId, package_code: "PKG-1", source_submission_id: itemId, sku: "Fruits",
    original_marketing_input: "", dossier_snapshot: { screening: [{ path: "A", copy: "A" }, { path: "C", copy: "C" }],
      claim_intent_summary: "The submitter wants digestive support.",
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
    assert.equal(detail.package.dossier_snapshot.claim_intent_summary, "The submitter wants digestive support.");
    assert.equal(detail.package.dossier_snapshot.legacy_sheet_row, undefined);
    assert.equal(detail.canResubmit, false);
    assert.equal((await request(`?id=${item.id}`)).status, 404);
    assert.equal((await request(`?id=${a.id}`, revision)).status, 403);
    assert.equal(resubmitted, false);
    email = "compliance@example.test"; teams = ["Compliance"];
    response = await request("");
    assert.deepEqual((await response.json()).items.map((entry) => entry.path_type), ["Path C"]);
    response = await request(`?id=${item.id}`);
    assert.equal((await response.json()).package.dossier_snapshot.claim_intent_summary, "The submitter wants digestive support.");
    assert.equal((await request(`?id=${a.id}`)).status, 404);
    email = "outsider@example.test"; teams = [];
    assert.equal((await request(`?id=${item.id}`)).status, 404);
    assert.equal((await request(`?id=${a.id}`, revision)).status, 403);
    email = "marketing@example.test"; teams = ["Marketing"];
    assert.equal((await request(`?id=${a.id}`, revision)).status, 403);
    assert.equal(resubmitted, false);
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

test("exact-match watcher sees only the matched claim and progress", async () => {
  const originalFetch = global.fetch;
  const watched = { ...item, watcher_emails: ["watcher@example.test"], similar_to_claim_id: requestId };
  const pkg = { id: packageId, package_code: "PRIVATE-PACKAGE", source_submission_id: itemId, sku: "Fruits",
    original_marketing_input: "private intent", dossier_snapshot: { secret: "private dossier" }, google_doc_url: null,
    submitter_name: "Private Author", submitter_email: "owner@example.test", department: "Marketing", channel: "Web", created_at: stage };
  let email = "watcher@example.test";
  global.fetch = async (url) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email, email_confirmed_at: "yes", app_metadata: { providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json([]);
    if (target.includes("/rpc/list_visible_claim_items")) return Response.json([watched]);
    if (target.includes("/rpc/list_claim_pipeline_packages") || target.includes("/review_packages?")) return Response.json([pkg]);
    if (target.includes("/rpc/list_watched_claim_copies")) return Response.json([{ id: itemId, copy: "Approved matched wording" }]);
    if (target.includes("/claim_items?")) return Response.json([watched]);
    throw new Error(`Unexpected private data lookup: ${target}`);
  };
  const request = (suffix, body) => handlePipeline(new Request(`https://portal.test/api/claim-pipeline${suffix}`, {
    method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token("oauth")}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), env);
  try {
    const list = await (await request("?scope=mine")).json();
    assert.equal(list.items[0].proposed_copy, "Approved matched wording");
    assert.equal(list.packages[0].submitter_name, "");
    assert.doesNotMatch(JSON.stringify(list), /Private Author|PRIVATE-PACKAGE|private intent|similar_to_claim_id|watcher_emails/);
    const detail = await (await request(`?id=${itemId}`)).json();
    assert.equal(detail.watching, true);
    assert.equal(detail.item.proposed_copy, "Approved matched wording");
    assert.doesNotMatch(JSON.stringify(detail), /Private Author|PRIVATE-PACKAGE|private intent|private dossier|similar_to_claim_id|watcher_emails|review_token/);
    assert.equal((await request(`?id=${itemId}&file=${requestId}`)).status, 404);
    assert.equal((await request(`?id=${itemId}&upload=1`, { name: "test" })).status, 404);
    assert.equal((await request(`?id=${itemId}`, { action: "attach_link", url: "https://example.test" })).status, 404);
    assert.equal((await request(`?id=${itemId}`, { action: "resubmit", proposed_copy: "Changed" })).status, 403);
    email = "stranger@example.test";
    assert.equal((await request(`?id=${itemId}`)).status, 404);
  } finally { global.fetch = originalFetch; }
});

test("similar claim references are visible only to authorized reviewers", async () => {
  const originalFetch = global.fetch;
  const similar = { ...item, similar_to_claim_id: requestId };
  const pkg = { id: packageId, package_code: "PKG-1", source_submission_id: itemId, sku: "Fruits",
    original_marketing_input: "", dossier_snapshot: {}, google_doc_url: null, submitter_name: "Test",
    submitter_email: "owner@example.test", department: "Marketing", channel: "Web", created_at: stage };
  let email = "owner@example.test";
  let teams = [];
  global.fetch = async (url) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email, email_confirmed_at: "yes", app_metadata: { providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json(teams.map((team) => ({ team })));
    if (target.includes("/review_packages?")) return Response.json([pkg]);
    if (target.includes("/claim_items?")) return Response.json([similar]);
    if (target.includes("/claim_reviews?") || target.includes("/claim_item_revisions?")
      || target.includes("/claim_stage_logs?") || target.includes("/claim_review_drafts?")) return Response.json([]);
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const get = () => handlePipeline(new Request(`https://portal.test/api/claim-pipeline?id=${itemId}`, {
      headers: { authorization: `Bearer ${token("oauth")}` },
    }), env);
    assert.equal((await (await get()).json()).item.similar_to_claim_id, undefined);
    email = "reviewer@example.test"; teams = ["Compliance"];
    assert.equal((await (await get()).json()).item.similar_to_claim_id, requestId);
    const review = await handleClaimReview(new Request(`https://portal.test/api/claim-review?itemCode=${item.item_code}&token=${reviewToken}`, {
      headers: { authorization: `Bearer ${token("oauth")}` },
    }), env);
    assert.equal((await review.json()).item.similar_to_claim_id, requestId);
    email = "ia@example.test"; teams = ["IA"];
    assert.equal((await get()).status, 404);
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

test("duplicate-claim detection matches shared keywords and ignores unrelated claims", () => {
  assert.ok(claimOverlap("afternoon energy and focus", "Support afternoon energy during busy workdays") >= 0.5);
  assert.equal(claimOverlap("afternoon energy and focus", "Pack gym bag essentials for travel days"), 0);
  assert.equal(claimOverlap("energy", "energy"), 0);
});

test("only Admins can route a draft, and only to the path's own team", async () => {
  const draft = { ...item, status: "draft" };
  let teams = ["Admin"]; let routed = null;
  const pkg = { id: packageId, package_code: "PKG-1", sku: "Fruits", channel: "Web", submitter_email: "owner@example.test", submitter_name: "Alex",
    created_at: stage, source_submission_id: requestId, original_marketing_input: "", department: "Marketing", google_doc_url: null, dossier_snapshot: {} };
  const original = global.fetch;
  global.fetch = async (url, init) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "admin@example.test", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json(teams.map((team) => ({ team })));
    if (target.includes("/review_packages?")) return Response.json([pkg]);
    if (target.includes("/claim_items?")) return Response.json([draft]);
    if (target.includes("/rpc/route_claim_item")) { routed = JSON.parse(init.body); return Response.json(requestId); }
    throw new Error(`Unexpected request: ${target}`);
  };
  const route = (target) => handlePipeline(new Request(`https://portal.test/api/claim-pipeline?id=${itemId}`, {
    method: "POST", headers: { authorization: `Bearer ${token("oauth")}` },
    body: JSON.stringify({ action: "route", target, request_id: requestId, expected_stage: stage }),
  }), env);
  try {
    assert.equal((await route("R&D")).status, 422);
    assert.equal(routed, null);
    assert.equal((await route("Compliance")).status, 200);
    assert.equal(routed.p_target, "Compliance");
    routed = null; teams = ["Compliance"];
    assert.equal((await route("Compliance")).status, 403);
    assert.equal(routed, null);
  } finally { global.fetch = original; }
});

test("only Admins can move a claim from any stage to any other stage", async () => {
  const inReview = { ...item, status: "compliance_review", assigned_team: "Compliance" };
  let teams = ["Admin"]; let moved = null;
  const pkg = { id: packageId, package_code: "PKG-1", sku: "Fruits", channel: "Web", submitter_email: "owner@example.test", submitter_name: "Alex",
    created_at: stage, source_submission_id: requestId, original_marketing_input: "", department: "Marketing", google_doc_url: null, dossier_snapshot: {} };
  const original = global.fetch;
  global.fetch = async (url, init) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "admin@example.test", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json(teams.map((team) => ({ team })));
    if (target.includes("/review_packages?")) return Response.json([pkg]);
    if (target.includes("/claim_items?")) return Response.json([inReview]);
    if (target.includes("/rpc/admin_move_claim_item")) { moved = JSON.parse(init.body); return Response.json(requestId); }
    throw new Error(`Unexpected request: ${target}`);
  };
  const move = (target) => handlePipeline(new Request(`https://portal.test/api/claim-pipeline?id=${itemId}`, {
    method: "POST", headers: { authorization: `Bearer ${token("oauth")}` },
    body: JSON.stringify({ action: "move", target, request_id: requestId, expected_stage: stage }),
  }), env);
  try {
    assert.equal((await move("draft")).status, 200);
    assert.equal(moved.p_target_status, "draft");
    moved = null;
    assert.equal((await move("compliance_review")).status, 409);
    assert.equal((await move("bogus")).status, 400);
    teams = ["Compliance"];
    assert.equal((await move("ia_review")).status, 403);
    assert.equal(moved, null);
  } finally { global.fetch = original; }
});

test("workspace labels the approval by stage and shows R&D substantiation to downstream reviewers", () => {
  const base = { item: { ...item, status: "ia_review", assigned_team: "IA", substantiation_attachments: [
      { id: "f1", kind: "file", name: "study.pdf", size: 2048, added_by: "rd@example.test", added_at: stage },
      { id: "l1", kind: "link", name: "Trial citation", url: "https://example.test/trial", note: "Primary study", added_by: "rd@example.test", added_at: stage }] },
    package: { package_code: "PKG-1", sku: "Fruits", channel: "Web", department: "Marketing", submitter_name: "Alex", original_marketing_input: "", created_at: stage, dossier_snapshot: {} },
    reviews: [], revisions: [], stages: [], siblings: [], canResubmit: false };
  const render = (data, extra = {}) => renderToStaticMarkup(React.createElement(ReviewWorkspace, { data, onBack() {}, onSibling() {}, onDecision() {}, ...extra }));
  const ia = render(base);
  assert.ok(ia.includes("Approve &amp; Lock"));
  for (const text of ["Academic Studies Substantiation &amp; Study Upload", "study.pdf", "Trial citation", "Primary study"]) assert.ok(ia.includes(text), text);
  assert.ok(!ia.includes("Drop a study"));
  assert.ok(render({ ...base, item: { ...base.item, status: "compliance_review" } }).includes("Approve &amp; Send to IA"));
  const rd = render({ ...base, item: { ...base.item, status: "rd_review" } }, { substantiation: { canEdit: true, onUpload: async () => {}, onLink: async () => {}, onDownload: async () => {} } });
  assert.ok(rd.includes("Drop a study") && rd.includes("Approve &amp; Send to Compliance"));
});

test("Claim Items sync clears Notified_At only when the stage changes", async () => {
  const originalFetch = global.fetch;
  const pkg = { id: packageId, package_code: "PKG-1", source_submission_id: itemId, sku: "Fruits", original_marketing_input: "", dossier_snapshot: {},
    google_doc_url: null, submitter_name: "Alex", submitter_email: "alex@example.test", department: "Marketing", channel: "Web", created_at: stage };
  const headers = [...ITEM_SHEET_HEADERS, "Notified_At"];
  const run = async (sheetStatus, status) => {
    let written = null;
    const queued = [{ id: 1, kind: "item_sheet", package_id: packageId, claim_item_id: itemId, claim_review_id: null, attempts: 1 }];
    global.fetch = async (url, init = {}) => {
      const target = String(url); const decoded = decodeURIComponent(target);
      if (target.includes("/rpc/claim_review_sync_jobs")) return Response.json(queued.length ? [queued.shift()] : []);
      if (target.includes("/review_packages?")) return Response.json([pkg]);
      if (target.includes("/claim_items?")) return Response.json([{ ...item, status, assigned_team: "IA" }]);
      if (target.includes("/claim_reviews?") || target.includes("/claim_review_drafts?")) return Response.json([]);
      if (target.includes("/review_sync_outbox?")) return new Response(null, { status: 204 });
      if (decoded.includes("'Review Template'!A2:B")) return Response.json({});
      if (target.includes("fields=sheets.properties.title")) return Response.json({ sheets: [{ properties: { title: "Claim Items" } }] });
      if (decoded.includes("'Claim Items'!A1:P1")) return Response.json({ values: [headers] });
      if (decoded.includes("'Claim Items'!A2:P2") && init.method === "PUT") { written = JSON.parse(init.body).values[0]; return Response.json({ updatedRows: 1 }); }
      if (decoded.includes("'Claim Items'!A2:P")) return Response.json({ values: [[item.item_code, "", "", "", "", "", sheetStatus, "", "", "", "", "", "", "", "Synced", "2026-01-01T00:00:00Z"]] });
      throw new Error(`Unexpected request: ${target}`);
    };
    await processReviewOutbox({ ...env, RD_SHEET_ID: "sheet", PORTAL_ORIGIN: "https://portal.test", GOOGLE_SERVICE_ACCOUNT_EMAIL: "test", GOOGLE_PRIVATE_KEY: "test" },
      { googleToken: async () => "test", embedding: async () => null });
    return written;
  };
  try {
    const advanced = await run("compliance_review", "ia_review");
    assert.equal(advanced.length, 16); assert.equal(advanced[6], "ia_review"); assert.equal(advanced[15], "");
    assert.equal((await run("ia_review", "ia_review"))[15], "2026-01-01T00:00:00Z");
  } finally { global.fetch = originalFetch; }
});

test("only R&D or Admin can attach substantiation, and only during R&D review", async () => {
  const pathA = { ...item, path_type: "Path A", assigned_team: "R&D", status: "rd_review" };
  let teams = ["Compliance"]; let attached = null; let status = "rd_review";
  const pkg = { id: packageId, package_code: "PKG-1", sku: "Fruits", channel: "Web", submitter_email: "owner@example.test", submitter_name: "Alex",
    created_at: stage, source_submission_id: requestId, original_marketing_input: "", department: "Marketing", google_doc_url: null, dossier_snapshot: {} };
  const original = global.fetch;
  global.fetch = async (url, init) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "person@example.test", email_confirmed_at: "yes", app_metadata: { provider: "google", providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json(teams.map((team) => ({ team })));
    if (target.includes("/review_packages?")) return Response.json([pkg]);
    if (target.includes("/claim_items?")) return Response.json([{ ...pathA, status }]);
    if (target.includes("/rpc/add_substantiation_attachment")) { attached = JSON.parse(init.body); return new Response(null, { status: 204 }); }
    throw new Error(`Unexpected request: ${target}`);
  };
  const link = () => handlePipeline(new Request(`https://portal.test/api/claim-pipeline?id=${itemId}`, { method: "POST", headers: { authorization: `Bearer ${token("oauth")}` },
    body: JSON.stringify({ action: "attach_link", title: "Trial", url: "https://example.test/trial", note: "n" }) }), env);
  try {
    assert.equal((await link()).status, 404);
    teams = ["R&D"];
    assert.equal((await link()).status, 200);
    assert.equal(attached.p_attachment.kind, "link");
    attached = null; status = "compliance_review";
    teams = ["R&D", "Admin"];
    assert.equal((await link()).status, 403);
    assert.equal(attached, null);
  } finally { global.fetch = original; }
});

test("parseAuditReady extracts the claim from every message and drops the duplicate quoted line", () => {
  const { parseAuditReady } = require("../app/components/audit-ready.ts");
  const messages = ["Try this.\n“Supports immune health”\n[AUD_READY: Supports immune health]", "Better:\n[AUDIT_READY: Supports daily energy]", "Third.\n[aud_ready: Supports focus]\n"];
  const parsed = messages.map((text) => parseAuditReady(text));
  assert.deepEqual(parsed.map((entry) => entry.claim), ["Supports immune health", "Supports daily energy", "Supports focus"]);
  assert.equal(parsed[0].body, "Try this.");
  assert.equal(parsed[1].body, "Better:");
  assert.equal(parseAuditReady("No marker here."), null);
});

test("Guiltless Snacks is a conventional food isolated from supplement rules", () => {
  const registry = require("../product-registry.ts");
  const food = require("../conventional-food.ts");
  const policy = require("../compliance-policy.ts");
  assert.match(food.CONVENTIONAL_FOOD_INSTRUCTIONS, /21 CFR 101\.93 addresses structure\/function statements on dietary supplement labels/);
  assert.match(food.CONVENTIONAL_FOOD_INSTRUCTIONS, /conventional-food structure\/function claims focus on effects derived from nutritive value/);
  assert.doesNotMatch(food.CONVENTIONAL_FOOD_INSTRUCTIONS, /Do not claim supplement-style structure\/function effects/);
  assert.equal(registry.productCategory("Guiltless Snacks"), "conventional_food");
  for (const name of ["Fruits & Veggies", "Fiber & Spice", "Whole Health System"]) assert.equal(registry.productCategory(name), "dietary_supplement");
  assert.equal(policy.pathCRulesFor("Guiltless Snacks"), null);
  assert.deepEqual(policy.prohibitedCopyTerms("Real nutrients, wholesome and natural", "Guiltless Snacks"), []);
  assert.ok(policy.prohibitedCopyTerms("Real nutrients", "Fruits & Veggies").length);
  assert.equal(food.detectVariety("claim for strawberries"), "Strawberries");
  assert.equal(food.detectVariety("mixed berry snack"), "Mixed Berry");
  assert.equal(food.detectVariety("fruit snack"), null);
  const bananas = { variety: "Bananas", serving_size: "1 cup", calories: 100, total_fat_g: 0, total_sugars_g: 15, added_sugars_g: 0, dietary_fiber_g: 3, protein_g: 1, dv: { "dietary fiber": 11, "vitamin c": 5 } };
  assert.deepEqual(food.screenConventionalClaim("A good source of fiber", bananas), []);
  assert.equal(food.screenConventionalClaim("High in fiber", bananas).length, 1);
  assert.equal(food.screenConventionalClaim("Good source of vitamin C", bananas).length, 1);
  assert.equal(food.screenConventionalClaim("No added sugar", bananas).length, 0);
  assert.equal(food.screenConventionalClaim("Sugar free snack", bananas).length, 1);
  assert.equal(food.screenConventionalClaim("High in fiber", null).length, 1);
  assert.equal(food.screenConventionalClaim("Helps prevent heart disease", bananas).length >= 1, true);
  assert.deepEqual(food.screenConventionalClaim("100% real freeze-dried fruit", null), []);
  assert.equal(food.claimNeedsVariety("a good source of vitamin C"), true);
  assert.equal(food.claimNeedsVariety("100% real freeze-dried fruit"), false);
  assert.ok(food.conventionalHeadlineIssues("Great supplement for you", null).length);
});

test("fruit variety resolution accepts aliases without guessing between different fruits", () => {
  const { resolveVariety, detectVarieties } = require("../conventional-food.ts");
  for (const [text, expected] of [
    ["banana", "Bananas"], ["bananas", "Bananas"], ["bannana", "Bananas"],
    ["mango", "Mango"], ["mangos", "Mango"], ["mangoes", "Mango"],
    ["strawberry", "Strawberries"], ["strawberries", "Strawberries"],
    ["pineapple", "Pineapple"], ["pineapples", "Pineapple"],
    ["apple", "Apples"], ["apples", "Apples"], ["peach", "Peaches"], ["peaches", "Peaches"],
    ["mixed berry", "Mixed Berry"], ["berry", "Mixed Berry"],
  ]) assert.equal(resolveVariety(text), expected, text);
  assert.deepEqual(detectVarieties("pineapple and strawberry"), ["Strawberries", "Pineapple"]);
  assert.equal(resolveVariety("banana or mango", "banana"), null);
  assert.equal(resolveVariety("no fruit named", "bannana"), "Bananas");
});

test("stored food label rows produce threshold candidates and conservative routes", () => {
  const { parseNutritionFacts, nutritionClaimCandidates, conventionalClaimPath, screenConventionalClaim } = require("../conventional-food.ts");
  const facts = parseNutritionFacts({ serving_size: "1 bag", nutrients: [
    { nutrient_name: "Vitamin C", amount: 18, unit: "mg", percent_dv: 20 },
    { nutrient_name: "Dietary Fiber", amount: 3, unit: "g", percent_dv: 10 },
    { nutrient_name: "Iron", amount: 1, unit: "mg", percent_dv: 9 },
    { nutrient_name: "Added Sugars", amount: 0, unit: "g", percent_dv: 0 },
    { nutrient_name: "Sodium", amount: 500, unit: "mg", percent_dv: 22 },
  ] }, "Mango");
  const candidates = nutritionClaimCandidates(facts);
  assert.deepEqual(candidates.map((entry) => entry.nutrient), ["vitamin c", "dietary fiber", "added sugars"]);
  assert.deepEqual(candidates[0].claims, ["Excellent source of vitamin C", "High in vitamin C"]);
  assert.deepEqual(candidates[1].claims, ["Good source of fiber"]);
  assert.equal(candidates[0].amount, "18 mg");
  assert.equal(conventionalClaimPath("Mango: high in vitamin C", "nutrient", facts), "C");
  assert.equal(conventionalClaimPath("Apples: high in vitamin C", "nutrient", facts), "A");
  assert.equal(conventionalClaimPath("Good source of vitamin C", "nutrient", facts), "A");
  assert.equal(conventionalClaimPath("Good source of fiber", "nutrient", facts), "C");
  assert.equal(conventionalClaimPath("0g added sugar", "nutrient", facts), "C");
  assert.equal(conventionalClaimPath("20g fiber and no added sugar", "nutrient", facts), "A");
  assert.equal(conventionalClaimPath("High in fiber", "nutrient", facts), "A");
  assert.equal(conventionalClaimPath("Good source of vitamin C and iron", "nutrient", facts), "A");
  assert.equal(conventionalClaimPath("Good source of fiber and selenium", "nutrient", facts), "A");
  assert.equal(conventionalClaimPath("No added sugar", "nutrient", null), "A");
  assert.equal(conventionalClaimPath("Good source of fiber that supports digestive health", "physiological", facts), "A");
  assert.equal(conventionalClaimPath("100% real freeze-dried fruit", "identity", null), "C");
  assert.ok(screenConventionalClaim("0g added sugar", { ...facts, added_sugars_g: 1 }).length);
  assert.equal(parseNutritionFacts({ added_sugars_g: 0 }, "Mango").added_sugars_g, 0);
});

test("Ivy proactively surfaces stored label candidates only for the selected variety", async () => {
  const worker = require("../worker.ts").default;
  const originalFetch = global.fetch;
  let prompt = "";
  let missing = false;
  const loaded = [];
  const ragVarieties = [];
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "alex@example.test", email_confirmed_at: stage, app_metadata: { provider: "google", providers: ["google"] } });
    if (target.startsWith("https://balanceofnature.com/products.json")) return Response.json({ products: [
      { title: "Kiwis", handle: "kiwis", product_type: "Freeze-Dried Snacks", updated_at: stage, images: [] },
    ] });
    if (target.includes("/guiltless_snack_varieties?")) return Response.json([{ variety: "Kiwis" }]);
    if (target.includes("/guiltless_nutrition_facts?")) {
      loaded.push(target);
      return Response.json(missing ? [] : [{ facts: { dv: { "vitamin c": 20, "dietary fiber": 11 }, added_sugars_g: 0 },
        source_url: "https://example.test/mango", scraped_at: stage }]);
    }
    if (target.includes("/manual_guiltless_labels?")) return Response.json([]);
    if (target.includes("batchEmbedContents")) return Response.json({ embeddings: [{ values: Array(768).fill(1) }] });
    if (target.includes("/rpc/match_private_review_decisions")) {
      const request = JSON.parse(init.body);
      assert.equal(request.p_email, "alex@example.test");
      ragVarieties.push(request.p_variety);
      return Response.json([]);
    }
    if (target.includes("generateContent")) {
      prompt = JSON.parse(init.body).systemInstruction.parts[0].text;
      return Response.json({ candidates: [{ content: { parts: [{ text: "Try a fruit-forward idea.\n[AUDIT_READY: Real freeze-dried fruit]" }] } }] });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const send = async (content) => worker.fetch(new Request("https://example.test/api/chat", {
      method: "POST", headers: { authorization: `Bearer ${token("oauth")}`, "content-type": "application/json" },
      body: JSON.stringify({ workshopProduct: "Guiltless Snacks", messages: [{ role: "user", content }] }),
    }), { ...env, GEMINI_API_KEY: "test", ALLOWED_REVIEWER_EMAILS: "alex@example.test" }, { waitUntil() {} });
    const response = await send("Let's brainstorm Mango.");
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.match(result.reply, /vitamin c \(20% DV\): Excellent source of vitamin C \/ High in vitamin C/i);
    assert.match(result.reply, /dietary fiber \(11% DV\): Good source of fiber/i);
    assert.match(result.reply, /added sugars \(0 g\)/i);
    assert.match(result.reply, /101\.60\(c\)\(2\)/);
    assert.match(prompt, /Label-threshold candidates/);
    assert.equal(loaded.length, 1);
    const banana = await send("Let's try bannana.");
    assert.equal(banana.status, 200);
    assert.match(loaded[1], /variety=eq.Bananas/);
    assert.equal(ragVarieties.at(-1), "Bananas");
    const ambiguous = await send("Mango or Bananas?");
    assert.equal(ambiguous.status, 200);
    assert.doesNotMatch((await ambiguous.json()).reply, /stored Mango label suggests/);
    assert.equal(loaded.length, 2);
    assert.equal(ragVarieties.at(-1), null);
    const kiwi = await send("Let's try Kiwi.");
    assert.equal(kiwi.status, 200);
    assert.match(loaded[2], /variety=eq.Kiwis/);
    assert.equal(ragVarieties.at(-1), "Kiwis");
    missing = true;
    const missingResponse = await send("Let's try Banana.");
    const missingResult = await missingResponse.json();
    assert.equal(missingResult.missingGuiltlessLabel, "Bananas");
    assert.match(missingResult.reply, /automatic label lookup for Bananas failed/i);
  } finally { global.fetch = originalFetch; }
});

test("conventional review submission assigns paths from each variety and saves label evidence", async () => {
  const worker = require("../worker.ts").default;
  const originalFetch = global.fetch;
  const facts = { serving_size: "1 bag", calories: 100, added_sugars_g: 0, dietary_fiber_g: 3, dv: { "vitamin c": 20, "dietary fiber": 10 } };
  const variations = [
    { path: "A", copy: "Good source of fiber" },
    { path: "C", copy: "Peaches: good source of fiber" },
    { path: "C", copy: "Mango supports digestive regularity" },
    { path: "A", copy: "100% real freeze-dried fruit" },
    { path: "A", copy: "Mango: 0g added sugar" },
  ];
  let created;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "alex@example.test", email_confirmed_at: stage, app_metadata: { providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json([{ team: "Marketing" }]);
    if (target.includes("/claim_submissions?") && new URL(target).searchParams.get("select") === "id") return Response.json([{ id: itemId }]);
    if (target.includes("/claim_submissions?")) return Response.json([{ proposed_claim: "Mango good source of fiber", product: "Guiltless Snacks", status: "completed", dual_track: { conventional_variety: "Mango", conventional_nutrition: { facts, source_url: "https://example.test/mango", scraped_at: stage } } }]);
    if (target.includes("/prototype_claim_graphs?")) return Response.json([]);
    if (target.includes("/guiltless_snack_varieties?") || target.includes("/manual_guiltless_labels?")) return Response.json([]);
    if (target.includes("/rpc/replay_review_submission")) return Response.json(null);
    if (target.includes("/rpc/missing_claim_duplicate_embeddings")) return Response.json([]);
    if (target.includes("batchEmbedContents")) return Response.json({ embeddings: JSON.parse(init.body).requests.map(() => ({ values: Array(768).fill(1) })) });
    if (target.includes("/rpc/find_duplicate_review_claims")) return Response.json(JSON.parse(init.body).p_variations.map((_, index) => ({ index, kind: "new" })));
    if (target.includes("/guiltless_nutrition_facts?")) {
      return Response.json(target.includes("Mango") ? [{ facts, source_url: "https://example.test/mango", scraped_at: stage }] : []);
    }
    if (target.includes("generateContent")) {
      const request = JSON.parse(init.body);
      assert.match(request.contents[0].parts[0].text, /claim_kind/);
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ results:
        ["nutrient", "nutrient", "physiological", "identity", "nutrient"].map((kind, index) => ({ index, claim_kind: kind, verdict: "related", explanation: "Human review required." })) }) }] } }] });
    }
    if (target.includes("/rpc/submit_review_package_deduplicated")) { created = JSON.parse(init.body); return Response.json({ linked: [], package_id: packageId }); }
    if (target.includes("/review_packages?")) return Response.json([{ id: packageId, package_code: "PKG-1", source_submission_id: itemId,
      sku: "Guiltless Snacks", original_marketing_input: "", dossier_snapshot: {}, google_doc_url: null, submitter_name: "Alex",
      submitter_email: "alex@example.test", department: "Marketing", channel: "Web", created_at: stage }]);
    if (target.includes("/rpc/claim_review_sync_jobs")) return Response.json([]);
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/api/review-package", {
      method: "POST", headers: { authorization: `Bearer ${token("oauth")}`, "content-type": "application/json" },
      body: JSON.stringify({ requestId, submissionId: itemId, name: "Alex", department: "Marketing", channel: "Web", rawInput: "", variations }),
    }), { ...env, GEMINI_API_KEY: "test" }, { waitUntil() {} });
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(created.p_variations.map((entry) => entry.path), ["C", "A", "A", "C", "C"]);
    const saved = created.p_data.dossier_snapshot.conventional_nutrition;
    assert.equal(saved[0].variety, "Mango");
    assert.equal(saved[0].label.facts.dv["dietary fiber"], 10);
    assert.equal(saved[1].label, null);
    assert.equal(saved[4].label.facts.added_sugars_g, 0);
    const result = await response.json();
    assert.deepEqual(result.screening.map((entry) => entry.path), ["C", "A", "A", "C", "C"]);
    const detail = {
      item: { ...item, proposed_copy: "Good source of fiber" },
      package: { package_code: "PKG-1", sku: "Guiltless Snacks", channel: "Web", department: "Marketing", submitter_name: "Alex", original_marketing_input: "", created_at: stage, dossier_snapshot: created.p_data.dossier_snapshot },
      reviews: [], revisions: [], stages: [], siblings: [], canResubmit: false,
    };
    const html = renderToStaticMarkup(React.createElement(ReviewWorkspace, { data: detail, onBack() {}, onSibling() {} }));
    for (const value of ["Mango Nutrition Facts", "10% DV", "0 g", "101.60(c)(2)", "https://example.test/mango"]) assert.ok(html.includes(value), value);
    assert.match(renderToStaticMarkup(React.createElement(DossierContent, { data: detail })), /Nutrition Facts attached for review/);
  } finally { global.fetch = originalFetch; }
});

test("revised Path C food copy cannot introduce a physiological claim or switch varieties", async () => {
  const originalFetch = global.fetch;
  const foodItem = { ...item, proposed_copy: "Mango: good source of fiber", status: "revisions_requested" };
  const pkg = { id: packageId, package_code: "PKG-1", source_submission_id: itemId, sku: "Guiltless Snacks", original_marketing_input: "",
    dossier_snapshot: { conventional_nutrition: [{ copy: foodItem.proposed_copy, path: "C", variety: "Mango",
      label: { facts: { dv: { "dietary fiber": 11 }, added_sugars_g: 0 } } }] }, google_doc_url: null,
    submitter_name: "Alex", submitter_email: "alex@example.test", department: "Marketing", channel: "Web", created_at: stage };
  let kind = "physiological";
  let saved = 0;
  global.fetch = async (url) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "alex@example.test", email_confirmed_at: stage, app_metadata: { providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json([{ team: "Marketing" }]);
    if (target.includes("/claim_items?")) return Response.json([foodItem]);
    if (target.includes("/review_packages?")) return Response.json([pkg]);
    if (target.includes("/guiltless_snack_varieties?")) return Response.json([]);
    if (target.includes("/claim_item_revisions?")) return Response.json([]);
    if (target.includes("generateContent")) return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ kind }) }] } }] });
    if (target.includes("/rpc/resubmit_claim_item")) { saved++; return Response.json(requestId); }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const submit = (copy) => handlePipeline(new Request(`https://portal.test/api/claim-pipeline?id=${itemId}`, {
      method: "POST", headers: { authorization: `Bearer ${token("oauth")}` },
      body: JSON.stringify({ request_id: requestId, proposed_copy: copy, notes: "", expected_stage: stage }),
    }), { ...env, GEMINI_API_KEY: "test" });
    assert.equal((await submit("Mango: good source of fiber for digestive health")).status, 422);
    kind = "nutrient";
    assert.equal((await submit("Bananas: good source of fiber")).status, 422);
    assert.equal((await submit("Mango: no added sugar")).status, 200);
    assert.equal(saved, 1);
  } finally { global.fetch = originalFetch; }
});

test("top-panel Supplement Facts nutrients are stored with blends and drive claim eligibility", () => {
  const { savedLabelPanels, dedupePanels } = require("../prototype-service.ts");
  const { nutrientClaimEligibility, nutrientSearchNames } = require("../supplement-nutrients.ts");
  const panels = savedLabelPanels([{ name: "Whole Fiber Blend", source_image_url: "https://x/y.png", blend_total: "10g", proprietary_blend: true,
    ingredients: [{ name: "Apple Fiber", form: null, dose: null }],
    nutrients: [{ nutrient_name: "Dietary Fiber", amount: 8, unit: "g", percent_dv: 29 }, { nutrient_name: "Calcium", amount: 20, unit: "mg", percent_dv: 2 }, { nutrient_name: "Bad", amount: "x" }] }]);
  assert.equal(panels[0].blend_total, "10g");
  assert.equal(panels[0].ingredients.length, 1);
  assert.equal(panels[0].nutrients.length, 2);
  assert.deepEqual(nutrientSearchNames(panels), ["Dietary Fiber", "Calcium"]);
  const [fiber, calcium] = nutrientClaimEligibility(panels);
  assert.ok(fiber.eligible_claims.includes("High in Dietary Fiber"));
  assert.deepEqual(calcium.eligible_claims, []);
  assert.equal(nutrientClaimEligibility([{ nutrients: [{ nutrient_name: "Fiber", amount: 3, unit: "g", percent_dv: 11 }] }])[0].eligible_claims[0], "Good source of Fiber");
  assert.equal(dedupePanels(panels.concat(panels))[0].nutrients.length, 2);
  const blendOnly = savedLabelPanels([{ name: "Blend", source_image_url: "https://x/y.png", ingredients: [{ name: "Kale" }] }]);
  assert.equal(blendOnly[0].nutrients, undefined);
  assert.deepEqual(nutrientSearchNames(blendOnly), []);
});

test("claim importer parses paste and CSV, validates, and dedupes", () => {
  const { parsePastedClaims, parseCsvClaims, dedupeImportClaims, importSummary } = require("../claim-import.ts");
  const defaults = { productLine: "Guiltless Snacks", variety: "Mangos", path: "Path C" };
  const pasted = parsePastedClaims("Mouthwatering Mangos™\n\n- Mouthwatering Mangos™\n", defaults);
  assert.equal(pasted.claims.length, 2);
  assert.equal(dedupeImportClaims(pasted.claims).length, 1);
  const csv = parseCsvClaims('product_line,variety,claim_text,path_type\nFiber & Spice,,"Good source of fiber, really",Path A\nFiber & Spice,Mangos,Nope,Path C\nBogus,,x,Path C', defaults);
  assert.equal(csv.claims.length, 1);
  assert.deepEqual([csv.claims[0].sku, csv.claims[0].variety, csv.claims[0].path, csv.claims[0].copy], ["Fiber & Spice", "All", "A", "Good source of fiber, really"]);
  assert.equal(csv.errors.length, 2);
  assert.equal(importSummary(21, 0), "Imported 21 claims (0 duplicates skipped)");
  const legacy = parseCsvClaims('product,claim_text,path,claim_type,approved_date,legacy_notes,approved_channels\nFruits,Good fruit,Path C,Identity,2025-01-02,Old approval,Web; Social', defaults);
  assert.deepEqual(legacy.claims[0], { sku: "Fruits", variety: "All", path: "C", copy: "Good fruit", claim_type: "Identity",
    approved_date: "2025-01-02", legacy_notes: "Old approval", approved_channels: ["Web", "Social"] });
});

test("legacy import is admin-only and preserves approval metadata", async () => {
  const originalFetch = global.fetch;
  let team = "Admin";
  let saved;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "admin@example.test", email_confirmed_at: "yes", app_metadata: { providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json([{ team }]);
    if (target.includes("/rpc/import_legacy_approved_claims")) { saved = JSON.parse(init.body); return Response.json({ imported: 1, duplicates: 0 }); }
    throw new Error(`Unexpected request: ${target}`);
  };
  const body = [{ product: "Fruits", claim_text: "Good fruit", path: "C", approved_date: "2025-01-02", legacy_notes: "Approved", approved_channels: ["Web"] }];
  const request = () => new Request("https://portal.test/api/claim-import", { method: "POST",
    headers: { authorization: `Bearer ${token("oauth")}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const imported = await handleClaimImport(request(), { ...env, GEMINI_API_KEY: "test" }, { embedding: async () => Array(768).fill(1) });
    assert.equal(imported.status, 200);
    assert.equal(saved.p_items[0].legacy_notes, "Approved");
    assert.deepEqual(saved.p_items[0].approved_channels, ["Web"]);
    team = "Marketing";
    assert.equal((await handleClaimImport(request(), { ...env, GEMINI_API_KEY: "test" }, { embedding: async () => Array(768).fill(1) })).status, 403);
    team = "Admin"; body[0].approved_channels = ["Invalid"];
    assert.equal((await handleClaimImport(request(), { ...env, GEMINI_API_KEY: "test" }, { embedding: async () => Array(768).fill(1) })).status, 400);
  } finally { global.fetch = originalFetch; }
});

test("approved options return only minimal approved-copy data", async () => {
  const originalFetch = global.fetch;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "user@example.test", email_confirmed_at: "yes", app_metadata: { providers: ["google"] } });
    if (target.includes("/review_team_memberships?") || target.includes("/rpc/missing_claim_duplicate_embeddings")) return Response.json([]);
    if (target.includes("/rpc/match_approved_claim_options")) {
      assert.equal(typeof JSON.parse(init.body).p_embedding, "string");
      return Response.json([{ id: itemId, copy: "Approved copy",
        path_type: "Path C", source: "legacy_approved", approved_channels: null }]);
    }
    if (target.includes("generativelanguage.googleapis.com")) {
      assert.match(JSON.parse(init.body).contents[0].parts[0].text, /SAME specific benefit/);
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ verdicts: [{ index: 0, same_benefit: true, shared_benefit: "supports focus" }] }) }] } }] });
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const response = await handleApprovedClaimOptions(new Request("https://portal.test/api/approved-claim-options", {
      method: "POST", headers: { authorization: `Bearer ${token("oauth")}` }, body: JSON.stringify({ product: "Fruits", copy: "A creative option" }),
    }), { ...env, GEMINI_API_KEY: "test" }, async () => [Array(768).fill(1)]);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).matches[0], { id: itemId, copy: "Approved copy", path_type: "Path C",
      source: "legacy_approved", approved_channels: null });
  } finally { global.fetch = originalFetch; }
});

test("approved shortcut shows channel limitations and loads the selected copy", () => {
  const selected = [];
  const props = { options: [{ id: itemId, copy: "Approved wording", path_type: "Path C",
    source: "legacy_approved", approved_channels: null }], onUse: (copy) => selected.push(copy) };
  const html = renderToStaticMarkup(React.createElement(ApprovedClaimOptions, props));
  assert.match(html, /Pre-Approved Option Already on File/);
  assert.match(html, /Approved &amp; Locked/);
  assert.match(html, /Channel approval not recorded/);
  assert.match(html, /This is an approved claim — send submission form for channel approval/);
  const card = React.Children.toArray(ApprovedClaimOptions(props).props.children)[0];
  const button = React.Children.toArray(card.props.children).find((child) => child.type === "button");
  button.props.onClick();
  assert.deepEqual(selected, ["Approved wording"]);
});

test("exact channel status checks work without embeddings and return only approved copy metadata", async () => {
  const originalFetch = global.fetch;
  const option = { id: itemId, copy: "Approved wording", path_type: "Path A", source: "pipeline", approved_channels: ["Web"] };
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return Response.json({ email: "user@example.test", email_confirmed_at: "yes", app_metadata: { providers: ["google"] } });
    if (target.includes("/review_team_memberships?")) return Response.json([]);
    if (target.includes("/rpc/lookup_approved_claim_channels")) {
      assert.deepEqual(JSON.parse(init.body).p_channels, ["Packaging"]);
      return Response.json([option]);
    }
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const response = await handleApprovedClaimOptions(new Request("https://portal.test/api/approved-claim-options?exact=1", {
      method: "POST", headers: { authorization: `Bearer ${token("oauth")}` },
      body: JSON.stringify({ product: "Fruits", copies: ["Approved wording"], channels: ["Packaging"] }),
    }), env, async () => assert.fail("Exact metadata lookup must not consume embedding credits"));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).matches, [option]);
  } finally { global.fetch = originalFetch; }
});
