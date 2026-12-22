// Photos picked together can be pages of one document. Claude says which
// belong together (src/lib/ai/group-photos.ts); these limits and checks are
// shared by the upload screen and the API.

/** Photos compared in one request, and their total size (the host accepts 4.5 MB). */
export const MAX_PHOTOS_PER_REQUEST = 20;
export const MAX_GROUPING_BYTES = 3.5 * 1024 * 1024;

/**
 * Every photo exactly once, whatever the answer looked like: unknown and
 * repeated numbers are ignored, and a photo left out is a document of its own.
 * Pages keep the order given; documents follow the order of the photos.
 */
export function completeGroups(groups: number[][], count: number): number[][] {
  const seen = new Set<number>();
  const complete = groups
    .map((group) => group.filter((i) => Number.isInteger(i) && i >= 0 && i < count && !seen.has(i) && Boolean(seen.add(i))))
    .filter((group) => group.length > 0);
  for (let i = 0; i < count; i += 1) if (!seen.has(i)) complete.push([i]);
  return complete.sort((a, b) => Math.min(...a) - Math.min(...b));
}

/** Splits a long list of photos into requests that fit the limits, in order. */
export function photoBatches(sizes: number[]): number[][] {
  const batches: number[][] = [];
  let bytes = 0;
  sizes.forEach((size, i) => {
    const current = batches.at(-1);
    if (!current || current.length >= MAX_PHOTOS_PER_REQUEST || bytes + size > MAX_GROUPING_BYTES) {
      batches.push([i]);
      bytes = size;
    } else {
      current.push(i);
      bytes += size;
    }
  });
  return batches;
}
