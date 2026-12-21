import { isHumanRct } from "./study-design";
import { parseNutritionFacts, type NutritionFacts } from "../../conventional-food";
import { classifyClaimOption, type ClaimFacts, type ClaimType } from "../../claim-classification";
import { parseNutrients, type LabelNutrient } from "../../supplement-nutrients";
import { productCategory, type ProductCategory } from "../../product-registry";
import { hasProductIdentity, prohibitedCopyTerms } from "../../compliance-policy";

export type DiscussionVariation = { path: "A" | "C"; copy: string; claim_type: ClaimType };

export function addSubmissionClaims(current: string[], claims: string[]): string[] {
  return Array.from(new Set([...current, ...claims.map((claim) => claim.trim()).filter(Boolean)]));
}

export function parsePastedSubmissionClaims(text: string): string[] | null {
  const claims = text.split(/\r?\n/).map((claim) => claim.trim()).filter(Boolean);
  return claims.length && claims.every((claim) => claim.length <= 500) ? claims : null;
}

export function toggleSubmissionClaim(current: string[], claim: string): string[] {
  const copy = claim.trim();
  return current.includes(copy) ? current.filter((item) => item !== copy) : addSubmissionClaims(current, [copy]);
}

export function parseDiscussionVariations(content: string, productCategory: ProductCategory | null = null, storedNutritionFacts: ClaimFacts | null = null): { text: string; variations: DiscussionVariation[] } {
  const variations: DiscussionVariation[] = [];
  const text = content.replace(/\[\s*REVIEW_COPY\s*:\s*([AC])\s*\]([\s\S]*?)\[\s*\/\s*REVIEW_COPY\s*\]/gi, (_tag, path: string, value: string) => {
    const copy = value.trim();
    if (!copy || copy.length > 500 || /[\r\n]/.test(copy)) return `${copy} (Not available for selection.)`;
    variations.push({ ...classifyClaimOption({ claimText: copy, productCategory, storedNutritionFacts }), copy });
    return `“${copy}”`;
  }).replace(/\[\s*REVIEW_COPY\b[^\]\r\n]*(?:\]|$)/gim, "(Copy unavailable for selection) ")
    .replace(/\[\s*\/\s*REVIEW_COPY\b[^\]\r\n]*(?:\]|$)/gim, "")
    .replace(/\[AUDIT_READ(?:Y|INESS)?:[^\]]*\]/gi, "");
  return { text, variations };
}

export function marketingContext(messages: Array<{ role: string; content: string }>): string {
  const entries = messages.filter((message) => message.role === "user").map((message) => message.content.trim()).filter(Boolean);
  if (!entries.length) return "";
  const first = entries[0].slice(0, 1500);
  const recent = entries.slice(1).join("\n").slice(-1500);
  return [first, recent].filter(Boolean).join("\n");
}

export type StudySourceDisplay = {
  url: string;
  title: string;
  authoritativeScore: number | null;
  evidenceId?: string | null;
  testedIngredients?: string;
  dose?: string;
  form?: string;
  design?: string;
  studyType?: string;
  sampleSize?: string;
  outcomes?: string;
};

const BLOCKED_EVIDENCE_HOSTS = [
  "quizlet.com", "chegg.com", "coursehero.com", "studocu.com", "brainly.com", "scribd.com",
  "docsity.com", "slideshare.net", "cram.com", "knowt.com", "flashcardmachine.com",
  "amazon.com", "amazon.co.uk", "walmart.com", "target.com", "ebay.com", "iherb.com",
  "medium.com", "substack.com", "wordpress.com", "blogspot.com", "healthline.com",
  "verywellhealth.com", "medicalnewstoday.com",
] as const;
const BLOCKED_EVIDENCE_TEXT = /\b(?:flashcards?|quizlet|study guide|module\s+\d+|packet\s+\d+|exam prep|test bank)\b/i;
const AUTHORITATIVE_SCORE_BY_HOST = [
  [/(?:^|\.)pubmed\.ncbi\.nlm\.nih\.gov$/, 0.99],
  [/(?:^|\.)pmc\.ncbi\.nlm\.nih\.gov$/, 0.98],
  [/(?:^|\.)ods\.od\.nih\.gov$/, 0.98],
  [/(?:^|\.)nih\.gov$/, 0.96],
  [/(?:^|\.)cochranelibrary\.com$/, 0.98],
  [/(?:^|\.)jamanetwork\.com$/, 0.97],
  [/(?:^|\.)sciencedirect\.com$/, 0.95],
  [/(?:^|\.)springer(?:link)?\.com$/, 0.95],
  [/(?:^|\.)wiley\.com$/, 0.95],
  [/(?:^|\.)nature\.com$/, 0.95],
  [/(?:^|\.)who\.int$/, 0.97],
  [/(?:^|\.)efsa\.europa\.eu$/, 0.97],
  [/(?:^|\.)fda\.gov$/, 0.97],
  [/(?:^|\.)usda\.gov$/, 0.96],
  [/\.gov$/i, 0.94],
  [/\.edu$/i, 0.93],
] as const;
const ACADEMIC_MARKET_HOSTS = [
  "nih.gov", "nlm.nih.gov", "ncbi.nlm.nih.gov", "sciencedirect.com", "springer.com",
  "springerlink.com", "nature.com", "wiley.com", "tandfonline.com", "sagepub.com",
  "jstor.org", "researchgate.net", "semanticscholar.org", "scholar.google.com",
  "frontiersin.org", "mdpi.com", "biomedcentral.com", "plos.org", "bmj.com",
  "thelancet.com", "cochranelibrary.com", "europepmc.org", "ebscohost.com",
  "oup.com", "cambridge.org", "arxiv.org", "biorxiv.org", "medrxiv.org",
  "doi.org", "clinicaltrials.gov", "who.int", "cdc.gov", "fda.gov", "usda.gov",
] as const;
export const MARKET_LISTICLE_PATTERN = /\b(?:best|top\s*\d+|top\s+(?:ten|rated)|reviews?|reviewed|ranked|ranking|roundup|vs\.?|compared|comparison|dietitians?|guide)\b/i;

export function evidenceHost(url: string): string | null {
  try {
    const parsed = new URL(url);
    return ["http:", "https:"].includes(parsed.protocol) ? parsed.hostname.toLowerCase().replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

export function authoritativeEvidenceScore(url: string): number | null {
  const host = evidenceHost(url);
  if (!host) return null;
  if (BLOCKED_EVIDENCE_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`))) return null;
  return AUTHORITATIVE_SCORE_BY_HOST.find(([pattern]) => pattern.test(host))?.[1] ?? null;
}

export function isBlockedEvidenceSource(url: string, title = "", snippet = ""): boolean {
  const host = evidenceHost(url);
  if (!host || BLOCKED_EVIDENCE_TEXT.test(`${title}\n${snippet}`)) return true;
  if (BLOCKED_EVIDENCE_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`))) return true;
  return /(?:^|\.)(?:blog|blogs|shop|store|stores|retail|affiliate|affiliates)\./i.test(host)
    || /\/(?:blog|blogs|shop|store|affiliate|affiliates)(?:\/|$)/i.test(url);
}

export function isAcademicEvidenceSource(url: string): boolean {
  const host = evidenceHost(url);
  if (!host) return false;
  return /\.edu$|\.ac\.[a-z]{2}$/i.test(host)
    || ACADEMIC_MARKET_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export function isAllowedMarketReference(url: string, title = "", snippet = ""): boolean {
  const host = evidenceHost(url);
  if (!host || host === "balanceofnature.com" || host.endsWith(".balanceofnature.com")) return false;
  return !isAcademicEvidenceSource(url) && !isBlockedEvidenceSource(url, title, snippet)
    && !MARKET_LISTICLE_PATTERN.test(`${title}\n${snippet}`);
}

export type DualTrack = {
  path_c: { copy: string; why: string; claim_type?: ClaimType };
  path_c_alternatives?: Array<{ copy: string; why: string; claim_type?: ClaimType }>;
  path_c_status?: "available" | "label_unavailable" | "copy_unavailable";
  path_a: { copy: string; why: string; claim_type?: ClaimType };
  path_a_title?: string;
  marketing_context?: string;
  pre_approved?: boolean;
  market_references?: Array<{ copy: string; examples: Array<{ url: string; title: string; snippet: string }> }>;
  conventional_variety?: string | null;
  conventional_nutrition?: { facts: NutritionFacts; source_url: string; scraped_at: string; source_kind?: "manual" } | null;
  supplement_nutrients?: LabelNutrient[];
  selected_track?: "path_c" | "path_a";
  component_products?: Array<{ product: string; ingredient_count: number; blend_weights: string[]; saved_at: string }>;
  general_sources: StudySourceDisplay[];
  general_search_status: "completed" | "failed" | "not_requested";
};

export function stripMarkdown(value: string): string {
  return value
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/(\*\*|__|\*|_|`|~~)/g, "")
    .replace(/^\s*[>\-+]\s+/gm, "")
    .replace(/\s+/g, " ").trim();
}

export function parseDualTrack(value: unknown): DualTrack | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const option = (item: unknown): { copy: string; why: string; claim_type?: ClaimType } | null => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const entry = item as Record<string, unknown>;
    const claim_type = entry.claim_type === "Nutrient Content Claim" || entry.claim_type === "Structure/Function Claim"
      || entry.claim_type === "Whole-Food / Process Identity" || entry.claim_type === "General Wellness / Puffery" ? entry.claim_type : undefined;
    return typeof entry.copy === "string" && entry.copy.trim() && typeof entry.why === "string" && entry.why.trim()
      ? { copy: entry.copy, why: entry.why, ...(claim_type ? { claim_type } : {}) } : null;
  };
  const path_c = option(record.path_c);
  const path_a = option(record.path_a);
  if (!path_c || !path_a || !Array.isArray(record.general_sources)
    || !["completed", "failed", "not_requested"].includes(String(record.general_search_status))) return null;
  const general_sources: StudySourceDisplay[] = [];
  for (const source of record.general_sources) {
    if (!source || typeof source !== "object" || Array.isArray(source)) return null;
    const item = source as Record<string, unknown>;
    if (typeof item.url !== "string" || typeof item.title !== "string") return null;
    if (!evidenceHost(item.url)) return null;
    const verifiedDomainScore = authoritativeEvidenceScore(item.url);
    const score = typeof item.authoritativeScore === "number" && Number.isFinite(item.authoritativeScore)
      ? item.authoritativeScore : verifiedDomainScore;
    if (isBlockedEvidenceSource(item.url, item.title) || verifiedDomainScore === null) continue;
    general_sources.push({ url: new URL(item.url).toString(), title: item.title, authoritativeScore: score });
  }
  general_sources.sort((a, b) => (b.authoritativeScore ?? 0) - (a.authoritativeScore ?? 0));
  general_sources.splice(3);
  const market_references = Array.isArray(record.market_references) ? record.market_references.flatMap((group) => {
    if (!group || typeof group !== "object" || Array.isArray(group)) return [];
    const entry = group as Record<string, unknown>;
    if (typeof entry.copy !== "string" || !Array.isArray(entry.examples)) return [];
    const examples = entry.examples.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const example = item as Record<string, unknown>;
      try {
        const url = new URL(String(example.url));
        const title = typeof example.title === "string" ? stripMarkdown(example.title) : "";
        const snippet = typeof example.snippet === "string" ? stripMarkdown(example.snippet) : "";
        return ["http:", "https:"].includes(url.protocol) && title && isAllowedMarketReference(url.toString(), title, snippet)
          ? [{ url: url.toString(), title, snippet }] : [];
      } catch { return []; }
    }).slice(0, 3);
    return [{ copy: entry.copy.trim(), examples }];
  }).slice(0, 3) : undefined;
  const path_c_alternatives = Array.isArray(record.path_c_alternatives)
    ? record.path_c_alternatives.map(option).filter((item): item is { copy: string; why: string } => item !== null).slice(0, 2)
    : [];
  const status = record.general_search_status;
  const component_products = Array.isArray(record.component_products) ? record.component_products.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const item = entry as Record<string, unknown>;
    if (typeof item.product !== "string" || typeof item.ingredient_count !== "number" || !Number.isInteger(item.ingredient_count)
      || item.ingredient_count < 0 || !Array.isArray(item.blend_weights) || typeof item.saved_at !== "string") return [];
    const blendWeights = item.blend_weights.filter((value): value is string => typeof value === "string" && value.trim().length > 0);
    return [{ product: item.product, ingredient_count: item.ingredient_count, blend_weights: blendWeights, saved_at: item.saved_at }];
  }) : undefined;
  const nutrition = record.conventional_nutrition && typeof record.conventional_nutrition === "object" && !Array.isArray(record.conventional_nutrition)
    ? record.conventional_nutrition as Record<string, unknown> : null;
  const nutritionFacts = nutrition && typeof record.conventional_variety === "string" ? parseNutritionFacts(nutrition.facts, record.conventional_variety) : null;
  if (status !== "completed" && status !== "failed" && status !== "not_requested") return null;
  if (record.selected_track !== undefined && record.selected_track !== "path_c" && record.selected_track !== "path_a") return null;
  if (record.path_c_status !== undefined && record.path_c_status !== "available" && record.path_c_status !== "label_unavailable" && record.path_c_status !== "copy_unavailable") return null;
  return { path_c, path_a, general_sources, general_search_status: status,
    ...(record.pre_approved === true ? { pre_approved: true } : {}),
    ...(market_references ? { market_references } : {}),
    ...(typeof record.path_a_title === "string" && record.path_a_title.trim() ? { path_a_title: record.path_a_title.trim() } : {}),
    ...(typeof record.marketing_context === "string" && record.marketing_context.trim() ? { marketing_context: record.marketing_context } : {}),
    ...(typeof record.conventional_variety === "string" || record.conventional_variety === null ? { conventional_variety: record.conventional_variety } : {}),
    ...(nutritionFacts && nutrition && typeof nutrition.source_url === "string" && typeof nutrition.scraped_at === "string"
      ? { conventional_nutrition: { facts: nutritionFacts, source_url: nutrition.source_url, scraped_at: nutrition.scraped_at,
        ...(nutrition.source_kind === "manual" ? { source_kind: "manual" as const } : {}) } } : {}),
    ...(parseNutrients(record.supplement_nutrients).length ? { supplement_nutrients: parseNutrients(record.supplement_nutrients) } : {}),
    ...(record.selected_track ? { selected_track: record.selected_track } : {}),
    ...(component_products?.length ? { component_products } : {}),
    ...(path_c_alternatives.length ? { path_c_alternatives } : {}),
    ...(record.path_c_status ? { path_c_status: record.path_c_status } : {}) };
}

export function claimFacts(track: DualTrack | null): ClaimFacts | null {
  return track?.conventional_nutrition?.facts ?? (track?.supplement_nutrients?.length ? { nutrients: track.supplement_nutrients } : null);
}

export function marketingPathCOptions(track: DualTrack, product: string | null) {
  const allowedCopy = (copy: string) => classifyClaimOption({
    claimText: copy, productCategory: productCategory(product), storedNutritionFacts: claimFacts(track),
  }).path !== "C" || (!prohibitedCopyTerms(copy, product).length && hasProductIdentity(copy, product));
  const alternatives = track.path_c_alternatives?.filter((item) => allowedCopy(item.copy)) ?? [];
  const unavailable = track.path_c_status === "copy_unavailable"
    || (track.path_c_status === "label_unavailable" && /^Product label facts could not be verified/.test(track.path_c.copy));
  return {
    allowedCopy, alternatives, primaryAvailable: !unavailable && allowedCopy(track.path_c.copy),
    showAlternatives: !unavailable,
    withheld: (allowedCopy(track.path_c.copy) ? 0 : 1) + (track.path_c_alternatives?.length ?? 0) - alternatives.length,
  };
}

export function marketingOptionLabels(track: DualTrack | null, product: string | null): Map<string, string> {
  const labels = new Map<string, string>();
  if (!track) return labels;
  const { alternatives, primaryAvailable, showAlternatives } = marketingPathCOptions(track, product);
  if (primaryAvailable) labels.set(track.path_c.copy.trim(), "Option 1A");
  if (showAlternatives) alternatives.forEach((option, index) => {
    if (!labels.has(option.copy.trim())) labels.set(option.copy.trim(), `Option 1${String.fromCharCode(66 + index)}`);
  });
  if (!labels.has(track.path_a.copy.trim())) labels.set(track.path_a.copy.trim(), "Option 2");
  return labels;
}

export function reportField(report: string, labels: string[]): string {
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = report.match(new RegExp(`^\\s*(?:[-*]\\s*)?(?:#{1,6}\\s*)?(?:\\*\\*)?${escaped}(?:\\*\\*)?\\s*:?\\s*(?:\\*\\*)?\\s*(.+)$`, "im"));
    if (match?.[1]?.trim()) return match[1].replace(/\*\*/g, "").trim();
  }
  return "Not specified in audit report";
}

export function readableAuditReport(report: string): string {
  return report.replace(/^(\s*)#{1,6}\s+/gm, "$1").replace(/\*\*/g, "");
}

export function auditAvailabilityWarnings(report: string): string[] {
  return report.split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => /^(?:Ingredient-driven external search unavailable:|Targeted external study search failed|General nutrition study search failed|Evidence chain generation failed|Label facts could not be re-read)/i.test(paragraph));
}

function reportUrls(report: string): string[] {
  return Array.from(new Set(Array.from(report.matchAll(/https?:\/\/[^\s)<>"']+/g), ([url]) => url.replace(/[.,;]+$/, ""))));
}

export function parseStudySources(supportingStudy: string | null, evaluation: string | null): StudySourceDisplay[] {
  const report = `${supportingStudy ?? ""}\n\n${evaluation ?? ""}`;
  const sources = new Map<string, StudySourceDisplay>();
  for (const block of report.split(/\n\s*\n/)) {
    const url = reportUrls(block)[0];
    if (!url) continue;
    const title = block.match(/^\s*(?:Study|Title):\s*(.+)$/im)?.[1]?.trim() || url;
    const internalApproved = /^EV-[A-Z0-9-]+\s*[—-]/i.test(title);
    const verifiedScore = authoritativeEvidenceScore(url);
    if (!internalApproved && (verifiedScore === null || isBlockedEvidenceSource(url, title, block))) continue;
    const scoreText = block.match(/Authoritative score:\s*([0-9]+(?:\.[0-9]+)?)/i)?.[1];
    const statedScore = scoreText === undefined ? null : Number(scoreText);
    const score = statedScore !== null && Number.isFinite(statedScore) ? statedScore : verifiedScore;
    if (!sources.has(url)) {
      const field = (name: string) => block.match(new RegExp(`^${name}:\\s*(.+)$`, "im"))?.[1]?.trim();
      sources.set(url, {
        url, title, authoritativeScore: score !== null && Number.isFinite(score) ? score : null,
        testedIngredients: field("(?:Tested ingredients|Tested)"), dose: field("Dose"), form: field("(?:Form / Preparation|Form)"),
        design: field("Study design"), studyType: field("Study type"),
        sampleSize: field("Sample size"), outcomes: field("(?:Measured outcomes|Outcomes)"),
      });
    } else if (score !== null && Number.isFinite(score)) {
      const current = sources.get(url);
      if (current) current.authoritativeScore = score;
    }
  }
  return Array.from(sources.values()).sort((a, b) => (b.authoritativeScore ?? 0) - (a.authoritativeScore ?? 0));
}

export function splitStudySources(sources: StudySourceDisplay[]): { featured: StudySourceDisplay[]; remaining: StudySourceDisplay[] } {
  const rcts = sources.filter((study) => {
    const design = study.design || "";
    const human = study.studyType?.toLowerCase() === "human"
      || (/\bhuman\b/i.test(design) && !/\bnon[-\s]?human\b/i.test(design));
    return isHumanRct(design, human);
  }).sort((a, b) => (b.authoritativeScore ?? -Infinity) - (a.authoritativeScore ?? -Infinity));
  const featured = rcts.slice(0, 3);
  const featuredUrls = new Set(featured.map((study) => study.url));
  const remaining = sources.filter((study) => !featuredUrls.has(study.url))
    .sort((a, b) => (b.authoritativeScore ?? -Infinity) - (a.authoritativeScore ?? -Infinity));
  return { featured, remaining };
}
