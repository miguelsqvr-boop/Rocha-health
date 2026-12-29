# Handoff: where Rocha Health stands

_Last updated 29 Dec 2026: the lab tests of an exam request are one thing to do everywhere, compared with uploaded results as a whole and always confirmed by a person; no database change. Before that, the same day: exams to do are also checked against results already in the records: while a request is reviewed, and wherever exams to do are listed (clear matches are marked done, possible ones are asked about); no database change. Before that, the same day: the review of an uploaded result shows which exams to do and reminders it completes (checked by Claude), and saving marks them done. Before that (22 Dec 2026): repeated uploads are refused or removed with a clear notice, and Documents → Find repeated documents finds and deletes copies already in the records; due dates can be set where the exam is (dashboard, Overview, Exam Requests, documents, upload review) and cover doctor's appointments; reviews open by themselves after an upload, waiting documents have a Review & save button, and the review page reads its data in parallel; documents are read in fast mode; photos of one document are grouped by Claude into one light PDF and large photos are shrunk before upload, filing no longer waits for exam matching, identity checks of waiting documents are always current; exam reminders (when an exam is due, with a Reminders area), "Graça is Gracinha" name rule, originals can be opened and downloaded during review. Before that (26 Oct 2026): results linked to exam requests automatically (and by hand), exam progress (to do / booked / done, when and where), uploads up to 20 MB (browser → storage directly), Surgeries & Procedures, phone-ready (bottom navigation, Take a photo, add to home screen), exam requests, results that need attention with "Why might this be?", reference ranges on every chart the labs allow (white-cell differential in the catalogue, units merged)._

Read this, then `AGENTS.md` (rules for changing the code) and `README.md` (what the app does and how to set it up).

## Status

- The first build was merged into `main` (pull request #1, 5 Oct 2026). CI is green (typecheck, unit tests, build, database access tests).
- **Supabase: set up (24 Oct 2026).** See *Supabase project* below. The database is ready; Auth settings still need a few dashboard clicks.
- **Vercel: not deployed yet.** Next step after the Supabase dashboard settings (see *Next steps*).
- The original brief was the "Family access, Super Admin & privacy model" spec: Super Admin (Miguel) manages the family; every member (Santi, Gui, Ben, Alice) has a private account that only sees their own records.

## Supabase project

| | |
|---|---|
| Organisation | **Rocha Family** (Free plan), separate from Miguel's paid "miguelsqvr-boop's Org" |
| Project | ref `fvbcsyrmqpuyaepysruz`, URL `https://fvbcsyrmqpuyaepysruz.supabase.co`, region West EU (Ireland, `eu-west-1`). Its display name is still the default "miguelsqvr-boop's Project"; rename it under Settings → General if you like. |
| Database | The first three migrations applied and checked on 24 Oct 2026; `20261025000100_word_documents` (accept .docx) and `20261025000200_duplicate_uploads` (one live copy of a file per family) applied on 25 Oct 2026, their functions byte-identical to the repo. The first three: a fingerprint of every function, policy, column, constraint, index, trigger, privilege, bucket and reference row matched a local build of the repo's migrations. `family_rpcs` was pasted into the SQL editor on Windows, so its 13 functions contain `\r\n` line endings; apart from that they are byte-identical. Signed-in users with no profile see only the built-in reference data; signed-out requests get "permission denied". |
| Security advisor | Two expected notices: `wearable_credentials` has RLS with no policies (service role only, by design), and signed-in users can execute the 11 `SECURITY DEFINER` RPCs (each re-checks `auth.uid()` and permissions). Nothing reachable by `anon`. |
| Exam requests and lab links | `20261025000300_lab_test_links` adds the white-cell differential (% and absolute) to the catalogue, unlinks 5 results linked to a test they can't be (urine-strip words, the electrophoresis albumin %) and links the existing differential results, with one audit entry per person. `20261025000400_exam_requests` adds `documents.doctor_name`/`specialty`, the `requested_exams` table (RLS, read only through `member_ids_with('read')`, written only by `confirm_document`/`update_document_details`), and extends those RPCs and `delete_document`. |
| Exam results | `20261026000200_exam_results` (applied 26 Oct 2026, functions, triggers and grants identical to a local build) adds `requested_exams.result_document_id`, `link_exam_results` (same person only, marks done with the result's date and place, audited) and triggers that drop a link when the exam goes back to booked or to do, or the result is moved, unfiled or deleted. The app asks Claude which filed document reports which open exam when a result or a request is filed (`src/lib/documents/exam-results.ts`); "Find results" runs it again. |
| Exam reminders | `20261222000100_exam_reminders` adds the `exam_reminders` table (RLS through `member_ids_with`, column-level write grants, audited by trigger). Applied by Miguel in the SQL editor on 22 Dec 2026 (not compared with a local build). |
| Exam request due dates | `20261229000100_exam_request_due_dates` adds `exam_reminders.request_document_id` (one reminder per request, same person by foreign key) and triggers that complete it with the request's last exam and remove it with the request. **To be applied by Miguel in the SQL editor**; until then the app works as before, but saving a due date for a request says a database update is needed. |
| Migration history | Supabase lists `family_access_model`, `reference_data`, `word_documents`, `duplicate_uploads`, `lab_test_links`, `exam_progress` and `exam_results` under the timestamps they were applied (20261024…, 20261025161859, 20261025170856, 20261025181342, 20261026091949, 20261026101148). `family_rpcs`, `exam_requests` and `exam_reminders` aren't listed because they went through the SQL editor (`exam_requests` on 25 Oct 2026; its functions match the repo apart from `\r\n` line endings). Before ever using the Supabase CLI against this project, run `supabase migration repair --status reverted 20261024103817 20261024105037 20261025161859 20261025170856 20261025181342 20261026091949 20261026101148` and `supabase migration repair --status applied 20261003000100 20261003000200 20261003000300 20261025000100 20261025000200 20261025000300 20261025000400 20261026000100 20261026000200 20261222000100` so `db push` doesn't try to re-run them. |
| Free plan | Paused after about a week with little activity (Supabase emails a warning first; resume from the dashboard), no automatic backups, 500 MB database / 1 GB files. Export records regularly, and consider moving the project to a paid organisation (Settings → General → Transfer project) once real records are in. |
| Claude's access | The Supabase connector in Claude was authorised for the Rocha Family organisation to do this setup. Switch it back to "miguelsqvr-boop's Org" (Customize → Connectors → Supabase) before real medical records are uploaded, so Claude sessions can't reach this database. |

## What is built

- **Database** (`supabase/migrations/`): schema, row-level security, audited RPCs, private storage policies, append-only audit log, reference data (categories, 44 biomarkers including Portuguese lab names, preventive-care rules).
- **App** (Next.js 16): Family Health dashboard, Family Overview, upload wizard with wrong-person warnings, documents, members and invitations, permissions, audit log, settings, each person's My Health pages, View as, and a permission-scoped Claude assistant.
- **Tests**: 242 SQL access checks (`npm run test:db`, run twice: once as an older Supabase project that grants new tables to API roles automatically, once as a newer one that doesn't), 78 unit tests (`npm test`), CI in `.github/workflows/ci.yml`.

## Key decisions (and why)

| Decision | Why |
|---|---|
| Next.js + Supabase + Claude (`claude-opus-5-5`) | The repo was empty; the spec asks for row-level security, private buckets and signed URLs, which Supabase provides. |
| One access function, `app.member_ids_with()`, used by every policy | A single place decides access; future grants (doctor, caregiver, temporary) already work through it. |
| Sensitive writes only through `SECURITY DEFINER` RPCs | Each re-checks permission with `auth.uid()` and writes one meaningful audit entry. |
| "Audit already written" flag is per statement (`statement_timestamp()`), not per transaction | A transaction-wide flag let a later edit in the same transaction skip the audit log (bug found in testing). |
| Storage paths contain no member id | File access follows the document row, so moving a document moves access with it. |
| Identity is checked at extraction against every member the uploader may file for; the database requires an explicit acknowledgement when it isn't a match | Wrong-person protection can't be bypassed from the UI or API. |
| Unconfirmed uploads visible only to the Super Admin and uploader | A document uploaded under the wrong person never appears in that person's records. |
| View as = Super Admin's own session + a validated cookie; read-only; audited | Never uses the member's login; the database only records "acting as" if the actor really is that member's admin. |
| Service-role key used only for invitation emails | All health data access runs as the signed-in user. |
| Invite emails return the session in the URL fragment; `/invite/accept` reads it and calls `setSession` | The cookie-based Supabase client forces PKCE and ignores implicit-flow links (bug found in testing). |
| `bootstrap_family` only works while no family exists | The first sign-in becomes Super Admin; public sign-ups should be disabled in Supabase. |
| Photos: grouped by Claude (effort `low`, `src/lib/ai/group-photos.ts`) and shrunk in the browser; a group becomes one PDF (`src/lib/documents/photo-pdf.ts`) | Light files upload and open fast. The full-size photo isn't kept: 2,576 px (2,200 px in a PDF) is as much as reading uses. If grouping fails, each photo is its own document. |
| A result is matched to exams to do and reminders during its review (`src/lib/documents/exam-results.ts`), and only after the answer (`after()` in the confirm route) when that wasn't finished | The uploader sees and can correct what is marked done, and saving still doesn't wait for Claude. |
| On an exam request, an underlined exam (or one ticked, circled or highlighted) is the selected one (`src/lib/ai/extract.ts`), said by Miguel on 29 Dec 2026 | Request forms print many options; reading an unmarked one files the wrong exam (an abdominal ultrasound instead of a thyroid one). Word files keep underlining as `__word__`. |
| The lab tests of a request are one thing to do, asked for by Miguel on 29 Dec 2026 | They are one blood draw and one report; 22 questions for one prescription was unusable. Each test is still its own row in `requested_exams` (no database change), grouped by `examItems` wherever they are shown, counted, matched or updated. Matching names the tests a report lacks, and always asks, since one yes completes them all. |
| An exam request has one due date for all its exams, not one per exam, asked for by Miguel on 29 Dec 2026 | A prescription is done together. It is linked to the request rather than copied to each exam, because reminders of single exams are found by name, and two requests can ask for the same test. |
| Exams to do are checked against the records when a page lists them (`src/components/client/PendingExams.tsx`), once per change of either | A result uploaded before its request, or a check that failed, no longer leaves an exam pending for good. Only clear matches on exams nobody has touched are automatic, so an exam put back to "to do" is asked about, not marked done again. "No, still to do" is remembered per browser (ids only); keeping it in the database would need a new table. |
| Document reading uses fast mode (`src/lib/ai/fast-mode.ts`), chosen by Miguel on 22 Dec 2026 | Same model and accuracy, up to 2.5x faster writing, at twice the price per token ($8 / $40 per million instead of $4 / $20). Falls back to standard speed when refused or busy. The log line "Document read in …" says which speed was used. To switch it off, call `client.beta.messages.parse` directly in `extract.ts`. |
| Claude extraction: structured output, effort `high`, `fallbacks: "default"`, streamed with up to 64,000 tokens and 270 s per document (at 16,000 a long lab report could be cut off and fail with "Processing failed"); assistant: tool runner, effort `medium` | Accuracy for medical documents; assistant tools only see people RLS returns. |
| Dates always shown as "12 Sep 2026" (fixed month names) | Locale data varies ("Sep" vs "Sept"). |
| No ranking anywhere | Spec: a health-management tool, not a competition. |

## How it was verified

- SQL tests run as Miguel, Santi, Gui, an invited member, another family's admin, a doctor with a grant, a signed-in stranger and a signed-out visitor.
- A 35-step browser walkthrough ran against local Postgres + PostgREST, with a small stand-in for Supabase Auth/Storage and a mock Claude endpoint. That harness lived only in the session's scratch space and is **not** in the repo. It found three bugs, all fixed: the member insert read-back policy, invite-link sign-in, and the audit flag scope.
- The schema on the real Supabase project was compared with the repo's migrations (see *Supabase project*).
- **Not verified yet:** the real Claude API (no key was available), real invitation emails, a Vercel deployment, sign-in on the real project.

## Not built yet / known gaps

- Wearable sync (tables, permissions and private token storage exist; no provider connected).
- UI for granular sharing (the database supports view-only, upload-only, full, temporary, doctor and caregiver grants).
- Notifications: shown in-app, but no "mark as read" action and no email or push delivery (exam reminders are in-app only too).
- Preventive care: no button to record a completed check-up yet (the `preventive_care_completions` table exists and is counted).
- Medications and supplements can be added but not edited, stopped or deleted from the UI.
- Settings: biomarkers, categories and preventive rules can be added or overridden, but not deleted.
- A doctor or caregiver grantee without a family profile can't upload yet (`require_active_member`).
- If removing a deleted document's file from storage fails, the file stays orphaned (unreachable through the app); a cleanup job would remove it.

## Next steps

1. Supabase dashboard (Claude's connector can't change Auth settings):
   - **Authentication → Sign In / Providers:** turn off *Allow new users to sign up* (keep the Email provider on).
   - **Authentication → Users → Add user → Create new user:** Miguel's email and a password, with *Auto Confirm User* ticked.
2. Deploy to Vercel (import the GitHub repo) with the environment variables in `.env.example`. `vercel.json` pins the functions to Dublin (`dub1`), next to the database in `eu-west-1`:
   - `NEXT_PUBLIC_SUPABASE_URL` = `https://fvbcsyrmqpuyaepysruz.supabase.co`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = the project's publishable key (Settings → API Keys, `sb_publishable_…`)
   - `SUPABASE_SERVICE_ROLE_KEY` = the secret key (`sb_secret_…`); server only, used just for invitation emails
   - `ANTHROPIC_API_KEY`, and `NEXT_PUBLIC_SITE_URL` = the Vercel address
3. Back in Supabase, **Authentication → URL Configuration:** Site URL = the Vercel address; redirect URLs `https://<app>/auth/callback` and `https://<app>/invite/accept`.
4. Sign in as Miguel; the first sign-in sets up the family and makes him Super Admin. Add Santi, Gui, Ben and Alice under **Members**.
5. Family logins. Supabase's built-in email only reaches members of the Supabase organisation (Miguel), so either:
   - set up custom SMTP (**Authentication → Emails → SMTP settings**; e.g. a Gmail account with an app password), after which invitations and sign-in links are emailed; or
   - create each person's login under **Authentication → Users → Add user** (temporary password, *Auto Confirm User*), have them sign in at `/login`, then open the invitation link from **Members** and accept it (they can set their own password there).
6. Switch Claude's Supabase connector back to "miguelsqvr-boop's Org".
7. Upload a few real reports (e.g. CUF blood tests) and check extraction, identity matching and filing. Adjust the prompt in `src/lib/ai/extract.ts` or biomarker synonyms if needed.
8. Then pick from *Not built yet*.
