"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { DiscardedDuplicate, DocumentReview, KnownFile } from "@/lib/documents/review";
import { documentTypeInfo } from "@/lib/domain/taxonomy";
import { formatDate } from "@/lib/format";
import {
  BUCKET, DOCX_MIME, isProtectedWordFile, MAX_UPLOAD_BYTES as MAX_BYTES, PROTECTED_WORD_MESSAGE, sha256Hex, UPLOAD_ACCEPT, UPLOAD_TYPES_LABEL, uploadMimeType,
} from "@/lib/documents/file-types";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { Avatar, Badge, buttonClass, cx, Spinner } from "@/components/ui";
import { callApi } from "./api";
import { combinePhotos, groupPhotoFiles, isPhoto, lightPhoto } from "./photos";
import { ReviewForm } from "./ReviewForm";
import { Elapsed } from "./Pending";

interface MemberCard {
  id: string;
  display_name: string;
  avatar_color: string | null;
}

type Item =
  | { key: string; file: File; state: "checking" | "queued" | "sorting" | "uploading" | "reading"; documentId?: string }
  | { key: string; file: File; state: "error"; error: string; documentId?: string }
  | { key: string; file: File; state: "review"; documentId: string; review: DocumentReview }
  | { key: string; file: File; state: "saved"; documentId: string; summary: string }
  | { key: string; file: File; state: "duplicate"; message: string; href: string | null; canKeep?: boolean }
  | { key: string; file: File; state: "removed" };


/** Which of these fingerprints are already in the records. When the check fails, the upload itself still refuses them. */
async function findKnown(hashes: string[]): Promise<Map<string, KnownFile>> {
  const known = new Map<string, KnownFile>();
  const real = [...new Set(hashes)].filter((h) => /^[0-9a-f]{64}$/.test(h));
  for (let i = 0; i < real.length; i += 200) {
    const result = await callApi<{ known: KnownFile[] }>("POST", "/api/documents/check", { hashes: real.slice(i, i + 200) });
    for (const file of result.ok ? result.data.known : []) known.set(file.hash, file);
  }
  return known;
}

/**
 * Upload workflow: 1 "+ Upload" → 2 who is it for (or let AI identify) →
 * 3 files → 4–5 processing and identification → 6 ready to save →
 * 7 confirm → 8 stored, filed and searchable.
 */
export function UploadWizard({ members, allowAuto, lockedMemberId, manualReviewPath }: { members: MemberCard[]; allowAuto: boolean; lockedMemberId?: string; manualReviewPath?: string }) {
  const router = useRouter();
  // By default every document is filed under the person it names (name and
  // date of birth); choosing a person up front is the exception.
  const [target, setTarget] = useState<string | "auto" | null>(lockedMemberId ?? (allowAuto ? "auto" : null));
  const [items, setItems] = useState<Item[]>([]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  // Photos taken with the camera one after the other, waiting to be uploaded together.
  const [taken, setTaken] = useState<File[]>([]);
  // The photos behind each PDF made from several of them, to split it again.
  const [combined, setCombined] = useState<Record<string, File[]>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);

  const update = (key: string, next: Item) => setItems((list) => list.map((i) => (i.key === key ? next : i)));

  async function processFile(queued: Item & { state: "queued" }, memberId: string | "auto", keepCopy = false) {
    const item = { ...queued, file: await lightPhoto(queued.file) };
    const mimeType = uploadMimeType(item.file);
    if (!mimeType) {
      return update(item.key, { key: item.key, file: item.file, state: "error", error: `Only ${UPLOAD_TYPES_LABEL} can be uploaded.` });
    }
    if (mimeType === DOCX_MIME && isProtectedWordFile(new Uint8Array(await item.file.slice(0, 8).arrayBuffer()))) {
      return update(item.key, { key: item.key, file: item.file, state: "error", error: PROTECTED_WORD_MESSAGE });
    }
    if (item.file.size > MAX_BYTES) {
      return update(item.key, { key: item.key, file: item.file, state: "error", error: "This file is larger than 20 MB." });
    }
    update(item.key, { ...item, state: "uploading" });
    // 1. Register the file (name, type, size, fingerprint): duplicates are
    //    refused here, and a private storage path is reserved for it.
    const bytes = await item.file.arrayBuffer();
    const contentHash = await sha256Hex(bytes);
    const reserved = await callApi<{ documentId: string; storagePath: string }>("POST", "/api/documents", {
      filename: item.file.name,
      mimeType,
      size: item.file.size,
      contentHash,
      memberId,
    });
    if (!reserved.ok) {
      // A photo made smaller, or several made into one PDF, is only recognised now.
      const known = (await findKnown([contentHash])).get(contentHash);
      if (known) return update(item.key, { key: item.key, file: item.file, state: "duplicate", message: known.message, href: known.href });
      return update(item.key, { key: item.key, file: item.file, state: "error", error: reserved.data.error ?? "Upload failed." });
    }
    const { documentId, storagePath } = reserved.data;
    // 2. Send the file straight to private storage with the uploader's own
    //    session (storage policies accept it only at the reserved path). Raw
    //    bytes, so the stored type is the one resolved above even when the
    //    browser didn't know it (Word files on some computers).
    const { error: storageError } = await createSupabaseBrowserClient()
      .storage.from(BUCKET)
      .upload(storagePath, bytes, { contentType: mimeType, upsert: false });
    if (storageError) {
      await callApi("DELETE", `/api/documents/${documentId}`, { reason: "Upload failed" });
      return update(item.key, { key: item.key, file: item.file, state: "error", error: "The file could not be sent. Check your connection and try again." });
    }
    update(item.key, { key: item.key, file: item.file, state: "reading", documentId });
    const processed = await callApi<DocumentReview | DiscardedDuplicate>("POST", `/api/documents/${documentId}/process`, keepCopy ? { keepCopy } : undefined);
    if (!processed.ok) {
      return update(item.key, { key: item.key, file: item.file, state: "error", documentId, error: processed.data.error ?? "Processing failed." });
    }
    // The same report as one uploaded before, saved as a different file: the
    // server removed this copy.
    if ("discarded" in processed.data) {
      const { message, duplicate } = processed.data;
      return update(item.key, { key: item.key, file: item.file, state: "duplicate", message, href: duplicate.href, canKeep: true });
    }
    update(item.key, { key: item.key, file: item.file, state: "review", documentId, review: processed.data });
    // Open it by itself, unless another one is being reviewed.
    setOpenKey((open) => open ?? item.key);
  }

  const queuedItem = (file: File) => ({ key: `${file.name}-${file.size}-${Math.random()}`, file, state: "queued" as const });

  async function processAll(queued: ReturnType<typeof queuedItem>[], memberId: string | "auto") {
    // A few at a time keeps large batches moving without overloading anything.
    const queue = [...queued];
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await processFile(next, memberId);
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  /**
   * Leaves out the files that are already in the records, or were picked
   * twice, before anything is made smaller, grouped or sent.
   */
  async function onlyNew(picked: (Item & { state: "checking" })[]) {
    const seen = new Set<string>();
    const hashes: string[] = [];
    // One at a time: phones run out of memory with many large files open.
    for (const item of picked) hashes.push(item.file.size > MAX_BYTES ? item.key : await item.file.arrayBuffer().then(sha256Hex, () => item.key));
    const known = await findKnown(hashes);
    return picked.filter((item, i) => {
      const existing = known.get(hashes[i]);
      const twice = seen.has(hashes[i]);
      seen.add(hashes[i]);
      if (!existing && !twice) return true;
      update(item.key, {
        key: item.key, file: item.file, state: "duplicate", href: existing?.href ?? null,
        message: existing?.message ?? "You picked this file twice. It is added only once.",
      });
      return false;
    });
  }

  /** Photos picked together: those of one document become one light PDF. */
  async function addPhotos(picked: Item[], memberId: string | "auto") {
    const photos = picked.map((i) => i.file);
    const sorting = picked.map(({ key, file }) => ({ key, file, state: "sorting" as const }));
    sorting.forEach((item) => update(item.key, item));
    const documents = await Promise.all((await groupPhotoFiles(photos)).map(async (group) => {
      if (group.length === 1) return [{ item: queuedItem(group[0]), photos: null }];
      // A photo the browser can't open: upload them separately instead.
      const pdf = await combinePhotos(group).catch(() => null);
      return pdf ? [{ item: queuedItem(pdf), photos: group }] : group.map((file) => ({ item: queuedItem(file), photos: null }));
    }));
    const ready = documents.flat();
    setCombined((map) => ({ ...map, ...Object.fromEntries(ready.flatMap((d) => (d.photos ? [[d.item.key, d.photos]] : []))) }));
    const replaced = new Set(sorting.map((s) => s.key));
    setItems((list) => [...list.filter((i) => !replaced.has(i.key)), ...ready.map((d) => d.item)]);
    await processAll(ready.map((d) => d.item), memberId);
  }

  async function addFiles(files: FileList | File[]) {
    if (!target) return;
    const all = Array.from(files);
    const picked = all.map((file) => ({ ...queuedItem(file), state: "checking" as const }));
    setItems((list) => [...list, ...picked]);
    const added = await onlyNew(picked);
    const photos = added.filter((i) => isPhoto(i.file));
    const queued = (photos.length > 1 ? added.filter((i) => !isPhoto(i.file)) : added).map((i) => ({ ...i, state: "queued" as const }));
    queued.forEach((item) => update(item.key, item));
    await Promise.all([processAll(queued, target), photos.length > 1 && addPhotos(photos, target)]);
  }

  /** The photos were not one document after all: remove the PDF and upload each photo by itself. */
  async function split(item: Item & { state: "review" }) {
    const photos = combined[item.key];
    if (!photos || !target || !window.confirm(`Split this into ${photos.length} separate photos? Each one is read again.`)) return;
    const removed = await callApi("DELETE", `/api/documents/${item.documentId}`, { reason: "Photos split into separate documents" });
    if (!removed.ok) return window.alert(removed.data.error ?? "The photos could not be split.");
    const queued = photos.map(queuedItem);
    setItems((list) => list.flatMap((i): Item[] => (i.key === item.key ? queued : [i])));
    await processAll(queued, target);
  }

  const selectedName = target === "auto" ? "the person named on each document" : members.find((m) => m.id === target)?.display_name;
  const active = items.filter((i) => i.state !== "removed");
  const ready = items.filter((i) => i.state === "review").length;
  const repeated = items.filter((i) => i.state === "duplicate").length;
  const reading = items.filter((i) => i.state === "checking" || i.state === "queued" || i.state === "sorting" || i.state === "uploading" || i.state === "reading").length;

  if (!target) {
    return (
      <div>
        <h2 className="text-lg font-semibold text-ink">Who is this for?</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {members.map((m) => (
            <button key={m.id} type="button" onClick={() => setTarget(m.id)} className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-6 text-ink transition hover:border-accent hover:bg-accent-soft">
              <Avatar name={m.display_name} color={m.avatar_color} size="lg" />
              <span className="text-lg font-semibold">{m.display_name}</span>
            </button>
          ))}
          {allowAuto && (
            <button type="button" onClick={() => setTarget("auto")} className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-accent bg-surface px-4 py-6 text-center text-ink transition hover:bg-accent-soft">
              <span className="text-2xl" aria-hidden>✦</span>
              <span className="text-lg font-semibold">Let AI identify automatically</span>
              <span className="text-xs text-ink-2">For a mixed pile of documents. You'll confirm each one.</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-ink-2">Uploading for <strong className="text-ink">{selectedName}</strong></p>
        {!lockedMemberId && active.length === 0 && (
          <button type="button" className="text-sm text-accent" onClick={() => setTarget(null)}>{target === "auto" ? "Choose a person instead" : "Change"}</button>
        )}
      </div>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}
        className={cx("rounded-2xl border-2 border-dashed px-6 py-10 text-center", dragging ? "border-accent bg-accent-soft" : "border-border bg-surface")}
      >
        <p className="font-medium text-ink">
          <span className="pointer-coarse:hidden">Drop medical documents here</span>
          <span className="hidden pointer-coarse:inline">Add medical documents</span>
        </p>
        <p className="mt-1 text-sm text-ink-2">{UPLOAD_TYPES_LABEL}, one or many. Up to 20 MB each.</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {/* Phones and tablets: photograph a paper document straight from the camera. */}
          <span className="hidden pointer-coarse:inline-flex">
            <button type="button" className={buttonClass.secondary} onClick={() => cameraRef.current?.click()}>Take a photo</button>
          </span>
          <button type="button" className={buttonClass.primary} onClick={() => inputRef.current?.click()}>Choose files</button>
        </div>
        <input ref={inputRef} type="file" multiple accept={UPLOAD_ACCEPT} className="hidden" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
        {/* JPEG/PNG only, so iPhones convert HEIC photos to JPEG. */}
        <input ref={cameraRef} type="file" accept="image/jpeg,image/png" capture="environment" className="hidden" onChange={(e) => { const photos = Array.from(e.target.files ?? []); setTaken((list) => [...list, ...photos]); e.target.value = ""; }} />
        <p className="mt-3 text-xs text-ink-2">Several photos of one document? Add them together: they are recognised and kept as one light PDF.</p>
      </div>

      {taken.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-accent bg-accent-soft p-4 text-sm">
          <p className="mr-auto text-ink"><strong>{taken.length} photo{taken.length === 1 ? "" : "s"} taken.</strong> Add the other pages, or upload.</p>
          <button type="button" className={buttonClass.secondary} onClick={() => setTaken([])}>Discard</button>
          <button type="button" className={buttonClass.secondary} onClick={() => cameraRef.current?.click()}>Take another</button>
          <button type="button" className={buttonClass.primary} onClick={() => { const photos = taken; setTaken([]); addFiles(photos); }}>Upload {taken.length} photo{taken.length === 1 ? "" : "s"}</button>
        </div>
      )}

      {active.length > 0 && (reading > 0 || ready > 0 || repeated > 0) && (
        <div role="status" className={cx("rounded-2xl border-2 p-4 text-sm text-ink", ready > 0 || repeated > 0 ? "border-warning bg-warning/10" : "border-accent bg-accent-soft")}>
          {ready > 0 && <p><strong>{ready} ready for your review.</strong> Check {ready === 1 ? "it" : "each one"} below and press <strong>Save &amp; Organize</strong>.</p>}
          {repeated > 0 && <p><strong>{repeated} not added:</strong> {repeated === 1 ? "it was" : "they were"} already uploaded. See below.</p>}
          {reading > 0 && (
            <p className="flex items-center gap-2">
              <span className="text-accent"><Spinner /></span>
              {reading === 1 ? "1 document is" : `${reading} documents are`} being read. The review opens here by itself.
            </p>
          )}
        </div>
      )}

      {active.length > 0 && (
        <ul className="space-y-3">
          {active.map((item) => (
            <li key={item.key} id={`upload-${item.key}`} className={cx("scroll-mt-20 rounded-2xl border bg-surface p-4", item.state === "review" ? "border-warning" : "border-border")}>
              <ItemHeader item={item} members={members} manualReviewPath={manualReviewPath} onKeep={() => { const queued = { key: item.key, file: item.file, state: "queued" as const }; update(item.key, queued); void processFile(queued, target, true); }} open={openKey === item.key} onToggle={() => setOpenKey(openKey === item.key ? null : item.key)} />
              {combined[item.key] && (item.state === "review" || item.state === "reading" || item.state === "uploading") && (
                <p className="mt-1 text-xs text-ink-2">
                  {combined[item.key].length} photos of one document, kept as one PDF.{" "}
                  {item.state === "review" && <button type="button" className="tap text-accent" onClick={() => split(item)}>Not one document? Split them</button>}
                </p>
              )}
              {item.state === "review" && openKey === item.key && (
                <div className="mt-4 border-t border-border pt-4">
                  <ReviewForm
                    review={item.review}
                    selectedMemberId={target === "auto" ? null : target}
                    onSaved={({ memberName, title, outOfRange, completed }) => {
                      const flagged = outOfRange === 0 ? "" : ` · ⚠ ${outOfRange} result${outOfRange === 1 ? "" : "s"} outside the reference range`;
                      update(item.key, { key: item.key, file: item.file, state: "saved", documentId: item.documentId, summary: `${memberName} — ${title}${flagged}${completed.length > 0 ? ` · Marked as done: ${completed.join(", ")}` : ""}` });
                      // Straight on to the next one that is ready.
                      const next = items.find((i) => i.state === "review" && i.key !== item.key)?.key ?? null;
                      setOpenKey(next);
                      requestAnimationFrame(() => document.getElementById(`upload-${next ?? item.key}`)?.scrollIntoView({ block: "start" }));
                      router.refresh();
                    }}
                    onCancelled={() => { update(item.key, { key: item.key, file: item.file, state: "removed" }); setOpenKey(null); }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ItemHeader({ item, members, manualReviewPath, onKeep, open, onToggle }: { item: Item; members: MemberCard[]; manualReviewPath?: string; onKeep: () => void; open: boolean; onToggle: () => void }) {
  if (item.state === "removed") return null;
  const name = item.file.name;
  if (item.state === "checking" || item.state === "queued" || item.state === "sorting" || item.state === "uploading" || item.state === "reading") {
    return (
      <div className="flex items-center gap-3 text-sm">
        <span className="text-accent"><Spinner /></span>
        <span className="text-ink">{name}</span>
        <span className="ml-auto text-ink-2">{item.state === "checking" ? "Checking it isn't already here…" : item.state === "queued" ? "Waiting…" : item.state === "sorting" ? "Checking which photos belong together…" : item.state === "uploading" ? "Uploading securely…" : <>Reading and identifying… <Elapsed key={item.documentId} /></>}</span>
      </div>
    );
  }
  if (item.state === "error") {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-ink">{name}</span>
        <span className="ml-auto text-critical-ink">{item.error}</span>
        {item.documentId && manualReviewPath && <a className="text-accent" href={`${manualReviewPath}${item.documentId}`}>Enter details manually</a>}
      </div>
    );
  }
  if (item.state === "duplicate") {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Badge tone="warning"><span aria-hidden>⧉</span>Not added</Badge>
        <div className="min-w-0 flex-1 basis-56">
          <p className="break-words text-ink">{item.message}</p>
          <p className="break-words text-xs text-ink-2">{name}</p>
        </div>
        {item.href && <a className={buttonClass.secondary} href={item.href} target="_blank" rel="noreferrer">Open the one you have</a>}
        {item.canKeep && <button type="button" className="tap text-accent" onClick={onKeep}>Not the same? Add it anyway</button>}
      </div>
    );
  }
  if (item.state === "saved") {
    return (
      <div className="flex items-center gap-3 text-sm">
        <span className="text-good-ink" aria-hidden>✓</span>
        <span className="text-ink">Saved and organized: {item.summary}</span>
        <span className="ml-auto text-ink-2">{name}</span>
      </div>
    );
  }
  if (item.state !== "review") return null;
  const review = item.review;
  const extraction = review.extraction;
  const suggestedId = review.identity?.suggested_member_id ?? null;
  const memberName = members.find((m) => m.id === (review.member_id ?? suggestedId ?? review.identity?.likely_member_id))?.display_name ?? "Unidentified";
  const results = extraction?.results ?? [];
  const toReview = results.filter((r) => r.confidence === "needs_review").length;
  const identityStatus = review.member_id ? review.identity?.by_member[review.member_id]?.status : suggestedId ? "match" : undefined;
  return (
    <button type="button" onClick={onToggle} className="flex w-full flex-wrap items-center gap-3 text-left" aria-expanded={open}>
      <div className="min-w-0">
        <p className="font-medium text-ink">
          {review.status === "failed" ? `${name} — needs details` : `${memberName} — ${review.title ?? documentTypeInfo(review.document_type).label} — ${formatDate(review.document_date)}`}
        </p>
        {results.length > 0 && (
          <p className="text-sm text-ink-2">
            {results.length} results found · {results.length - toReview} high confidence{toReview > 0 && ` · ${toReview} need review`}
          </p>
        )}
      </div>
      <span className="ml-auto flex items-center gap-2">
        {identityStatus === "match" ? <Badge tone="good">✓ Identity matches</Badge> : <Badge tone="serious">⚠ Check identity</Badge>}
        <span className={open ? buttonClass.secondary : buttonClass.primary}>{open ? "Close" : "Review & save"}</span>
      </span>
    </button>
  );
}
