// Photos are made light in the browser before they are uploaded: phone photos
// are 4 to 8 MB and far larger than reading them needs.

import { completeGroups, photoBatches } from "@/lib/documents/photo-groups";
import { photosToPdf, type PhotoPage } from "@/lib/documents/photo-pdf";

/** The longest side Claude looks at; more pixels only make the file slower. */
const SINGLE = { longSide: 2576, quality: 0.85 };
const PDF_PAGE = { longSide: 2200, quality: 0.78 };
const PREVIEW = { longSide: 1000, quality: 0.6 };
/** Photos below this are kept exactly as they are. */
const LIGHT_ENOUGH = 1.5 * 1024 * 1024;
const GROUPING_TIMEOUT_MS = 45_000;

export function isPhoto(file: File): boolean {
  return ["image/jpeg", "image/png", "image/webp"].includes(file.type);
}

/** A smaller JPEG, the right way up. Throws when the browser can't open the photo. */
async function shrink(file: File, { longSide, quality }: { longSide: number; quality: number }): Promise<PhotoPage> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, longSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas");
    context.fillStyle = "#ffffff"; // transparent PNGs would turn black
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob || blob.type !== "image/jpeg") throw new Error("No JPEG");
    return { jpeg: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
  } finally {
    bitmap.close();
  }
}

const baseName = (file: File) => file.name.replace(/\.[^.]+$/, "") || "Photo";

/** The photo to upload: a lighter copy of a large one, otherwise the photo itself. */
export async function lightPhoto(file: File): Promise<File> {
  if (!isPhoto(file) || file.size <= LIGHT_ENOUGH) return file;
  try {
    const { jpeg } = await shrink(file, SINGLE);
    if (jpeg.byteLength >= file.size) return file;
    return new File([jpeg as BlobPart], `${baseName(file)}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}

/** One light PDF with a page per photo. */
export async function combinePhotos(photos: File[]): Promise<File> {
  const pages: PhotoPage[] = [];
  // One at a time: phones run out of memory with many full-size photos open.
  for (const photo of photos) pages.push(await shrink(photo, PDF_PAGE));
  return new File([photosToPdf(pages)], `${baseName(photos[0])} (${photos.length} photos).pdf`, { type: "application/pdf" });
}

/**
 * Asks which photos are one document. Never fails: without an answer every
 * photo is its own document, as before.
 */
export async function groupPhotoFiles(photos: File[]): Promise<File[][]> {
  const separate = photos.map((photo) => [photo]);
  if (photos.length < 2) return separate;
  try {
    const previews: Blob[] = [];
    for (const photo of photos) previews.push(new Blob([(await shrink(photo, PREVIEW)).jpeg as BlobPart], { type: "image/jpeg" }));
    const groups = await Promise.all(photoBatches(previews.map((p) => p.size)).map(async (batch) => {
      if (batch.length < 2) return [batch];
      const form = new FormData();
      for (const i of batch) form.append("photo", previews[i], `${i}.jpg`);
      const response = await fetch("/api/documents/group", { method: "POST", body: form, signal: AbortSignal.timeout(GROUPING_TIMEOUT_MS) }).catch(() => null);
      const data = response?.ok ? ((await response.json()) as { groups: number[][] }) : null;
      return completeGroups(data?.groups ?? [], batch.length).map((group) => group.map((i) => batch[i]));
    }));
    return groups.flat().map((group) => group.map((i) => photos[i]));
  } catch {
    return separate;
  }
}
