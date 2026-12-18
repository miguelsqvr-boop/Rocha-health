import { json, route } from "@/lib/api";
import { processDocument } from "@/lib/documents/pipeline";

export const maxDuration = 300;

export const POST = route({ mutates: true }, async ({ supabase, viewer }, _request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const processed = await processDocument(supabase, viewer, id);
  // A copy of an earlier upload was removed: its page is gone, so a reader of
  // it is sent to the document it copied.
  if ("discarded" in processed) return json({ ...processed, redirectTo: processed.duplicate.href ?? "/admin/documents" });
  return json(processed);
});
