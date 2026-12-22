export const IMPORT_PRODUCT_LINES = ["Guiltless Snacks", "Fruits & Veggies", "Fiber & Spice", "Whole Health System", "Fruits", "Veggies"] as const;
export const IMPORT_VARIETIES = ["All", "Mangos", "Strawberries", "Pineapple", "Bananas", "Apples", "Peaches", "Mixed Berry"] as const;
export const IMPORT_PATHS = ["Path C", "Path A"] as const;
export const MAX_IMPORT_CLAIMS = 500;
export const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
export const MAX_STUDY_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_STUDIES_PER_CLAIM = 8;
export const MAX_IMPORT_STUDIES = 24;

export type ImportClaim = { sku: string; variety: string; path: "A" | "C"; copy: string;
  claim_type?: string; approved_date?: string; legacy_notes?: string; approved_channels?: string[];
  studies?: import("./approved-study-import").ImportedStudy[] };
export type ImportDefaults = { productLine: string; variety: string; path: string };

const VARIETY_ALIASES: Record<string, string> = {
  all: "All", mango: "Mangos", mangos: "Mangos", mangoes: "Mangos", strawberry: "Strawberries", strawberries: "Strawberries",
  pineapple: "Pineapple", pineapples: "Pineapple", banana: "Bananas", bananas: "Bananas", apple: "Apples", apples: "Apples",
  peach: "Peaches", peaches: "Peaches", "mixed berry": "Mixed Berry", "mixed berries": "Mixed Berry",
};

export function importProductLine(value: string): string | null {
  const key = value.trim().toLowerCase();
  return IMPORT_PRODUCT_LINES.find((line) => line.toLowerCase() === key) ?? null;
}

export function importVariety(value: string): string | null {
  const key = value.trim().toLowerCase();
  return key ? VARIETY_ALIASES[key] ?? null : "All";
}

export function importPath(value: string): "A" | "C" | null {
  const key = value.trim().toLowerCase().replace(/^path\s*/, "");
  return key === "a" ? "A" : key === "c" ? "C" : null;
}

export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = []; let cell = ""; let quoted = false;
  const source = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index++;
      row.push(cell); cell = "";
      if (row.some((entry) => entry.trim())) rows.push(row);
      row = [];
    } else cell += char;
  }
  row.push(cell);
  if (row.some((entry) => entry.trim())) rows.push(row);
  return rows;
}

export type ParsedImport = { claims: ImportClaim[]; errors: string[] };

function build(sku: string, variety: string, path: string, copy: string, label: string, errors: string[]): ImportClaim | null {
  const line = importProductLine(sku);
  const kind = importPath(path);
  const fruit = importVariety(variety);
  const text = copy.replace(/\s+/g, " ").trim();
  if (!line) { errors.push(`${label}: unknown product line "${sku}".`); return null; }
  if (!kind) { errors.push(`${label}: path type must be Path A or Path C.`); return null; }
  if (!fruit || (line !== "Guiltless Snacks" && fruit !== "All")) {
    errors.push(`${label}: variety "${variety}" is not valid for ${line}.`); return null;
  }
  if (!text || text.length > 500) { errors.push(`${label}: claim text must be 1-500 characters.`); return null; }
  return { sku: line, variety: line === "Guiltless Snacks" ? fruit : "All", path: kind, copy: text };
}

export function parsePastedClaims(text: string, defaults: ImportDefaults): ParsedImport {
  const errors: string[] = []; const claims: ImportClaim[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const copy = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").replace(/^["“”]+|["“”]+$/g, "").trim();
    if (!copy) return;
    const claim = build(defaults.productLine, defaults.variety, defaults.path, copy, `Line ${index + 1}`, errors);
    if (claim) claims.push(claim);
  });
  return { claims, errors };
}

export function parseCsvClaims(text: string, defaults: ImportDefaults): ParsedImport {
  const errors: string[] = []; const claims: ImportClaim[] = [];
  const rows = parseCsvRows(text);
  const header = rows[0]?.map((entry) => entry.trim().toLowerCase().replace(/[\s-]+/g, "_")) ?? [];
  const hasHeader = header.includes("claim_text");
  const column = (name: string, fallback: number) => hasHeader ? header.indexOf(name) : fallback;
  const [product, variety, copy, path] = [hasHeader && header.includes("product") ? column("product", 0) : column("product_line", 0),
    column("variety", 1), column("claim_text", 2), hasHeader && header.includes("path") ? column("path", 3) : column("path_type", 3)];
  rows.slice(hasHeader ? 1 : 0).forEach((row, index) => {
    const label = `Row ${index + (hasHeader ? 2 : 1)}`;
    const claim = build(row[product]?.trim() || defaults.productLine, row[variety] ?? "", row[path]?.trim() || defaults.path, row[copy] ?? "", label, errors);
    if (claim) {
      const field = (name: string) => hasHeader ? (row[header.indexOf(name)] ?? "").trim() : "";
      const channels = field("approved_channels");
      claims.push({ ...claim, ...(field("claim_type") ? { claim_type: field("claim_type") } : {}),
        ...(field("approved_date") ? { approved_date: field("approved_date") } : {}),
        ...(field("legacy_notes") ? { legacy_notes: field("legacy_notes") } : {}),
        ...(channels ? { approved_channels: channels.split(/[;|]/).map((value) => value.trim()).filter(Boolean) } : {}) });
    }
  });
  return { claims, errors };
}

export function dedupeImportClaims(claims: ImportClaim[]): ImportClaim[] {
  const seen = new Set<string>();
  return claims.filter((claim) => {
    const key = [claim.sku, claim.variety, claim.path, claim.copy.toLowerCase()].join("|");
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

export function importSummary(imported: number, duplicates: number): string {
  return `Imported ${imported} claim${imported === 1 ? "" : "s"} (${duplicates} duplicate${duplicates === 1 ? "" : "s"} skipped)`;
}
