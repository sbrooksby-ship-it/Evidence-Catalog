import { isConventionalFood } from "./product-registry";

export const REVIEW_CHANNELS = ["Web", "Social", "Email", "Packaging", "Print", "Paid Ads", "Radio", "Video / Broadcast"] as const;

// Channels are stored as one comma-separated string so review_packages.channel and the sheets keep a single text cell.
export function parseChannels(value: string): string[] | null {
  const parts = value.split(",").map((part) => part.trim()).filter(Boolean);
  const known: readonly string[] = REVIEW_CHANNELS;
  return parts.length && new Set(parts).size === parts.length && parts.every((part) => known.includes(part)) ? parts : null;
}

export const pathCComplianceRules = {
  products: {
    "Fruits & Veggies": { identities: ["ingredients of fruit and vegetable supplements"], ingredientCount: 31, blendMg: 4021 },
    Fruits: { identities: ["fruit-powder supplements", "powdered fruit supplements", "ingredients of fruit powder supplements", "ingredients of fruit supplements"], ingredientCount: 16, blendMg: 2011 },
    Veggies: { identities: ["vegetable-powder supplements", "powdered vegetable supplements", "ingredients of vegetable powder supplements", "ingredients of vegetable supplements"], ingredientCount: 15, blendMg: 2010 },
    "Fiber & Spice": { identities: ["fiber and spice supplements"], ingredientCount: null, blendMg: null },
    "Whole Health System": {
      identities: [
        "fruit, vegetable, fiber, and spice supplements",
        "combined fruit, vegetable, fiber, and spice supplements",
        "whole health system fruit, vegetable, fiber, and spice supplements",
      ],
      ingredientCount: null,
      blendMg: null,
    },
  },
  bannedTerms: [
    "easy-to-take", "easy to swallow", "smooth capsules", "vibrant", "colorful", "bright",
    "nourish", "nourishing", "plant nutrients", "nutrients", "vitality", "foundation", "wellness",
    "upgrade", "make a difference", "goodness", "natural", "wholesome", "plant-based", "whole-food",
    "whole-fruit", "whole-vegetable", "bridge the gap", "replaces servings", "servings of", "plates of",
    "bowls of", "produce aisle", "zero added sugar", "no added sugar", "sugar-free",
  ],
} as const;

export function pathCRulesFor(product: string | null): { identities: readonly string[]; ingredientCount: number | null; blendMg: number | null } | null {
  if (!product || !Object.hasOwn(pathCComplianceRules.products, product)) return null;
  return pathCComplianceRules.products[product as keyof typeof pathCComplianceRules.products];
}

export const COMPLIANCE_INSTRUCTIONS = `Compliance Officer's product-specific redlines for Path C only (company policy; all copy still requires human R&D and legal review). Do not apply these Path C wording restrictions to Path A:
- Fruits, Veggies, and Fruits & Veggies Set have less than 1% DV carbohydrates and 0% RDI vitamins/minerals and do not meet the 10% DV threshold for any recognized essential nutrient. Do not characterize them as supplying nutrients, plant nutrients, or nourishment; do not rely on essential-nutrient exemptions or food puffery case law such as Spivey.
- Only Fiber & Spice meets the 10% DV threshold for dietary fiber; do not apply this exception to other SKUs or infer other nutrient levels.
- Each Path C option must include one exact identity for the selected SKU: ${JSON.stringify(Object.fromEntries(Object.entries(pathCComplianceRules.products).map(([name, rules]) => [name, rules.identities])))}. For Whole Health System, explicitly identify the combined fruit, vegetable, fiber, and spice system; never describe it as only one bottle or only Fruits & Veggies. Use only supplied label facts and confirm them against the official label.
- The fruit and vegetable products are harvested, cut, dried, powdered and blended inside a synthetic capsule shell. Do not call the finished capsule natural, wholesome, plant-based, whole-food fruits, whole-food capsules or whole-fruit capsules. Never imply fresh-produce serving equivalence or substitution. Assess the net impression in context; a DSHEA disclaimer cannot cure a misleading impression.
- For Fruits, Veggies and the Set, never use these terms or phrases in Path C copy: ${JSON.stringify(pathCComplianceRules.bannedTerms)}. The existing company redlines also apply to Fiber & Spice. Replace "daily wellness routine" with "daily routine" or "everyday routine".
- Path C must not claim physiological effects. Write original copy, not stock calibration examples. Do not infer ingredients or attributes.`;

const CALIBRATION_COPY = [
  "Add a convenient blend of ingredients of fruit and vegetable supplements to your daily routine",
  "Complement your everyday active lifestyle with a thoughtfully crafted blend of ingredients of fruit and vegetable supplements in every capsule",
  "Add a convenient blend of ingredients of fruit and vegetable powder supplements to your daily routine",
  "Complement your everyday active lifestyle with a thoughtfully crafted blend of ingredients of fruit and vegetable powder supplements in every capsule",
  "Complement your daily routine with a blend of powdered fruit supplements crafted to fit seamlessly into your everyday lifestyle",
  "Make botanicals part of your day with a simple fruit-powder supplement ritual for your daily routine",
  "Our fruit-powder supplements make it simple to stay consistent with your daily routine",
];

function normalizeCopy(copy: string): string {
  return copy.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function isCalibrationCopy(copy: string): boolean {
  const text = ` ${normalizeCopy(copy)} `;
  return CALIBRATION_COPY.some((example) => text.includes(` ${normalizeCopy(example)} `));
}

export function removeCalibrationCopy(text: string): string {
  for (const example of CALIBRATION_COPY) {
    const words = normalizeCopy(example).split(" ").join("[^a-z0-9]+");
    text = text.replace(new RegExp(`\\b${words}\\b[.!?]?`, "gi"), "[Stock wording withheld; ask Ivy for an original option.]");
  }
  return text;
}

const ADDITIONAL_PROHIBITED: RegExp[] = [
  /\beasy[\s-]+to[\s-]+(?:take|swallow)\b/i,
  /\bsmooth\s+capsules?\b/i,
  /\b(?:vibrant|colou?rful|bright\w*)\b/i,
  /\bwellness\b/i,
  /\bupgrade\s+your\s+daily\s+routine\b/i,
  /\bmake\s+a\s+difference\b/i,
  /\bgoodness\b/i,
  /\b(?:natural|wholesome|plant[\s-]+based)\b/i,
  /\bwhole[\s-]+foods?[\s-]+(?:capsules?|fruits?)\b/i,
  /\bwhole[\s-]+fruits?[\s-]+capsules?\b/i,
];
const FRUIT_PROHIBITED = /\b(?:nourish\w*|nutrients?|vitality|foundation)\b/i;

export function isFruitProduct(product: string | null): boolean {
  return product === "Fruits" || product === "Veggies" || product === "Fruits & Veggies" || product === "Whole Health System";
}

const CONVENTIONAL_DISEASE_TERMS = /\b(?:treat(?:s|ing|ment)?|cur(?:e|es|ing)|prevent(?:s|ing|ion)?|heal(?:s|ing)?|diagnos\w*|cancer|diabetes|heart\s+disease)\b/i;

export function prohibitedCopyTerms(copy: string, product: string | null): string[] {
  if (isConventionalFood(product)) {
    // Conventional foods are exempt from the supplement Path C wording redlines; only disease language is prohibited here.
    const match = copy.match(CONVENTIONAL_DISEASE_TERMS);
    return match ? [match[0]] : [];
  }
  const text = copy.replace(/[‐‑‒–—]/g, "-");
  const normalized = text.toLowerCase().replace(/[-\s]+/g, " ");
  const exact = (isFruitProduct(product) ? pathCComplianceRules.bannedTerms : []).filter((term) => {
    const words = term.replace(/[-\s]+/g, " ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${words}\\b`, "i").test(normalized);
  });
  const additional = [...ADDITIONAL_PROHIBITED, FRUIT_PROHIBITED,
    ...(isFruitProduct(product) ? [/\b(?:zero|no)[-\s]+added[-\s]+sugars?\b/i] : [])].flatMap((pattern) => {
    const match = text.match(pattern);
    return match ? [match[0]] : [];
  });
  return Array.from(new Set([...exact, ...additional]));
}

export function hasProductIdentity(copy: string, product: string | null): boolean {
  const rules = pathCRulesFor(product);
  if (!rules) return true;
  const text = copy.toLowerCase().replace(/[‐‑‒–—]/g, "-").replace(/\s+/g, " ");
  if (product === "Whole Health System") {
    return rules.identities.some((identity) => text.includes(identity))
      || (/\bwhole health system\b/.test(text)
        && /\bfruit\b/.test(text) && /\bvegetable\b/.test(text)
        && /\bfiber\b/.test(text) && /\bspice\b/.test(text));
  }
  // "powder" is optional in the combined-SKU identity so existing and new claims both pass.
  return rules.identities.some((identity) => text.includes(identity))
    || (product === "Fruits & Veggies" && /ingredients of fruit and vegetable (?:powder )?supplements/.test(text));
}
