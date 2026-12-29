# Rocha Health

Private health records for the Rocha family. The Super Admin (Miguel) can upload a pile of medical documents and the app identifies who each one belongs to, classifies it, extracts the results, and files it. Every family member gets their own login and sees only their own health information.

> "The Super Admin can manage the family's health data. Every family member owns their own health profile."

**Stack:** Next.js 16 (App Router) · Supabase (Postgres with row-level security, Auth, private Storage) · Claude (`claude-opus-5-5`) for document reading and the health assistant.

---

## Privacy & access model

### Roles

| Member | Own data | Family data | Admin |
|---|---|---|---|
| Super Admin (Miguel) | Full | Full | ✓ |
| Family member (Santi, Gui, Ben, Alice) | Full | None | No |

The Super Admin creates profiles, invites people, activates and deactivates accounts, uploads for anyone, corrects extracted values, moves documents filed under the wrong person, and manages categories, biomarkers, preventive-care rules, the audit log and exports. A family member can view and download their own records, upload their own documents, add their own wellness data, medications and supplements, edit permitted profile fields, export their own records and request corrections. They cannot see, search or change anyone else's information.

### Where it is enforced

Access is decided **in the database**, so a direct API request is rejected even if someone bypasses the UI.

1. **One access function.** `app.member_ids_with(capability)` returns the member ids the signed-in user may read, upload for, or write to: their own profile, everyone in a family they actively administer, and any unexpired, unrevoked grant (see *Future sharing* below). Deactivated accounts get nothing.
2. **Row-level security on every table.** Every health record has `family_id` and `member_id`, with a composite foreign key so the two can never disagree. All policies use the function above. Signed-out visitors have no table privileges at all.
3. **Audited RPCs for sensitive writes.** Uploading, filing, moving, deleting and editing documents, invitations and first-run setup are `SECURITY DEFINER` functions that re-check permission with `auth.uid()` and write one meaningful audit entry. Clients cannot write to `documents` or `audit_log` directly.
4. **Private storage.** One private bucket. File access follows the document row: a storage policy only allows reading a file if the caller can see its document under RLS. Files are opened through 60-second signed URLs created with the viewer's own session, after the permission check and an audit entry. No public URLs exist.
5. **Server layer.** Route handlers and pages use the signed-in user's Supabase client only. The service-role key is used for one thing: asking Supabase Auth to send an invitation email, after the invitation was created with the Super Admin's own session.
6. **UI.** Navigation and buttons mirror the rules (`src/lib/domain/permissions.ts`), but are never the protection.

### Wrong-person protection

Before a document is saved, its printed patient name and date of birth are compared with the chosen member's profile (full name, aliases, date of birth). Family members share surnames, so a surname alone never counts as a match; the first name (or a short form such as Santi/Santiago) has to agree.

**Family name rules** (`NAME_RULES` in `src/lib/domain/names.ts`) say that two given names are the same person: a document for **Graça** (or Maria da Graça) is **Gracinha**'s, without needing a date of birth. One surname in common is enough, and titles, "Mª da Graça" and surname-first names are understood. The usual protection stays: with a different date of birth, or no surname in common with her profile, she is shown first as *most likely* with the reason, and someone has to confirm; Graça as a surname (João Graça) is not her. The check of a document waiting for review is made again each time it is opened or filed, so a new rule or a corrected profile counts without reading the file again, and the Documents list shows who it seems to belong to ("Gracinha (to confirm)"). The assistant knows the rule too.

- Clean match: "Document appears to belong to Santi ✓ Patient name matches ✓ Date of birth matches".
- Mismatch or uncertain: a prominent warning (*You selected Miguel Vieira da Rocha; the document appears to belong to Santiago Rocha*) with **Assign to Miguel / Assign to Santi / Cancel**. Saving is blocked until someone decides.
- The database enforces it too: `confirm_document` and `move_document` refuse to file under anyone whose check did not match unless the request explicitly acknowledges it, and a table constraint makes it impossible to store a filed document with an unconfirmed identity. Overrides record who confirmed and appear in the audit log.
- Until a document is confirmed, only the Super Admin and the uploader can see it, so a mis-assigned upload never shows up in someone else's records.

### View as

The Super Admin can preview exactly what a member sees. It never uses the member's session or password: the Super Admin keeps their own session, the app narrows the view to that member, admin pages and other profiles redirect back, all changes are refused, a banner ("Viewing as Santi · Return to Super Admin") is always visible, and start, end and every document opened are audited as *Miguel, viewing as Santi*.

### Audit log

Append-only (no API role can write to it; an update or delete raises an error even for the database owner). It records uploads, filing (`Blood Test — Santi — 12 Sep 2026`), moves (`ECG — Miguel → Santi`), corrections with before/after values (`HbA1c 5.6 → 5.4`), document views and downloads, profile views, exports, invitations, activations, permission changes, View as and assistant reads, with IP address and device.

### AI assistant

The assistant has tools (lab results, documents, overview, wellness) that resolve people only from the rows RLS returns for the person asking, and query with that person's own session. If Santi asks for Miguel's blood test, the tool answers "permission denied" and the assistant says so without revealing whether records exist. The Super Admin's assistant can use the whole family's data. During View as it is limited to the viewed member. Each person whose records it reads is audited.

**Why might this be?** Under a result outside its range, a button asks Claude for general information: common causes, symptoms, what doctors usually do, warning signs that need prompt care, and questions for the doctor. Only that result, the person's age and sex and their earlier values for the same test are sent (no name), with the viewer's own session; it is audited like an assistant query and says plainly that it is not a diagnosis.

### Future sharing

`member_access_grants` already supports view-only, upload-only and full access, expiry (temporary access) and caregiver or doctor relationships, and the access function honours them. For now no UI creates grants: there are two roles, Super Admin and family member.

---

## Upload workflow

1. **+ Upload Health Document**
2. By default each document is filed under the person it names: the printed patient name and date of birth are matched against every profile. You can choose a person up front instead (*Who is this for?*); the name is still checked against them.
3. Drop one or many PDFs, Word documents (.docx) or photos (up to 20 MB each). Word files are read from their text and tables; the old .doc format and password-protected Word files can't be read and are refused before upload, with instructions to remove the password or save as PDF. **Several photos of one document** (picked together, or taken one after the other) are recognised by Claude from small copies and kept as one light PDF, one page per photo; photos of other documents or people stay separate, and a PDF can be split again before it is filed. Photos over 1.5 MB are made smaller in the browser before upload (`src/components/client/photos.ts`), so the stored file is the lighter copy; PDFs and Word files are stored as they are.
4. Each file is fingerprinted (SHA-256) in the browser and registered first. A file the family already has (not deleted) is refused, saying where the original is; a member only gets details about documents they can see. Otherwise the browser sends the file straight to private storage with the uploader's own session (storage policies accept it only at the path just reserved, from that person), so files up to 20 MB work even though Vercel limits requests to 4.5 MB. Processing checks that the stored file has the registered size and fingerprint, then Claude reads it
5. Patient, document type, date, provider, doctor and specialty, results and biomarkers are identified. Results are matched to biomarker definitions (including Portuguese lab names) only when they can be that test: a number, from blood, and a percentage only for a test measured in % (a urine strip's "Negativo" is not blood glucose). Each result keeps the range printed on its own line, and is flagged against it. Operation and procedure reports, and discharge notes from a stay for a surgery or procedure (e.g. a catheter ablation), are filed as **Surgeries & Procedures** under Procedures, titled with the procedure and dated by it. An **exam request** (requisição de exames) has no results: each requested exam is listed with its type (blood test, ultrasound, MRI, ECG, …).
6. *Ready to Save*: `Santi — Blood Test — 8 Sep 2026 · 4 results found · 3 high confidence · 1 needs review`
   While a document waits for review, its original can be opened or downloaded (**View original**, **Download**) from the review itself and from the Documents lists, by the uploader and the Super Admin; each time is audited.
7. Confirm (or fix values, the date, or the person). Records are dated by the document's own date (sample collection or report date), never the upload date; saving is blocked until there is one.
8. Stored, filed (`Santi → Health Records → Laboratory → Blood Tests → 2026 → September`), added to the timeline, charts and dashboards, and searchable.

## Screens

On a phone the app has a bottom bar (Family or Home, My Health or Results, Upload, Exams, Menu), a **Take a photo** upload button, stacked layouts instead of wide tables, 16 px form text (so iPhones don't zoom in) and 44 px touch targets. It can be added to the home screen and opens full screen like an app (`src/app/manifest.ts`). There is deliberately no service worker: no health data is cached on the phone, so it needs a connection.

- **Family Health** (`/admin`): results that need attention for each person (their latest results outside the lab's range, furthest out first), then each person's latest record and area statuses (Cardiovascular, Metabolic, Sleep, Fitness), each compared only with their own history.
- **Exam Requests** (`/admin/exam-requests`, and per person under My Health): exams the doctors have asked for, organised by date, specialty, doctor or exam type, with filters for each. Each exam shows whether it is still to do, booked or done, when and where; the person and the Super Admin update it in place (Mark done with today's date, Booked with a date, time and place, or all of a request's exams at once), audited through `update_requested_exams`. The Overview lists the exams still to do.
  **The lab tests of one request are a single thing to do**, "Lab tests (22)", with one status, one Mark done and one result, however many are listed (`examItems` in `src/lib/domain/exams.ts`); the list opens under **Show the 22 tests**. Other exams on the request (an ultrasound, an ECG) stay separate. Uploaded results are compared with those lab tests as a whole, and the tests the report lacks are named. They are never marked done without a person's yes: ticked on the review screen, or answered under **Already done?**.
  When a request form prints several options, an underlined exam (or one ticked, circled or highlighted) is read as the selected one. Correcting a filed request (**Edit**) says when changes aren't saved yet, and only says **Saved** once the list read back from the database is the one entered.
  Uploaded results are checked against the exams to do: while a result (a blood test, an ultrasound report, …) is being reviewed, **Exams this result completes** lists the person's open requested exams and reminders it reports, ticked, and saving it marks them done, dated and placed by the result (`POST /api/documents/[id]/exams`, then `completes` on confirm). If that check wasn't finished or failed, it runs after saving; **The other way round works too**: while an exam request is being reviewed, **Already done** lists the exams on it whose result is already in the records, and saving files the ticked ones as done (`alreadyDone` on confirm). Pages that list exams to do (Overview, Exam Requests, Reminders) check them against the records whenever either has changed (`PendingExamCheck`, `POST /api/exams/match`): clear matches are marked done and named, and possible ones are asked about under **Already done?** (`POST /api/exams/complete`). Claude decides which document reports which exam among the person's own documents. It is a clear match when Claude is certain and the document has a compatible type and is dated from a week before the request to two years after it; results up to a year before the request, later ones, another kind of imaging and "other" documents are only ever proposed. When looking again at what was already in the records, reminders and exams whose progress someone has set (or that were unticked in a review) are also only proposed. Claude sees only exam names, document titles, types, dates, summaries and test names, with the uploader's own session (for reminders: exams and lab tests only, their name and due date, done from two months before they are due); links are written by `link_exam_results` (same person only, audited as "linked automatically"). The browser remembers a hash of what was checked and the ids answered "No, still to do", never names or results. **Find results** on a request looks again, and when marking an exam done by hand the result document can be chosen or unlinked. Moving a result to someone else or deleting it removes its links; an exam put back to booked or to do loses its result.
- **Reminders** (`/admin/reminders`, and per person under My Health): when a certain exam, lab test or doctor's appointment is due. It can be set from the Family Health dashboard, a person's Overview, a filed document ("Due again…"), or while reviewing an upload ("When is the next one due?"). Set what is due, the date (or "in 6 months") and optionally how often it repeats; the person and the Super Admin can add, change, mark done and delete them (`exam_reminders`, audited by trigger). A repeating reminder is due again that long after the day it was done; uploading its result completes it (see Exam Requests), and marking a requested exam done (by hand or by its result) also completes the reminder with the same name (`src/lib/data/reminders.ts`). A reminder for the next one, set while filing a result, isn't completed by that result. The page also lists booked exams and preventive care with a due date. From two months before, and once overdue, exams due appear on the Family Health dashboard, and a person's reminders on their Overview. An exam request has **one due date for all its exams**, set while reviewing it, on its card under Exam Requests or on its document page (`PUT /api/documents/[id]/due-date`); it is one line in Reminders, moves or goes with the request, and the database marks it done once every exam on it is done (`exam_reminders.request_document_id`). In-app only: no email or push.
- **Family Overview** (`/admin/overview`): who has recent data, what is missing, recent uploads, upcoming preventive care, completeness and recent activity. No ranking, no "best/worst".
- **Repeated documents**: a file that is already in the records is refused before it is sent (same SHA-256), and one picked twice is added once. After a reading, a copy of the same report is removed again: recognised by its results, or, without results, by Claude comparing the two files (`src/lib/ai/compare-documents.ts`), also when the two readings chose dates up to 45 days apart. The uploader sees **Not added** with a link to the original, and can add it anyway. **Documents → Find repeated documents** (Super Admin) does the same for what is already in the records and deletes the chosen copies through `delete_document`; exams linked to a deleted copy move to the document that is kept. Only certain copies are ticked beforehand; nothing is deleted without confirming.
- **Reviewing uploads**: on the upload page a document shows that it is being read (with the seconds passing), and its review opens by itself when ready; saving goes straight on to the next one. Documents still waiting are at the top of **Documents**, each with a **Review & save** button, and the page updates itself while something is being read. Pages show a loading notice at once (`loading.tsx`). There is deliberately none below `src/app/m/[memberId]/layout.tsx`: links are preloaded down to the first loading file, and that layout logs the profile view.
- **Documents**, **Members**, **Permissions**, **Audit Log**, **Settings** (categories, biomarkers, preventive-care rules, integrations).
- **My Health** (`/m/<member>`): Overview (with *Needs attention* at the top), Health Records, Lab Results, Trends (one chart per test and unit; the band is the lab's range, else the range from an earlier report of the same test, else a typical adult range for adults, always labelled), Exam Requests, Sleep, Fitness, Body Composition, Medications, Supplements, Preventive Care, Longevity, Documents, Assistant, Settings. The same pages serve the member, the Super Admin opening a profile, and View as.

---

## Setup

### 1. Supabase

1. Create a Supabase project (Postgres 15+).
2. Apply the migrations in `supabase/migrations/` in order: `supabase link --project-ref <ref>` then `supabase db push`, or paste them into the SQL editor.
3. **Authentication → Sign In / Providers:** turn off *Allow new users to sign up* so only invited people get accounts. Create Miguel's user under **Authentication → Users → Add user**.
4. **Authentication → URL Configuration:** set the Site URL and add `https://<your-app>/auth/callback` and `https://<your-app>/invite/accept` as redirect URLs.

### 2. Environment

Copy `.env.example` to `.env.local` and fill in:

| Variable | Used for |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | All data access, always as the signed-in user |
| `SUPABASE_SERVICE_ROLE_KEY` | Only to send invitation emails |
| `ANTHROPIC_API_KEY` | Document reading (in fast mode, at twice the standard price per token) and the assistant |
| `NEXT_PUBLIC_SITE_URL` | Links in invitations |

### 3. Run

```bash
npm install
npm run dev
```

Sign in as Miguel. The first person to sign in to an empty installation sets up the family and becomes its Super Admin (the database refuses this once a family exists). Then add family members under **Members** and invite them. If invitation email isn't configured, the app shows a link to share; it only works for the invited email address and expires after 7 days.

Documents are sent to the Claude API only to be read; requests use server-side fallbacks (`fallbacks: "default"`) so a declined request is retried on Anthropic's recommended fallback model.

## Tests

```bash
npm run typecheck
npm test                      # identity matching, filing, biomarkers, summaries, preventive care
npm run build
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npm run test:db
```

`test:db` creates a scratch database on any Postgres 15+ server, applies a small stand-in for Supabase's `auth` and `storage` schemas, runs the migrations, and checks (twice: with and without Supabase's older automatic grants on new tables, since newer projects no longer add them) the access model as Miguel, Santi, Gui, an invited member, another family's admin, a doctor with a grant, a signed-in stranger, and a signed-out visitor: member isolation (including direct requests by id), Super Admin scope, wrong-person protection, moves, invitations and deactivation, private storage and signed-URL access, the append-only audit log, and future grants. CI runs all of the above (`.github/workflows/ci.yml`).

## Project layout

```
supabase/migrations/   schema, RLS, audited RPCs, storage policies, reference data
supabase/tests/        database access-model tests (plain SQL, run.sh)
src/lib/domain/        pure logic: identity matching, filing taxonomy, biomarkers, summaries, preventive care
src/lib/auth/          who is signed in, View as, member access
src/lib/ai/            Claude document extraction and the permission-scoped assistant
src/lib/documents/     upload → read → identify → review pipeline
src/app/api/           route handlers (all run as the signed-in user)
src/app/admin/         Family Admin screens
src/app/m/[memberId]/  a person's health profile (My Health)
```

## Not done yet

See `docs/HANDOFF.md` for the current status, the decisions behind the design and the full list of gaps. In short:

- Wearable integrations: the data model, permissions and private token storage exist, but no provider sync is connected yet.
- Granular sharing UI (view-only, upload-only, temporary, doctor/caregiver): supported by the database, not exposed.
- Notification delivery beyond the in-app list (email or push).
- The two-statement deletion leaves a file in storage if removing it fails after the document was deleted; the file is no longer reachable through the app, but a periodic cleanup job would remove such orphans.
