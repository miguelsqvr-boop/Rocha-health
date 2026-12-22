"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { CopyItem, CopyScan } from "@/lib/documents/review";
import { formatDate } from "@/lib/format";
import { Badge, buttonClass, EmptyState, OriginalFileLinks, Spinner } from "@/components/ui";
import { callApi } from "./api";
import { Elapsed } from "./Pending";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Looks for repeated documents as soon as it opens, and deletes the ticked copies. */
export function RepeatedDocuments() {
  const router = useRouter();
  const [scan, setScan] = useState<CopyScan | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const started = useRef(false);

  async function look(compared: CopyScan["compared"] = {}) {
    setScan(null);
    const result = await callApi<CopyScan>("POST", "/api/documents/duplicates", { compared });
    if (!result.ok) {
      setScan({ groups: [], checked: 0, notCompared: 0, compared });
      return setMessage({ ok: false, text: result.data.error ?? "The documents could not be checked." });
    }
    setScan(result.data);
    setChosen(new Set(result.data.groups.flatMap((g) => g.copies.filter((c) => c.certain).map((c) => c.id))));
  }
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void look();
  }, []);

  if (!scan) {
    return (
      <div role="status" className="flex items-center gap-3 rounded-2xl border border-border bg-surface p-6 text-ink">
        <span className="text-accent"><Spinner /></span>
        <span>Comparing all the documents… <Elapsed /></span>
      </div>
    );
  }

  const groups = scan.groups;
  async function remove() {
    const copies = groups.flatMap((g) => g.copies.filter((c) => chosen.has(c.id)).map((c) => ({ id: c.id, keepId: g.keep.id })));
    if (!window.confirm(`Delete ${plural(copies.length, "repeated copy", "repeated copies")} for good? The document kept in each group stays.`)) return;
    setBusy(true);
    setMessage(null);
    const result = await callApi<{ deleted: string[]; failed: number }>("DELETE", "/api/documents/duplicates", { copies });
    setBusy(false);
    if (!result.ok) return setMessage({ ok: false, text: result.data.error ?? "The copies could not be deleted." });
    const gone = new Set(result.data.deleted);
    setScan((s) => s && { ...s, groups: s.groups.map((g) => ({ ...g, copies: g.copies.filter((c) => !gone.has(c.id)) })).filter((g) => g.copies.length > 0) });
    setChosen((c) => new Set([...c].filter((id) => !gone.has(id))));
    setMessage({
      ok: result.data.failed === 0,
      text: `${plural(gone.size, "repeated copy", "repeated copies")} deleted.${result.data.failed > 0 ? ` ${result.data.failed} could not be deleted. Check again and retry.` : ""}`,
    });
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {message && <p role="status" className={message.ok ? "text-sm text-good-ink" : "text-sm text-critical-ink"}>{message.ok && <span aria-hidden>✓ </span>}{message.text}</p>}
      {groups.length === 0 ? (message && !message.ok ? null : <EmptyState title={scan.notCompared > 0 ? "No repeated documents so far" : "No repeated documents"}>{plural(scan.checked, "document", "documents")} checked.</EmptyState>) : (
        <>
          <p className="text-sm text-ink-2">Copies that are certainly the same are ticked. Open the others and tick them yourself if you agree.</p>
          <ul className="space-y-4">
            {groups.map((g) => (
              <li key={g.keep.id} className="rounded-2xl border border-border bg-surface p-4 text-sm">
                <div className="flex flex-wrap items-center gap-3">
                  <Badge tone="good">Keep</Badge>
                  <DocumentLine item={g.keep} />
                </div>
                <ul className="mt-3 space-y-3 border-t border-border pt-3">
                  {g.copies.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-start gap-3">
                      <label className="flex min-h-6 items-center gap-2 font-medium text-ink">
                        <input
                          type="checkbox" className="h-5 w-5" checked={chosen.has(c.id)} disabled={busy}
                          onChange={(e) => setChosen((set) => { const next = new Set(set); if (e.target.checked) next.add(c.id); else next.delete(c.id); return next; })}
                        />
                        Delete
                      </label>
                      <DocumentLine item={c} reason={c.reason} warn={!c.certain} />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </>
      )}
      {scan.notCompared > 0 && <p className="text-sm text-ink-2">Not everything could be compared in one go: {plural(scan.notCompared, "pair", "pairs")} of similar documents left. Press Check the rest.</p>}
      <div className="flex flex-wrap gap-3">
        {groups.length > 0 && (
          <button type="button" disabled={busy || chosen.size === 0} onClick={remove} className={buttonClass.danger}>
            {busy ? <><Spinner />Deleting…</> : `Delete ${plural(chosen.size, "repeated copy", "repeated copies")}`}
          </button>
        )}
        <button type="button" disabled={busy} className={buttonClass.secondary} onClick={() => { setMessage(null); void look(scan.notCompared > 0 ? scan.compared : {}); }}>
          {scan.notCompared > 0 ? "Check the rest" : "Check again"}
        </button>
      </div>
    </div>
  );
}

function DocumentLine({ item, reason, warn }: { item: CopyItem; reason?: string; warn?: boolean }) {
  return (
    <div className="min-w-0 flex-1 basis-56">
      <p className="break-words font-medium text-ink">{[item.title, item.member ?? "Not filed yet", formatDate(item.documentDate)].join(" — ")}</p>
      <p className="break-words text-xs text-ink-2">{item.provider && `${item.provider} · `}{item.filename} · uploaded {formatDate(item.uploadedAt)}{!item.filed && " · waiting for review"}</p>
      {reason && <p className={warn ? "text-xs text-serious-ink" : "text-xs text-ink-2"}>{warn && <span aria-hidden>⚠ </span>}{reason}</p>}
      <p className="flex gap-3 text-xs"><OriginalFileLinks documentId={item.id} /></p>
    </div>
  );
}
