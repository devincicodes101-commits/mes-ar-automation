/**
 * Row level security after 0029, on a real Postgres engine.
 *
 *   npm run test:access:db
 *
 * Applies every migration in supabase/migrations to a throwaway in-memory
 * database (PGlite: Postgres compiled to WebAssembly, no server, no network,
 * nothing of MES's touched), with a stub of Supabase's auth schema. Then seeds
 * two dormitories' worth of tenants and their activity, signs in as each kind
 * of login and asks what it can read and write.
 *
 * PGlite is not a dependency of the app, so this is not part of the build. To
 * run it once:
 *
 *   npm install --no-save @electric-sql/pglite@0.2
 *   npm run test:access:db
 *
 * It also proves the migrations still apply in order from nothing, and that
 * 0029 can be run twice.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let PGlite;
try {
  ({ PGlite } = await import(process.env.PGLITE_PATH ?? "@electric-sql/pglite"));
} catch {
  console.log(
    "PGlite is not installed, so the database checks cannot run.\n" +
      "  npm install --no-save @electric-sql/pglite@0.2\n" +
      "then run this again.",
  );
  process.exit(2);
}

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(ROOT, "supabase", "migrations");

/* What Supabase provides and a bare Postgres does not: the three roles the
   grants name, and auth.uid() reading the signed-in user from a setting. */
const BOOTSTRAP = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to authenticated, anon, service_role;
grant execute on function auth.uid() to authenticated, anon, service_role;
`;

const db = new PGlite();
await db.exec(BOOTSTRAP);
for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
  /* gen_random_uuid is built in since Postgres 13; nothing else from pgcrypto
     is used, and PGlite does not ship it. */
  const sql = readFileSync(path.join(dir, f), "utf8").replace(/create extension if not exists "pgcrypto";/, "");
  try {
    await db.exec(sql);
  } catch (e) {
    console.log(`  FAIL  ${f} does not apply: ${e.message}`);
    process.exit(1);
  }
}
/* Twice, as migrate.mjs never would, to prove 0029 can be re-run safely. */
await db.exec(readFileSync(path.join(dir, "0029_user_access.sql"), "utf8"));
console.log("  PASS  every migration applies in order, and 0029 runs twice");

let failures = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${ok ? "" : `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`}`);
};

const outcome = (await db.query(`select enum_range(null::call_outcome)::text[] as v`)).rows[0].v[0];

/* ------------------------------------------------------------------ seed */
await db.exec(`
  insert into managers (key, name) values ('2611 Ray Ang', 'Ray Ang') on conflict do nothing;
  insert into tenants (id, customer_code, company_name, property_code, rm_key, first_seen, last_seen) values
    ('test-a-jpd1', 'TA', 'Alpha', 'JPD1', '2611 Ray Ang', '2026-10-01', '2026-10-30'),
    ('test-b-jpd1', 'TB', 'Bravo', 'JPD1', null,           '2026-10-01', '2026-10-30'),
    ('test-c-bsd',  'TC', 'Charlie', 'BSD', '2611 Ray Ang', '2026-10-01', '2026-10-30'),
    ('test-d-bsd',  'TD', 'Delta', 'BSD',  null,           '2026-10-01', '2026-10-30');
  insert into calls (tenant_id, period, outcome) values
    ('test-a-jpd1', '2026-11-01', '${outcome}'), ('test-c-bsd', '2026-11-01', '${outcome}');
  insert into promises (tenant_id, amount, promised_for) values
    ('test-a-jpd1', 100, '2026-12-01'), ('test-d-bsd', 100, '2026-12-01');
  insert into late_fees (tenant_id, period, basis, rule_value, amount) values
    ('test-b-jpd1', '2026-11-01', 'flat', 100, 100), ('test-d-bsd', '2026-11-01', 'flat', 100, 100);
  insert into emails_sent (tenant_id, template_id, template_name, subject, recipients) values
    ('test-a-jpd1', 'reminder-7th', 'First reminder', 's', array['a@x.sg']),
    ('test-c-bsd',  'final-21st',   'Final notice',  's', array['c@x.sg']);
  insert into contacts (customer_code, company_name, email) values
    ('TA', 'Alpha', 'a@x.sg'), ('TC', 'Charlie', 'c@x.sg');
`);

/* ---------------------------------------------------------------- logins */
const people = {
  csdAll:   { id: "00000000-0000-0000-0000-000000000001", role: "csd",        dorms: null,     tasks: null },
  csdJpd1:  { id: "00000000-0000-0000-0000-000000000002", role: "csd",        dorms: ["JPD1"], tasks: ["first-reminder", "calls"] },
  csdBsdFinal: { id: "00000000-0000-0000-0000-000000000003", role: "csd",     dorms: ["BSD"],  tasks: ["final-notice"] },
  rmBsd:    { id: "00000000-0000-0000-0000-000000000004", role: "rm",         dorms: ["BSD"],  tasks: null, rm: "2611 Ray Ang" },
  admin:    { id: "00000000-0000-0000-0000-000000000005", role: "admin",      dorms: ["JPD1"], tasks: [] },
  mgmtJpd1: { id: "00000000-0000-0000-0000-000000000006", role: "management", dorms: ["JPD1"], tasks: null },
  csdView:  { id: "00000000-0000-0000-0000-000000000007", role: "csd",        dorms: null,     tasks: [] },
};
for (const [name, p] of Object.entries(people)) {
  await db.query(`insert into auth.users (id, email) values ($1, $2)`, [p.id, `${name}@x.sg`]);
  await db.query(
    `insert into profiles (id, full_name, role, rm_key, dorms, tasks) values ($1, $2, $3, $4, $5, $6)
     on conflict (id) do update set role = excluded.role, rm_key = excluded.rm_key, dorms = excluded.dorms, tasks = excluded.tasks`,
    [p.id, name, p.role, p.rm ?? null, p.dorms, p.tasks],
  );
}

/** Runs `sql` as this login, in a transaction rolled back afterwards. */
async function as(person, sql, params = []) {
  await db.exec("begin");
  try {
    await db.exec(`set local role authenticated; select set_config('request.jwt.claim.sub', '${person.id}', true);`);
    const r = await db.query(sql, params);
    return { ok: true, rows: r.rows, affected: r.affectedRows ?? 0 };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    await db.exec("rollback");
  }
}
const ids = async (person, table, col = "tenant_id") =>
  ((await as(person, `select ${col} as k from ${table} where ${col} like 'test-%' or ${col} in ('TA','TB','TC','TD') order by 1`)).rows ?? []).map((r) => r.k);
const canInsert = async (person, sql) => (await as(person, sql)).ok;

/* ----------------------------------------------------------------- reads */
console.log("\nReading\n");
check("CSD with no narrowing sees every test tenant", await ids(people.csdAll, "tenants", "id"),
  ["test-a-jpd1", "test-b-jpd1", "test-c-bsd", "test-d-bsd"]);
check("CSD given JPD1 sees only JPD1's tenants", await ids(people.csdJpd1, "tenants", "id"), ["test-a-jpd1", "test-b-jpd1"]);
check("and only their calls", await ids(people.csdJpd1, "calls"), ["test-a-jpd1"]);
check("and only their promises", await ids(people.csdJpd1, "promises"), ["test-a-jpd1"]);
check("and only their fees", await ids(people.csdJpd1, "late_fees"), ["test-b-jpd1"]);
check("and only their letters", await ids(people.csdJpd1, "emails_sent"), ["test-a-jpd1"]);
check("and only their tenants' addresses", await ids(people.csdJpd1, "contacts", "customer_code"), ["TA"]);
check("CSD given BSD sees only BSD's tenants", await ids(people.csdBsdFinal, "tenants", "id"), ["test-c-bsd", "test-d-bsd"]);
check("an RM given BSD sees only their own tenant in BSD", await ids(people.rmBsd, "tenants", "id"), ["test-c-bsd"]);
check("and only that tenant's calls", await ids(people.rmBsd, "calls"), ["test-c-bsd"]);
check("an RM still reads no letters (0024)", await ids(people.rmBsd, "emails_sent"), []);
check("an admin is never narrowed, whatever is stored", await ids(people.admin, "tenants", "id"),
  ["test-a-jpd1", "test-b-jpd1", "test-c-bsd", "test-d-bsd"]);
check("Management given JPD1 sees JPD1 only", await ids(people.mgmtJpd1, "tenants", "id"), ["test-a-jpd1", "test-b-jpd1"]);
check("Management still reads no addresses (0024)", await ids(people.mgmtJpd1, "contacts", "customer_code"), []);
check("a view-only CSD still sees every tenant", (await ids(people.csdView, "tenants", "id")).length, 4);

/* ---------------------------------------------------------------- writes */
console.log("\nWriting\n");
const call = (t) => `insert into calls (tenant_id, period, outcome) values ('${t}', '2026-11-01', '${outcome}')`;
check("CSD given calls may log a call in their dormitory", await canInsert(people.csdJpd1, call("test-b-jpd1")), true);
check("but not in a dormitory they were not given", await canInsert(people.csdJpd1, call("test-c-bsd")), false);
check("CSD given only the final notice may not log a call", await canInsert(people.csdBsdFinal, call("test-c-bsd")), false);
check("a view-only CSD may not log a call", await canInsert(people.csdView, call("test-a-jpd1")), false);
check("CSD with no narrowing may log a call anywhere", await canInsert(people.csdAll, call("test-d-bsd")), true);

const letter = (t, template) =>
  `insert into emails_sent (tenant_id, template_id, template_name, subject, recipients) values ('${t}', '${template}', 'x', 's', array['x@x.sg'])`;
check("given the first reminder: may record one", await canInsert(people.csdJpd1, letter("test-a-jpd1", "reminder-7th")), true);
check("but not a final notice", await canInsert(people.csdJpd1, letter("test-a-jpd1", "final-21st")), false);
check("given the final notice: may record one in BSD", await canInsert(people.csdBsdFinal, letter("test-d-bsd", "final-21st")), true);
check("but not a first reminder", await canInsert(people.csdBsdFinal, letter("test-d-bsd", "reminder-7th")), false);
check("nor a final notice outside BSD", await canInsert(people.csdBsdFinal, letter("test-a-jpd1", "final-21st")), false);

const promise = (t, source) => `insert into promises (tenant_id, amount, promised_for, source) values ('${t}', 50, '2026-12-01', '${source}')`;
check("given calls: may record the promise a call made", await canInsert(people.csdJpd1, promise("test-a-jpd1", "call")), true);
check("but not one from an email reply", await canInsert(people.csdJpd1, promise("test-a-jpd1", "email")), false);

const fee = (t) => `insert into late_fees (tenant_id, period, basis, rule_value, amount) values ('${t}', '2026-12-01', 'flat', 100, 100)`;
check("not given late fees: may not raise one", await canInsert(people.csdJpd1, fee("test-a-jpd1")), false);
check("CSD with no narrowing may raise one", await canInsert(people.csdAll, fee("test-a-jpd1")), true);

const tenant = `insert into tenants (id, customer_code, company_name, property_code, first_seen, last_seen) values ('test-z', 'TZ', 'Zulu', 'LEO', '2026-11-01', '2026-11-01')`;
check("not given Upload: may not write a tenant", await canInsert(people.csdJpd1, tenant), false);
check("CSD with no narrowing may", await canInsert(people.csdAll, tenant), true);
check("an RM still may not write anything (0005)", await canInsert(people.rmBsd, call("test-c-bsd")), false);
check("an admin may write anywhere, whatever is stored", await canInsert(people.admin, fee("test-c-bsd")), true);

/* ------------------------------------------------------------ the columns */
console.log("\nThe columns\n");
const bad = async (sql) => {
  try { await db.query(sql); return true; } catch { return false; }
};
check("an empty dormitory list is refused",
  await bad(`update profiles set dorms = '{}' where id = '${people.csdAll.id}'`), false);
check("a task the system does not know is refused",
  await bad(`update profiles set tasks = '{fly}' where id = '${people.csdAll.id}'`), false);
check("nobody may change their own dormitories with their own session",
  (await as(people.csdJpd1, `update profiles set dorms = null where id = '${people.csdJpd1.id}'`)).affected, 0);

console.log(failures === 0 ? "\nALL CHECKS PASS" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
