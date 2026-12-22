-- Exam reminders follow the same access as every other health record: the
-- person and the Super Admin read and write them, nobody else, all audited.
\ir roles.psql
begin;

:as_santi
insert into public.exam_reminders (family_id, member_id, title, exam_type, due_on, repeat_months)
select family_id, id, 'Análises de rotina', 'blood_test', '2027-03-01', 6 from public.family_members where id = tests.member('Santi');
select tests.ok((select count(*) from public.exam_reminders) = 1, 'Santi sets a reminder for himself');
select tests.ok((tests.last_audit('exam_reminder.create')).summary = 'Added exam reminder: Análises de rotina'
                and (tests.last_audit('exam_reminder.create')).target_member_name = 'Santi',
  'Setting a reminder is audited');
select tests.fails($$insert into public.exam_reminders (family_id, member_id, title, due_on)
  select family_id, tests.member('Gui'), 'ECG', '2027-01-10' from public.family_members limit 1$$,
  'row-level security', 'Santi cannot set one for Gui');
select tests.fails($$insert into public.exam_reminders (family_id, member_id, title, due_on)
  values ('99999999-9999-4999-8999-999999999999', tests.member('Santi'), 'ECG', '2027-01-10')$$,
  'foreign key', 'A reminder cannot name another family');
select tests.fails($$insert into public.exam_reminders (family_id, member_id, title, due_on, created_by)
  select family_id, id, 'ECG', '2027-01-10', tests.user_id('miguel') from public.family_members$$,
  'permission denied', 'The author cannot be forged');

:as_miguel
insert into public.exam_reminders (family_id, member_id, title, exam_type, due_on)
select family_id, id, 'ECG', 'ecg', '2027-01-10' from public.family_members where id = tests.member('Gui');
select tests.ok((select count(*) from public.exam_reminders) = 2, 'The Super Admin sets one for Gui and sees the whole family''s');
select tests.ok(tests.rows_affected($$update public.exam_reminders set due_on = '2027-02-01' where title = 'Análises de rotina'$$) = 1,
  'The Super Admin can change Santi''s');
select tests.ok((tests.last_audit('exam_reminder.update')).before_data ->> 'due_on' = '2027-03-01'
                and (tests.last_audit('exam_reminder.update')).after_data ->> 'due_on' = '2027-02-01',
  'The change is audited with the date before and after');

:as_gui
select tests.ok((select array_agg(title) from public.exam_reminders) = array['ECG'], 'Gui sees only his own');
select tests.ok(tests.rows_affected($$update public.exam_reminders set due_on = '2030-01-01' where title = 'Análises de rotina'$$) = 0
                and tests.rows_affected($$delete from public.exam_reminders where title = 'Análises de rotina'$$) = 0,
  'Gui can neither change nor delete Santi''s');
select tests.fails($$update public.exam_reminders set member_id = tests.member('Santi')$$, 'permission denied',
  'A reminder cannot be moved to someone else');
select tests.fails($$update public.exam_reminders set done = true$$, 'exam_reminders_done_has_date', 'Done needs the day it was done');
select tests.ok(tests.rows_affected($$update public.exam_reminders set done = true, last_done_on = '2027-01-09'$$) = 1, 'Gui marks his done');

:as_santi
select tests.fails($$update public.exam_reminders set done = true, last_done_on = '2027-01-09'$$, 'exam_reminders_repeating_stay_open',
  'A repeating reminder stays open');
select tests.fails($$update public.exam_reminders set title = '  '$$, 'title_check', 'A reminder needs a name');

:as_outsider
select tests.ok((select count(*) from public.exam_reminders) = 0, 'Another family sees none');
:as_stranger
select tests.ok((select count(*) from public.exam_reminders) = 0, 'A signed-in stranger sees none');
:as_anon
select tests.fails($$select * from public.exam_reminders$$, 'permission denied', 'Signed-out visitors cannot read them');

-- View-only access reads but does not write.
:as_miguel
insert into public.member_access_grants (family_id, subject_member_id, grantee_user_id, access_level, relationship, granted_by)
select family_id, id, tests.user_id('doctor'), 'view', 'doctor', auth.uid() from public.family_members where id = tests.member('Santi');
:as_doctor
select tests.ok((select array_agg(title) from public.exam_reminders) = array['Análises de rotina'], 'A doctor with view access sees Santi''s');
select tests.ok(tests.rows_affected($$delete from public.exam_reminders$$) = 0, '…and cannot delete them');

-- A deactivated account loses access to its own.
:as_miguel
update public.family_members set status = 'deactivated' where id = tests.member('Santi');
:as_santi
select tests.ok((select count(*) from public.exam_reminders) = 0, 'A deactivated account sees none');

:as_miguel
select tests.ok(tests.rows_affected($$delete from public.exam_reminders where title = 'ECG'$$) = 1, 'The Super Admin deletes one');
select tests.ok((tests.last_audit('exam_reminder.delete')).summary = 'Deleted exam reminder: ECG',
  'Deleting is audited');

rollback;
