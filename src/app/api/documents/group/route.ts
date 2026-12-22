import { ApiError, json, route } from "@/lib/api";
import { groupPhotos } from "@/lib/ai/group-photos";
import { MAX_GROUPING_BYTES, MAX_PHOTOS_PER_REQUEST } from "@/lib/documents/photo-groups";
import { env } from "@/lib/env";

export const maxDuration = 60;

/**
 * Before an upload: which of the photos picked together are one document.
 * Takes small JPEG copies, reads and stores nothing in the records. The
 * upload screen carries on with separate photos when this fails.
 */
export const POST = route({ mutates: true }, async (_ctx, request: Request) => {
  if (!env.anthropicConfigured()) throw new ApiError(503, "Document reading isn't set up yet.");
  const form = await request.formData().catch(() => {
    throw new ApiError(400, "Invalid request body.");
  });
  const files = form.getAll("photo").filter((f): f is File => f instanceof File);
  if (files.length < 2 || files.length > MAX_PHOTOS_PER_REQUEST) throw new ApiError(400, `Send 2 to ${MAX_PHOTOS_PER_REQUEST} photos.`);
  if (files.some((f) => f.type !== "image/jpeg") || files.reduce((sum, f) => sum + f.size, 0) > MAX_GROUPING_BYTES) {
    throw new ApiError(400, "Send small JPEG copies of the photos.");
  }
  const photos = await Promise.all(files.map(async (f) => ({ bytes: new Uint8Array(await f.arrayBuffer()), mimeType: "image/jpeg" as const })));
  return json({ groups: await groupPhotos(photos) });
});
