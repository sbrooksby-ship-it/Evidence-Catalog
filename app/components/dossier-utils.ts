import { isHumanRct } from "./study-design";

export type StudySourceDisplay = {
  url: string;
  title: string;
  authoritativeScore: number | null;
  evidenceId?: string | null;
  testedIngredients?: string;
  dose?: string;
  design?: string;
  studyType?: string;
  sampleSize?: string;
  outcomes?: string;
};

export function reportField(report: string, labels: string[]): string {
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = report.match(new RegExp(`^\\s*(?:[-*]\\s*)?(?:#{1,6}\\s*)?(?:\\*\\*)?${escaped}(?:\\*\\*)?\\s*:?\\s*(?:\\*\\*)?\\s*(.+)$`, "im"));
    if (match?.[1]?.trim()) return match[1].replace(/\*\*/g, "").trim();
  }
  return "Not specified in audit report";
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
    const scoreText = block.match(/Authoritative score:\s*([0-9]+(?:\.[0-9]+)?)/i)?.[1];
    const score = scoreText === undefined ? null : Number(scoreText);
    if (!sources.has(url)) {
      const field = (name: string) => block.match(new RegExp(`^${name}:\\s*(.+)$`, "im"))?.[1]?.trim();
      sources.set(url, {
        url, title, authoritativeScore: score !== null && Number.isFinite(score) ? score : null,
        testedIngredients: field("(?:Tested ingredients|Tested)"), dose: field("Dose"),
        design: field("Study design"), studyType: field("Study type"),
        sampleSize: field("Sample size"), outcomes: field("(?:Measured outcomes|Outcomes)"),
      });
    } else if (score !== null && Number.isFinite(score)) {
      const current = sources.get(url);
      if (current) current.authoritativeScore = score;
    }
  }
  for (const url of reportUrls(report)) {
    if (!sources.has(url)) sources.set(url, { url, title: url, authoritativeScore: null });
  }
  return Array.from(sources.values());
}

export function splitStudySources(sources: StudySourceDisplay[]): { featured: StudySourceDisplay[]; remaining: StudySourceDisplay[] } {
  const rcts = sources.filter((study) => {
    const design = study.design || "";
    const human = study.studyType?.toLowerCase() === "human"
      || (/\bhuman\b/i.test(design) && !/\bnon[-\s]?human\b/i.test(design));
    return isHumanRct(design, human);
  }).sort((a, b) => (b.authoritativeScore ?? -Infinity) - (a.authoritativeScore ?? -Infinity));
  const featured = rcts.slice(0, 3);
  const included = new Set(featured.map((study) => study.url));
  return { featured, remaining: sources.filter((study) => !included.has(study.url)) };
}
