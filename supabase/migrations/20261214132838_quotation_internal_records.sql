-- Internal records are deliberately not columns or embedded fields on quotations.
create table public.quotation_submissions (
  id uuid primary key,
  record_order bigint generated always as identity,
  quotation_id uuid not null references public.quotations(id) on delete cascade,
  quotation_number text not null,
  revision_number integer not null,
  requested_by uuid not null,
  requester_name text not null,
  approver_id uuid not null,
  comment text not null check (char_length(comment) <= 2000),
  submitted_at timestamptz not null default clock_timestamp(),
  notification_claimed_at timestamptz
);
create index quotation_submissions_history on public.quotation_submissions (quotation_id, record_order desc);

create table public.quotation_internal_memos (
  id uuid primary key default gen_random_uuid(),
  record_order bigint generated always as identity,
  quotation_id uuid not null references public.quotations(id) on delete cascade,
  recorded_by uuid not null,
  recorder_name text not null,
  body text not null check (char_length(body) between 1 and 5000),
  recorded_at timestamptz not null default clock_timestamp()
);
create index quotation_internal_memos_history on public.quotation_internal_memos (quotation_id, record_order desc);

create function private.quotation_internal_access() returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select private.is_active_company_user()) and exists (
    select 1 from public.profiles p where p.id = (select auth.uid())
      and p.quotation_suspended is false
      and p.role in ('general', 'admin', 'maintenance_admin', 'super_admin')
  );
$$;
revoke all on function private.quotation_internal_access() from public;
grant execute on function private.quotation_internal_access() to authenticated;

-- In addition to this app's active-account gate, use the existing quotation SELECT RLS.
alter table public.quotation_submissions enable row level security;
alter table public.quotation_internal_memos enable row level security;
revoke all on public.quotation_submissions, public.quotation_internal_memos from public, anon, authenticated;
grant select on public.quotation_submissions, public.quotation_internal_memos to authenticated;
create policy quotation_submissions_read on public.quotation_submissions for select to authenticated
using ((select private.quotation_internal_access()) and exists (
  select 1 from public.quotations q where q.id = quotation_submissions.quotation_id
));
create policy quotation_internal_memos_read on public.quotation_internal_memos for select to authenticated
using ((select private.quotation_internal_access()) and exists (
  select 1 from public.quotations q where q.id = quotation_internal_memos.quotation_id
));

-- This check mirrors quotations_update for the trusted, narrow write RPCs.
create function private.quotation_internal_can_write(q public.quotations) returns boolean
language sql stable set search_path = ''
as $$
  select (select private.quotation_internal_access()) and exists (
    select 1 from public.profiles p where p.id = (select auth.uid()) and (
      q.created_by = p.id or p.role = 'super_admin'
      or (p.role = 'admin' and (p.view_scope = 'all' or q.requested_approver_id = p.id))
    )
  );
$$;
revoke all on function private.quotation_internal_can_write(public.quotations) from public;

create function public.save_quotation_snapshot(
  p_quotation_id uuid, p_expected_status text, p_data jsonb, p_items jsonb,
  p_request_id uuid default null, p_approver_id uuid default null, p_comment text default null,
  p_new_base text default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  q public.quotations;
  patch public.quotations;
  actor uuid := auth.uid();
  note text := btrim(coalesce(p_comment, ''));
begin
  if not private.quotation_internal_access() then
    raise exception 'Quotation not available' using errcode = '42501';
  end if;
  select * into q from public.quotations where id = p_quotation_id for update;
  if not found and p_new_base is not null and p_expected_status = 'draft'
    and p_new_base ~ '^Q-[0-9]{8}-[0-9]{3,}$' then
    insert into public.quotations (id, title, status, created_by, base_number, quotation_number, revision_number, is_latest_revision)
      values (p_quotation_id, p_data->>'title', 'draft', actor, p_new_base, p_new_base || '-1', 1, true)
      returning * into q;
  end if;
  if q.id is null or not private.quotation_internal_can_write(q) then
    raise exception 'Quotation not available' using errcode = '42501';
  end if;
  if p_request_id is not null and exists (select 1 from public.quotation_submissions where id = p_request_id
    and quotation_id = q.id and requested_by = actor and approver_id = p_approver_id) then
    return p_request_id;
  end if;
  if q.status is distinct from p_expected_status or q.status not in ('draft', 'rejected', 'pending_approval')
    or (q.status = 'pending_approval' and (p_request_id is not null or not exists (
      select 1 from public.profiles where id = actor and role = 'super_admin'
    ))) then
    raise exception 'Quotation status changed or is not editable' using errcode = '23514';
  end if;
  if p_request_id is not null and not exists (select 1 from public.profiles where id = p_approver_id
    and role in ('admin', 'super_admin') and status = 'active' and quotation_suspended is false) then
    raise exception 'Approver not available' using errcode = '23514';
  end if;
  if char_length(note) > 2000 or jsonb_typeof(p_data) is distinct from 'object'
    or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Invalid submission' using errcode = '22023';
  end if;
  patch := jsonb_populate_record(q, p_data);
  if p_request_id is not null then
    patch.created_by := q.created_by;
    patch.requested_approver_id := p_approver_id;
    if not private.quotation_internal_can_write(patch) then
      raise exception 'Cannot change the assigned approver for this quotation' using errcode = '42501';
    end if;
  end if;
  if p_request_id is not null and (nullif(btrim(patch.title), '') is null or patch.company_id is null
    or (patch.customer_id is null and nullif(btrim(patch.customer_name), '') is null)) then
    raise exception 'Title, customer and company are required' using errcode = '23514';
  end if;

  update public.quotations set
    title = patch.title, customer_id = patch.customer_id, customer_name = patch.customer_name,
    company_id = patch.company_id, issue_date = patch.issue_date, price_display = patch.price_display,
    tax_type = patch.tax_type, notes = patch.notes, greeting = patch.greeting,
    delivery_terms = patch.delivery_terms, payment_terms = patch.payment_terms, validity_period = patch.validity_period,
    discount = patch.discount, discount_rate = patch.discount_rate, discount_manual = patch.discount_manual,
    welfare_cost = patch.welfare_cost, welfare_rate = patch.welfare_rate, welfare_manual = patch.welfare_manual,
    tax_rate = patch.tax_rate, subtotal = patch.subtotal, tax_amount = patch.tax_amount, total = patch.total,
    categories_json = patch.categories_json,
    status = case when p_request_id is not null or q.status = 'pending_approval' then 'pending_approval' else 'draft' end,
    requested_approver_id = case when p_request_id is null then q.requested_approver_id else p_approver_id end,
    approve_token = case when p_request_id is null then q.approve_token else null end,
    reject_token = case when p_request_id is null then q.reject_token else null end
  where id = q.id;

  delete from public.quotation_items where quotation_id = q.id;
  insert into public.quotation_items (
    quotation_id, sort_order, name, spec, description, category, quantity, unit, unit_price, amount,
    purchase_quantity, purchase_unit_price, unit_price_id
  )
  select q.id, item.sort_order, item.name, item.spec, item.description, item.category, item.quantity,
    item.unit, item.unit_price, item.amount, item.purchase_quantity, item.purchase_unit_price, item.unit_price_id
  from jsonb_populate_recordset(null::public.quotation_items, p_items) as item;

  if p_request_id is not null then
    insert into public.quotation_submissions (
    id, quotation_id, quotation_number, revision_number, requested_by, requester_name, approver_id, comment
  ) values (p_request_id, q.id, q.quotation_number, coalesce(q.revision_number, 1), actor,
      (select coalesce(nullif(p.name, ''), '担当者') from public.profiles p where p.id = actor), p_approver_id, note);
  end if;
  return coalesce(p_request_id, q.id);
end;
$$;
revoke all on function public.save_quotation_snapshot(uuid, text, jsonb, jsonb, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.save_quotation_snapshot(uuid, text, jsonb, jsonb, uuid, uuid, text, text) to authenticated;

create function public.save_quotation_internal_memo(p_quotation_id uuid, p_body text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  q public.quotations;
  memo_id uuid;
begin
  select * into q from public.quotations where id = p_quotation_id for update;
  if not found or not private.quotation_internal_can_write(q) then
    raise exception 'Quotation not available' using errcode = '42501';
  end if;
  insert into public.quotation_internal_memos (quotation_id, recorded_by, recorder_name, body)
  select q.id, p.id, coalesce(nullif(p.name, ''), '担当者'), btrim(coalesce(p_body, ''))
  from public.profiles p where p.id = (select auth.uid())
  returning id into memo_id;
  return memo_id;
end;
$$;
revoke all on function public.save_quotation_internal_memo(uuid, text) from public, anon, authenticated;
grant execute on function public.save_quotation_internal_memo(uuid, text) to authenticated;

-- Follow only revision links in the same series. The invoker must be able to read each ancestor.
create function private.quotation_readable_versions(p_quotation_id uuid)
returns table (id uuid, quotation_number text)
language sql stable set search_path = ''
as $$
  with recursive versions as (
    select q.id, q.quotation_number, q.base_number, q.revision_number, q.source_quotation_id
    from public.quotations q where q.id = p_quotation_id
    union all
    select src.id, src.quotation_number, src.base_number, src.revision_number, src.source_quotation_id
    from versions v join public.quotations src on src.id = v.source_quotation_id
    where coalesce(src.base_number, src.quotation_number) = v.base_number
      and coalesce(src.revision_number, 1) < v.revision_number
  )
  select v.id, v.quotation_number::text from versions v;
$$;
revoke all on function private.quotation_readable_versions(uuid) from public, anon, authenticated;
grant execute on function private.quotation_readable_versions(uuid) to authenticated;

create function public.read_quotation_internal_memos(p_quotation_id uuid)
returns table (id uuid, quotation_id uuid, quotation_number text, recorder_name text, body text, recorded_at timestamptz)
language sql stable set search_path = ''
as $$
  select m.id, m.quotation_id, v.quotation_number, m.recorder_name, m.body, m.recorded_at
  from private.quotation_readable_versions(p_quotation_id) v join public.quotation_internal_memos m on m.quotation_id = v.id
  order by (m.quotation_id = p_quotation_id) desc, m.record_order desc;
$$;
revoke all on function public.read_quotation_internal_memos(uuid) from public, anon, authenticated;
grant execute on function public.read_quotation_internal_memos(uuid) to authenticated;

create function public.read_quotation_submissions(p_quotation_id uuid)
returns table (id uuid, quotation_id uuid, quotation_number text, revision_number integer, requester_name text, comment text, submitted_at timestamptz)
language sql stable set search_path = ''
as $$
  select s.id, s.quotation_id, s.quotation_number, s.revision_number, s.requester_name, s.comment, s.submitted_at
  from private.quotation_readable_versions(p_quotation_id) v join public.quotation_submissions s on s.quotation_id = v.id
  order by (s.quotation_id = p_quotation_id) desc, s.record_order desc;
$$;
revoke all on function public.read_quotation_submissions(uuid) from public, anon, authenticated;
grant execute on function public.read_quotation_submissions(uuid) to authenticated;

-- Edge only. Claim the latest successful submission before sending to avoid duplicate Gmail sends.
create function public.claim_quotation_submission(p_request_id uuid, p_actor uuid)
returns table (
  quotation_id uuid, quotation_number text, title text, issue_date text, requester_name text,
  approver_email text, comment text, approve_token uuid, reject_token uuid
)
language plpgsql security definer set search_path = ''
as $$
declare
  q public.quotations;
  s public.quotation_submissions;
  destination text;
  approve uuid := gen_random_uuid();
  reject uuid := gen_random_uuid();
begin
  select * into s from public.quotation_submissions where id = p_request_id and requested_by = p_actor;
  if not found then return; end if;
  select * into q from public.quotations where id = s.quotation_id for update;
  if not found or q.status <> 'pending_approval' or q.requested_approver_id is distinct from s.approver_id
    or p_request_id is distinct from (select h.id from public.quotation_submissions h
      where h.quotation_id = q.id order by h.record_order desc limit 1) then
    return;
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_actor and p.status = 'active'
    and p.quotation_suspended is false and p.role in ('general','admin','maintenance_admin','super_admin')) then return; end if;
  select p.email into destination from public.profiles p where p.id = s.approver_id
    and p.role in ('admin','super_admin') and p.status = 'active' and p.quotation_suspended is false;
  if nullif(btrim(destination), '') is null then return; end if;

  update public.quotation_submissions h set notification_claimed_at = clock_timestamp()
    where h.id = p_request_id and h.notification_claimed_at is null;
  if not found then return; end if;
  update public.quotations set approve_token = approve, reject_token = reject where id = q.id;
  return query select q.id, q.quotation_number::text, q.title::text, q.issue_date::text, s.requester_name,
    destination, s.comment, approve, reject;
end;
$$;
revoke all on function public.claim_quotation_submission(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_quotation_submission(uuid, uuid) to service_role;
