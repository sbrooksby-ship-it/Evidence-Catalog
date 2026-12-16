export type ProductCategory = "dietary_supplement" | "conventional_food";

// Single source of truth for regulatory category. Every rulebook branch keys off this, never off product names.
export const PRODUCT_REGISTRY: Record<string, { category: ProductCategory; catalogFolder: string }> = {
  "Fruits & Veggies": { category: "dietary_supplement", catalogFolder: "Fruits & Veggies" },
  Fruits: { category: "dietary_supplement", catalogFolder: "Fruits & Veggies" },
  Veggies: { category: "dietary_supplement", catalogFolder: "Fruits & Veggies" },
  "Fiber & Spice": { category: "dietary_supplement", catalogFolder: "Fiber & Spice" },
  "Whole Health System": { category: "dietary_supplement", catalogFolder: "Whole Health System" },
  "Guiltless Snacks": { category: "conventional_food", catalogFolder: "Guiltless Snacks" },
};

export function canonicalProduct(product: string | null | undefined): string | null {
  if (!product) return null;
  const key = product.trim().toLowerCase().replace(/[\s_-]+/g, " ");
  const aliases: Record<string, string> = {
    gs: "Guiltless Snacks", "guiltless snacks": "Guiltless Snacks", guiltless: "Guiltless Snacks",
    "f&v": "Fruits & Veggies", "fruits & veggies": "Fruits & Veggies", "fruits and veggies": "Fruits & Veggies", "fruits veggies": "Fruits & Veggies",
    "f&s": "Fiber & Spice", "fiber & spice": "Fiber & Spice", "fiber and spice": "Fiber & Spice", "fiber spice": "Fiber & Spice",
    whs: "Whole Health System", "whole health system": "Whole Health System",
    fruits: "Fruits", veggies: "Veggies",
  };
  return aliases[key] ?? null;
}

export function productCategory(product: string | null | undefined): ProductCategory | null {
  const canonical = canonicalProduct(product);
  return canonical ? PRODUCT_REGISTRY[canonical].category : null;
}

export function isConventionalFood(product: string | null | undefined): boolean {
  return productCategory(product) === "conventional_food";
}
