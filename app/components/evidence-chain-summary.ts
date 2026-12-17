import { isHumanTrial } from "./study-design";

export type SummaryNode = {
  id: string;
  node_type: string;
  label: string;
  properties: Record<string, unknown>;
  review_status: string;
  source_url?: string | null;
};

export type SummaryEdge = {
  id: string;
  source_id: string;
  target_id: string;
  relation_type: string;
  properties: Record<string, unknown>;
  review_status: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reportedForm(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim() || /^(?:unknown|not (?:reported|specified|available)|n\/a|none)$/i.test(value.trim())) return null;
  return value.trim();
}

function isWholePowder(form: string): boolean {
  return /\b(?:powder(?:ed)?|powdering)\b/i.test(form) && !/\b(?:extract|juice|concentrat\w*|isolat\w*)\b/i.test(form);
}

export function formCompatibilityLabel(compatibility: string): string {
  switch (compatibility) {
    case "route_mismatch": return "Route Mismatch (Topical — Not Oral)";
    case "route_review": return "Oral / Topical Routes — Check Methods";
    case "match": return "Whole-Food / Powder Match";
    case "different": return "Concentrated Extract / Juice";
    case "unspecified": return "Form Unspecified in Retrieved Excerpt";
    default: return "Form Needs Review";
  }
}

export function groupLabelConnections<T extends SummaryEdge>(edges: T[], nodes: SummaryNode[]): T[][] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const groups = new Map<string, T[]>();
  const result: T[][] = [];
  for (const edge of edges) {
    if (edge.relation_type !== "HAS_LABEL_INGREDIENT") {
      result.push([edge]);
      continue;
    }
    const node = byId.get(edge.target_id);
    const ingredient = node ? node.label.trim().toLowerCase().replace(/\s+/g, " ") : edge.target_id;
    const key = `${edge.source_id}:${ingredient}`;
    const group = groups.get(key);
    if (group) group.push(edge);
    else {
      const newGroup = [edge];
      groups.set(key, newGroup);
      result.push(newGroup);
    }
  }
  return result;
}

export function matchedTrialDoses(nodes: SummaryNode[], edges: SummaryEdge[]) {
  const activeNodes = new Map(nodes.filter((node) => node.review_status !== "rejected").map((node) => [node.id, node]));
  const activeEdges = edges.filter((edge) => edge.review_status !== "rejected" && activeNodes.has(edge.source_id) && activeNodes.has(edge.target_id));
  const labelEdges = activeEdges.filter((edge) => edge.relation_type === "HAS_LABEL_INGREDIENT");
  const labelIngredients = new Set(labelEdges.map((edge) => edge.target_id));
  const outcomes = new Set(activeEdges.filter((edge) => edge.relation_type === "ASSERTS_OUTCOME").map((edge) => edge.target_id));
  return Array.from(activeNodes.values()).flatMap((study) => {
    if (study.node_type !== "Study" || !isHumanTrial(
      typeof study.properties.design === "string" ? study.properties.design : "", study.properties.study_kind === "human",
    ) || !activeEdges.some((edge) => edge.source_id === study.id && edge.relation_type === "MEASURED_OUTCOME" && outcomes.has(edge.target_id))) return [];
    const tested = activeEdges.filter((edge) => edge.source_id === study.id && edge.relation_type === "TESTED_INGREDIENT" && labelIngredients.has(edge.target_id));
    const ingredients = tested
      .map((edge) => activeNodes.get(edge.target_id)?.label).filter((label): label is string => Boolean(label));
    if (!ingredients.length) return [];
    const dose = typeof study.properties.dose === "string" && study.properties.dose.trim() ? study.properties.dose : "Not reported";
    const form = reportedForm(study.properties.form);
    const route = reportedForm(study.properties.route);
    const productForms = tested.flatMap((edge) => labelEdges.filter((label) => label.target_id === edge.target_id).flatMap((label) => {
      const observations = label.properties.label_observations;
      return Array.isArray(observations) && observations.length
        ? observations.map((observation) => isRecord(observation) ? reportedForm(observation.form) : null)
        : [reportedForm(label.properties.form)];
    }));
    const productIsPowder = productForms.length > 0 && productForms.every((value) => value !== null && isWholePowder(value));
    const isConcentrated = (value: string) => /\b(?:extract(?:s|ed)?|juice|concentrat\w*|isolat\w*)\b/i.test(value)
      && !/\b(?:no|not|without|non)[-\s]+(?:\w+[-\s]+){0,2}(?:extract|juice|concentrat\w*|isolat\w*)\b/i.test(value);
    const titleForm = isConcentrated(study.label) ? study.label.match(/\b(?:seed\s+extract|extract(?:s|ed)?|juice|concentrat\w*|isolat\w*)\b/i)?.[0] : null;
    const concentrated = (form !== null && isConcentrated(form)) || Boolean(titleForm);
    const topical = [route, form, study.label].some((value) => value !== null
      && /\b(?:topical(?:ly)?|dermal|cream|lotion|ointment|applied to (?:the )?skin)\b/i.test(value)
      && !/\b(?:not|non|without)[-\s]+(?:topical|dermal)\b/i.test(value));
    const oral = [route, form, study.label].some((value) => value !== null
      && /\b(?:oral(?:ly)?|ingest(?:ed|ion)?)\b/i.test(value)
      && !/\b(?:not|non|without)[-\s]+oral\b/i.test(value));
    const compatibility = topical ? oral ? "route_review" : "route_mismatch" : concentrated ? "different" : !form ? "unspecified"
      : study.properties.tested_ingredient_count === 1 && tested.length === 1 && study.properties.material_kind === "whole_food"
        && productIsPowder && isWholePowder(form) && /\bwhole\b/i.test(form) ? "match" : "review";
    const displayForm = titleForm && (!form || !isConcentrated(form))
      ? `${form || "Not specified"} (title mentions ${titleForm}; verify preparation)` : form || "Not specified";
    return [{ id: study.id, title: study.label, ingredients, dose, form: displayForm, compatibility, productIsPowder, sourceUrl: study.source_url || null }];
  });
}

export function summarizeEvidenceChain(nodes: SummaryNode[], edges: SummaryEdge[], warnings: string[]) {
  const activeNodes = new Map(nodes.filter((node) => node.review_status !== "rejected").map((node) => [node.id, node]));
  const activeEdges = edges.filter((edge) => edge.review_status !== "rejected"
    && activeNodes.has(edge.source_id) && activeNodes.has(edge.target_id));
  const labelEdges = activeEdges.filter((edge) => edge.relation_type === "HAS_LABEL_INGREDIENT");
  const ingredientName = (id: string) => activeNodes.get(id)?.label.trim().toLowerCase().replace(/\s+/g, " ");
  const ingredients = new Set(labelEdges.map((edge) => ingredientName(edge.target_id)).filter((name): name is string => Boolean(name)));
  const asserted = new Set(activeEdges.filter((edge) => edge.relation_type === "ASSERTS_OUTCOME").map((edge) => edge.target_id));
  const studies = Array.from(activeNodes.values()).filter((node) => node.node_type === "Study");
  const relevantIngredients = new Map<string, { label: string; trials: Set<string> }>();
  const matchedHumanTrials = new Set<string>();
  for (const study of studies) {
    const measured = activeEdges.some((edge) => edge.source_id === study.id
      && edge.relation_type === "MEASURED_OUTCOME" && asserted.has(edge.target_id));
    if (!measured) continue;
    const design = typeof study.properties.design === "string" ? study.properties.design : "";
    if (!isHumanTrial(design, study.properties.study_kind === "human")) continue;
    const tested = activeEdges.filter((edge) => edge.source_id === study.id && edge.relation_type === "TESTED_INGREDIENT");
    for (const edge of tested) {
      const name = ingredientName(edge.target_id);
      const label = activeNodes.get(edge.target_id)?.label;
      if (!name || !label || !ingredients.has(name)) continue;
      const trial = typeof study.properties.evidence_id === "string" && study.properties.evidence_id
        ? study.properties.evidence_id : study.source_url || study.id;
      const ingredient = relevantIngredients.get(name) || { label, trials: new Set<string>() };
      ingredient.trials.add(trial);
      relevantIngredients.set(name, ingredient);
      matchedHumanTrials.add(trial);
    }
  }
  const observations = labelEdges.flatMap((edge) => {
    const values = edge.properties.label_observations;
    return Array.isArray(values) && values.some(isRecord) ? values.filter(isRecord) : [edge.properties];
  });
  const blendTotals = Array.from(new Set(observations.flatMap((observation) =>
    typeof observation.blend_total === "string" && observation.blend_total.trim() ? [observation.blend_total.trim()] : [])));
  const missingDose = observations.some((observation) => !observation.ingredient_dose);
  const doseGap = missingDose || warnings.some((warning) => /dose|formulation|forms differ/i.test(warning));
  const labelGap = !ingredients.size || warnings.some((warning) => /multiple public images|label.*missing/i.test(warning));
  const studyCount = studies.length;
  const status = matchedHumanTrials.size ? "Candidate Studies Matched — Pending Academic Studies Dose & Form Review" : "Needs Academic Studies Study Match";
  const conventional = Array.from(activeNodes.values()).some((node) => node.node_type === "Product" && node.properties.product_category === "conventional_food");
  const labelSentence = ingredients.size
    ? conventional
      ? `${ingredients.size} label nutrient${ingredients.size === 1 ? " was" : "s were"} extracted from Nutrition Facts; ${relevantIngredients.size} ${relevantIngredients.size === 1 ? "has" : "have"} a candidate link to the claim outcome.`
      : `${ingredients.size} label ingredient${ingredients.size === 1 ? " was" : "s were"} extracted from official images; ${relevantIngredients.size} ${relevantIngredients.size === 1 ? "has" : "have"} a candidate link to the claim outcome.`
    : "No label ingredients were extracted, so a product match cannot be assessed.";
  const trialSentence = matchedHumanTrials.size
    ? `${matchedHumanTrials.size} ingredient-matched human trial${matchedHumanTrials.size === 1 ? " was" : "s were"} identified; Academic Studies and Legal must review the evidence and its fit before use.`
    : `${studyCount} stud${studyCount === 1 ? "y is" : "ies are"} available for matching, but no ingredient-matched human trial for the claim outcome was identified; Academic Studies should investigate the gap.`;
  const actions: Array<{ label: string; text: string }> = [];
  if (labelGap) actions.push({ label: "Label check", text: ingredients.size ? "Confirm the current label image and extracted details." : "Locate and verify the official label ingredients." });
  actions.push({ label: "Study match", text: matchedHumanTrials.size
    ? "Review the ingredient-matched human trial and its relevance to this claim."
    : "Find human trials testing label ingredients against the claim outcome." });
  if (doseGap) actions.push({ label: "Dosage check", text: `${blendTotals.length ? `Label blend total${blendTotals.length === 1 ? "" : "s"}: ${blendTotals.join(", ")}. ` : ""}Academic Studies should compare ingredient amounts and forms with the studies.` });
  actions.push({ label: "Review", text: "Academic Studies and Legal should verify AI-extracted facts and approve or reject the study links before marketing use." });
  return { status, bottomLine: `${labelSentence} ${trialSentence}`, actions: actions.slice(0, 4), ingredients: Array.from(relevantIngredients.values())
    .map(({ label, trials }) => ({ label, count: trials.size }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, 5) };
}
