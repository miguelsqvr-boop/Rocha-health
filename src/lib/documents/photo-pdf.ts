// A PDF whose pages are photos: the smallest file format that keeps several
// photos of one document together. Written by hand because it is only a
// wrapper around the JPEGs; the same photos always give the same bytes, so an
// upload repeated by mistake is recognised by its fingerprint.

export interface PhotoPage {
  jpeg: Uint8Array;
  width: number;
  height: number;
}

/** A4's long side in points; the photo keeps its own proportions. */
const PAGE_LONG_SIDE = 842;

export function photosToPdf(pages: PhotoPage[]): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const write = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    parts.push(bytes);
    length += bytes.byteLength;
  };
  const object = (id: number, body: () => void) => {
    offsets[id] = length;
    write(`${id} 0 obj\n`);
    body();
    write("\nendobj\n");
  };

  // 1 = catalogue, 2 = page list, then three objects per photo: page, drawing, image.
  const pageId = (i: number) => 3 + i * 3;
  write("%PDF-1.4\n");
  write(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // marks the file as binary
  object(1, () => write("<< /Type /Catalog /Pages 2 0 R >>"));
  object(2, () => write(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(" ")}] >>`));
  pages.forEach((page, i) => {
    const scale = PAGE_LONG_SIDE / Math.max(page.width, page.height);
    const w = (page.width * scale).toFixed(2);
    const h = (page.height * scale).toFixed(2);
    const id = pageId(i);
    object(id, () => write(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Photo ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`));
    const drawing = `q ${w} 0 0 ${h} 0 0 cm /Photo Do Q`;
    object(id + 1, () => write(`<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`));
    object(id + 2, () => {
      write(`<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.byteLength} >>\nstream\n`);
      write(page.jpeg);
      write("\nendstream");
    });
  });

  const count = 3 + pages.length * 3;
  const start = length;
  write(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id += 1) write(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  write(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);

  const pdf = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    pdf.set(part, at);
    at += part.byteLength;
  }
  return pdf;
}
