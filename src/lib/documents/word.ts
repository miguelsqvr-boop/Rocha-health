import mammoth from "mammoth";
import { isProtectedWordFile, PROTECTED_WORD_MESSAGE } from "./file-types";

/** A reason a Word file can't be read, worded for the person uploading it. */
export class WordDocumentError extends Error {}

/**
 * Plain text of a Word (.docx) document for the document reader: paragraphs
 * on their own lines, table rows as "cell | cell | cell" so lab result tables
 * keep their columns, underlined words as "__word__" (on a request form, underlining
 * marks the selected exam). Embedded images are dropped.
 */
export async function wordDocumentText(bytes: Uint8Array): Promise<string> {
  if (isProtectedWordFile(bytes)) throw new WordDocumentError(PROTECTED_WORD_MESSAGE);
  const { value } = await mammoth.convertToHtml(
    { buffer: Buffer.from(bytes) },
    { styleMap: ["u => u"], convertImage: mammoth.images.imgElement(async () => ({ src: "" })) },
  );
  return htmlToPlainText(value);
}

export function htmlToPlainText(html: string): string {
  return html
    .replace(/<img[^>]*>/gi, "")
    // Not the blank lines to write on: those are underlined spaces.
    .replace(/<u>([\s\S]*?)<\/u>/gi, (_u, inner: string) => (inner.replace(/<[^>]+>|&nbsp;|[\s_]/g, "") ? `__${inner}__` : inner))
    // Word puts each cell's text in paragraphs; keep a cell on its row's line.
    .replace(/<(td|th)([^>]*)>([\s\S]*?)<\/\1>/gi, (_cell, tag: string, attrs: string, inner: string) =>
      `<${tag}${attrs}>${inner.replace(/<\/p>\s*<p[^>]*>/gi, " ").replace(/<\/?p[^>]*>/gi, "")}</${tag}>`)
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h[1-6]|li|table)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/ \| \n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
