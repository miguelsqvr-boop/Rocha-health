// Wrong-person protection: compares the patient printed on a document with
// family member profiles. The result is stored on the document and the
// database refuses to file it under anyone whose status is not "match"
// unless a person explicitly confirms (see confirm_document()).
//
// Family members share surnames, so a surname alone never counts as a match:
// the first name (or an accepted short form of it) has to agree.

import { NAME_PARTICLES, nameRule, nameTokens, type NameRule } from "./names";

export type IdentityStatus = "match" | "mismatch" | "uncertain";
export type NameAgreement = "full" | "partial" | "none" | "unknown";
export type DobAgreement = "match" | "mismatch" | "unknown";

export interface IdentityCandidate {
  id: string;
  displayName: string;
  legalName: string | null;
  aliases: string[];
  dateOfBirth: string | null;
}

export interface ExtractedIdentity {
  patientName: string | null;
  dateOfBirth: string | null;
}

export interface MemberIdentityCheck {
  status: IdentityStatus;
  name: NameAgreement;
  dateOfBirth: DobAgreement;
  /** The profile name the document was compared against. */
  comparedName: string;
  /** Set when a family name rule decided the name, e.g. "Graça" is "Gracinha". */
  rule?: { printed: string; known: string };
}

export interface IdentityAssessment {
  extracted: ExtractedIdentity;
  /** Set only when exactly one member is a confident match. */
  suggested_member_id: string | null;
  by_member: Record<string, MemberIdentityCheck>;
}

function firstNamesAgree(a: string, b: string): "exact" | "short" | "initial" | null {
  if (a === b) return "exact";
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (shorter.length === 1 && longer.startsWith(shorter)) return "initial";
  // "Santi" / "Santiago", "Gui" / "Guilherme", "Ben" / "Benjamim".
  if (shorter.length >= 3 && longer.startsWith(shorter)) return "short";
  // Portuguese diminutives: "Gracinha" / "Graça", "Ritinha" / "Rita",
  // "Joãozinho" / "João", "Paulinho" / "Paulo".
  const stemA = diminutiveStem(a);
  if (stemA.length >= 3 && stemA === diminutiveStem(b)) return "short";
  return null;
}

function diminutiveStem(name: string): string {
  const base = name.replace(/(zinh[oa]|inh[oa])$/, "");
  return base === name ? name.replace(/[aeo]$/, "") : base;
}

function significant(tokens: string[]): string[] {
  return tokens.filter((t) => !NAME_PARTICLES.has(t));
}

/** The printed names all appear in the profile name, in the same order, starting after its first name. */
function isLaterPartOf(doc: string[], profile: string[]): boolean {
  let at = 1;
  for (const token of doc) {
    while (at < profile.length && profile[at] !== token) at += 1;
    if (at >= profile.length) return false;
    at += 1;
  }
  return true;
}

/** How well a printed name agrees with one profile name. */
export function compareNames(printed: string, profileName: string): NameAgreement {
  const doc = significant(nameTokens(printed));
  const profile = significant(nameTokens(profileName));
  if (doc.length === 0 || profile.length === 0) return "unknown";

  const first = firstNamesAgree(doc[0], profile[0]);
  // Labs often leave out a first given name ("Graça Rocha Silva" for "Maria
  // da Graça Rocha Silva"). A given name plus surnames, all from the profile
  // in the same order, still agree; three or more names count as the full name.
  if (!first && doc.length >= 2 && isLaterPartOf(doc, profile)) return doc.length >= 3 ? "full" : "partial";
  if (!first) return "none";

  const docSurnames = doc.slice(1);
  const profileRest = new Set(profile.slice(1));
  const sharedSurnames = docSurnames.filter((t) => profileRest.has(t)).length;
  const conflictingSurnames = docSurnames.length - sharedSurnames;

  // Nothing to compare surnames against (e.g. profile is just "Santi").
  if (docSurnames.length === 0 || profileRest.size === 0) return "partial";
  if (first === "exact" && conflictingSurnames === 0) return "full";
  if (sharedSurnames > 0) return "partial";
  // Same first name but entirely different surnames: a different person.
  return "none";
}

/**
 * The family rule for a name's given name. Only the first name counts, or the
 * second after "Maria" ("Maria da Graça"): Graça is also a surname, and "João
 * Graça" is someone else. "D." / "Dona" in front is a title.
 */
function givenNameRule(all: string[]): { rule: NameRule; rest: string[] } | null {
  const tokens = all[0] === "d" || all[0] === "dona" ? all.slice(1) : all;
  const at = tokens[0] === "maria" && nameRule(tokens[1]) ? 1 : 0;
  const rule = nameRule(tokens[at]);
  return rule && { rule, rest: tokens.slice(at + 1) };
}

/**
 * Family rules (NAME_RULES): a document for "Graça" belongs to Gracinha. Every
 * surname printed must still be one of hers, when her profile records any, so
 * another Graça is not taken for her.
 */
function ruleAgreement(printed: string, profileNames: string[]): MemberIdentityCheck["rule"] | null {
  const doc = givenNameRule(significant(nameTokens(printed)));
  if (!doc) return null;
  const profiles = profileNames.map((name) => significant(nameTokens(name)));
  if (!profiles.some((tokens) => givenNameRule(tokens)?.rule === doc.rule)) return null;
  const surnames = profiles.flatMap((tokens) => givenNameRule(tokens)?.rest ?? tokens.slice(1));
  const isHers = (token: string) => surnames.some((s) => s === token || (token.length === 1 && s.startsWith(token)));
  if (surnames.length > 0 && !doc.rest.every(isHers)) return null;
  const printedToken = significant(nameTokens(printed)).find((token) => nameRule(token) === doc.rule);
  const names = [doc.rule.known, ...doc.rule.alsoPrinted];
  return { printed: names.find((name) => nameTokens(name)[0] === printedToken) ?? doc.rule.known, known: doc.rule.known };
}

function rankName(a: NameAgreement): number {
  return { full: 3, partial: 2, unknown: 1, none: 0 }[a];
}

export function compareDates(printed: string | null, profile: string | null): DobAgreement {
  if (!printed || !profile) return "unknown";
  return printed === profile ? "match" : "mismatch";
}

function checkMember(extracted: ExtractedIdentity, candidate: IdentityCandidate): MemberIdentityCheck {
  const profileNames = [candidate.legalName, candidate.displayName, ...candidate.aliases].filter(
    (n): n is string => Boolean(n && n.trim()),
  );
  let name: NameAgreement = "unknown";
  let comparedName = candidate.legalName ?? candidate.displayName;
  let rule: MemberIdentityCheck["rule"];
  if (extracted.patientName) {
    name = "none";
    for (const profileName of profileNames) {
      const agreement = compareNames(extracted.patientName, profileName);
      if (rankName(agreement) > rankName(name)) {
        name = agreement;
        comparedName = profileName;
      }
    }
    const byRule = name === "full" ? null : ruleAgreement(extracted.patientName, profileNames);
    if (byRule) {
      name = "full";
      rule = byRule;
    }
  }
  const dateOfBirth = compareDates(extracted.dateOfBirth, candidate.dateOfBirth);

  let status: IdentityStatus;
  if (dateOfBirth === "mismatch" || name === "none") status = "mismatch";
  else if (name === "full" || (name === "partial" && dateOfBirth === "match")) status = "match";
  else status = "uncertain";

  return { status, name, dateOfBirth, comparedName, ...(rule && { rule }) };
}

/**
 * Assess a document against every member the uploader may file for. A
 * "match" that is not unique (e.g. twins, or a printed name that fits two
 * profiles) is downgraded to "uncertain" so a person has to decide.
 */
export function assessIdentity(
  extracted: ExtractedIdentity,
  candidates: IdentityCandidate[],
): IdentityAssessment {
  const byMember: Record<string, MemberIdentityCheck> = {};
  for (const candidate of candidates) {
    byMember[candidate.id] = checkMember(extracted, candidate);
  }
  const matches = Object.entries(byMember).filter(([, c]) => c.status === "match");
  if (matches.length > 1) {
    for (const [, check] of matches) check.status = "uncertain";
  }
  return {
    extracted,
    suggested_member_id: matches.length === 1 ? matches[0][0] : null,
    by_member: byMember,
  };
}

/** Plain-language lines for the review screen. */
export function describeCheck(check: MemberIdentityCheck | undefined): { ok: boolean; text: string }[] {
  if (!check) return [{ ok: false, text: "This document was not checked against this person" }];
  const lines: { ok: boolean; text: string }[] = [];
  if (check.name === "full") {
    const byRule = check.rule && check.rule.printed !== check.rule.known;
    lines.push({ ok: true, text: byRule ? `Patient name matches (${check.rule!.printed} is ${check.rule!.known})` : "Patient name matches" });
  }
  else if (check.name === "partial") lines.push({ ok: false, text: "Patient name only partly matches" });
  else if (check.name === "none") lines.push({ ok: false, text: "Patient name is different" });
  else lines.push({ ok: false, text: "No patient name found on the document" });
  if (check.dateOfBirth === "match") lines.push({ ok: true, text: "Date of birth matches" });
  else if (check.dateOfBirth === "mismatch") lines.push({ ok: false, text: "Date of birth is different" });
  else lines.push({ ok: false, text: "Date of birth could not be compared" });
  return lines;
}
