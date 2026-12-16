"use client";

export const CLAIM_PRODUCTS = ["Whole Health System", "Fruits & Veggies", "Fiber & Spice", "Guiltless Snacks", "Fruits", "Veggies"] as const;

export default function ClaimProductSelect({ value, onChange, disabled }: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  return <label className="fd-field fd-claim-field">
    <span className="fd-field-label">Product</span>
    <select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} required>
      {CLAIM_PRODUCTS.map((product) => <option key={product} value={product}>{product === "Fruits & Veggies" ? "Fruits & Veggies (Set)" : product}</option>)}
    </select>
  </label>;
}
