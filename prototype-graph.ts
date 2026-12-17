import { qualifyingNutrients, type LabelNutrient } from "./supplement-nutrients";
import type { CachedNutrition } from "./guiltless-nutrition";
export type ReviewStatus = "unverified" | "approved" | "rejected";
export type NodeType = "MarketingClaim" | "Outcome" | "Study" | "Ingredient" | "Population" | "Product";
export type RelationType = "ASSERTS_OUTCOME" | "MEASURED_OUTCOME" | "TESTED_INGREDIENT" | "EVALUATED_POPULATION" | "HAS_LABEL_INGREDIENT";

export interface GraphNode {
  id: string;
  run_id: string;
  node_type: NodeType;
  label: string;
  properties: Record<string, unknown>;
  source_url: string | null;
  review_status?: ReviewStatus;
}

export interface GraphEdge {
  id: string;
  run_id: string;
  source_id: string;
  target_id: string;
  relation_type: RelationType;
  properties: Record<string, unknown>;
  source_url: string | null;
  review_status?: ReviewStatus;
}

export interface LabelPanel {
  name: string;
  source_image_url: string;
  source_product?: string;
  verification_warning?: string;
  serving_size: string | null;
  blend_total: string | null;
  proprietary_blend: boolean | null;
  form: string | null;
  ingredients: Array<{ name: string; form: string | null; dose: string | null }>;
  // Top-panel quantified nutrients; stored beside, never instead of, the blend ingredients.
  nutrients?: LabelNutrient[];
}

export interface StudyFacts {
  title: string;
  source_url: string | null;
  evidence_id: string | null;
  design: string | null;
  study_kind: "human" | "animal" | "in_vitro" | "unknown";
  sample_size: string | null;
  year: string | null;
  population: string | null;
  dose: string | null;
  form: string | null;
  route?: string | null;
  material_kind: "isolated" | "whole_food" | "blend" | "unknown";
  ingredients: string[];
  outcomes: string[];
  outcome_matches?: Array<{ measured: string; claim: string }>;
}

export interface GraphInput {
  runId: string;
  claim: string;
  claimOutcomes: string[];
  claimPopulation: string | null;
  product: string;
  productUrl: string;
  panels: LabelPanel[];
  studies: StudyFacts[];
  labelIngredientsOnly?: boolean;
  conventionalVariety?: string | null;
  conventionalNutrition?: CachedNutrition | null;
}

export function isAllowedReviewer(email: string, domain: string | undefined, allowlist: string | undefined): boolean {
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(normalized)) return false;
  const configuredDomain = (domain === undefined ? "@balanceofnature.com" : domain.trim()).toLowerCase();
  const normalizedDomain = configuredDomain.startsWith("@") ? configuredDomain : `@${configuredDomain}`;
  const domainAllowed = /^@[a-z0-9.-]+$/.test(normalizedDomain) && normalized.endsWith(normalizedDomain);
  return domainAllowed || (allowlist || "").split(",").some((entry) => entry.trim().toLowerCase() === normalized);
}

export function labelImageUrls(markdown: string, pageUrl: string): string[] {
  const urls = new Set<string>();
  for (const match of Array.from(markdown.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^)]*["'])?\)/g))) {
    const raw = match[2].replace(/&amp;/g, "&");
    if (!/supplement[\s_-]*facts|facts[\s_-]*supplement/i.test(`${match[1]} ${raw}`)) continue;
    try {
      const url = new URL(raw, pageUrl);
      if (url.protocol !== "https:" || !["balanceofnature.com", "www.balanceofnature.com"].includes(url.hostname)) continue;
      urls.add(url.toString());
    } catch {
      continue;
    }
  }
  return Array.from(urls).slice(0, 8);
}

function key(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function ingredientKey(value: string): string {
  return key(value.replace(/\([^)]*\)/g, "")).split(" ").map((word) => {
    if (word.endsWith("berries")) return `${word.slice(0, -7)}berry`;
    if (word.endsWith("cherries")) return `${word.slice(0, -7)}cherry`;
    if (word.length > 3 && word.endsWith("s") && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
    return word;
  }).join(" ");
}

function alignsWithOutcome(measured: string, claimed: string): boolean {
  if (key(measured) === key(claimed)) return true;
  // Specific cognitive endpoints can be candidates for a broad cognitive-function claim, not vice versa.
  return /^(?:overall |general |healthy )?(?:cognitive (?:function|health|performance)|cognition)$/i.test(claimed.trim())
    && /\b(?:memory|recall|recognition|cognition|cognitive)\b/i.test(measured)
    && !/\b(?:no|not|without|unrelated)\b/i.test(measured);
}

export function buildPrototypeGraph(input: GraphInput): { nodes: GraphNode[]; edges: GraphEdge[]; claimId: string } {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const entities = new Map<string, GraphNode>();
  const addNode = (nodeType: NodeType, label: string, properties: Record<string, unknown>, sourceUrl: string | null): GraphNode => {
    const node = { id: crypto.randomUUID(), run_id: input.runId, node_type: nodeType, label, properties, source_url: sourceUrl };
    nodes.push(node);
    return node;
  };
  const entity = (nodeType: "Outcome" | "Ingredient", label: string): GraphNode => {
    const entityKey = `${nodeType}:${key(label)}`;
    const existing = entities.get(entityKey);
    if (existing) return existing;
    const node = addNode(nodeType, label, {}, null);
    entities.set(entityKey, node);
    return node;
  };
  const addEdge = (source: GraphNode, target: GraphNode, relation: RelationType, properties: Record<string, unknown>, sourceUrl: string | null) => {
    edges.push({ id: crypto.randomUUID(), run_id: input.runId, source_id: source.id, target_id: target.id, relation_type: relation, properties, source_url: sourceUrl });
  };
  const claim = addNode("MarketingClaim", input.claim, { population: input.claimPopulation }, null);
  const labelWarnings = Array.from(new Set(input.panels.flatMap((panel) => panel.verification_warning ? [panel.verification_warning] : [])));
  const product = addNode("Product", input.product, { product_page_url: input.productUrl,
    ...(input.conventionalVariety !== undefined ? { product_category: "conventional_food", variety: input.conventionalVariety,
      nutrition: input.conventionalNutrition ?? null } : {}),
    ...(labelWarnings.length ? { label_warnings: labelWarnings } : {}) }, input.productUrl);
  const labelEdges = new Map<string, GraphEdge>();
  const labelNodes = new Map<string, GraphNode>();
  for (const outcome of Array.from(new Set(input.claimOutcomes))) {
    addEdge(claim, entity("Outcome", outcome), "ASSERTS_OUTCOME", {}, null);
  }
  for (const panel of input.panels) {
    const quantified = qualifyingNutrients(panel.nutrients).map((nutrient) => ({
      name: nutrient.nutrient_name, form: null,
      dose: [nutrient.amount !== null ? `${nutrient.amount}${nutrient.unit ?? ""}` : null, nutrient.percent_dv !== null ? `${nutrient.percent_dv}% DV` : null].filter(Boolean).join(", ") || null,
    }));
    for (const ingredient of [...panel.ingredients, ...quantified.filter((item) => !panel.ingredients.some((existing) => existing.name.trim().toLowerCase() === item.name.trim().toLowerCase()))]) {
      const labelKey = key(ingredient.name);
      const observation = {
        panel: panel.name,
        serving_size: panel.serving_size,
        blend_total: panel.blend_total,
        proprietary_blend: panel.proprietary_blend,
        form: ingredient.form || panel.form,
        ingredient_dose: ingredient.dose,
        source_image_url: panel.source_image_url,
      };
      const existing = labelEdges.get(labelKey);
      if (existing) {
        const observations = existing.properties.label_observations;
        if (Array.isArray(observations) && !observations.some((item) => JSON.stringify(item) === JSON.stringify(observation))) {
          observations.push(observation);
        }
      } else {
        addEdge(product, entity("Ingredient", ingredient.name), "HAS_LABEL_INGREDIENT", {
          ...observation, product_page_url: input.productUrl, label_observations: [observation],
        }, panel.source_image_url);
        labelEdges.set(labelKey, edges[edges.length - 1]);
      }
      const normalized = ingredientKey(ingredient.name);
      const node = entity("Ingredient", ingredient.name);
      if (!labelNodes.has(normalized)) labelNodes.set(normalized, node);
    }
  }
  if (input.conventionalNutrition) {
    const { facts, source_url: sourceUrl } = input.conventionalNutrition;
    for (const [name, percentDv] of Object.entries(facts.dv)) {
      const row = facts.nutrients?.find((nutrient) => ingredientKey(nutrient.nutrient_name) === ingredientKey(name));
      const dose = [row?.amount !== null && row?.amount !== undefined && row.unit ? `${row.amount} ${row.unit}` : null, `${percentDv}% DV`].filter(Boolean).join(", ");
      const node = entity("Ingredient", name);
      const observation = { panel: `${facts.variety} Nutrition Facts`, serving_size: facts.serving_size,
        blend_total: null, proprietary_blend: null, form: null, ingredient_dose: dose, source_url: sourceUrl };
      addEdge(product, node, "HAS_LABEL_INGREDIENT", { ...observation, label_observations: [observation] }, sourceUrl);
      labelNodes.set(ingredientKey(name), node);
    }
  }
  for (const study of input.studies) {
    const studyNode = addNode("Study", study.title, {
      evidence_id: study.evidence_id, design: study.design, study_kind: study.study_kind,
      sample_size: study.sample_size, year: study.year, population: study.population,
      dose: study.dose, form: study.form, route: study.route ?? null, material_kind: study.material_kind,
      tested_ingredient_count: study.ingredients.length,
    }, study.source_url);
    const outcomeTargets = new Set<string>();
    for (const outcome of Array.from(new Set(study.outcomes))) {
      const matching = input.claimOutcomes.filter((claimed) => alignsWithOutcome(outcome, claimed)
        || study.outcome_matches?.some((match) => key(match.measured) === key(outcome) && key(match.claim) === key(claimed)));
      for (const target of matching.length ? matching : [outcome]) {
        const node = entity("Outcome", target);
        if (outcomeTargets.has(node.id)) continue;
        outcomeTargets.add(node.id);
        addEdge(studyNode, node, "MEASURED_OUTCOME", { measured_outcome: outcome }, study.source_url);
      }
    }
    const ingredientTargets = new Set<string>();
    for (const ingredient of Array.from(new Set(study.ingredients))) {
      const labelNode = labelNodes.get(ingredientKey(ingredient));
      if (input.labelIngredientsOnly && !labelNode) continue;
      const node = labelNode || entities.get(`Ingredient:${key(ingredient)}`) || entity("Ingredient", ingredient);
      if (ingredientTargets.has(node.id)) continue;
      ingredientTargets.add(node.id);
      addEdge(studyNode, node, "TESTED_INGREDIENT", {
        dose: study.dose, form: study.form, material_kind: study.material_kind, tested_ingredient: ingredient,
      }, study.source_url);
    }
    if (study.population) {
      addEdge(studyNode, addNode("Population", study.population, { study_kind: study.study_kind }, study.source_url),
        "EVALUATED_POPULATION", {}, study.source_url);
    }
  }
  return { nodes, edges, claimId: claim.id };
}

export function graphWarnings(nodes: GraphNode[], edges: GraphEdge[]): string[] {
  const warnings = new Set<string>();
  if (nodes.some((node) => node.review_status === "rejected")
    || edges.some((edge) => edge.review_status === "rejected"
      && edge.relation_type !== "MEASURED_OUTCOME" && edge.relation_type !== "TESTED_INGREDIENT")) {
    warnings.add("This older graph contains rejected facts; regenerate it if those facts need to be reconsidered.");
  }
  const activeNodes = new Map(nodes.filter((n) => n.review_status !== "rejected").map((n) => [n.id, n]));
  for (const node of Array.from(activeNodes.values())) {
    if (node.node_type === "Product" && Array.isArray(node.properties.label_warnings)) {
      for (const warning of node.properties.label_warnings) {
        if (typeof warning === "string" && warning.trim()) warnings.add(warning);
      }
    }
  }
  const activeEdges = edges.filter((e) => e.review_status !== "rejected" && activeNodes.has(e.source_id) && activeNodes.has(e.target_id));
  const claims = nodes.filter((n) => n.node_type === "MarketingClaim");
  const studies = nodes.filter((n) => n.node_type === "Study" && activeNodes.has(n.id));
  const labels = activeEdges.filter((e) => e.relation_type === "HAS_LABEL_INGREDIENT").flatMap((edge) => {
    const observations = edge.properties.label_observations;
    if (!Array.isArray(observations) || !observations.length) return [edge];
    return observations.flatMap((observation: unknown) =>
      typeof observation === "object" && observation !== null && !Array.isArray(observation)
        ? [{ ...edge, properties: { ...edge.properties, ...observation },
          source_url: "source_image_url" in observation && typeof observation.source_image_url === "string" ? observation.source_image_url : edge.source_url }]
        : []);
  });
  const labelIngredientCount = new Set(labels.map((label) => label.target_id)).size;
  const conventional = Array.from(activeNodes.values()).some((node) => node.node_type === "Product" && node.properties.product_category === "conventional_food");
  if (!labels.length) warnings.add(conventional
    ? "No usable variety-specific Nutrition Facts were available; verify the label before relying on nutrient claims."
    : "No usable public label ingredients were extracted; the product link is unknown.");
  const panelImages = new Map<string, Set<string>>();
  for (const label of labels) {
    if (typeof label.properties.panel !== "string" || !label.source_url) continue;
    const images = panelImages.get(key(label.properties.panel)) || new Set<string>();
    images.add(label.source_url);
    panelImages.set(key(label.properties.panel), images);
  }
  if (Array.from(panelImages.values()).some((images) => images.size > 1)) {
    warnings.add("Multiple public images describe the same label panel; verify which revision is current before relying on it.");
  }
  if (labels.some((e) => e.properties.proprietary_blend === true && !e.properties.ingredient_dose)) {
    warnings.add("Exact sub-ingredient dose undisclosed on public label; compare doses with a human reviewer.");
  }
  if (labels.some((e) => e.properties.proprietary_blend !== true && !e.properties.ingredient_dose)) {
    warnings.add("An ingredient dose was not extracted from the label; verify whether it is undisclosed or unreadable.");
  }
  if (!conventional && labels.some((e) => !e.properties.serving_size || !e.properties.blend_total || !e.properties.form)) {
    warnings.add("Serving size, blend weight, or form is missing from at least one extracted label; verify the source.");
  }
  if (!studies.length) warnings.add("No matching study was retrieved; evidence links are missing.");
  for (const study of studies) {
    const p = study.properties;
    if (!study.source_url) warnings.add(`${study.label}: no accessible source link was supplied; locate the study before review.`);
    if (p.study_kind === "animal" || p.study_kind === "in_vitro") {
      warnings.add(`${study.label}: preclinical evidence is not a human trial.`);
    } else if (p.study_kind !== "human") {
      warnings.add(`${study.label}: study population or human status is unknown.`);
    }
    const design = typeof p.design === "string" ? p.design : "";
    const rct = (/\brct\b/i.test(design)
      || (/\brandomi[sz]ed\b/i.test(design) && /\bcontrolled\b/i.test(design) && /\btrial\b/i.test(design)))
      && !/\b(?:non[-\s]?randomi[sz]ed|not\s+randomi[sz]ed|non[-\s]?controlled|uncontrolled)\b/i.test(design);
    if (p.study_kind !== "human" || !rct) {
      warnings.add(`${study.label}: a human randomized trial is not established by the extracted design.`);
    }
    const claimPopulation = claims[0]?.properties.population;
    if (claimPopulation && p.population && key(String(claimPopulation)) !== key(String(p.population))) {
      warnings.add(`${study.label}: claim and study populations differ or require human comparison.`);
    } else if (!claimPopulation || !p.population) {
      warnings.add(`${study.label}: claim or study population is unspecified.`);
    }
    const tested = activeEdges.filter((e) => e.relation_type === "TESTED_INGREDIENT" && e.source_id === study.id);
    if (!tested.length || !tested.some((e) => labels.some((label) => label.target_id === e.target_id))) {
      warnings.add(`${study.label}: no exact ingredient link to the public product label was found.`);
    }
    if (p.material_kind === "isolated" && tested.some((e) => labels.some((label) =>
      label.target_id === e.target_id && (label.properties.proprietary_blend === true || labelIngredientCount > 1)))) {
      warnings.add(`${study.label}: isolated compound versus a multi-ingredient product requires form and formulation review.`);
    }
    if (!p.dose || !tested.length || tested.some((e) => labels.some((label) => label.target_id === e.target_id && !label.properties.ingredient_dose))) {
      warnings.add(`${study.label}: study and label ingredient doses cannot be established as comparable.`);
    }
    if (!p.form) warnings.add(`${study.label}: the tested ingredient form is unknown.`);
    if (p.dose && tested.some((e) => labels.some((label) => label.target_id === e.target_id
      && label.properties.ingredient_dose && key(String(label.properties.ingredient_dose)) !== key(String(p.dose))))) {
      warnings.add(`${study.label}: study and label doses differ or require unit and serving comparison.`);
    }
    if (p.form && tested.some((e) => labels.some((label) => label.target_id === e.target_id
      && label.properties.form && key(String(label.properties.form)) !== key(String(p.form))))) {
      warnings.add(`${study.label}: study and label forms differ or require human comparison.`);
    }
  }
  const asserted = activeEdges.filter((e) => e.relation_type === "ASSERTS_OUTCOME");
  const complete = asserted.some((claimEdge) => activeEdges.some((measured) =>
    measured.relation_type === "MEASURED_OUTCOME" && measured.target_id === claimEdge.target_id
    && activeEdges.some((tested) => tested.relation_type === "TESTED_INGREDIENT" && tested.source_id === measured.source_id
      && labels.some((label) => label.target_id === tested.target_id))));
  if (!complete) warnings.add("The claim → outcome → study → ingredient → product chain is incomplete.");
  if (edges.some((e) => (e.relation_type === "MEASURED_OUTCOME" || e.relation_type === "TESTED_INGREDIENT") && e.review_status !== "approved")) {
    warnings.add("Study substantiation links are unverified or rejected; they do not establish substantiation.");
  }
  return Array.from(warnings);
}
