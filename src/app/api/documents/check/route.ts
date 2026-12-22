import { z } from "zod";
import { json, readJson, route } from "@/lib/api";
import { knownFiles } from "@/lib/documents/pipeline";

const Input = z.object({ hashes: z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1).max(200) });

/**
 * Before an upload: which of these files (by SHA-256) are already in the
 * records, among those the uploader can see. The database refuses the rest of
 * the family's too when they are uploaded (create_document_upload).
 */
export const POST = route({ mutates: false }, async ({ supabase, viewer }, request: Request) => {
  const { hashes } = await readJson(request, (v) => Input.parse(v));
  return json({ known: await knownFiles(supabase, viewer, hashes) });
});
