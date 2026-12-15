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

export function productCategory(product: string | null | undefined): ProductCategory | null {
  return product && Object.hasOwn(PRODUCT_REGISTRY, product) ? PRODUCT_REGISTRY[product].category : null;
}

export function isConventionalFood(product: string | null | undefined): boolean {
  return productCategory(product) === "conventional_food";
}
