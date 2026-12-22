"use client";

import Link, { useLinkStatus } from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { buttonClass, Spinner } from "@/components/ui";

function OpeningLabel({ children }: { children: ReactNode }) {
  const { pending } = useLinkStatus();
  return pending ? <><Spinner />Opening…</> : <>{children}</>;
}

/** The button that opens a document's review, and says so while it opens. */
export function ReviewLink({ documentId, label = "Review & save", preload = false }: { documentId: string; label?: string; preload?: boolean }) {
  return (
    // Preloaded, the whole review is fetched ahead, so it opens at once.
    <Link href={`/admin/documents/${documentId}`} prefetch={preload ? true : undefined} className={buttonClass.primary}>
      <OpeningLabel>{label}</OpeningLabel>
    </Link>
  );
}

/** A small spinner inside a link while its page loads. */
export function LinkSpinner() {
  const { pending } = useLinkStatus();
  return pending ? <Spinner /> : null;
}

/** Seconds since something started, so a wait is seen to be moving. */
export function Elapsed({ since }: { since?: number }) {
  const [start] = useState(() => since ?? Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  // Not announced every second to screen readers.
  return <span aria-hidden className="tabular" suppressHydrationWarning>{Math.max(0, Math.round((now - start) / 1000))}s</span>;
}

/** Shown while a document is being read: looks again every few seconds until it is ready. */
export function RefreshUntilRead() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
