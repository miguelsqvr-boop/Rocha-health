import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod/v4";
import { completeGroups } from "@/lib/documents/photo-groups";

export const GROUPING_MODEL = "claude-opus-5-5";

const GroupSchema = z.object({
  documents: z.array(z.object({
    photos: z.array(z.number().int()).describe("Photo numbers, in page order"),
  })).describe("One entry per document; every photo appears exactly once"),
});

const SYSTEM = `You sort photos of medical papers for a private family health record. Someone photographed one or more documents, often one page per photo, and picked the photos together. Say which photos belong to the same document, so each document is kept as one file.

Put photos together when they are:
- pages of one document (page numbers, the same letterhead and reference number, a table or text that continues);
- parts of one page, or the front and back of one sheet;
- sheets and images from one and the same exam or appointment: same patient, same date, same clinic, and one purpose, such as an ultrasound report with its images.

Keep photos apart when:
- they show different patients. Never put two patients together, even from the same clinic and day;
- they are documents of different kinds that are filed in different places, even from one appointment: lab results, a request for exams, a prescription and a doctor's report are separate documents;
- they are different exams, or the same kind of exam from different dates.

When a photo gives no sign of what it belongs to (no name, date or continuing content), keep it apart. Order the photos of a document by its page numbers or content; otherwise keep the order given. Two photos of the very same page belong together.`;

/**
 * Which photos are one document, as groups of positions in page order. The
 * photos are small copies, sent for this request only; nothing is stored.
 */
export async function groupPhotos(photos: { bytes: Uint8Array; mimeType: "image/jpeg" }[]): Promise<number[][]> {
  const client = new Anthropic();
  const message = await client.beta.messages.parse({
    model: GROUPING_MODEL,
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(GroupSchema) },
    system: SYSTEM,
    messages: [{
      role: "user",
      content: [
        ...photos.flatMap((photo, i) => [
          { type: "text" as const, text: `Photo ${i + 1}:` },
          { type: "image" as const, source: { type: "base64" as const, media_type: photo.mimeType, data: Buffer.from(photo.bytes).toString("base64") } },
        ]),
        { type: "text" as const, text: `Which of these ${photos.length} photos belong to the same document?` },
      ],
    }],
  });
  if (message.stop_reason !== "end_turn") return completeGroups([], photos.length);
  return completeGroups((message.parsed_output?.documents ?? []).map((d) => d.photos.map((n) => n - 1)), photos.length);
}
