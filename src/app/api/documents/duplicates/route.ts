import { z } from "zod";
import { json, readJson, route } from "@/lib/api";
import { deleteCopies, findCopies } from "@/lib/documents/find-copies";

export const maxDuration = 300;

const Scan = z.object({ compared: z.record(z.string().max(80), z.enum(["different", "unsure"])).default({}) });

/** Look through all the family's documents for ones that are there twice. Changes nothing. */
export const POST = route({ mutates: true, superAdmin: true }, async ({ supabase }, request: Request) => {
  const { compared } = await readJson(request, (v) => Scan.parse(v));
  return json(await findCopies(supabase, compared));
});

const Input = z.object({
  copies: z.array(z.object({ id: z.string().uuid(), keepId: z.string().uuid() })).min(1).max(200),
});

/** Delete the copies the Super Admin chose; each is checked and audited by delete_document. */
export const DELETE = route({ mutates: true, superAdmin: true }, async ({ supabase }, request: Request) => {
  const { copies } = await readJson(request, (v) => Input.parse(v));
  return json(await deleteCopies(supabase, copies));
});
