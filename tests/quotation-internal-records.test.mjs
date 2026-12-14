import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const migration = await readFile(new URL('../supabase/migrations/20261214132838_quotation_internal_records.sql', import.meta.url), 'utf8')
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [owner, approver, outsider, admin, stopped, quote, rev, copy, first, second, third, company, otherDept] =
  Array.from({ length: 13 }, (_, i) => uuid(i + 1))

async function createDatabase() {
  const db = new PGlite()
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create schema private;
    grant usage on schema auth, private to authenticated, anon, service_role;
    create function auth.uid() returns uuid as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$ language sql stable;
    create table profiles (id uuid primary key, name text, email text, role text,
      status text default 'active', view_scope text default 'own', quotation_suspended boolean default false);
    create function private.is_active_company_user() returns boolean as $$
      select exists(select 1 from public.profiles where id = auth.uid()
        and status = 'active' and split_part(email, '@', 2) in ('tenx.jp','three-side.jp'));
    $$ language sql stable security definer set search_path='';
    create table quotations (
      id uuid primary key, quotation_number text not null, base_number text, revision_number integer, is_latest_revision boolean,
      source_quotation_id uuid, created_by uuid, requested_approver_id uuid, approved_by uuid,
      approve_token uuid, reject_token uuid, status text not null default 'draft',
      title text, customer_id uuid, customer_name text, company_id uuid, issue_date date, price_display text,
      tax_type text, notes text, greeting text, delivery_terms text, payment_terms text, validity_period text,
      discount numeric, discount_rate numeric, discount_manual boolean, welfare_cost numeric, welfare_rate numeric,
      welfare_manual boolean, tax_rate numeric, subtotal numeric, tax_amount numeric, total numeric, categories_json text
    );
    create table quotation_items (
      id uuid primary key default gen_random_uuid(), quotation_id uuid references quotations(id), sort_order integer,
      name text not null, spec text, description text, category text, quantity numeric, unit text, unit_price numeric,
      amount numeric, purchase_quantity numeric, purchase_unit_price numeric, unit_price_id uuid
    );
    insert into profiles (id,name,email,role,view_scope,quotation_suspended) values
      ('${owner}','Requester','owner@tenx.jp','general','own',false),
      ('${approver}','Approver','approver@tenx.jp','admin','own',false),
      ('${outsider}','Outsider','outsider@tenx.jp','general','own',false),
      ('${admin}','Administrator','admin@tenx.jp','super_admin','all',false),
      ('${stopped}','Stopped','stopped@tenx.jp','super_admin','all',true),
      ('${otherDept}','Other app','other@three-side.jp',null,'all',false);
    insert into quotations (id,quotation_number,base_number,revision_number,source_quotation_id,created_by,title,customer_name,company_id,total)
    values ('${quote}','TEST-1','TEST',1,null,'${owner}','Test','Customer','${company}',100),
      ('${rev}','TEST-2','TEST',2,'${quote}','${owner}','Test revision','Customer','${company}',100),
      ('${copy}','COPY-1','COPY',1,'${quote}','${outsider}','Test copy','Customer','${company}',100);
    insert into quotation_items (quotation_id, name, amount) values ('${quote}','Original',100);
    alter table quotations enable row level security;
    grant select on quotations to authenticated;
    create policy quote_read on quotations for select to authenticated using (
      private.is_active_company_user() and exists (select 1 from profiles p where p.id = auth.uid()
        and not p.quotation_suspended and p.role is not null
        and (p.view_scope='all' or p.id in (created_by,requested_approver_id,approved_by)))
    );
    grant select on profiles to authenticated;
  `)
  await db.exec(migration)
  return db
}

test('database retains submission versions, fails atomically and claims notifications at most once', async t => {
  const db = await createDatabase()
  t.after(() => db.close())
  async function as(id, action, role = 'authenticated') {
    await db.exec(`set role ${role}; set request.jwt.claim.sub = '${id || ''}'`)
    try { return await action() } finally { await db.exec('reset role') }
  }
  const snapshot = (id, status, request = null, comment = '', items = [{name:'Saved item',amount:100,quantity:2,unit_price:50}], total = 100) =>
    db.query('select save_quotation_snapshot($1,$2,$3,$4,$5,$6,$7)', [
      id, status, JSON.stringify({total, subtotal:total}), JSON.stringify(items), request, request ? approver : null, comment,
    ])
  const lookup = () => db.query('select status,total,approve_token from quotations where id=$1', [quote]).then(x=>x.rows[0])
  const claim = (request, actor) => as(null, () => db.query('select * from claim_quotation_submission($1,$2)', [request,actor]), 'service_role')
  const history = (user, id) => as(user, () => db.query('select * from read_quotation_submissions($1)', [id])).then(x=>x.rows)

  await as(owner, () => snapshot(quote,'draft'))
  assert.equal((await history(owner, quote)).length,0)
  assert.equal((await claim(first,owner)).rows.length,0)
  const newSnapshot = items => db.query('select save_quotation_snapshot($1,$2,$3,$4,$5,$6,$7,$8)', [
    uuid(99),'draft',JSON.stringify({title:'New',company_id:company,customer_name:'Customer',total:500}),
    JSON.stringify(items),null,null,null,'Q-20261214-999',
  ])
  await assert.rejects(as(owner, () => newSnapshot([{amount:500}])), {code:'23502'})
  assert.equal((await db.query('select id from quotations where id=$1',[uuid(99)])).rows.length,0)
  await as(owner, () => newSnapshot([{name:'New item',amount:500}]))
  assert.equal((await db.query('select created_by from quotations where id=$1',[uuid(99)])).rows[0].created_by,owner)
  for (const user of [outsider,stopped,otherDept]) {
    await assert.rejects(as(user, () => snapshot(quote,'draft',first,'private')), {code:'42501'})
  }
  await assert.rejects(as(null, () => snapshot(quote,'draft',first,'private'), 'anon'), {code:'42501'})
  await assert.rejects(as(owner, () => snapshot(quote,'draft',first,'will roll back',[{amount:999}],999)), {code:'23502'})
  assert.equal((await lookup()).status,'draft')
  assert.equal(Number((await lookup()).total),100)
  assert.equal((await db.query('select name from quotation_items where quotation_id=$1',[quote])).rows[0].name,'Saved item')
  assert.equal((await claim(first,owner)).rows.length,0)

  await as(owner, () => snapshot(quote,'draft',first,'FIRST_PRIVATE'))
  await as(owner, () => snapshot(quote,'draft',first,'not an overwrite'))
  await assert.rejects(as(owner, () => snapshot(quote,'draft',second,'stale tab')), {code:'23514'})
  await assert.rejects(as(owner, () => snapshot(quote,'draft')), {code:'23514'})
  assert.equal((await history(owner, quote)).length,1)
  assert.equal((await history(owner, quote))[0].requester_name,'Requester')
  assert.equal((await history(owner, quote))[0].comment,'FIRST_PRIVATE')
  assert.equal((await history(outsider, quote)).length,0)
  assert.equal((await history(approver, quote)).length,1)
  assert.equal((await claim(first,outsider)).rows.length,0)
  await assert.rejects(as(owner, () => db.query('select * from claim_quotation_submission($1,$2)',[first,owner])), {code:'42501'})
  const delivery = (await claim(first,owner)).rows[0]
  assert.equal(delivery.approver_email,'approver@tenx.jp')
  assert.equal(delivery.comment,'FIRST_PRIVATE')
  assert.equal((await claim(first,owner)).rows.length,0)

  await db.query("update quotations set status='rejected' where id=$1",[quote])
  await as(owner, () => snapshot(quote,'rejected',second,'SECOND_PRIVATE'))
  await db.query("update quotation_submissions set submitted_at = timestamp '2026-12-14 12:00' where quotation_id=$1",[quote])
  assert.equal((await lookup()).approve_token,null)
  assert.equal((await claim(first,owner)).rows.length,0)
  assert.equal((await claim(second,owner)).rows[0].comment,'SECOND_PRIVATE')
  assert.equal((await claim(second,owner)).rows.length,0)
  await as(owner, () => snapshot(rev,'draft',third))
  assert.equal((await claim(third,owner)).rows[0].comment,'')
  const versionHistory = await history(owner, rev)
  assert.deepEqual(versionHistory.map(e=>e.quotation_number),['TEST-2','TEST-1','TEST-1'])
  assert.deepEqual(versionHistory.map(e=>e.comment),['','SECOND_PRIVATE','FIRST_PRIVATE'])

  await as(owner, () => db.query('select save_quotation_internal_memo($1,$2)', [quote,'MEMO_PRIVATE: 2 × 50 = 100']))
  await as(owner, () => db.query('select save_quotation_internal_memo($1,$2)', [quote,'MEMO_PRIVATE: corrected explanation']))
  await db.query("update quotation_internal_memos set recorded_at = timestamp '2026-12-14 12:00' where quotation_id=$1",[quote])
  await assert.rejects(as(outsider, () => db.query('select save_quotation_internal_memo($1,$2)',[quote,'not allowed'])),{code:'42501'})
  await assert.rejects(as(owner, () => db.query("update quotation_internal_memos set body='rewrite'")),{code:'42501'})
  const memos = id => db.query('select * from read_quotation_internal_memos($1)',[id]).then(x=>x.rows)
  const inherited = await as(owner, () => memos(rev))
  assert.equal(inherited.length,2)
  assert.equal(inherited[0].body,'MEMO_PRIVATE: corrected explanation')
  assert.equal(inherited[0].recorder_name,'Requester')
  assert.equal(inherited[0].quotation_number,'TEST-1')
  assert.equal((await as(outsider, () => memos(copy))).length,0)
  assert.equal((await as(admin, () => memos(copy))).length,0)
  assert.equal((await as(stopped, () => memos(quote))).length,0)
  assert.equal((await history(owner,rev)).length,3)
  assert.equal(Number((await lookup()).total),100)
  const customerData = JSON.stringify((await db.query('select q.*, (select json_agg(i) from quotation_items i where i.quotation_id=q.id) as items from quotations q where q.id=$1',[quote])).rows)
  assert.doesNotMatch(customerData,/FIRST_PRIVATE|SECOND_PRIVATE|MEMO_PRIVATE/)
})
