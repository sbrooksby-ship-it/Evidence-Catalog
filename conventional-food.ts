// FDA conventional-food rulebook (21 CFR Part 101) for Guiltless Snacks. It is intentionally separate from the
// dietary-supplement rulebook in compliance-policy.ts; callers must branch on product_category, never merge them.

export const GUILTLESS_VARIETIES = ["Apples", "Bananas", "Strawberries", "Peaches", "Pineapple", "Mango", "Mixed Berry"] as const;
export type GuiltlessVariety = typeof GUILTLESS_VARIETIES[number];

export interface NutritionFacts {
  variety: string;
  serving_size: string | null;
  calories: number | null;
  total_fat_g: number | null;
  total_sugars_g: number | null;
  added_sugars_g: number | null;
  dietary_fiber_g: number | null;
  protein_g: number | null;
  // Percent Daily Value keyed by lower-case nutrient name, e.g. { "vitamin c": 25, "dietary fiber": 11 }.
  dv: Record<string, number>;
}

const VARIETY_PATTERNS: Array<[GuiltlessVariety, RegExp]> = [
  ["Mixed Berry", /\bmixed[-\s]+berr(?:y|ies)\b/i],
  ["Apples", /\bapples?\b/i],
  ["Bananas", /\bbananas?\b/i],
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

export const VARIETY_PAGES: Record<GuiltlessVariety, string> = {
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
  ["vitamin b6", /\bvitamin\s+b-?6\b/i],
  ["potassium", /\bpotassium\b/i],
  ["calcium", /\bcalcium\b/i],
  ["iron", /\biron\b/i],
  ["magnesium", /\bmagnesium\b/i],
  ["manganese", /\bmanganese\b/i],
  ["folate", /\bfolate\b/i],
  ["protein", /\bprotein\b/i],
];

const DISEASE_CLAIM = /\b(?:treat(?:s|ing|ment)?|cur(?:e|es|ing)|prevent(?:s|ing|ion)?|heal(?:s|ing)?|reverses?|diagnos\w*|(?:lower|reduce|fight|combat|protect\s+against)s?\s+(?:the\s+risk\s+of\s+)?(?:cancer|diabetes|heart\s+disease|cholesterol|blood\s+pressure|inflammation|disease|obesity)|(?:cancer|diabetes|heart\s+disease|alzheimer'?s|arthritis|hypertension)\b)/i;
const SPECIFIC_CLAIM_TOPIC = /\b(?:fib(?:er|re)|vitamin|potassium|calcium|iron|magnesium|manganese|folate|protein|sugars?|calories?|fat|sodium|cholesterol|antioxidants?)\b/i;
const LEVEL_CLAIM = /\b(excellent\s+source\s+of|good\s+source\s+of|high\s+in|rich\s+in|provides|contains|source\s+of|more|extra)\s+([^.,;!?]*)/i;

export const CONVENTIONAL_FOOD_INSTRUCTIONS = `FDA conventional-food rules for Balance of Nature Guiltless Snacks (freeze-dried fruit). This product is a conventional food, NOT a dietary supplement. Apply 21 CFR Part 101 only.
- Never use supplement identity wording (such as "ingredients of fruit and vegetable supplements"), never add or mention the DSHEA supplement disclaimer, and never discuss supplement blend dosages, capsules or Supplement Facts.
- Nutrient content claims must match the Nutrition Facts of the specific variety: "good source of" / "provides" requires >= 10% DV (and "excellent source", "high in" and "rich in" require >= 20% DV) for the named nutrient; "no added sugar" requires 0 g added sugars and no sugar-containing ingredient; "sugar free" requires < 0.5 g sugars per serving; "low calorie" requires <= 40 calories per serving; "fat free" requires < 0.5 g fat per serving.
- If the claim depends on a nutrient threshold (fiber, vitamin C, sugar, calories) and no variety is known, ask which Guiltless Snacks variety (Apples, Bananas, Strawberries, Peaches, Pineapple, Mango, Mixed Berry) the marketer is writing for. Never guess nutrient values.
- Flag any disease treatment, cure, mitigation or prevention language as an FDA drug or unauthorized health claim and offer an accurate food-identity alternative.
- Accurate whole-food or ingredient identity claims are allowed, for example "100% real freeze-dried fruit" or "crunchy single-ingredient fruit snack". Do not claim supplement-style structure/function effects.`;

export const CONVENTIONAL_FOOD_SYSTEM_PROMPT = `You are Ivy, an expert FDA conventional-food labeling and advertising assistant for Balance of Nature Guiltless Snacks (freeze-dried fruit snacks).
The chat already introduces you once. Do not greet users or repeat your name; respond directly to their latest message.
Rules:
1. Keep replies concise and actionable (2-4 short sentences), and stay within Guiltless Snacks claim wording, label facts and FDA/FTC considerations.
2. Never present this as legal advice or guarantee compliance.
3. Check nutrient content claims against the variety's Nutrition Facts when they are supplied; say which parts are supported or unknown.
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

  const level = text.match(LEVEL_CLAIM);
  if (level) {
    const phrase = level[1].toLowerCase().replace(/\s+/g, " ");
    const strong = /excellent|high|rich/.test(phrase);
    const comparative = /more|extra/.test(phrase);
    const weak = /provides|contains|^source/.test(phrase);
    const mentioned = NUTRIENTS.filter(([, pattern]) => pattern.test(level[2]));
    if (!weak && !comparative && !mentioned.length) {
      issues.push(`"${level[0].trim()}" must name a specific nutrient that meets the threshold.`);
    }
    if (!comparative && (mentioned.length || !weak)) {
      for (const [nutrient] of mentioned) {
        const minimum = strong ? 20 : 10;
        const dv = facts?.dv[nutrient];
        if (!facts) issues.push(need(`A "${phrase}" ${nutrient} claim`));
        else if (typeof dv !== "number") issues.push(`The ${facts.variety} Nutrition Facts do not list ${nutrient}; do not claim it as a nutrient content claim.`);
        else if (dv < minimum) issues.push(`"${phrase}" ${nutrient} needs >= ${minimum}% DV, but ${facts.variety} has ${dv}% DV.`);
      }
    }
  }

  if (/\b(?:no|zero|without)\s+added\s+sugars?\b/i.test(text)) {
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
    || /\b(?:no|zero)\s+added\s+sugars?\b|\bsugar[-\s]*free\b|\blow[-\s]+calorie\b|\bfat[-\s]*free\b/i.test(text)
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
  const num = (key: string) => typeof record[key] === "number" && Number.isFinite(record[key]) ? record[key] as number : null;
  const dv: Record<string, number> = {};
  if (typeof record.dv === "object" && record.dv !== null) {
    for (const [name, pct] of Object.entries(record.dv)) if (typeof pct === "number" && Number.isFinite(pct)) dv[name.toLowerCase().trim()] = pct;
  }
  const facts: NutritionFacts = {
    variety, serving_size: typeof record.serving_size === "string" ? record.serving_size : null,
    calories: num("calories"), total_fat_g: num("total_fat_g"), total_sugars_g: num("total_sugars_g"),
    added_sugars_g: num("added_sugars_g"), dietary_fiber_g: num("dietary_fiber_g"), protein_g: num("protein_g"), dv,
  };
  return facts.calories === null && !Object.keys(dv).length ? null : facts;
}
