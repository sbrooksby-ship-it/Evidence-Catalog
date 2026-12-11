export const COMPLIANCE_INSTRUCTIONS = `Compliance Officer's product-specific redlines (company policy; all copy still requires human R&D and legal review):
- Fruits, Veggies, and Fruits & Veggies Set have less than 1% DV carbohydrates and 0% RDI vitamins/minerals and do not meet the 10% DV threshold for any recognized essential nutrient. Do not characterize them as supplying nutrients, plant nutrients, or nourishment; do not rely on essential-nutrient exemptions or food puffery case law such as Spivey.
- Only Fiber & Spice meets the 10% DV threshold for dietary fiber. A structure/function claim for it must be specifically tied to dietary fiber and still requires substantiation and review; do not apply this exception to other SKUs.
- Identify fruit and vegetable powder products as supplements immediately after the descriptor: "ingredients of fruit and vegetable powder supplements" for the Set, "powdered fruit supplements" or "fruit-powder supplements" for Fruits, and "powdered vegetable supplements" or "vegetable-powder supplements" for Veggies. Singular "supplement" is acceptable when grammatical.
- The fruit and vegetable products are harvested, cut, dried, powdered and blended inside a synthetic capsule shell. Do not call the finished capsule natural, wholesome, plant-based, whole-food fruits, whole-food capsules or whole-fruit capsules. Never imply fresh-produce serving equivalence or substitution. Assess the net impression in context; a DSHEA disclaimer cannot cure a misleading impression.
- Always flag easy-to-take, easy to swallow, smooth capsules, vibrant, colorful, and bright. For Fruits, Veggies, and the Set also flag nourish, nourishing, nourishment, plant nutrients, nutrients, vitality, everyday vitality, and foundation. Flag wellness, daily wellness routine, upgrade your daily routine, small daily habits make a difference, goodness, unqualified natural, wholesome, plant-based, whole-food capsules, whole-food fruits, and whole-fruit capsule. Never use these terms or phrases in Path C copy; replace "daily wellness routine" with "daily routine" or "everyday routine". Explain flagged user wording rather than presenting it as approved copy.
- Path C must not claim physiological effects. Examples of preferred Path C wording, subject to the selected SKU and label: "Add a convenient blend of ingredients of fruit and vegetable powder supplements to your daily routine." "Complement your everyday active lifestyle with a thoughtfully crafted blend of ingredients of fruit and vegetable powder supplements in every capsule." "Complement your daily routine with a blend of powdered fruit supplements crafted to fit seamlessly into your everyday lifestyle." "Make botanicals part of your day with a simple fruit-powder supplement ritual for your daily routine." "Our fruit-powder supplements make it simple to stay consistent with your daily routine." Do not infer ingredients or attributes from examples.`;

const COMMON_PROHIBITED: RegExp[] = [
  /\beasy[\s-]+to[\s-]+(?:take|swallow)\b/i,
  /\bsmooth\s+capsules?\b/i,
  /\b(?:vibrant|colou?rful|bright\w*)\b/i,
  /\bwellness\b/i,
  /\bupgrade\s+your\s+daily\s+routine\b/i,
  /\bsmall\s+daily\s+habits\s+make\s+a\s+difference\b/i,
  /\bgoodness\b/i,
  /\b(?:natural|wholesome|plant[\s-]+based)\b/i,
  /\bwhole[\s-]+foods?[\s-]+(?:capsules?|fruits?)\b/i,
  /\bwhole[\s-]+fruits?[\s-]+capsules?\b/i,
];
const FRUIT_PROHIBITED = /\b(?:nourish\w*|nutrients?|vitality|foundation)\b/i;

export function isFruitProduct(product: string | null): boolean {
  return product === "Fruits" || product === "Veggies" || product === "Fruits & Veggies";
}

export function prohibitedCopyTerms(copy: string, product: string | null): string[] {
  const text = copy.replace(/[‐‑‒–—]/g, "-");
  const patterns = isFruitProduct(product) || !product ? [...COMMON_PROHIBITED, FRUIT_PROHIBITED] : COMMON_PROHIBITED;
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
