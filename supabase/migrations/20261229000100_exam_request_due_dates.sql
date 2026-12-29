-- One due date for a whole exam request ("these blood tests, by 15 Jan 2027"):
-- a reminder that belongs to the request instead of to one of its exams.
-- Access, grants per column and auditing are those of exam_reminders.

alter table public.exam_reminders
  -- Null: a reminder set by itself. Otherwise the exam request it is for,
  -- always of the same person; it moves with the request.
  add column request_document_id uuid,
  add constraint exam_reminders_request_fkey
    foreign key (request_document_id, family_id, member_id)
    references public.documents(id, family_id, member_id)
    on update cascade on delete cascade,
  add constraint exam_reminders_one_per_request unique (request_document_id),
  add constraint exam_reminders_request_is_once
    check (request_document_id is null or repeat_months is null);

grant insert (request_document_id) on public.exam_reminders to authenticated;

-- A request's reminder is done when all its exams are, on the day of the last
-- one, and open again if one goes back to "to do". Follows every way an exam
-- changes. Runs inside those operations, whose audit entries cover it.
create or replace function app.sync_exam_request_reminder()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_request uuid := case tg_op when 'DELETE' then old.source_document_id else new.source_document_id end;
  v_total integer;
  v_done boolean;
  v_last date;
begin
  select count(*), bool_and(e.status = 'done'), max(e.event_date)
    into v_total, v_done, v_last
    from public.requested_exams e where e.source_document_id = v_request;
  if v_total = 0 then
    return null;
  end if;
  update public.exam_reminders r
    set done = v_done, last_done_on = case when v_done then coalesce(v_last, current_date) end
    where r.request_document_id = v_request
      and (r.done, r.last_done_on) is distinct from
          (v_done, case when v_done then coalesce(v_last, current_date) end);
  return null;
end;
$$;
create trigger sync_exam_request_reminder
  after insert or delete or update of status, event_date on public.requested_exams
  for each row execute function app.sync_exam_request_reminder();

-- A deleted document keeps its row, so the foreign key doesn't remove this.
create or replace function app.remove_exam_request_reminder()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.exam_reminders where request_document_id = new.id;
  return null;
end;
$$;
create trigger remove_exam_request_reminder after update of deleted_at on public.documents
  for each row when (new.deleted_at is not null)
  execute function app.remove_exam_request_reminder();

revoke all on function app.sync_exam_request_reminder() from public, authenticated, service_role;
revoke all on function app.remove_exam_request_reminder() from public, authenticated, service_role;
