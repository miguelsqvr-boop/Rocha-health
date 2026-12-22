import { LoadingNotice } from "@/components/ui";

/**
 * Shown when someone's profile is opened. It must stay above
 * [memberId]/layout.tsx: links are preloaded down to the first loading file,
 * and that layout writes "opened the profile" to the audit log, so a loading
 * file below it would log profiles nobody opened.
 */
export default function Loading() {
  return <main className="mx-auto max-w-7xl p-6"><LoadingNotice>Loading…</LoadingNotice></main>;
}
