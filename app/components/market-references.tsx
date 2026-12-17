import { isAllowedMarketReference } from "./dossier-utils";

type MarketReference = { copy: string; examples: Array<{ url: string; title: string; snippet: string }> };

function safeUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

function referenceGroup(value: unknown, copy: string): MarketReference | null {
  if (!Array.isArray(value)) return null;
  for (const candidate of value) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const group = candidate as Record<string, unknown>;
    if (group.copy !== copy.trim() || !Array.isArray(group.examples)) continue;
    return {
      copy,
      examples: group.examples.flatMap((candidateExample) => {
        if (!candidateExample || typeof candidateExample !== "object" || Array.isArray(candidateExample)) return [];
        const example = candidateExample as Record<string, unknown>;
        const url = safeUrl(example.url);
        const title = typeof example.title === "string" ? example.title.trim() : "";
        const snippet = typeof example.snippet === "string" ? example.snippet.trim() : "";
        return url && title && isAllowedMarketReference(url, title, snippet)
          ? [{ url, title, snippet }]
          : [];
      }).slice(0, 3),
    };
  }
  return null;
}

export default function MarketReferences({ references, copy, brief = false }: {
  references: unknown; copy: string; brief?: boolean;
}) {
  const group = referenceGroup(references, copy);
  return <div className="gp-market-examples">
    <strong>Here is where others say something similar</strong>
    <small>Market references only. These are not studies and do not substantiate this claim.</small>
    {group?.examples.length
      ? <ul>{group.examples.map((example) => <li key={example.url}>
        <a href={example.url} target="_blank" rel="noreferrer">{example.title}</a>
        {!brief && example.snippet && <span>{example.snippet}</span>}
      </li>)}</ul>
      : <p>No similar market claims were found for this wording.</p>}
  </div>;
}
