export const COMPLIANCE_INSTRUCTIONS = `Compliance Officer's product-specific redlines for Path C only (company policy; all copy still requires human R&D and legal review). Do not apply these Path C wording restrictions to Path A:
- Fruits, Veggies, and Fruits & Veggies Set have less than 1% DV carbohydrates and 0% RDI vitamins/minerals and do not meet the 10% DV threshold for any recognized essential nutrient. Do not characterize them as supplying nutrients, plant nutrients, or nourishment; do not rely on essential-nutrient exemptions or food puffery case law such as Spivey.
- Only Fiber & Spice meets the 10% DV threshold for dietary fiber; do not apply this exception to other SKUs or infer other nutrient levels.
- Identify fruit and vegetable powder products as supplements immediately after the descriptor: "ingredients of fruit and vegetable powder supplements" for the Set, "powdered fruit supplements" or "fruit-powder supplements" for Fruits, and "powdered vegetable supplements" or "vegetable-powder supplements" for Veggies. Singular "supplement" is acceptable when grammatical.
- The fruit and vegetable products are harvested, cut, dried, powdered and blended inside a synthetic capsule shell. Do not call the finished capsule natural, wholesome, plant-based, whole-food fruits, whole-food capsules or whole-fruit capsules. Never imply fresh-produce serving equivalence or substitution. Assess the net impression in context; a DSHEA disclaimer cannot cure a misleading impression.
- In Path C, flag easy-to-take, easy to swallow, smooth capsules, vibrant, colorful, bright, nourish, nourishing, nourishment, plant nutrients, nutrients, vitality, everyday vitality, and foundation. Flag wellness, daily wellness routine, upgrade your daily routine, make a difference, goodness, unqualified natural, wholesome, plant-based, whole-food capsules, whole-food fruits, and whole-fruit capsule. Never use these terms or phrases in Path C copy; replace "daily wellness routine" with "daily routine" or "everyday routine". Explain flagged Path C wording rather than presenting it as approved copy.
- Path C must not claim physiological effects. Write original copy, not stock calibration examples. Do not infer ingredients or attributes.`;

const CALIBRATION_COPY = [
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

const COMMON_PROHIBITED: RegExp[] = [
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
  return product === "Fruits" || product === "Veggies" || product === "Fruits & Veggies";
}

export function prohibitedCopyTerms(copy: string, _product: string | null): string[] {
  const text = copy.replace(/[‐‑‒–—]/g, "-");
  const patterns = [...COMMON_PROHIBITED, FRUIT_PROHIBITED];
  return patterns.flatMap((pattern) => {
    const match = text.match(pattern);
    return match ? [match[0]] : [];
  });
}

export function hasProductIdentity(copy: string, product: string | null): boolean {
  if (!isFruitProduct(product)) return true;
  const text = copy.replace(/[‐‑‒–—]/g, "-");
  if (!/\b(?:fruits?|veggies?|vegetables?|powders?|capsules?|supplements?|products?)\b/i.test(text)) return true;
  if (product === "Fruits") return /\b(?:powdered\s+fruit|fruit[\s-]+powder)\s+supplements?\b/i.test(text);
  if (product === "Veggies") return /\b(?:powdered\s+vegetable|vegetable[\s-]+powder)\s+supplements?\b/i.test(text);
  return /\bingredients?\s+of\s+fruit\s+and\s+vegetable\s+powder\s+supplements?\b/i.test(text);
}
