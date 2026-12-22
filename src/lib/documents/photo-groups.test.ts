import { describe, expect, it } from "vitest";
import { completeGroups, MAX_GROUPING_BYTES, MAX_PHOTOS_PER_REQUEST, photoBatches } from "./photo-groups";
import { photosToPdf } from "./photo-pdf";

describe("completeGroups", () => {
  it("keeps the page order and lists documents in the order of their photos", () => {
    expect(completeGroups([[3], [2, 0], [1]], 4)).toEqual([[2, 0], [1], [3]]);
  });

  it("never loses, repeats or invents a photo", () => {
    expect(completeGroups([[0, 1], [1, 2], [9, -1, 1.5]], 4)).toEqual([[0, 1], [2], [3]]);
    expect(completeGroups([], 2)).toEqual([[0], [1]]);
  });
});

describe("photoBatches", () => {
  it("splits by number and by size, in order", () => {
    expect(photoBatches([1, 1, 1])).toEqual([[0, 1, 2]]);
    expect(photoBatches(Array(MAX_PHOTOS_PER_REQUEST + 1).fill(1)).map((b) => b.length)).toEqual([MAX_PHOTOS_PER_REQUEST, 1]);
    expect(photoBatches([MAX_GROUPING_BYTES, 1, 1])).toEqual([[0], [1, 2]]);
    expect(photoBatches([])).toEqual([]);
  });
});

describe("photosToPdf", () => {
  const page = (byte: number) => ({ jpeg: new Uint8Array(10).fill(byte), width: 1000, height: 2000 });

  it("writes one page per photo, with offsets that point at each object", () => {
    const pdf = photosToPdf([page(1), page(2)]);
    const text = new TextDecoder("latin1").decode(pdf);
    expect(text).toContain("/Count 2");
    expect(text.match(/\/Type \/Page /g)).toHaveLength(2);
    expect(text).toContain("/MediaBox [0 0 421.00 842.00]");
    const offsets = [...text.matchAll(/^(\d{10}) 00000 n /gm)].map((m) => Number(m[1]));
    offsets.forEach((offset, i) => expect(text.slice(offset)).toMatch(new RegExp(`^${i + 1} 0 obj`)));
    expect(text.slice(Number(text.match(/startxref\n(\d+)/)![1]))).toMatch(/^xref/);
  });

  it("gives the same file for the same photos", () => {
    expect(photosToPdf([page(1)])).toEqual(photosToPdf([page(1)]));
  });
});
