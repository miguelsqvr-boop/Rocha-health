import { describe, expect, it } from "vitest";
import { assessIdentity, compareNames, describeCheck, type IdentityCandidate } from "./identity";

const family: IdentityCandidate[] = [
  { id: "miguel", displayName: "Miguel", legalName: "Miguel Vieira da Rocha", aliases: [], dateOfBirth: "1980-05-14" },
  { id: "santi", displayName: "Santi", legalName: "Santiago Rocha", aliases: [], dateOfBirth: "2004-03-02" },
  { id: "gui", displayName: "Gui", legalName: "Guilherme Rocha", aliases: [], dateOfBirth: "2007-07-19" },
  { id: "ben", displayName: "Ben", legalName: "Benjamim Rocha", aliases: [], dateOfBirth: "2010-11-30" },
  { id: "alice", displayName: "Alice", legalName: "Alice Rocha", aliases: ["Alice Maria Rocha"], dateOfBirth: "2014-01-08" },
];

describe("compareNames", () => {
  it("matches the same person across formats", () => {
    expect(compareNames("Santiago Rocha", "Santiago Rocha")).toBe("full");
    expect(compareNames("ROCHA, SANTIAGO", "Santiago Rocha")).toBe("full");
    expect(compareNames("Sr. Miguel Rocha", "Miguel Vieira da Rocha")).toBe("full");
    expect(compareNames("Miguel Vieira da Rocha", "Miguel Vieira da Rocha")).toBe("full");
    expect(compareNames("JOSÉ ÁLVARES", "Jose Alvares")).toBe("full");
  });

  it("never treats a shared family surname as a match", () => {
    expect(compareNames("Santiago Rocha", "Miguel Vieira da Rocha")).toBe("none");
    expect(compareNames("Guilherme Rocha", "Benjamim Rocha")).toBe("none");
  });

  it("treats short forms and initials as partial", () => {
    expect(compareNames("Santi Rocha", "Santiago Rocha")).toBe("partial");
    expect(compareNames("M. Rocha", "Miguel Vieira da Rocha")).toBe("partial");
    expect(compareNames("Santiago", "Santiago Rocha")).toBe("partial");
    expect(compareNames("Santiago Rocha", "Santi")).toBe("partial");
  });

  it("rejects the same first name with a different surname", () => {
    expect(compareNames("Miguel Santos", "Miguel Vieira da Rocha")).toBe("none");
  });

  it("accepts Portuguese diminutives as short forms", () => {
    expect(compareNames("Graça Rocha", "Gracinha")).toBe("partial");
    expect(compareNames("Gracinha Rocha", "Graça Rocha")).toBe("partial");
    expect(compareNames("Rita Silva", "Ritinha")).toBe("partial");
    expect(compareNames("João Rocha", "Joãozinho")).toBe("partial");
    expect(compareNames("Paulo Rocha", "Paulinho")).toBe("partial");
    expect(compareNames("Rita Silva", "Rosinha")).toBe("none");
  });

  it("accepts a name printed without the first given name", () => {
    expect(compareNames("Graça Vieira Rocha Silva", "Maria da Graça Vieira Rocha Silva")).toBe("full");
    expect(compareNames("Graça Silva", "Maria da Graça Vieira Rocha Silva")).toBe("partial");
    // Out of order, or a name the profile doesn't have, is someone else.
    expect(compareNames("Silva Graça Rocha", "Maria da Graça Vieira Rocha Silva")).toBe("none");
    expect(compareNames("Graça Vieira Santos", "Maria da Graça Vieira Rocha Silva")).toBe("none");
    expect(compareNames("Rocha", "Miguel Vieira da Rocha")).toBe("none");
  });
});

describe("assessIdentity", () => {
  it("confirms the spec example: Santi selected, document for Santiago Rocha", () => {
    const result = assessIdentity({ patientName: "Santiago Rocha", dateOfBirth: "2004-03-02" }, family);
    expect(result.by_member.santi.status).toBe("match");
    expect(result.by_member.santi.name).toBe("full");
    expect(result.by_member.santi.dateOfBirth).toBe("match");
    expect(result.suggested_member_id).toBe("santi");
    expect(describeCheck(result.by_member.santi)).toEqual([
      { ok: true, text: "Patient name matches" },
      { ok: true, text: "Date of birth matches" },
    ]);
  });

  it("flags the mismatch when Miguel is selected for Santiago's document", () => {
    const result = assessIdentity({ patientName: "Santiago Rocha", dateOfBirth: null }, family);
    expect(result.by_member.miguel.status).toBe("mismatch");
    expect(result.suggested_member_id).toBe("santi");
  });

  it("treats a different date of birth as a mismatch even when the name matches", () => {
    const result = assessIdentity({ patientName: "Santiago Rocha", dateOfBirth: "2004-02-03" }, family);
    expect(result.by_member.santi.status).toBe("mismatch");
    expect(result.suggested_member_id).toBeNull();
  });

  it("is uncertain when the document has no patient details", () => {
    const result = assessIdentity({ patientName: null, dateOfBirth: null }, family);
    for (const check of Object.values(result.by_member)) expect(check.status).toBe("uncertain");
    expect(result.suggested_member_id).toBeNull();
  });

  it("is uncertain on a surname-only or initial-only name without a date of birth", () => {
    const result = assessIdentity({ patientName: "M. Rocha", dateOfBirth: null }, family);
    expect(result.by_member.miguel.status).toBe("uncertain");
    expect(result.suggested_member_id).toBeNull();
  });

  it("accepts a partial name when the date of birth confirms it", () => {
    const result = assessIdentity({ patientName: "Santi Rocha", dateOfBirth: "2004-03-02" }, family);
    expect(result.by_member.santi.status).toBe("match");
  });

  it("uses aliases recorded by the Super Admin", () => {
    const result = assessIdentity({ patientName: "Alice Maria Rocha", dateOfBirth: null }, family);
    expect(result.by_member.alice.status).toBe("match");
  });

  describe("family rule: Graça is Gracinha", () => {
    const gracinha: IdentityCandidate = {
      id: "gracinha", displayName: "Gracinha", legalName: "Maria da Graça Vieira Rocha Silva", aliases: [], dateOfBirth: "1950-04-02",
    };
    const nicknameOnly: IdentityCandidate = { ...gracinha, legalName: null, dateOfBirth: null };
    const withGracinha = [...family, gracinha];
    const suggested = (patientName: string, people = withGracinha, dateOfBirth: string | null = null) =>
      assessIdentity({ patientName, dateOfBirth }, people).suggested_member_id;

    it("identifies her however her name is printed, without needing a date of birth", () => {
      for (const name of ["Graça", "Gracinha", "GRAÇA SILVA", "Graca Rocha", "Silva, Maria da Graça", "D. Graça Silva Rocha", "Graça V. Silva",
        "Exm.ª Sr.ª D. Maria da Graça Silva", "Senhora Dona Graça Rocha", "Mª da Graça Silva", "M.ª Graça Silva", "MARIA GRACA ROCHA",
        "ROCHA SILVA GRAÇA", "SILVA MARIA DA GRACA", "Graça Vieira Santos"]) {
        expect(suggested(name), name).toBe("gracinha");
      }
      expect(suggested("Maria da Graça Silva", [...family, nicknameOnly])).toBe("gracinha");
      const check = assessIdentity({ patientName: "Graça Silva", dateOfBirth: null }, withGracinha).by_member.gracinha;
      expect(describeCheck(check)[0]).toEqual({ ok: true, text: "Patient name matches (Graça is Gracinha)" });
    });

    it("still protects against the wrong person", () => {
      expect(suggested("Graça Silva", withGracinha, "1961-09-09")).toBeNull(); // a different date of birth
      expect(suggested("Graça Santos")).toBeNull(); // another surname
      expect(suggested("Rui Silva Graça")).toBeNull(); // Graça as a surname, with one of hers
      expect(suggested("João Graça")).toBeNull(); // Graça as a surname
      expect(suggested("Graça Rocha", family)).toBeNull(); // nobody by that name
      expect(suggested("Santiago Rocha")).toBe("santi");
    });

    it("puts her first, to be confirmed, when the surname or date of birth differs", () => {
      const assess = (patientName: string, dateOfBirth: string | null) => assessIdentity({ patientName, dateOfBirth }, withGracinha);
      const surname = assess("Graça Santos", null);
      expect(surname).toMatchObject({ suggested_member_id: null, likely_member_id: "gracinha" });
      expect(surname.by_member.gracinha.status).toBe("uncertain");
      expect(describeCheck(surname.by_member.gracinha)[0]).toEqual({ ok: false, text: "Graça is Gracinha, but the surname on the document isn't in Gracinha's profile" });
      const dob = assess("Graça Silva", "1961-09-09");
      expect(dob).toMatchObject({ suggested_member_id: null, likely_member_id: "gracinha" });
      expect(dob.by_member.gracinha.status).toBe("mismatch");
      // Her own date of birth settles an unknown surname.
      expect(suggested("Graça Santos", withGracinha, "1950-04-02")).toBe("gracinha");
      expect(assess("João Graça", null).likely_member_id).toBeNull();
      expect(assess("Santiago Rocha", null).likely_member_id).toBeNull();
    });

    it("leaves the choice to a person when two profiles fit", () => {
      expect(suggested("Graça", [gracinha, { ...gracinha, id: "other", displayName: "Graça" }])).toBeNull();
    });
  });

  it("never suggests anyone when two profiles match equally", () => {
    const twins: IdentityCandidate[] = [
      { id: "a", displayName: "Ana", legalName: "Ana Rocha", aliases: [], dateOfBirth: null },
      { id: "b", displayName: "Ana", legalName: "Ana Rocha", aliases: [], dateOfBirth: null },
    ];
    const result = assessIdentity({ patientName: "Ana Rocha", dateOfBirth: null }, twins);
    expect(result.suggested_member_id).toBeNull();
    expect(result.by_member.a.status).toBe("uncertain");
    expect(result.by_member.b.status).toBe("uncertain");
  });
});
