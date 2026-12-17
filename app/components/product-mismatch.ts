import { canonicalProduct } from "../../product-registry";
import { detectVarieties } from "../../conventional-food";

export type ProductMention = {
  detectedProduct: string;
  selectedProduct: string;
  sourceText: string;
  reason: "mismatch" | "combo";
};

const PRODUCT_PATTERNS: Array<[string, RegExp]> = [
  ["Whole Health System", /\b(?:whole\s+health\s+system|whs)\b/i],
  ["Guiltless Snacks", /\b(?:guiltless(?:\s+snacks?)?|guiltless\s+snacks)\b/i],
  ["Fruits & Veggies", /\b(?:fruits?\s*(?:&|and)\s*vegg(?:ie)?s?|fruits[\s-]+veggies|f&v|fruits?\s*&\s*veggies)\b/i],
  ["Fiber & Spice", /\b(?:fiber\s*(?:&|and)\s*spice|fiber[\s-]+and[\s-]+spice|f&s)\b/i],
  ["Fruits & Veggies", /\b(?:fruits?\s+capsules?|vegetable\s+capsules?|fruits?\s+and\s+vegetables?)\b/i],
];

export function detectProductMismatch(sourceText: string, selectedProduct: string): ProductMention | null {
  const selected = canonicalProduct(selectedProduct);
  if (!selected || !sourceText.trim()) return null;
  const mentioned = new Set<string>();
  for (const [product, pattern] of PRODUCT_PATTERNS) if (pattern.test(sourceText)) mentioned.add(product);
  if (detectVarieties(sourceText).length > 0) mentioned.add("Guiltless Snacks");

  if (mentioned.has("Whole Health System")) {
    return selected === "Whole Health System" ? null : {
      detectedProduct: "Whole Health System", selectedProduct, sourceText, reason: "mismatch",
    };
  }
  if (mentioned.has("Fruits & Veggies") && mentioned.has("Fiber & Spice")
    && (selected === "Fruits & Veggies" || selected === "Fiber & Spice")) {
    return { detectedProduct: "Whole Health System", selectedProduct, sourceText, reason: "combo" };
  }
  const other = Array.from(mentioned).find((product) => product !== selected
    && !(selected === "Fruits" && product === "Fruits & Veggies")
    && !(selected === "Veggies" && product === "Fruits & Veggies"));
  return other ? { detectedProduct: other, selectedProduct, sourceText, reason: "mismatch" } : null;
}
