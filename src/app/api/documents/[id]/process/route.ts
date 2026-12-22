import { z } from "zod";
import { json, readJson, route } from "@/lib/api";
import { processDocument } from "@/lib/documents/pipeline";

export const maxDuration = 300;

/** keepCopy: the uploader says it is not a copy after all. */
const Options = z.object({ keepCopy: z.boolean().optional() });

export const POST = route({ mutates: true }, async ({ supabase, viewer }, request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const options = request.headers.get("content-type")?.startsWith("application/json") ? await readJson(request, (v) => Options.parse(v)) : {};
  const processed = await processDocument(supabase, viewer, id, options);
  // A copy of an earlier upload was removed: its page is gone, so a reader of
  // it is sent to the document it copied.
  if ("discarded" in processed) return json({ ...processed, redirectTo: processed.duplicate.href ? `${processed.duplicate.href}?copy=1` : "/admin/documents" });
  return json(processed);
});
