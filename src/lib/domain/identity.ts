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
  rule?: {
    printed: string;
    known: string;
    /** None of the surnames printed is recorded in the profile, so a person has to confirm. */
    otherSurname?: boolean;
  };
}

export interface IdentityAssessment {
  extracted: ExtractedIdentity;
  /** Set only when exactly one member is a confident match. */
  suggested_member_id: string | null;
  /**
   * Set when nobody is a confident match but a family name rule points at one
   * person ("Graça" with a surname or date of birth that differs from
   * Gracinha's profile). Shown first in the review; a person has to confirm.
   */
  likely_member_id?: string | null;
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
 * The family rule a name falls under, whether that is its given name (the
 * first, or the second after "Maria"), and its other names. "D." / "Dona" in
 * front is a title.
 */
function findNameRule(all: string[]): { rule: NameRule; first: boolean; others: string[] } | null {
  const tokens = all[0] === "d" || all[0] === "dona" ? all.slice(1) : all;
  const at = tokens.findIndex((token) => nameRule(token));
  if (at < 0) return null;
  const before = tokens.slice(0, at);
  return {
    rule: nameRule(tokens[at])!,
    // "Mª da Graça", "M.a da Graça" are Maria too.
    first: before.length === 0 || ["maria", "m", "ma", "m a"].includes(before.join(" ")),
    others: [...before, ...tokens.slice(at + 1)].filter((token) => token !== "maria"),
  };
}

/**
 * Family rules (NAME_RULES): a document for "Graça" belongs to Gracinha. When
 * none of the surnames printed is in her profile it is still most likely
 * hers, but a person has to confirm (otherSurname). Graça is also a surname:
 * after another name it only counts when every other name is one of hers
 * ("ROCHA SILVA GRAÇA", printed surname first), so "João Graça" doesn't.
 */
function ruleAgreement(printed: string, profileNames: string[]): MemberIdentityCheck["rule"] | null {
  const doc = findNameRule(significant(nameTokens(printed)));
  if (!doc) return null;
  const profiles = profileNames.map((name) => {
    const tokens = significant(nameTokens(name));
    const found = findNameRule(tokens);
    return found?.first ? { rule: found.rule, surnames: found.others } : { rule: null, surnames: tokens.slice(1) };
  });
  if (!profiles.some((profile) => profile.rule === doc.rule)) return null;
  const surnames = profiles.flatMap((profile) => profile.surnames);
  const isHers = (token: string) => surnames.some((s) => s === token || (token.length === 1 && s.startsWith(token)));
  if (!doc.first && !doc.others.every(isHers)) return null;
  const printedToken = nameTokens(printed).find((token) => nameRule(token) === doc.rule);
  const names = [doc.rule.known, ...doc.rule.alsoPrinted];
  const otherSurname = surnames.length > 0 && doc.others.length > 0 && !doc.others.some(isHers);
  return {
    printed: names.find((name) => nameTokens(name)[0] === printedToken) ?? doc.rule.known,
    known: doc.rule.known,
    ...(otherSurname && { otherSurname }),
  };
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
      name = byRule.otherSurname ? "partial" : "full";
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
  const suggested = matches.length === 1 ? matches[0][0] : null;
  const byRule = Object.entries(byMember).filter(([, c]) => c.rule);
  return {
    extracted,
    suggested_member_id: suggested,
    likely_member_id: !suggested && byRule.length === 1 ? byRule[0][0] : null,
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
  else if (check.rule?.otherSurname) {
    const { printed, known } = check.rule;
    lines.push({ ok: false, text: `${printed === known ? `${known}'s name` : `${printed} is ${known}`}, but the surname on the document isn't in ${known}'s profile` });
  }
  else if (check.name === "partial") lines.push({ ok: false, text: "Patient name only partly matches" });
  else if (check.name === "none") lines.push({ ok: false, text: "Patient name is different" });
  else lines.push({ ok: false, text: "No patient name found on the document" });
  if (check.dateOfBirth === "match") lines.push({ ok: true, text: "Date of birth matches" });
  else if (check.dateOfBirth === "mismatch") lines.push({ ok: false, text: "Date of birth is different from the one in the profile" });
  else lines.push({ ok: false, text: "Date of birth could not be compared" });
  return lines;
}
