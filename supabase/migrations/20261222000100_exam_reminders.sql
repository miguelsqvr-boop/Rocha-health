-- Exam reminders: when a certain exam is due for someone ("MRI, 3 Mar 2027",
-- "blood test every 6 months"). The app shows them under Reminders, and at
-- the top of the person's and the family's pages once they are due.
--
-- Same pattern as every member-owned record: family_id + member_id, access
-- through app.member_ids_with(), direct writes audited by the row trigger.

create table public.exam_reminders (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null,
  member_id uuid not null,
  title text not null check (length(trim(title)) between 1 and 200),
  -- A code from the app's list, e.g. 'blood_test', 'mri' (src/lib/domain/exams.ts).
  exam_type text not null default 'other' check (exam_type ~ '^[a-z_]{1,40}$'),
  due_on date not null check (due_on between '2000-01-01' and '2100-12-31'),
  -- Null: a one-off. Otherwise marking it done moves due_on this many months
  -- after the day it was done.
  repeat_months integer check (repeat_months between 1 and 120),
  notes text check (length(trim(notes)) between 1 and 500),
  last_done_on date,
  -- A one-off that was done. Repeating reminders stay open.
  done boolean not null default false,
  created_by uuid references auth.users(id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint exam_reminders_done_has_date check (not done or last_done_on is not null),
  constraint exam_reminders_repeating_stay_open check (not done or repeat_months is null),
  foreign key (family_id, member_id)
    references public.family_members(family_id, id) on delete cascade
);
create index exam_reminders_member_idx on public.exam_reminders (member_id, due_on);
create index exam_reminders_family_idx on public.exam_reminders (family_id, member_id);

alter table public.exam_reminders enable row level security;

-- Set explicitly, so the result doesn't depend on the project's default
-- grants. A reminder never changes person, and its author can't be forged.
revoke all on public.exam_reminders from anon, authenticated;
grant select, delete on public.exam_reminders to authenticated;
grant insert (family_id, member_id, title, exam_type, due_on, repeat_months, notes)
  on public.exam_reminders to authenticated;
grant update (title, exam_type, due_on, repeat_months, notes, last_done_on, done)
  on public.exam_reminders to authenticated;

create policy exam_reminders_select on public.exam_reminders for select to authenticated
  using (member_id in (select app.member_ids_with('read')));
create policy exam_reminders_insert on public.exam_reminders for insert to authenticated
  with check (member_id in (select app.member_ids_with('write')));
create policy exam_reminders_update on public.exam_reminders for update to authenticated
  using (member_id in (select app.member_ids_with('write')))
  with check (member_id in (select app.member_ids_with('write')));
create policy exam_reminders_delete on public.exam_reminders for delete to authenticated
  using (member_id in (select app.member_ids_with('write')));

create trigger set_updated_at before update on public.exam_reminders
  for each row execute function app.set_updated_at();
create trigger audit_exam_reminders after insert or update or delete on public.exam_reminders
  for each row execute function app.audit_row_change('exam_reminder', 'member_id');
