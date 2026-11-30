import { NextResponse } from "next/server";

import { identify } from "@/lib/api-auth";
import { can, type Role } from "@/lib/auth";
import {
  type Access,
  FULL_ACCESS,
  accessForRow,
  accessFromRow,
  accessForRole,
  cleanAccess,
  describeDorms,
  describeTasks,
  isRestrictable,
} from "@/lib/access";
import { ROLE_FROM_DB, ROLE_TO_DB } from "@/lib/roles";
import { serverSupabase } from "@/lib/supabase-server";

/**
 * Who can sign in, and as what.
 *
 * The Users screen listed a made-up team kept in the code, and its add,
 * remove and role controls changed nothing outside the browser. This reads
 * and changes the real logins.
 *
 * Three rules, checked here rather than trusted to the screen:
 *   - only a super admin creates, changes or switches off a super admin;
 *   - nobody changes their own role or switches themselves off, so the last
 *     person able to manage logins cannot lock everyone out;
 *   - a login is switched off, never deleted, because calls, letters and fees
 *     carry who did them and that record must stay readable.
 *
 * And, since 0029, which dormitories and tasks each login has: narrower than
 * the role, never wider, and never for an administrator. See lib/access.ts.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const ROLES: Role[] = ["super-admin", "admin", "CSD", "RM", "Management"];
/* About a hundred years: Supabase's way of saying "switched off". */
const OFF = "876000h";

async function gate(request: Request) {
  const who = await identify(request);
  if (!who.ok) {
    return { error: NextResponse.json({ ok: false, error: who.error }, { status: who.status }) } as const;
  }
  if (!can(who.caller.role, "manage-users")) {
    return {
      error: NextResponse.json(
        { ok: false, error: "Only an admin or super admin can manage logins." },
        { status: 403 },
      ),
    } as const;
  }
  let db;
  try {
    db = serverSupabase();
  } catch (e) {
    return { error: NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 }) } as const;
  }
  return { who: who.caller, db } as const;
}

const bad = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status });

/*
 * The two 0029 columns, and what to say when a database does not have them.
 *
 * Reading logins must not break on a database without them - that would take
 * the whole screen down for a migration not yet run - so GET asks again
 * without. Saving access to such a database cannot work, and says why.
 */
const COLUMNS = "id,full_name,role,rm_key,created_at,dorms,tasks";
const COLUMNS_BEFORE_0029 = "id,full_name,role,rm_key,created_at";
const lacks0029 = (e: { message?: string } | null) =>
  Boolean(e && /dorms|tasks/.test(e.message ?? "") && /column|schema cache/i.test(e.message ?? ""));
const NEEDS_0029 =
  "This database does not have 0029_user_access.sql applied yet, so dormitories and tasks cannot be saved.";

/** "JPD1 and BSD · First reminder, Calls", for the audit trail. */
const said = (a: Access) => `${describeDorms(a)} · ${describeTasks(a)}`;

export async function GET(request: Request) {
  const g = await gate(request);
  if ("error" in g) return g.error;
  const { db, who } = g;

  let profiles = await db.from("profiles").select(COLUMNS);
  /* Whether this database can hold dormitories and tasks, for the screen. */
  let accessStored = true;
  if (lacks0029(profiles.error)) {
    profiles = await db.from("profiles").select(COLUMNS_BEFORE_0029);
    accessStored = false;
  }
  if (profiles.error) {
    return NextResponse.json(
      { ok: false, error: "Could not read the logins.", detail: profiles.error.message },
      { status: 502 },
    );
  }

  /* Addresses, sign-ins and whether the login is on live on the auth record. */
  const accounts = new Map<string, { email: string | null; lastSignIn: string | null; off: boolean }>();
  for (let page = 1; page <= 10; page += 1) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (error) break;
    for (const u of data.users) {
      const banned = (u as { banned_until?: string | null }).banned_until;
      accounts.set(u.id, {
        email: u.email ?? null,
        lastSignIn: u.last_sign_in_at ?? null,
        off: Boolean(banned && new Date(banned).getTime() > Date.now()),
      });
    }
    if (data.users.length < 200) break;
  }

  const users = ((profiles.data ?? []) as unknown as Record<string, unknown>[])
    .map((p) => ({
      id: p.id as string,
      name: (p.full_name as string | null) ?? "",
      role: ROLE_FROM_DB[p.role as string] ?? null,
      manager: (p.rm_key as string | null) ?? null,
      /* As stored, and for an administrator always everything. */
      access: isRestrictable(ROLE_FROM_DB[p.role as string] ?? null) ? accessFromRow(p) : FULL_ACCESS,
      email: accounts.get(p.id as string)?.email ?? null,
      lastSignIn: accounts.get(p.id as string)?.lastSignIn ?? null,
      off: accounts.get(p.id as string)?.off ?? false,
      you: p.id === who.userId,
    }))
    .sort((a, b) => Number(a.off) - Number(b.off) || a.name.localeCompare(b.name));

  return NextResponse.json({ ok: true, users, mayGrantSuperAdmin: who.role === "super-admin", accessStored });
}

/** Add a login: name, email, role, a manager's book for an RM, and a first password. */
export async function POST(request: Request) {
  const g = await gate(request);
  if ("error" in g) return g.error;
  const { db, who } = g;

  let body: { name?: unknown; email?: unknown; role?: unknown; manager?: unknown; password?: unknown; access?: unknown };
  try {
    body = await request.json();
  } catch {
    return bad("The request was not JSON.");
  }
  const name = String(body.name ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase();
  const role = body.role as Role;
  const manager = String(body.manager ?? "").trim() || null;
  const password = String(body.password ?? "");

  if (!name) return bad("Give the person's name.");
  if (!EMAIL.test(email)) return bad("That is not an email address.");
  if (!ROLES.includes(role)) return bad("Choose a role.");
  if (role === "super-admin" && who.role !== "super-admin") return bad("Only a super admin can create a super admin.", 403);
  if (role === "RM" && !manager) return bad("A relationship manager needs the manager name the report uses.");
  if (password.length < 10) return bad("The first password must be at least 10 characters.");
  /* Checked before the login exists, so a refused choice creates nothing. */
  const access = cleanAccess(body.access ?? null, role);
  if (!access.ok) return bad(access.error);
  const narrowed = access.access.dorms !== null || access.access.tasks !== null;

  const made = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: name },
  });
  if (made.error || !made.data.user) {
    const taken = /already|registered|exists/i.test(made.error?.message ?? "");
    return bad(taken ? "Somebody already has a login with that address." : made.error?.message ?? "Could not create the login.", taken ? 409 : 502);
  }

  /* The sign-up trigger made a CSD profile; this sets what was asked for.
     The 0029 columns go only when something was narrowed, so a database
     without them can still create an ordinary login. */
  const set = await db.from("profiles").upsert({
    id: made.data.user.id,
    full_name: name,
    role: ROLE_TO_DB[role],
    rm_key: role === "RM" ? manager : null,
    ...(narrowed ? accessForRow(access.access) : {}),
  });
  if (set.error) {
    await db.auth.admin.deleteUser(made.data.user.id);
    return bad(lacks0029(set.error) ? NEEDS_0029 : `The login was not created: ${set.error.message}`, 502);
  }
  await db.from("audit_log").insert({
    actor: who.userId,
    actor_name: who.email ?? who.role,
    action: "user.create",
    subject:
      `${name} (${email}) as ${role}${role === "RM" ? ` for ${manager}` : ""}` +
      (narrowed ? `; ${said(access.access)}` : ""),
    meta: { id: made.data.user.id, role, manager, access: access.access },
  });
  return NextResponse.json({ ok: true, id: made.data.user.id });
}

/** Change a login's name, role or manager, switch it off and on, or set a new password. */
export async function PATCH(request: Request) {
  const g = await gate(request);
  if ("error" in g) return g.error;
  const { db, who } = g;

  let body: {
    id?: unknown;
    name?: unknown;
    role?: unknown;
    manager?: unknown;
    off?: unknown;
    password?: unknown;
    access?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return bad("The request was not JSON.");
  }
  const id = String(body.id ?? "");
  let current = await db.from("profiles").select("id,full_name,role,rm_key,dorms,tasks").eq("id", id).maybeSingle();
  const accessStored = !lacks0029(current.error);
  if (!accessStored) current = await db.from("profiles").select("id,full_name,role,rm_key").eq("id", id).maybeSingle();
  if (current.error || !current.data) return bad("There is no such login.", 404);
  const row = current.data as unknown as Record<string, unknown>;
  const theirRole = ROLE_FROM_DB[row.role as string];
  const theirAccess = accessFromRow(row);

  if (theirRole === "super-admin" && who.role !== "super-admin") {
    return bad("Only a super admin can change a super admin.", 403);
  }

  /*
   * A new password, set by an administrator (25 October). The sign-in page
   * tells somebody who has forgotten theirs to ask an administrator, and until
   * now there was nothing an administrator could press. The limits above
   * apply: an admin cannot reset a super admin's password. Nothing is emailed;
   * the administrator gives it to the person, as with the first password.
   */
  if (body.password !== undefined) {
    const password = String(body.password ?? "");
    if (password.length < 10) return bad("The new password must be at least 10 characters.");
    const r = await db.auth.admin.updateUserById(id, { password });
    if (r.error) return bad(r.error.message, 502);
    await db.from("audit_log").insert({
      actor: who.userId,
      actor_name: who.email ?? who.role,
      action: "user.password",
      subject: row.full_name as string,
      meta: { id },
    });
    return NextResponse.json({ ok: true });
  }

  /*
   * Which dormitories and tasks (0029). Its own request, like a password, so
   * changing somebody's access never touches their role by accident, and
   * refused for an administrator rather than stored and ignored: a setting
   * that does nothing should not look as though it has been made.
   */
  if (body.access !== undefined) {
    if (!accessStored) return bad(NEEDS_0029, 409);
    if (!isRestrictable(theirRole)) {
      return bad("Administrators always see every dormitory and every task, so there is nothing to narrow.");
    }
    if (id === who.userId) return bad("You cannot change your own dormitories or tasks.", 403);
    const access = cleanAccess(body.access, theirRole!);
    if (!access.ok) return bad(access.error);
    const r = await db.from("profiles").update(accessForRow(access.access)).eq("id", id);
    if (r.error) return bad(r.error.message, 502);
    await db.from("audit_log").insert({
      actor: who.userId,
      actor_name: who.email ?? who.role,
      action: "user.access",
      subject: `${row.full_name as string}: ${said(access.access)}`,
      meta: { id, before: theirAccess, after: access.access },
    });
    return NextResponse.json({ ok: true, access: access.access });
  }

  if (typeof body.off === "boolean") {
    if (id === who.userId) return bad("You cannot switch off your own login.", 403);
    const r = await db.auth.admin.updateUserById(id, { ban_duration: body.off ? OFF : "none" });
    if (r.error) return bad(r.error.message, 502);
    await db.from("audit_log").insert({
      actor: who.userId,
      actor_name: who.email ?? who.role,
      action: body.off ? "user.off" : "user.on",
      subject: row.full_name as string,
      meta: { id },
    });
    return NextResponse.json({ ok: true });
  }

  const role = (body.role as Role | undefined) ?? theirRole;
  if (!ROLES.includes(role)) return bad("Choose a role.");
  if (id === who.userId && role !== theirRole) return bad("You cannot change your own role.", 403);
  if (role === "super-admin" && who.role !== "super-admin") return bad("Only a super admin can make a super admin.", 403);
  const manager =
    body.manager === undefined ? (row.rm_key as string | null) : String(body.manager ?? "").trim() || null;
  if (role === "RM" && !manager) return bad("A relationship manager needs the manager name the report uses.");
  const name = body.name === undefined ? (row.full_name as string) : String(body.name).trim();
  if (!name) return bad("Give the person's name.");

  /*
   * A new role keeps the dormitories and drops the tasks it cannot do, so the
   * screen shows what is stored; an administrator is never narrowed, so both
   * are cleared. Only written when the database has the columns and something
   * changes, so an ordinary role change works on a database without 0029.
   */
  const kept = accessForRole(theirAccess, role);
  const accessChanged = accessStored && JSON.stringify(kept) !== JSON.stringify(theirAccess);
  const r = await db
    .from("profiles")
    .update({
      full_name: name,
      role: ROLE_TO_DB[role],
      rm_key: role === "RM" ? manager : null,
      ...(accessChanged ? accessForRow(kept) : {}),
    })
    .eq("id", id);
  if (r.error) return bad(r.error.message, 502);
  await db.from("audit_log").insert({
    actor: who.userId,
    actor_name: who.email ?? who.role,
    action: "user.change",
    subject: `${name} as ${role}${role === "RM" ? ` for ${manager}` : ""}`,
    meta: { id, role, manager },
  });
  return NextResponse.json({ ok: true });
}
