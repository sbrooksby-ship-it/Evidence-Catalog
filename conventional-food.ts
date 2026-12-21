// FDA conventional-food rulebook (21 CFR Part 101) for Guiltless Snacks. It is intentionally separate from the
// dietary-supplement rulebook in compliance-policy.ts; callers must branch on product_category, never merge them.

export const GUILTLESS_VARIETIES = ["Apples", "Bananas", "Strawberries", "Peaches", "Pineapple", "Mango", "Mixed Berry"] as const;
export type GuiltlessVariety = string;

export interface NutritionFacts {
  variety: string;
  serving_size: string | null;
  calories: number | null;
  total_fat_g: number | null;
  total_sugars_g: number | null;
  added_sugars_g: number | null;
  dietary_fiber_g: number | null;
  protein_g: number | null;
  ingredients?: string[];
  nutrients?: Array<{ nutrient_name: string; amount: number | null; unit: string | null; percent_dv: number | null }>;
  // Percent Daily Value keyed by lower-case nutrient name, e.g. { "vitamin c": 25, "dietary fiber": 11 }.
  dv: Record<string, number>;
}

const VARIETY_PATTERNS: Array<[GuiltlessVariety, RegExp]> = [
  ["Mixed Berry", /\b(?:mixed[-\s]+)?berr(?:y|ies)\b/i],
  ["Apples", /\bapples?\b/i],
  ["Bananas", /\b(?:bananas?|bannanas?)\b/i],
  ["Strawberries", /\bstrawberr(?:y|ies)\b/i],
  ["Peaches", /\bpeach(?:es)?\b/i],
  ["Pineapple", /\bpineapples?\b/i],
  ["Mango", /\bmango(?:s|es)?\b/i],
];

export function detectVariety(...texts: string[]): GuiltlessVariety | null {
  for (const text of texts) {
    for (const [variety, pattern] of VARIETY_PATTERNS) if (pattern.test(text)) return variety;
  }
  return null;
}

export function detectVarieties(text: string, knownVarieties: readonly string[] = []): GuiltlessVariety[] {
  const found = VARIETY_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([variety]) => variety);
  for (const variety of knownVarieties) {
    if (GUILTLESS_VARIETIES.some((known) => known.toLowerCase() === variety.toLowerCase())) continue;
    const forms = [variety];
    if (/ies$/i.test(variety)) forms.push(`${variety.slice(0, -3)}y`);
    else if (/s$/i.test(variety) && !/(?:ss|us)$/i.test(variety)) forms.push(variety.slice(0, -1));
    const matches = forms.some((form) => {
      const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "[-\\s]+");
      return new RegExp(`(?:^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, "i").test(text);
    });
    if (matches) found.push(variety);
  }
  return Array.from(new Set(found));
}

export function detectUniqueVariety(text: string, knownVarieties: readonly string[] = []): GuiltlessVariety | null {
  const found = detectVarieties(text, knownVarieties);
  return found.length === 1 ? found[0] : null;
}

export function resolveVariety(...texts: string[]): GuiltlessVariety | null {
  return resolveCatalogVariety([], ...texts);
}

export function resolveCatalogVariety(knownVarieties: readonly string[], ...texts: string[]): GuiltlessVariety | null {
  for (const text of texts) {
    const found = detectVarieties(text, knownVarieties);
    if (found.length) return found.length === 1 ? found[0] : null;
  }
  return null;
}

export const VARIETY_PAGES: Record<string, string> = {
  Apples: "https://balanceofnature.com/collections/freeze-dried-snacks-single-flavors",
  Bananas: "https://balanceofnature.com/products/freeze-dried-bananas",
  Strawberries: "https://balanceofnature.com/products/freeze-dried-strawberries",
  Peaches: "https://balanceofnature.com/collections/freeze-dried-snacks-single-flavors",
  Pineapple: "https://balanceofnature.com/products/freeze-dried-pineapples",
  Mango: "https://balanceofnature.com/products/freeze-dried-mangos",
  "Mixed Berry": "https://balanceofnature.com/collections/freeze-dried-snacks-single-flavors",
};

const NUTRIENTS: Array<[string, RegExp]> = [
  ["dietary fiber", /\b(?:dietary\s+)?fib(?:er|re)\b/i],
  ["vitamin c", /\bvitamin\s+c\b/i],
  ["vitamin a", /\bvitamin\s+a\b/i],
  ["vitamin k", /\bvitamin\s+k\b/i],
  ["vitamin d", /\bvitamin\s+d\b/i],
  ["vitamin e", /\bvitamin\s+e\b/i],
  ["vitamin b12", /\bvitamin\s+b-?12\b/i],
  ["vitamin b6", /\bvitamin\s+b-?6\b/i],
  ["potassium", /\bpotassium\b/i],
  ["calcium", /\bcalcium\b/i],
  ["iron", /\biron\b/i],
  ["magnesium", /\bmagnesium\b/i],
  ["manganese", /\bmanganese\b/i],
  ["folate", /\bfolate\b/i],
  ["phosphorus", /\bphosphorus\b/i],
  ["selenium", /\bselenium\b/i],
  ["iodine", /\biodine\b/i],
  ["choline", /\bcholine\b/i],
  ["chromium", /\bchromium\b/i],
  ["molybdenum", /\bmolybdenum\b/i],
  ["chloride", /\bchloride\b/i],
  ["biotin", /\bbiotin\b/i],
  ["pantothenic acid", /\bpantothenic\s+acid\b/i],
  ["zinc", /\bzinc\b/i],
  ["copper", /\bcopper\b/i],
  ["thiamin", /\bthiamin(?:e)?\b/i],
  ["riboflavin", /\briboflavin\b/i],
  ["niacin", /\bniacin\b/i],
  ["protein", /\bprotein\b/i],
];

const DISEASE_CLAIM = /\b(?:treat(?:s|ing|ment)?|cur(?:e|es|ing)|prevent(?:s|ing|ion)?|heal(?:s|ing)?|reverses?|diagnos\w*|(?:lower|reduce|fight|combat|protect\s+against)s?\s+(?:the\s+risk\s+of\s+)?(?:cancer|diabetes|heart\s+disease|cholesterol|blood\s+pressure|inflammation|disease|obesity)|(?:cancer|diabetes|heart\s+disease|alzheimer'?s|arthritis|hypertension)\b)/i;
const SPECIFIC_CLAIM_TOPIC = /\b(?:fib(?:er|re)|vitamin|potassium|calcium|iron|magnesium|manganese|folate|protein|sugars?|calories?|fat|sodium|cholesterol|antioxidants?)\b/i;
const LEVEL_CLAIM = /\b(excellent\s+source\s+of|good\s+source\s+of|high\s+in|rich\s+in|provides|contains|source\s+of|more|extra)\s+([^.,;!?]*)/i;
const ADDED_SUGAR_CLAIM = /\b(?:(?:no|zero|without)\s+added\s+sugars?|0(?:\.0+)?\s*g(?:rams?)?\s+(?:of\s+)?added\s+sugars?)\b/i;
const PHYSIOLOGICAL_CLAIM = /\b(?:supports?|helps?|promotes?|improves?|boosts?|enhances?|maintains?|aids?|protects?|regulates?)\b[^.!?;]{0,80}\b(?:immune|immunity|digest(?:ion|ive)?|regularity|gut|health|energy|blood|body|heart|sleep|metaboli\w*|wellness|function)\b/i;

export type NutritionClaimCandidate = { nutrient: string; percent_dv: number | null; amount: string | null; claims: string[] };

// These are threshold matches, not a determination that every FDA condition is met.
export function nutritionClaimCandidates(facts: NutritionFacts | null): NutritionClaimCandidate[] {
  if (!facts) return [];
  const excluded = /^(?:added sugars?|total sugars?|sugars?|total fat|saturated fat|trans fat|cholesterol|sodium|total carbohydrate|carbohydrates?)$/i;
  const candidates: NutritionClaimCandidate[] = Object.entries(facts.dv).flatMap(([nutrient, percent_dv]) => {
    if (excluded.test(nutrient) || percent_dv < 10 || !/^[a-z][a-z0-9 -]{0,60}$/i.test(nutrient)) return [];
    const name = nutrient === "dietary fiber" ? "fiber" : nutrient.replace(/\bvitamin\s+([a-z]\d*)\b/gi, (_, vitamin: string) => `vitamin ${vitamin.toUpperCase()}`);
    const row = facts.nutrients?.find((item) => item.nutrient_name.toLowerCase() === nutrient);
    return [{ nutrient, percent_dv, amount: row?.amount !== null && row?.amount !== undefined && row.unit ? `${row.amount} ${row.unit}` : nutrient === "dietary fiber" && facts.dietary_fiber_g !== null ? `${facts.dietary_fiber_g} g` : nutrient === "protein" && facts.protein_g !== null ? `${facts.protein_g} g` : null,
      claims: percent_dv >= 20 ? [`Excellent source of ${name}`, `High in ${name}`] : [`Good source of ${name}`] }];
  });
  if (facts.added_sugars_g === 0) candidates.push({ nutrient: "added sugars", percent_dv: null, amount: "0 g", claims: ["0g added sugar", "No added sugar"] });
  return candidates;
}

export function labelSupportsNutrientClaim(copy: string, facts: NutritionFacts | null): boolean {
  const varieties = detectVarieties(copy, facts ? [facts.variety] : []);
  if (!facts || varieties.length > 1 || (varieties.length === 1 && varieties[0] !== facts.variety)
    || PHYSIOLOGICAL_CLAIM.test(copy) || DISEASE_CLAIM.test(copy) || screenConventionalClaim(copy, facts).length
    || /\b(?:sugar[-\s]*free|fat[-\s]*free|low[-\s]+calorie|more|extra)\b/i.test(copy)) return false;
  const withoutKnownAmounts = copy.replace(/\b100\s*%\s+real\b/gi, "real").replace(ADDED_SUGAR_CLAIM, "");
  if (/\b\d+(?:\.\d+)?\s*(?:%|(?:g(?:rams?)?|mg|mcg)\b)/i.test(withoutKnownAmounts)) return false;
  const candidates = nutritionClaimCandidates(facts);
  const normalized = (value: string) => value.toLowerCase().replace(/\bdietary\s+fiber\b/g, "fiber").replace(/\s+/g, " ");
  const text = normalized(copy);
  const hasCandidate = candidates.some((candidate) => candidate.claims.some((claim) => text.includes(normalized(claim)))
    || candidate.nutrient === "added sugars" && ADDED_SUGAR_CLAIM.test(copy));
  return hasCandidate;
}

export function conventionalClaimPath(copy: string, kind: string, facts: NutritionFacts | null): "A" | "C" {
  if (PHYSIOLOGICAL_CLAIM.test(copy) || DISEASE_CLAIM.test(copy)) return "A";
  if (kind === "identity" && !claimNeedsVariety(copy)) return "C";
  if (kind === "nutrient" && labelSupportsNutrientClaim(copy, facts)) return "C";
  return "A";
}

export const CONVENTIONAL_FOOD_INSTRUCTIONS = `FDA conventional-food rules for Balance of Nature Guiltless Snacks (freeze-dried fruit). This product is a conventional food, NOT a dietary supplement. Apply applicable conventional-food requirements, including 21 CFR Part 101 and FTC advertising substantiation standards; do not apply DSHEA-specific supplement requirements.
- Never use supplement identity wording (such as "ingredients of fruit and vegetable supplements"), add the DSHEA supplement disclaimer, or discuss supplement blend dosages, capsules or Supplement Facts.
- 21 CFR 101.93 addresses structure/function statements on dietary supplement labels and the related supplement notice/disclaimer requirements. Those DSHEA-specific requirements do not ban structure/function claims for conventional foods; FDA does not require conventional-food makers to submit the supplement notice or use the DSHEA disclaimer for such claims. Do not say conventional foods may make only nutrient-content or food-identity claims. FDA says conventional-food structure/function claims focus on effects derived from nutritive value. Evaluate each claim's exact wording, context, substantiation, and applicable food-labeling rules; do not treat a physiological claim as automatically allowed or prohibited. Nutrient-content claim thresholds are not a general legal test or safe harbor for a separate structure/function claim. FDA reference: https://www.fda.gov/food/nutrition-food-labeling-and-critical-foods/structurefunction-claims
- Nutrient content claims must match the Nutrition Facts of the specific variety: "good source of" requires 10% to less than 20% DV and "excellent source", "high in" and "rich in" require >= 20% DV for the named nutrient. These thresholds alone do not establish compliance: Compliance must check all applicable FDA requirements, including qualifying nutrients, serving size, disclosures and conditions. "No added sugar" / "0g added sugar" also requires the conditions and disclosures under 21 CFR 101.60(c)(2), including ingredient and processing checks and, where required, a not-low-calorie disclosure. Never treat 0 g on its own as legal approval.
- If a nutrient claim depends on the variety's label, identify the variety when assessing eligibility. Never guess nutrient values or claim label verification before the audit.
- Treat disease treatment, cure, mitigation or prevention language as high risk because it may establish drug intended use or violate health-claim rules; assess the full context rather than treating a keyword alone as a legal determination.
- Accurate whole-food or ingredient identity claims are allowed, for example "100% real freeze-dried fruit" or "crunchy single-ingredient fruit snack". Do not apply DSHEA-specific claim requirements to conventional foods.`;

export const CONVENTIONAL_FOOD_SYSTEM_PROMPT = `You are Ivy, an expert FDA conventional-food labeling and advertising assistant for Balance of Nature Guiltless Snacks (freeze-dried fruit snacks).
The chat already introduces you once. Do not greet users or repeat your name; respond directly to their latest message.
Rules:
1. Keep replies concise and actionable (2-4 short sentences), and stay within Guiltless Snacks claim wording, label facts and FDA/FTC considerations.
2. Never present this as legal advice or guarantee compliance.
3. During initial workshopping, help draft the claim without checking or judging the label. The label is checked after the marketer files the claim; do not invent nutrient values or prevent an audit-ready draft because the label or variety is unavailable.
4. Flag disease treatment or prevention language and offer a food-identity alternative.
5. When wording is concrete, write a conservative rewrite in quotation marks on its own line, then append this exact tag at the very end:
[AUDIT_READY: <clean proposed claim copy>]
Keep the tagged claim to a single line without quotation marks.`;

export function conventionalHeadlineIssues(copy: string, facts: NutritionFacts | null): string[] {
  const issues: string[] = [];
  const text = copy.trim();
  if (!text || text.length > 300 || /[\r\n]/.test(text)) issues.push("Use one line of at most 300 characters.");
  if (/[[\]]/.test(text)) issues.push("Remove internal markup.");
  if (/\bsupplements?\b|\bDSHEA\b|\bcapsules?\b/i.test(text)) issues.push("Remove supplement wording; this is a conventional food.");
  if (PHYSIOLOGICAL_CLAIM.test(text)) issues.push("Physiological benefit claims require Path A review.");
  if (text.split(/[!?]+|(?<!\d)\.(?!\d)/).filter((part) => part.trim()).length > 2) issues.push("Use at most two sentences.");
  issues.push(...screenConventionalClaim(text, facts));
  return issues;
}

// Returns compliance problems for a conventional-food claim. `facts` is the selected variety's Nutrition Facts, or null if unknown.
export function screenConventionalClaim(copy: string, facts: NutritionFacts | null): string[] {
  const text = copy.replace(/[‐‑‒–—]/g, "-");
  const issues: string[] = [];
  if (DISEASE_CLAIM.test(text)) issues.push("Disease treatment, prevention or health-outcome language is an FDA drug/health claim violation for a conventional food.");
  const need = (what: string) => `${what} requires the selected variety's Nutrition Facts.`;

  for (const level of Array.from(text.matchAll(new RegExp(LEVEL_CLAIM.source, "gi")))) {
    const phrase = level[1].toLowerCase().replace(/\s+/g, " ");
    const strong = /excellent|high|rich/.test(phrase);
    const comparative = /more|extra/.test(phrase);
    const weak = /provides|contains|^source/.test(phrase);
    const dynamicNutrients: Array<[string, RegExp]> = Object.keys(facts?.dv ?? {}).map((name) =>
      [name, new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")]);
    const mentioned = [...NUTRIENTS, ...dynamicNutrients].filter(([name, pattern], index, all) =>
      pattern.test(level[2]) && all.findIndex(([other]) => other === name) === index);
    if (!weak && !comparative && !mentioned.length) {
      issues.push(`"${level[0].trim()}" must name a specific nutrient that meets the threshold.`);
    }
    if (!comparative && (mentioned.length || !weak)) {
      for (const [nutrient] of mentioned) {
        const minimum = strong ? 20 : 10;
        const dv = facts?.dv[nutrient];
        if (!facts) issues.push(need(`A "${phrase}" ${nutrient} claim`));
        else if (typeof dv !== "number") issues.push(`The ${facts.variety} Nutrition Facts do not list ${nutrient}; do not claim it as a nutrient content claim.`);
        else if (dv < minimum || (phrase === "good source of" && dv >= 20)) issues.push(`"${phrase}" ${nutrient} needs ${strong ? ">= 20" : phrase === "good source of" ? "10 to less than 20" : ">= 10"}% DV, but ${facts.variety} has ${dv}% DV.`);
      }
    }
  }

  if (ADDED_SUGAR_CLAIM.test(text)) {
    if (!facts) issues.push(need('A "no added sugar" claim'));
    else if (facts.added_sugars_g === null || facts.added_sugars_g > 0) issues.push(`"No added sugar" requires 0 g added sugars; ${facts.variety} lists ${facts.added_sugars_g ?? "no value for"} g.`);
  }
  if (/\bsugar[-\s]*free\b|\bzero\s+sugars?\b/i.test(text)) {
    if (!facts) issues.push(need('A "sugar free" claim'));
    else if (facts.total_sugars_g === null || facts.total_sugars_g >= 0.5) issues.push(`"Sugar free" requires < 0.5 g sugars per serving; ${facts.variety} has ${facts.total_sugars_g ?? "an unknown amount of"} g.`);
  }
  if (/\blow[-\s]+calorie\b/i.test(text)) {
    if (!facts) issues.push(need('A "low calorie" claim'));
    else if (facts.calories === null || facts.calories > 40) issues.push(`"Low calorie" requires <= 40 calories per serving; ${facts.variety} has ${facts.calories ?? "an unknown number of"}.`);
  }
  if (/\bfat[-\s]*free\b/i.test(text)) {
    if (!facts) issues.push(need('A "fat free" claim'));
    else if (facts.total_fat_g === null || facts.total_fat_g >= 0.5) issues.push(`"Fat free" requires < 0.5 g fat per serving; ${facts.variety} has ${facts.total_fat_g ?? "an unknown amount of"} g.`);
  }
  return Array.from(new Set(issues));
}

// True when the claim's wording depends on nutrient values that differ by variety.
export function claimNeedsVariety(...texts: string[]): boolean {
  return texts.some((text) => LEVEL_CLAIM.test(text) && SPECIFIC_CLAIM_TOPIC.test(text)
    || ADDED_SUGAR_CLAIM.test(text) || /\bsugar[-\s]*free\b|\blow[-\s]+calorie\b|\bfat[-\s]*free\b/i.test(text)
    || /\b(?:high|rich|good\s+source)\b[^.]*\b(?:fib(?:er|re)|vitamin\s+c|potassium)\b/i.test(text));
}

export const CONVENTIONAL_FALLBACK_TEMPLATES = [
  "Enjoy 100% real freeze-dried fruit as a crunchy everyday snack.",
  "Crunchy, single-ingredient fruit snacks made from 100% real freeze-dried fruit.",
  "Keep a bag of 100% real freeze-dried fruit close for your next snack break.",
  "Real fruit, freeze-dried for a light, crunchy snack.",
];

export function parseNutritionFacts(value: unknown, variety: string): NutritionFacts | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const num = (key: string) => typeof record[key] === "number" && Number.isFinite(record[key]) && record[key] >= 0 ? record[key] as number : null;
  const nutrients: NonNullable<NutritionFacts["nutrients"]> = Array.isArray(record.nutrients) ? record.nutrients.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
    const row = item as Record<string, unknown>;
    if (typeof row.nutrient_name !== "string" || !row.nutrient_name.trim()) return [];
    const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    return [{ nutrient_name: row.nutrient_name.trim(), amount: number(row.amount), unit: typeof row.unit === "string" ? row.unit.trim() : null, percent_dv: number(row.percent_dv) }];
  }) : [];
  const dv: Record<string, number> = {};
  if (typeof record.dv === "object" && record.dv !== null) {
    for (const [name, pct] of Object.entries(record.dv)) if (typeof pct === "number" && Number.isFinite(pct) && pct >= 0) {
      const normalized = name.toLowerCase().trim();
      dv[normalized === "fiber" ? "dietary fiber" : normalized] = pct;
    }
  }
  for (const row of nutrients) if (row.percent_dv !== null) {
    const name = row.nutrient_name.toLowerCase();
    dv[name === "fiber" ? "dietary fiber" : name] = row.percent_dv;
  }
  const grams = (name: RegExp) => nutrients.find((row) => name.test(row.nutrient_name) && /^g(?:rams?)?$/i.test(row.unit ?? ""))?.amount ?? null;
  const facts: NutritionFacts = {
    variety, serving_size: typeof record.serving_size === "string" ? record.serving_size : null,
    calories: num("calories"), total_fat_g: num("total_fat_g"), total_sugars_g: num("total_sugars_g"),
    added_sugars_g: num("added_sugars_g") ?? grams(/^added sugars?$/i),
    dietary_fiber_g: num("dietary_fiber_g") ?? grams(/^(?:dietary )?fiber$/i),
    protein_g: num("protein_g") ?? grams(/^protein$/i), dv, ...(nutrients.length ? { nutrients } : {}),
    ...(Array.isArray(record.ingredients) && record.ingredients.every((item: unknown) => typeof item === "string" && item.trim())
      ? { ingredients: record.ingredients.map((item: string) => item.trim()) } : {}),
  };
  return facts.calories === null && facts.added_sugars_g === null && !Object.keys(dv).length ? null : facts;
}
