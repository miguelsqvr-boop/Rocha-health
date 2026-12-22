// Name normalisation shared by identity and biomarker matching.

const HONORIFICS = new Set([
  "sr", "sra", "dr", "dra", "mr", "mrs", "ms", "miss", "mx", "exmo", "exma", "exm", "eng", "prof",
  "senhor", "senhora",
]);

/** Lower-case, strip accents and punctuation, collapse whitespace. */
export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** "ROCHA, Santiago" -> "Santiago ROCHA" (lab reports often print surname first). */
function reorderSurnameFirst(name: string): string {
  const parts = name.split(",");
  if (parts.length === 2 && parts[0].trim() && parts[1].trim()) {
    return `${parts[1].trim()} ${parts[0].trim()}`;
  }
  return name;
}

export function nameTokens(name: string): string[] {
  return normalizeText(reorderSurnameFirst(name))
    .split(" ")
    .filter((token) => token && !HONORIFICS.has(token));
}

/** Portuguese/Spanish/Dutch/German particles that carry no identity. */
export const NAME_PARTICLES = new Set(["da", "de", "do", "das", "dos", "e", "y", "van", "von", "der", "del", "la"]);

export interface NameRule {
  /** The name the family uses. */
  known: string;
  /** Names on documents that mean the same person. */
  alsoPrinted: string[];
}

/**
 * Family rules: given names that always mean the same person. A document for
 * "Graça" is Gracinha's (see ruleAgreement in identity.ts for its limits).
 */
export const NAME_RULES: NameRule[] = [{ known: "Gracinha", alsoPrinted: ["Graça"] }];

const RULE_BY_NAME = new Map(
  NAME_RULES.flatMap((rule) => [rule.known, ...rule.alsoPrinted].map((name) => [normalizeText(name), rule] as const)),
);

/** The family rule a normalised given name falls under, if any. */
export function nameRule(token: string | undefined): NameRule | null {
  return (token && RULE_BY_NAME.get(token)) || null;
}

/** Other names someone known by this name goes by, e.g. "Gracinha" -> ["Graça"]. */
export function otherNamesFor(displayName: string): string[] {
  const token = nameTokens(displayName)[0];
  const rule = nameRule(token);
  return rule ? [rule.known, ...rule.alsoPrinted].filter((name) => normalizeText(name) !== token) : [];
}
