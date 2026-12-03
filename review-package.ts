import { parseDualTrack, parseStudySources, reportField, splitStudySources } from "./app/components/dossier-utils";
import { matchedTrialDoses, type SummaryEdge, type SummaryNode } from "./app/components/evidence-chain-summary";

export const REVIEW_HEADERS = [
  "Claim_ID", "Submission_Date", "Submitter_Name", "Department", "Product_SKU", "Public_Label_Facts", "Channel",
  "Raw_Marketing_Input", "Path_C_Headline", "Path_C_Rationale", "Path_C_Study_1", "Path_C_Study_2", "Path_A_Headline",
  "Closest_Precedent", "Regulatory_Risk_Summary", "Study_1_Title_And_Link", "Study_1_Design_N", "Study_1_Ingredient",
  "Study_1_Dose", "Study_1_Form", "Study_1_Form_Badge", "Study_2_Title_And_Link", "Study_2_Design_N",
  "Study_2_Ingredient", "Study_2_Dose", "Study_2_Form", "Study_2_Form_Badge",
] as const;

export type ReviewVariation = { path: "C" | "A"; copy: string };
export type ReviewScreen = { path: "C" | "A"; copy: string; verdict: "related" | "new_search"; explanation: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseReviewScreen(value: unknown, variations: ReviewVariation[]): ReviewScreen[] | null {
  if (!isRecord(value) || !Array.isArray(value.results) || value.results.length !== variations.length) return null;
  const results: ReviewScreen[] = [];
  for (let i = 0; i < variations.length; i++) {
    const item: unknown = value.results[i];
    if (!isRecord(item) || item.index !== i || (item.verdict !== "related" && item.verdict !== "new_search")
      || typeof item.explanation !== "string" || !item.explanation.trim() || item.explanation.length > 1000) return null;
    results.push({ ...variations[i], verdict: item.verdict, explanation: item.explanation.trim() });
  }
  return results;
}

type ReviewData = {
  id: string;
  date: string;
  name: string;
  department: string;
  channel: string;
  rawInput: string;
  claim: Record<string, unknown>;
  labels: unknown;
  nodes: SummaryNode[];
  edges: SummaryEdge[];
  screening: ReviewScreen[];
};

export function buildReviewRow(data: ReviewData): string[] {
  const track = parseDualTrack(data.claim.dual_track);
  const report = typeof data.claim.ai_evaluation === "string" ? data.claim.ai_evaluation : "";
  const supporting = typeof data.claim.supporting_study === "string" ? data.claim.supporting_study : null;
  const sources = parseStudySources(supporting, null);
  const { featured, remaining } = splitStudySources(sources);
  const studies = [...featured, ...remaining].slice(0, 2);
  const matched = matchedTrialDoses(data.nodes, data.edges);
  const labels = Array.isArray(data.labels) ? data.labels.flatMap((label) => {
    if (!isRecord(label) || !Array.isArray(label.extracted_facts)) return [];
    return [{ extracted_at: label.extracted_at, product_page_url: label.product_page_url, panels: label.extracted_facts }];
  }) : [];
  const list = (path: "C" | "A") => data.screening.filter((item) => item.path === path)
    .map((item, index) => `${index + 1}. ${item.copy}`).join("\n");
  const rationales = data.screening.filter((item) => item.path === "C").map((item, index) => {
    const original = [track?.path_c, ...(track?.path_c_alternatives ?? [])].find((option) => option?.copy === item.copy);
    return `${index + 1}. ${original?.why || item.explanation}`;
  }).join("\n");
  const studyLink = (study: { title: string; url: string } | undefined) => study ? `${study.title}\n${study.url}` : "Not available";
  const studyColumns = (study: typeof studies[number] | undefined) => {
    if (!study) return Array<string>(6).fill("Not available");
    const match = matched.find((item) => item.sourceUrl === study.url);
    const badges: Record<string, string> = { match: "Whole-Food / Powder Match", unspecified: "Form Unspecified in Retrieved Excerpt", different: "Concentrated Extract / Juice", review: "Form Needs Review" };
    return [
      studyLink(study),
      `${study.design || "Design not reported"}; n: ${study.sampleSize || "Not reported"}`,
      study.testedIngredients || "Not reported", study.dose || "Not reported", study.form || "Not reported",
      match ? badges[match.compatibility] : "Not assessed",
    ];
  };
  const general = track?.general_sources ?? [];
  const risk = reportField(report, ["Substantiation Risk", "Regulatory risk", "Risk level"]);
  const screening = data.screening.map((item, index) => `${index + 1}. Path ${item.path}: ${item.explanation}`).join("\n");
  return [
    data.id, data.date, data.name, data.department, typeof data.claim.product === "string" ? data.claim.product : "Not available",
    labels.length ? `AI-extracted, unverified; confirm current label:\n${JSON.stringify(labels)}` : "Not available",
    data.channel, data.rawInput || "Original marketing input not captured",
    list("C"), rationales, studyLink(general[0]), studyLink(general[1]), list("A"),
    reportField(report, ["Closest precedent"]), `${risk}\nIvy pre-screen (not approval):\n${screening}`,
    ...studyColumns(studies[0]), ...studyColumns(studies[1]),
  ];
}
