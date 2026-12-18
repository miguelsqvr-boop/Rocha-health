import { describe, expect, it } from "vitest";
import { duplicateStrength, findDuplicate, resultAgreement, type DuplicateCandidate, type DuplicateSnapshot } from "./duplicates";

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

  it("prefers the filed copy, then the oldest", () => {
    const pending = candidate({ id: "pending", status: "ready_for_review", created_at: "2026-11-30T10:00:00Z" });
    const filed = candidate({ id: "filed", created_at: "2026-12-02T10:00:00Z" });
    const older = candidate({ id: "older", created_at: "2026-12-01T09:00:00Z" });
    expect(findDuplicate(bloodTest, [pending, filed, older])?.candidate.id).toBe("older");
    expect(findDuplicate(bloodTest, [pending])?.candidate.id).toBe("pending");
    expect(findDuplicate({ ...bloodTest, document_date: null }, [filed])).toBeNull();
  });
});
