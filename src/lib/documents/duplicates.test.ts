import { describe, expect, it } from "vitest";
import { duplicateStrength, findDuplicate, groupCopies, justReadGoes, mayBeCopy, resultAgreement, type DuplicateCandidate, type DuplicateSnapshot, type FiledCandidate } from "./duplicates";

const r = (analyte_name: string, value: number | string) =>
  typeof value === "number"
    ? { analyte_name, value_numeric: value, value_text: null }
    : { analyte_name, value_numeric: null, value_text: value };

const bloodTest: DuplicateSnapshot = {
  document_date: "2026-11-30",
  document_type: "blood_test",
  title: "Blood Test",
  provider: "Germano de Sousa - Centro de Medicina Laboratorial",
  patient_name: "Santiago Rocha",
  results: [r("Hemoglobina", 14.2), r("Leucócitos", 6.1), r("Glicose", 92), r("Colesterol total", 180), r("Urina tipo II - Nitritos", "Negativo")],
};

const candidate = (patch: Partial<DuplicateCandidate>): DuplicateCandidate => ({
  ...bloodTest,
  id: "a",
  status: "filed",
  member_id: "m1",
  original_filename: "2026.pdf",
  created_at: "2026-12-01T10:00:00Z",
  ...patch,
});

describe("duplicate documents", () => {
  it("recognises the same report read from another file", () => {
    const again = { ...bloodTest, title: "Análises clínicas", results: bloodTest.results.map((x) => ({ ...x, analyte_name: x.analyte_name.toUpperCase() })) };
    expect(duplicateStrength(again, bloodTest)).toBe("same_results");
  });

  it("tolerates a line read slightly differently", () => {
    const again = { ...bloodTest, results: [...bloodTest.results.slice(0, 4), r("Urina tipo II - Nitritos", "Negat.")] };
    expect(resultAgreement(again.results, bloodTest.results)).toBe(0.8);
    expect(duplicateStrength(again, bloodTest)).toBe("same_results");
  });

  it("keeps a sibling's test on the same day at the same lab", () => {
    const sibling = { ...bloodTest, patient_name: "Guilherme Rocha", results: [r("Hemoglobina", 13.1), r("Leucócitos", 7.4), r("Glicose", 88), r("Colesterol total", 160), r("Urina tipo II - Nitritos", "Negativo")] };
    expect(duplicateStrength(sibling, bloodTest)).toBeNull();
    // Even if every value happened to agree, different printed names are different people.
    expect(duplicateStrength({ ...bloodTest, patient_name: "Guilherme Rocha" }, bloodTest)).toBeNull();
  });

  it("keeps a repeat test on another date", () => {
    expect(duplicateStrength({ ...bloodTest, document_date: "2026-12-14" }, bloodTest)).toBeNull();
  });

  it("keeps a different set of results", () => {
    const other = { ...bloodTest, results: [r("Ferritina", 40), r("Vitamina D", 31), r("TSH", 1.8), r("Hemoglobina", 14.2)] };
    expect(duplicateStrength(other, bloodTest)).toBeNull();
  });

  it("compares documents without results on their details", () => {
    const letter: DuplicateSnapshot = { document_date: "2026-11-30", document_type: "doctor_letter", title: "Consulta de Pediatria", provider: "CUF Descobertas", patient_name: "Ben Rocha", results: [] };
    expect(duplicateStrength({ ...letter, provider: "CUF  descobertas" }, letter)).toBe("same_details");
    expect(duplicateStrength({ ...letter, title: "Consulta de Ortopedia" }, letter)).toBeNull();
    expect(duplicateStrength({ ...letter, patient_name: null }, letter)).toBeNull();
  });

  it("compares the files of documents without results that could be copies", () => {
    const letter: DuplicateSnapshot = { document_date: "2026-11-30", document_type: "doctor_letter", title: "Consulta", provider: "CUF", patient_name: "Ben Rocha", results: [] };
    expect(mayBeCopy({ ...letter, title: "Carta", provider: null }, letter)).toBe(true);
    expect(mayBeCopy({ ...letter, patient_name: null }, letter)).toBe(true);
    expect(mayBeCopy({ ...letter, patient_name: "Guilherme Rocha" }, letter)).toBe(false);
    // A mammogram read once with the exam's date and once with the report's.
    expect(mayBeCopy({ ...letter, document_date: "2026-12-10" }, letter)).toBe(true);
    expect(mayBeCopy({ ...letter, document_date: null }, letter)).toBe(true);
    expect(mayBeCopy({ ...letter, document_date: "2026-12-10", document_type: "mammogram" }, letter)).toBe(false);
    expect(mayBeCopy({ ...letter, document_date: "2027-11-30" }, letter)).toBe(false);
    expect(mayBeCopy({ ...letter, title: null, provider: null, document_type: "xray" }, { ...letter, title: null, provider: null })).toBe(false);
    // Results settle it by themselves.
    expect(mayBeCopy(bloodTest, { ...bloodTest, results: [] })).toBe(false);
    expect(mayBeCopy(bloodTest, bloodTest)).toBe(false);
    // Unless only the date disagrees.
    expect(mayBeCopy(bloodTest, { ...bloodTest, document_date: "2026-12-02" })).toBe(true);
    expect(mayBeCopy(bloodTest, { ...bloodTest, document_date: "2026-12-02", results: [r("Ferritina", 40), r("TSH", 1.8), r("Glicose", 92)] })).toBe(false);
  });

  it("removes exactly one of two copies read at the same time", () => {
    const a = { id: "a", status: "ready_for_review", readAt: "2026-12-22T10:00:00Z" };
    const b = { id: "b", status: "ready_for_review", readAt: "2026-12-22T10:00:01Z" };
    expect([justReadGoes(a, b), justReadGoes(b, a)]).toEqual([false, true]);
    const tie = { ...b, readAt: a.readAt };
    expect([justReadGoes(a, tie), justReadGoes(tie, a)]).toEqual([false, true]);
    expect(justReadGoes(a, { ...b, status: "filed" })).toBe(true);
  });

  it("groups copies and keeps the most complete one", () => {
    const doc = (id: string, patch: Partial<FiledCandidate> = {}): FiledCandidate => ({ ...candidate({ id }), links: 0, progress: 0, ...patch });
    const docs = [
      doc("waiting", { status: "ready_for_review", created_at: "2026-11-01T00:00:00Z" }),
      doc("old"), doc("linked", { links: 1, created_at: "2026-12-05T00:00:00Z" }), doc("other", { document_date: "2026-01-01" }),
    ];
    const groups = groupCopies(docs, (k, c) => (duplicateStrength(k, c) ? { certain: true, reason: "" } : null));
    expect(groups.map((g) => [g.keep.id, g.copies.map((c) => c.doc.id)])).toEqual([["linked", ["old", "waiting"]]]);
    expect(groupCopies(docs, () => null)).toEqual([]);
  });

  it("prefers the filed copy, then the oldest", () => {
    const pending = candidate({ id: "pending", status: "ready_for_review", created_at: "2026-11-30T10:00:00Z" });
    const filed = candidate({ id: "filed", created_at: "2026-12-02T10:00:00Z" });
    const older = candidate({ id: "older", created_at: "2026-12-01T09:00:00Z" });
    expect(findDuplicate(bloodTest, [pending, filed, older])?.candidate.id).toBe("older");
    expect(findDuplicate(bloodTest, [pending])?.candidate.id).toBe("pending");
    expect(findDuplicate({ ...bloodTest, document_date: null }, [filed])).toBeNull();
  });
});
