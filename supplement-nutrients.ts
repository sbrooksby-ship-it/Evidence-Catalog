// Top-panel quantified Supplement Facts nutrients (e.g. "Dietary Fiber 8g, 29% DV"). Used only by the
// dietary_supplement branch; conventional foods use Nutrition Facts in conventional-food.ts instead.

export interface LabelNutrient {
  nutrient_name: string;
  amount: number | null;
  unit: string | null;
  percent_dv: number | null;
}

const SUBSTANCE_UNITS = /^(?:g|mg|mcg|µg|ug|iu)$/i;

export function parseNutrients(value: unknown): LabelNutrient[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const nutrients: LabelNutrient[] = [];
  for (const item of value.slice(0, 40)) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const name = typeof record.nutrient_name === "string" ? record.nutrient_name.trim() : "";
    const number = (field: unknown) => typeof field === "number" && Number.isFinite(field) && field >= 0 ? field : null;
    const key = name.toLowerCase();
    if (!name || name.length > 80 || seen.has(key)) continue;
    const amount = number(record.amount);
    const percentDv = number(record.percent_dv);
    if (amount === null && percentDv === null) continue;
    seen.add(key);
    nutrients.push({
      nutrient_name: name, amount,
      unit: typeof record.unit === "string" && record.unit.trim() ? record.unit.trim().slice(0, 12) : null,
      percent_dv: percentDv,
    });
  }
  return nutrients;
}

export function mergeNutrients(...lists: Array<LabelNutrient[] | undefined>): LabelNutrient[] {
  const merged = new Map<string, LabelNutrient>();
  for (const nutrient of lists.flatMap((list) => list ?? [])) {
    const key = nutrient.nutrient_name.trim().toLowerCase();
    if (!merged.has(key)) merged.set(key, nutrient);
  }

  return Array.from(merged.values());
}

export function nutrientsFromLabelExtractions(labels: unknown): LabelNutrient[] {
  if (!Array.isArray(labels)) return [];
  return mergeNutrients(...labels.flatMap((label: unknown) => {
    if (typeof label !== "object" || label === null || !("extracted_facts" in label) || !Array.isArray(label.extracted_facts)) return [];
    return label.extracted_facts.flatMap((panel: unknown) =>
      typeof panel === "object" && panel !== null && "nutrients" in panel ? [parseNutrients(panel.nutrients)] : []);
  }));
}

// FDA nutrient content claim tier from %DV: >= 20% "High in / Excellent source of", >= 10% "Good source of".
export function nutrientClaimTier(nutrient: LabelNutrient): "high" | "good_source" | null {
  if (nutrient.percent_dv === null) return null;
  return nutrient.percent_dv >= 20 ? "high" : nutrient.percent_dv >= 10 ? "good_source" : null;
}

// A nutrient is a primary search entity when it carries >= 10% DV or a quantified gram/mg amount.
export function qualifyingNutrients(nutrients: LabelNutrient[] | undefined): LabelNutrient[] {
  return (nutrients ?? []).filter((nutrient) => nutrientClaimTier(nutrient) !== null
    || (nutrient.amount !== null && nutrient.amount > 0 && nutrient.unit !== null && SUBSTANCE_UNITS.test(nutrient.unit)));
}

export function nutrientClaimEligibility(panels: Array<{ nutrients?: LabelNutrient[] }>): Array<LabelNutrient & { eligible_claims: string[] }> {
  return qualifyingNutrients(mergeNutrients(...panels.map((panel) => panel.nutrients))).map((nutrient) => {
    const tier = nutrientClaimTier(nutrient);
    return {
      ...nutrient,
      eligible_claims: tier === "high" ? [`Good source of ${nutrient.nutrient_name}`, `High in ${nutrient.nutrient_name}`, `Excellent source of ${nutrient.nutrient_name}`]
        : tier === "good_source" ? [`Good source of ${nutrient.nutrient_name}`] : [],
    };
  });
}

export function nutrientSearchNames(panels: Array<{ nutrients?: LabelNutrient[] }>): string[] {
  return nutrientClaimEligibility(panels).map((nutrient) => nutrient.nutrient_name);
}
