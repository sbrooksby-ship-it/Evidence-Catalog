const normalize = (value: string) => value.replace(/["'“”‘’\s]+/g, " ").trim().toLowerCase();

// Parses one message at a time with a fresh non-global regex so no lastIndex state leaks between messages.
export function parseAuditReady(text: string): { claim: string; body: string } | null {
  const match = /\[(?:AUD|AUDIT)_READ(?:Y|INESS)?:\s*([^\]]+)\]/i.exec(text);
  if (!match) return null;
  const claim = match[1].trim();
  const lines = text.slice(0, match.index).trimEnd().split("\n");
  if (lines.length && normalize(lines[lines.length - 1]) === normalize(claim)) lines.pop();
  const after = text.slice(match.index + match[0].length).trim();
  return { claim, body: [lines.join("\n").trimEnd(), after].filter(Boolean).join("\n").trim() };
}
