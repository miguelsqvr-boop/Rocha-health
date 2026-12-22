import type { Metadata } from "next";
import Link from "next/link";
import { requireSuperAdmin } from "@/lib/auth/viewer";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { listMembers } from "@/lib/data/queries";
import { identityFor } from "@/lib/documents/pipeline";
import { DOCUMENT_COLUMNS, type DocumentRow } from "@/lib/data/types";
import { documentTypeInfo } from "@/lib/domain/taxonomy";
import { formatDate } from "@/lib/format";
import { isBeingRead } from "@/lib/documents/review";
import { RefreshUntilRead, ReviewLink } from "@/components/client/Pending";
import { Badge, ButtonLink, Card, EmptyState, OriginalFileLinks, PageHeader, Spinner, cx, inputClass } from "@/components/ui";

export const metadata: Metadata = { title: "Documents" };

const STATUS = {
  processing: { label: "Not read yet", tone: "neutral" },
  ready_for_review: { label: "Ready to review", tone: "warning" },
  failed: { label: "Needs details", tone: "serious" },
  filed: { label: "Filed", tone: "good" },
} as const;

export default async function DocumentsPage({ searchParams }: { searchParams: Promise<{ view?: string; member?: string; q?: string }> }) {
  await requireSuperAdmin();
  const { view = "all", member, q } = await searchParams;
  const supabase = await createSupabaseServerClient();
  const members = await listMembers(supabase);
  const names = new Map(members.map((m) => [m.id, m.display_name]));

  let query = supabase.from("documents").select(DOCUMENT_COLUMNS).order("created_at", { ascending: false }).limit(200);
  if (view === "review") query = query.neq("status", "filed");
  if (view === "filed") query = query.eq("status", "filed");
  // A document waiting for review has no owner yet: it is listed with the
  // person it seems to belong to, so the filter has to look at those too.
  if (member && names.has(member)) query = query.or(`member_id.eq.${member},and(member_id.is.null,status.neq.filed)`);
  if (q) {
    const term = q.replace(/[%_,()]/g, " ").trim();
    query = query.or(`title.ilike.%${term}%,provider.ilike.%${term}%,original_filename.ilike.%${term}%,document_type.ilike.%${term}%`);
  }
  const { data } = await query;
  const active = members.filter((m) => m.status !== "deactivated");
  const docs = ((data ?? []) as DocumentRow[])
    .map((d) => {
      if (d.member_id || d.status !== "ready_for_review") return { ...d, seemsToBe: null };
      const identity = identityFor({ patientName: d.extracted_patient_name, dateOfBirth: d.extracted_date_of_birth }, active);
      return { ...d, seemsToBe: identity.suggested_member_id ?? identity.likely_member_id ?? null };
    })
    .filter((d) => !member || !names.has(member) || (d.member_id ?? d.seemsToBe) === member);

  const pending = docs.filter((d) => d.status !== "filed");
  const filed = docs.filter((d) => d.status === "filed");

  const personOf = (d: (typeof docs)[number]) => {
    if (d.member_id) return names.get(d.member_id);
    if (d.seemsToBe) return <>{names.get(d.seemsToBe)} <span className="text-ink-2">(to confirm)</span></>;
    return <span className="text-ink-2">Unassigned</span>;
  };

  return (
    <>
      <PageHeader title="Documents" subtitle="Every document in the family's records." actions={<><ButtonLink href="/admin/documents/duplicates" variant="secondary">Find repeated documents</ButtonLink><ButtonLink href="/admin/upload">+ Upload Health Document</ButtonLink></>} />
      {pending.length > 0 && (
        <section aria-labelledby="to-review" className="mb-6 rounded-2xl border-2 border-warning bg-warning/10 p-5">
          {pending.some((d) => isBeingRead(d)) && <RefreshUntilRead />}
          <h2 id="to-review" className="text-base font-semibold text-ink">Waiting for your review ({pending.length})</h2>
          <p className="mt-1 text-sm text-ink-2">Open each one, check it and save it. It then moves to its folder.</p>
          <ul className="mt-3 space-y-2">
            {pending.map((d, i) => (
              <li key={d.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface p-3 text-sm">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="break-words font-medium text-ink">{d.title ?? (d.document_type ? documentTypeInfo(d.document_type).label : d.original_filename)}</p>
                  <p className="break-words text-xs text-ink-2">
                    {personOf(d)}{d.document_date && ` · ${formatDate(d.document_date)}`}{d.provider && ` · ${d.provider}`} · {d.original_filename}
                  </p>
                  <p className="flex gap-3 text-xs"><OriginalFileLinks documentId={d.id} /></p>
                </div>
                {isBeingRead(d) ? (
                  <span role="status" className="flex items-center gap-2 text-accent"><Spinner />Being read now…</span>
                ) : (
                  <>
                    {d.status !== "ready_for_review" && <Badge tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>}
                    <ReviewLink documentId={d.id} preload={i < 5} label={d.status === "failed" ? "Enter details" : d.status === "processing" ? "Open" : "Review & save"} />
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <form className="mb-4 flex flex-wrap gap-2">
        <select name="view" defaultValue={view} className={cx(inputClass, "w-auto")}>
          <option value="all">All</option>
          <option value="review">Waiting for review</option>
          <option value="filed">Filed</option>
        </select>
        <select name="member" defaultValue={member ?? ""} className={cx(inputClass, "w-auto")}>
          <option value="">Everyone</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
        </select>
        <input name="q" defaultValue={q} placeholder="Search title, lab, file name…" className={cx(inputClass, "w-full sm:w-64")} />
        <button className="rounded-xl border border-border bg-surface px-4 py-2 text-sm">Filter</button>
      </form>
      {(filed.length > 0 || pending.length === 0) && <Card>
        {filed.length === 0 ? (
          <EmptyState title="No documents match" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-ink-2">
                <tr>
                  <th className="py-2 pr-3 font-medium">Document</th>
                  <th className="hidden py-2 pr-3 font-medium sm:table-cell">Person</th>
                  <th className="hidden py-2 pr-3 font-medium sm:table-cell">Date</th>
                  <th className="hidden py-2 pr-3 font-medium md:table-cell">Filed under</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filed.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 pr-3">
                      <Link href={`/admin/documents/${d.id}`} className="font-medium text-ink hover:text-accent">
                        {d.title ?? documentTypeInfo(d.document_type).label}
                      </Link>
                      <p className="text-xs text-ink-2">{d.provider ? `${d.provider} · ` : ""}{d.original_filename}</p>
                      <p className="text-xs text-ink-2 sm:hidden">{personOf(d)} · {formatDate(d.document_date)}</p>
                    </td>
                    <td className="hidden py-2 pr-3 text-ink sm:table-cell">{personOf(d)}</td>
                    <td className="hidden py-2 pr-3 text-ink-2 tabular sm:table-cell">{formatDate(d.document_date)}</td>
                    <td className="hidden py-2 pr-3 text-xs text-ink-2 md:table-cell">{d.filing_path.slice(1).join(" → ")}</td>
                    <td className="py-2 pr-3">
                      <Badge tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>
                      {d.identity_confirmed_by && <span className="ml-1"><Badge tone="warning">Identity confirmed manually</Badge></span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>}
    </>
  );
}
