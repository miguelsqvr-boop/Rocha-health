-- One due date for a whole exam request: same access as other reminders,
-- always the request's own person, and done when all its exams are.
\ir roles.psql
begin;

:as_miguel
select public.record_document_extraction(tests.doc('pending_for_santi'), '{}',
  jsonb_build_object('by_member', jsonb_build_object(tests.member('Santi')::text, jsonb_build_object('status', 'match'))),
  'exam_request', 'Exam Request', '2026-10-02', 'Hospital da Luz', 'consultations', 'Santiago Rocha', null);
select public.confirm_document(tests.doc('pending_for_santi'), tests.member('Santi'), false,
  'exam_request', 'Exam Request', '2026-10-02', 'Hospital da Luz', 'consultations', '{}', '[]', 'Ana Costa', 'cardiology',
  '[{"exam_name": "Hemograma", "exam_type": "blood_test"}, {"exam_name": "TSH", "exam_type": "blood_test"}]');
create temporary table exam_ids as
  select exam_name, id from public.requested_exams where source_document_id = tests.doc('pending_for_santi');
grant select on exam_ids to authenticated;

:as_gui
select tests.fails($$insert into public.exam_reminders (family_id, member_id, title, due_on, request_document_id)
  select family_id, tests.member('Santi'), 'Blood test', '2027-01-15', tests.doc('pending_for_santi') from public.family_members limit 1$$,
  'row-level security', 'Gui cannot set a due date on Santi''s request');
select tests.fails($$insert into public.exam_reminders (family_id, member_id, title, due_on, request_document_id)
  select family_id, tests.member('Gui'), 'Blood test', '2027-01-15', tests.doc('pending_for_santi') from public.family_members limit 1$$,
  'exam_reminders_request_fkey', 'A request''s due date belongs to the request''s own person');

:as_santi
insert into public.exam_reminders (family_id, member_id, title, exam_type, due_on, request_document_id)
select family_id, id, 'Blood test requested by Ana Costa', 'blood_test', '2027-01-15', tests.doc('pending_for_santi')
from public.family_members where id = tests.member('Santi');
select tests.ok((tests.last_audit('exam_reminder.create')).target_member_name = 'Santi', 'Santi sets one date for his request, audited');
select tests.fails($$insert into public.exam_reminders (family_id, member_id, title, due_on, request_document_id)
  select family_id, id, 'Again', '2027-01-16', tests.doc('pending_for_santi') from public.family_members where id = tests.member('Santi')$$,
  'exam_reminders_one_per_request', 'A request has one due date');
select tests.fails($$update public.exam_reminders set repeat_months = 6$$, 'exam_reminders_request_is_once', 'It does not repeat');
select tests.fails($$update public.exam_reminders set request_document_id = null$$, 'permission denied', 'It cannot be detached from its request');

-- Done when the last exam is; open again when one goes back.
select public.update_requested_exams(array[(select id from exam_ids where exam_name = 'TSH')], 'done', '2026-12-10', null, null);
select tests.ok((select not done and last_done_on is null from public.exam_reminders), 'One exam done: still due');
select public.update_requested_exams(array[(select id from exam_ids where exam_name = 'Hemograma')], 'done', '2026-12-05', null, null);
select tests.ok((select done and last_done_on = '2026-12-10' from public.exam_reminders), 'All done: done on the day of the last one');
select public.update_requested_exams(array[(select id from exam_ids where exam_name = 'TSH')], 'to_do', null, null, null);
select tests.ok((select not done and last_done_on is null from public.exam_reminders), 'One back to do: due again');

-- Correcting the exams keeps the date, even when every exam is replaced.
:as_miguel
select public.update_document_details(tests.doc('pending_for_santi'), 'exam_request', 'Exam Request', '2026-10-02',
  'Hospital da Luz', 'consultations', '{}', null, null, '[{"exam_name": "Ferritina", "exam_type": "blood_test"}]');
select tests.ok((select not done and due_on = '2027-01-15' from public.exam_reminders), 'Replacing the exams keeps the due date');

-- It follows the request to another person, and goes when the request does.
select public.move_document(tests.doc('pending_for_santi'), tests.member('Gui'), true, 'Wrong child');
:as_santi
select tests.ok((select count(*) from public.exam_reminders) = 0, 'Moved request: Santi no longer sees its due date');
:as_gui
select tests.ok((select member_id = tests.member('Gui') and due_on = '2027-01-15' from public.exam_reminders), '…and Gui does');
:as_miguel
select public.delete_document(tests.doc('pending_for_santi'), 'Test');
select tests.ok((select count(*) from public.exam_reminders) = 0, 'Deleting the request removes its due date');

rollback;
