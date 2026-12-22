import type { Metadata } from "next";
import { requireSuperAdmin } from "@/lib/auth/viewer";
import { ButtonLink, PageHeader } from "@/components/ui";
import { RepeatedDocuments } from "@/components/client/RepeatedDocuments";

export const metadata: Metadata = { title: "Repeated documents" };

export default async function RepeatedDocumentsPage() {
  await requireSuperAdmin();
  return (
    <>
      <PageHeader
        title="Repeated documents"
        subtitle="Documents that are in the records more than once. One of each is kept; you choose which copies to delete."
        actions={<ButtonLink href="/admin/documents" variant="secondary">All documents</ButtonLink>}
      />
      <RepeatedDocuments />
    </>
  );
}
