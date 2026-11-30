-- ---------------------------------------------------------------------------
-- 0029  Each login's dormitories and tasks
-- ---------------------------------------------------------------------------
--
-- MES share the collections work between several officers (November): an
-- administrator decides, for each login, which dormitories they see and work
-- on, and which tasks they may do - User A sends the first reminder for JPD1
-- and JPD2, User B sends the final notice and makes the calls.
--
-- Two columns on profiles, both null by default. Null is "everything", so
-- every login that exists today keeps exactly what it has until somebody
-- narrows it. Both only ever narrow: the role is still the ceiling, and the
-- functions in 0002 and 0009 still decide what a role may do.
--
--   dorms   the property codes they see. Null: all of them. Never empty,
--           because a login that sees nothing looks broken rather than
--           restricted.
--   tasks   the parts of the month they may do. Null: every one their role
--           allows. Empty is allowed and means "look, do not act".
--
-- The same rules live in src/lib/access.ts, which the screens and the API
-- routes enforce. This is the third copy, for the reason 0024 gives: nothing
-- in the application reads these tables with a user's own session, but a
-- session token can be used to go around the screens, and the database is
-- where that has to stop.
--
-- ---------------------------------------------------------------------------
-- Why the *_write policies are rebuilt
--
-- 0005 wrote every write policy as "for all using (is_csd())". FOR ALL covers
-- SELECT as well, and permissive policies are OR'd together, so for CSD and
-- the administrators those policies were also a second, unconditional read
-- policy. Narrowing the read policies alone would have changed nothing for
-- the very people this is for. So each one becomes three - insert, update,
-- delete - which grant writing and nothing else, and reading is left to the
-- *_read policies, where the dormitory check now sits.
--
-- The writes the application makes all come through server routes holding
-- the service role key, which bypasses these policies; the routes apply the
-- same rules themselves (src/lib/scope-server.ts, src/lib/api-auth.ts). The
-- upload is one of them, and it is deliberately not limited by dormitory:
-- MES export one report for every dormitory, and an officer given Upload
-- reports brings in all of it.
-- ---------------------------------------------------------------------------

-- ----------------------------------------------------------------- columns

alter table profiles add column if not exists dorms text[];
alter table profiles add column if not exists tasks text[];

alter table profiles drop constraint if exists profiles_dorms_not_empty;
alter table profiles add constraint profiles_dorms_not_empty
  check (dorms is null or cardinality(dorms) > 0);

alter table profiles drop constraint if exists profiles_tasks_known;
alter table profiles add constraint profiles_tasks_known
  check (
    tasks is null
    or tasks <@ array[
      'upload', 'first-reminder', 'final-notice', 'calls',
      'promises', 'late-fees', 'reports'
    ]::text[]
  );

comment on column profiles.dorms is
  'Property codes this login sees and works on. Null: every dormitory. '
  'Ignored for admin and super_admin, who are never narrowed.';
comment on column profiles.tasks is
  'Tasks this login may do, narrower than its role: upload, first-reminder, '
  'final-notice, calls, promises, late-fees, reports. Null: every task the '
  'role allows. Empty: view only. Ignored for admin and super_admin.';

-- ----------------------------------------------------------------- helpers
-- SECURITY DEFINER for the reason app_role() is in 0002: a policy has to read
-- profiles without recursing into the policy on profiles.

create or replace function app_dorms()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select case when role in ('admin', 'super_admin') then null else dorms end
  from profiles where id = auth.uid()
$$;

create or replace function app_tasks()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select case when role in ('admin', 'super_admin') then null else tasks end
  from profiles where id = auth.uid()
$$;

create or replace function in_my_dorms(target_property text) returns boolean
language sql stable as $$
  select app_dorms() is null or target_property = any(app_dorms())
$$;

create or replace function has_task(target_task text) returns boolean
language sql stable as $$
  select app_tasks() is null or target_task = any(app_tasks())
$$;

comment on function has_task(text) is
  'Whether the signed-in login was given this task (0029). True for every '
  'task when nothing was narrowed. Says nothing about the role: policies ask '
  'is_csd() and the rest alongside it.';

/*
  Whether the signed in user may see one tenant: their role's answer from
  can_see_account() in 0002, and then their dormitories.
*/
create or replace function can_see_tenant(target_rm_key text, target_property text)
returns boolean
language sql stable as $$
  select can_see_account(target_rm_key) and in_my_dorms(target_property)
$$;

/* The same, for the tables that hold a tenant_id rather than the tenant. */
create or replace function can_see_tenant_id(target_tenant text) returns boolean
language sql stable as $$
  select exists (
    select 1 from tenants t
    where t.id = target_tenant and can_see_tenant(t.rm_key, t.property_code)
  )
$$;

/*
  Which task a letter belongs to, from its template. The same reading as
  taskForTemplate() and maySendTemplate() in src/lib/access.ts.
*/
create or replace function may_write_letter(target_template text) returns boolean
language sql stable as $$
  select case target_template
    when 'reminder-7th'         then has_task('first-reminder')
    when 'final-21st'           then has_task('final-notice')
    when 'promise-confirmation' then has_task('promises')
    else has_task('first-reminder') or has_task('final-notice')
  end
$$;

-- ----------------------------------------------------------------- reading

drop policy if exists tenants_read on tenants;
create policy tenants_read on tenants
  for select using (can_see_tenant(rm_key, property_code));

drop policy if exists snapshots_read on account_snapshots;
create policy snapshots_read on account_snapshots
  for select using (can_see_tenant_id(tenant_id));

drop policy if exists invoices_read on invoices;
create policy invoices_read on invoices
  for select using (can_see_tenant_id(tenant_id));

drop policy if exists giro_read on giro_failures;
create policy giro_read on giro_failures
  for select using (
    (tenant_id is null and can_read_all() and app_dorms() is null)
    or can_see_tenant_id(tenant_id)
  );

drop policy if exists calls_read on calls;
create policy calls_read on calls
  for select using (can_see_tenant_id(tenant_id));

drop policy if exists promises_read on promises;
create policy promises_read on promises
  for select using (can_see_tenant_id(tenant_id));

drop policy if exists late_fees_read on late_fees;
create policy late_fees_read on late_fees
  for select using (can_see_tenant_id(tenant_id));

/* Letters carry recipients, so still CSD and the administrators only (0024),
   and now only for tenants in their dormitories. */
drop policy if exists emails_read on emails_sent;
create policy emails_read on emails_sent
  for select using (is_csd() and can_see_tenant_id(tenant_id));

/* Addresses are keyed on the customer code, which a company renting at two
   dormitories shares. Readable when any of that company's tenancies is in
   one of this login's dormitories. */
drop policy if exists contacts_read on contacts;
create policy contacts_read on contacts
  for select using (
    is_csd()
    and (
      app_dorms() is null
      or exists (
        select 1 from tenants t
        where t.customer_code = contacts.customer_code
          and in_my_dorms(t.property_code)
      )
    )
  );

-- ----------------------------------------------------------------- writing
-- One rule per table, written once and made into insert, update and delete
-- policies, none of which grants reading. See the note at the top.

do $$
declare
  w record;
begin
  for w in
    select * from (values
      -- the upload's tables: the Upload reports task, every dormitory
      ('tenants',           'tenants',   $r$is_csd() and has_task('upload')$r$),
      ('account_snapshots', 'snapshots', $r$is_csd() and has_task('upload')$r$),
      ('invoices',          'invoices',  $r$is_csd() and has_task('upload')$r$),
      ('giro_failures',     'giro',      $r$is_csd() and has_task('upload')$r$),
      ('contacts',          'contacts',  $r$is_csd() and has_task('upload')$r$),
      -- the month's work: the task, and a tenant in their dormitories
      ('calls',             'calls',
        $r$is_csd() and has_task('calls') and can_see_tenant_id(tenant_id)$r$),
      ('promises',          'promises',
        $r$is_csd() and (has_task('promises') or (source = 'call' and has_task('calls'))) and can_see_tenant_id(tenant_id)$r$),
      ('emails_sent',       'emails',
        $r$is_csd() and may_write_letter(template_id) and can_see_tenant_id(tenant_id)$r$),
      ('late_fees',         'late_fees',
        $r$is_csd() and has_task('late-fees') and can_see_tenant_id(tenant_id)$r$)
    ) as v(tbl, prefix, rule)
  loop
    execute format('drop policy if exists %I on %I', w.prefix || '_write', w.tbl);
    execute format('drop policy if exists %I on %I', w.prefix || '_insert', w.tbl);
    execute format('drop policy if exists %I on %I', w.prefix || '_update', w.tbl);
    execute format('drop policy if exists %I on %I', w.prefix || '_delete', w.tbl);

    execute format('create policy %I on %I for insert with check (%s)',
      w.prefix || '_insert', w.tbl, w.rule);
    execute format('create policy %I on %I for update using (%s) with check (%s)',
      w.prefix || '_update', w.tbl, w.rule, w.rule);
    execute format('create policy %I on %I for delete using (%s)',
      w.prefix || '_delete', w.tbl, w.rule);
  end loop;
end
$$;
