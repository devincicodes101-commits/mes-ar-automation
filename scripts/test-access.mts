/**
 * Each login's dormitories and tasks (0029).
 *
 *   npm run test:access
 *
 * MES share the collections work between officers: an administrator decides,
 * for each login, which dormitories they see and which tasks they may do. The
 * rules are in src/lib/access.ts, the screens ask them through session.tsx,
 * and the API narrows what it sends and refuses what it should not write
 * through src/lib/scope-server.ts. This checks both, the second against a
 * stand-in for the database, so it needs no network and no credentials.
 *
 * The database's own copy of the rules, in 0029_user_access.sql, is checked
 * by scripts/test-access-rls.mjs on a real Postgres engine.
 */

import {
  FULL_ACCESS,
  TASKS,
  accessForRole,
  accessForRow,
  accessFromRow,
  allows,
  cleanAccess,
  describeDorms,
  describeTasks,
  effectiveAccess,
  hasTask,
  isNarrowedAccess,
  isRestrictable,
  mayOpen,
  maySendTemplate,
  seesDorm,
  taskForTemplate,
  tasksForRole,
  type Access,
} from "../src/lib/access.ts";
import { ROLES, can, canOpen, type Role } from "../src/lib/auth.ts";
import {
  isNarrowed,
  narrowAccounts,
  narrowReport,
  ownsTenant,
  ownsTenants,
  visibleTenantIds,
} from "../src/lib/scope-server.ts";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(
    `  ${ok ? "PASS" : "FAIL"}  ${name.slice(0, 72).padEnd(72)} ` +
      (ok ? "" : `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`),
  );
}
const section = (t: string) => console.log(`\n${t}\n`);

const A = (dorms: string[] | null, tasks: Access["tasks"]): Access => ({ dorms, tasks });

/* ====================================================== nothing changes */

section("A login nobody has narrowed works exactly as before");

for (const role of ROLES) {
  const same = (["view-all-tenants", "send-reminders", "upload-reports", "log-calls", "record-promises",
    "raise-late-fees", "generate-reports", "email-reports", "edit-settings", "manage-users"] as const)
    .every((c) => allows(role, FULL_ACCESS, c) === can(role, c));
  check(`${role}: every permission is the role's own`, same, true);
}
check("and with no access stored at all", allows("CSD", undefined, "send-reminders"), true);
check("every screen opens as it did",
      ["/upload", "/reminders", "/calls", "/late-fees", "/reports", "/settings", "/users"].every(
        (p) => ROLES.every((r) => mayOpen(r, FULL_ACCESS, p) === canOpen(r, p))), true);

/* ======================================================= what can be given */

section("A role is the ceiling");

check("CSD can be given every task", tasksForRole("CSD"), [...TASKS]);
check("a relationship manager only calls and promises", tasksForRole("RM"), ["calls", "promises"]);
check("Management only reports", tasksForRole("Management"), ["reports"]);
check("an RM cannot be given Upload", cleanAccess({ tasks: ["upload"] }, "RM").ok, false);
check("and is told so in words",
      (() => { const r = cleanAccess({ tasks: ["upload"] }, "RM"); return r.ok ? "" : r.error; })(),
      "This role cannot be given Upload reports.");
check("Management cannot be given the first reminder", cleanAccess({ tasks: ["first-reminder"] }, "Management").ok, false);
check("a task that does not exist is refused", cleanAccess({ tasks: ["fly"] }, "CSD").ok, false);
check("even a stored task the role lacks does nothing",
      hasTask("RM", A(null, ["upload", "calls"]), "upload"), false);

check("administrators are never narrowed", isRestrictable("admin") || isRestrictable("super-admin"), false);
check("whatever is stored against an admin is ignored",
      allows("admin", A(["JPD1"], []), "send-reminders") && seesDorm("admin", A(["JPD1"], []), "BSD"), true);
check("and saving access for one stores everything", cleanAccess({ dorms: ["JPD1"], tasks: [] }, "admin"),
      { ok: true, access: FULL_ACCESS });

/* =================================================================== tasks */

section("Tasks: User A sends the first reminder, User B the final notice and the calls");

const userA = A(null, ["first-reminder"]);
const userB = A(null, ["final-notice", "calls"]);

check("A may send a first reminder", maySendTemplate("CSD", userA, "reminder-7th"), true);
check("A may not send a final notice", maySendTemplate("CSD", userA, "final-21st"), false);
check("A may not log a call", allows("CSD", userA, "log-calls"), false);
check("A may open Reminder Emails", mayOpen("CSD", userA, "/reminders"), true);
check("but not the Call List", mayOpen("CSD", userA, "/calls"), false);
check("B may send a final notice", maySendTemplate("CSD", userB, "final-21st"), true);
check("B may not send a first reminder", maySendTemplate("CSD", userB, "reminder-7th"), false);
check("B may log a call and open the Call List",
      allows("CSD", userB, "log-calls") && mayOpen("CSD", userB, "/calls"), true);
check("neither may upload, raise a fee or open Reports",
      [userA, userB].every((u) => !allows("CSD", u, "upload-reports") && !allows("CSD", u, "raise-late-fees") &&
        !mayOpen("CSD", u, "/upload") && !mayOpen("CSD", u, "/late-fees") && !mayOpen("CSD", u, "/reports")), true);
check("tasks never touch what the role decides alone",
      allows("CSD", A(null, []), "view-tenant-emails") && allows("CSD", A(null, []), "read-audit-log"), true);
check("nor give a CSD officer the settings", allows("CSD", A(null, [...TASKS]), "edit-settings"), false);

check("an empty task list is view only: nothing to act with",
      ["send-reminders", "upload-reports", "log-calls", "record-promises", "raise-late-fees", "generate-reports"]
        .some((c) => allows("CSD", A(null, []), c as never)), false);
check("but the balances still open", mayOpen("CSD", A(null, []), "/"), true);

check("the first reminder's template is the first reminder", taskForTemplate("reminder-7th"), "first-reminder");
check("the final notice's is the final notice", taskForTemplate("final-21st"), "final-notice");
check("a promise confirmation is the promises task", taskForTemplate("promise-confirmation"), "promises");
check("given promises: may send its confirmation", maySendTemplate("CSD", A(null, ["promises"]), "promise-confirmation"), true);
check("but an RM, who may record promises, still may not write to a tenant",
      maySendTemplate("RM", A(null, ["promises"]), "promise-confirmation"), false);
check("any other letter needs either reminder",
      maySendTemplate("CSD", A(null, ["final-notice"]), "onefm") && !maySendTemplate("CSD", A(null, ["calls"]), "onefm"), true);
check("Reports & export covers downloading and emailing",
      allows("CSD", A(null, ["reports"]), "generate-reports") && allows("CSD", A(null, ["reports"]), "email-reports"), true);
check("Management given nothing cannot open Reports", mayOpen("Management", A(null, []), "/reports"), false);

/* ============================================================= dormitories */

section("Dormitories: User A handles JPD1 and JPD2 only");

const twoDorms = A(["JPD1", "JPD2"], null);
check("sees JPD1", seesDorm("CSD", twoDorms, "JPD1"), true);
check("sees JPD2", seesDorm("CSD", twoDorms, "JPD2"), true);
check("does not see BSD", seesDorm("CSD", twoDorms, "BSD"), false);
check("nor a tenant the parser could not place", seesDorm("CSD", twoDorms, ""), false);
check("all dormitories sees everything", seesDorm("CSD", FULL_ACCESS, "LEO"), true);
check("an empty dormitory list is refused, not stored",
      (() => { const r = cleanAccess({ dorms: [] }, "CSD"); return r.ok ? "" : r.error; })(),
      "Choose at least one dormitory, or all of them.");
check("codes are tidied", cleanAccess({ dorms: [" jpd1", "JPD1", "bsd"] }, "CSD"),
      { ok: true, access: { dorms: ["JPD1", "BSD"], tasks: null } });
check("a code that is not one is refused", cleanAccess({ dorms: ["JPD1; drop"] }, "CSD").ok, false);
check("tasks come back in the screen's order",
      cleanAccess({ tasks: ["calls", "upload"] }, "CSD"), { ok: true, access: { dorms: null, tasks: ["upload", "calls"] } });

/* ============================================================ role change */

section("Changing a login's role");

check("moving to RM keeps the dormitories and drops what an RM cannot do",
      accessForRole(A(["BSD"], ["first-reminder", "calls"]), "RM"), A(["BSD"], ["calls"]));
check("moving to admin clears both", accessForRole(A(["BSD"], ["calls"]), "admin"), FULL_ACCESS);
check("everything stays everything", accessForRole(FULL_ACCESS, "Management"), FULL_ACCESS);

/* ======================================================== stored and said */

section("As the database holds it, and as the screen says it");

check("two nulls are everything", accessFromRow({ dorms: null, tasks: null }), FULL_ACCESS);
check("a row from before 0029 is everything", accessFromRow({}), FULL_ACCESS);
check("an empty dormitory array reads as everything, never as nothing", accessFromRow({ dorms: [] }).dorms, null);
check("an unknown task in a row is dropped", accessFromRow({ tasks: ["calls", "fly"] }).tasks, ["calls"]);
check("and back again", accessForRow(A(["JPD1"], [])), { dorms: ["JPD1"], tasks: [] });
check("narrowed is narrowed", isNarrowedAccess("CSD", A(["JPD1"], null)), true);
check("an admin never is", isNarrowedAccess("admin", A(["JPD1"], [])), false);
check("two dormitories read as a pair", describeDorms(A(["JPD1", "JPD2"], null)), "JPD1 and JPD2");
check("three as a list", describeDorms(A(["JPD1", "JPD2", "BSD"], null)), "JPD1, JPD2 and BSD");
check("tasks by name", describeTasks(A(null, ["first-reminder", "calls"])), "First reminder, Calls");
check("none as view only", describeTasks(A(null, [])), "View only");
check("effective access for no role is everything, and allows nothing",
      `${JSON.stringify(effectiveAccess(null, A(["JPD1"], [])))}/${allows(null, FULL_ACCESS, "log-calls")}`,
      `${JSON.stringify(FULL_ACCESS)}/false`);

/* =========================================================== the server side */

section("What the API hands over, and what it lets through");

type Row = { id: string; rm_key: string | null; property_code: string };
/** A stand-in for the few supabase-js calls scope-server.ts makes. */
function fakeDb(rows: Row[]) {
  let reads = 0;
  const db = {
    get reads() {
      return reads;
    },
    from(_table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let range: [number, number] | null = null;
      let single = false;
      const q = {
        select: () => q,
        order: () => q,
        eq: (col: keyof Row, v: unknown) => (filters.push((r) => r[col] === v), q),
        in: (col: keyof Row, vs: unknown[]) => (filters.push((r) => vs.includes(r[col])), q),
        range: (a: number, b: number) => ((range = [a, b]), q),
        maybeSingle: () => ((single = true), q),
        then(resolve: (v: unknown) => void) {
          reads += 1;
          let out = rows.filter((r) => filters.every((f) => f(r)));
          /* PostgREST's thousand-row ceiling, which it does not announce. */
          out = range ? out.slice(range[0], range[1] + 1) : out.slice(0, 1000);
          resolve({ data: single ? out[0] ?? null : out, error: null });
        },
      };
      return q;
    },
  };
  return db;
}
const caller = (role: Role, access: Access, rmKey: string | null = null) =>
  ({ userId: "u", email: null, role, rmKey, access: effectiveAccess(role, access) }) as never;

const tenants: Row[] = [
  { id: "a-jpd1", rm_key: "ray", property_code: "JPD1" },
  { id: "b-jpd1", rm_key: null, property_code: "JPD1" },
  { id: "c-bsd", rm_key: "ray", property_code: "BSD" },
  { id: "d-bsd", rm_key: "harry", property_code: "BSD" },
];
const db = fakeDb(tenants) as never;

const csdAll = caller("CSD", FULL_ACCESS);
const csdJpd1 = caller("CSD", A(["JPD1"], null));
const rayBsd = caller("RM", A(["BSD"], null), "ray");
const ray = caller("RM", FULL_ACCESS, "ray");

check("an officer with every dormitory is not narrowed", isNarrowed(csdAll), false);
check("an officer given JPD1 is", isNarrowed(csdJpd1), true);
check("an admin with dormitories stored is not",
      isNarrowed(caller("admin", A(["JPD1"], null))), false);

const ids = async (c: never) => {
  const r = await visibleTenantIds(db, c);
  return r.ok ? (r.ids === null ? null : Array.from(r.ids).sort()) : r.error;
};
check("everybody's tenants for an officer with every dormitory", await ids(csdAll), null);
check("JPD1's tenants for an officer given JPD1", await ids(csdJpd1), ["a-jpd1", "b-jpd1"]);
check("a manager's own tenants, in every dormitory", await ids(ray), ["a-jpd1", "c-bsd"]);
check("a manager given BSD: their own tenants in BSD only", await ids(rayBsd), ["c-bsd"]);
check("a manager with no book sees nothing", await ids(caller("RM", A(["BSD"], null), null)), []);

/* A dormitory can outgrow one page. */
const big: Row[] = Array.from({ length: 2500 }, (_, i) => ({ id: `t${String(i).padStart(4, "0")}`, rm_key: null, property_code: "BSD" }));
const bigDb = fakeDb(big);
const bigIds = await visibleTenantIds(bigDb as never, caller("CSD", A(["BSD"], null)));
check("2,500 tenants in one dormitory are all found, past the thousand-row page",
      bigIds.ok ? bigIds.ids?.size : -1, 2500);
check("in three reads, not one", bigDb.reads, 3);

const report = {
  accounts: [
    { id: "a-jpd1", customerCode: "A", property: "JPD1", rm: "ray" },
    { id: "b-jpd1", customerCode: "B", property: "JPD1" },
    { id: "c-bsd", customerCode: "C", property: "BSD", rm: "ray" },
  ] as never[],
  invoices: [
    { customerCode: "A", property: "JPD1", companyName: "Alpha" },
    { customerCode: "C", property: "BSD", companyName: "Charlie" },
  ],
};
const narrowed = narrowReport(report, csdJpd1);
check("the report an officer given JPD1 is sent: JPD1's tenants",
      (narrowed.accounts as { id: string }[]).map((a) => a.id), ["a-jpd1", "b-jpd1"]);
check("and JPD1's invoice lines", narrowed.invoices.map((i) => i.customerCode), ["A"]);
check("a manager given BSD is sent their BSD tenant only",
      (narrowReport(report, rayBsd).accounts as { id: string }[]).map((a) => a.id), ["c-bsd"]);
check("everybody else gets the report untouched", narrowReport(report, csdAll) === report, true);
check("What Changed is narrowed the same way",
      narrowAccounts(report.accounts as { property: string; rm?: string }[] as never[], csdJpd1).length, 2);

check("an officer given JPD1 may write about a JPD1 tenant", (await ownsTenant(db, csdJpd1, "a-jpd1")).ok, true);
check("not about a BSD tenant", (await ownsTenant(db, csdJpd1, "c-bsd")).ok, false);
check("and a tenant that does not exist gets the same answer",
      JSON.stringify(await ownsTenant(db, csdJpd1, "nope")) === JSON.stringify(await ownsTenant(db, csdJpd1, "c-bsd")), true);
check("a manager given BSD may not write about their own JPD1 tenant", (await ownsTenant(db, rayBsd, "a-jpd1")).ok, false);
check("a batch inside their dormitory goes", (await ownsTenants(db, csdJpd1, ["a-jpd1", "b-jpd1"])).ok, true);
check("a batch with one tenant outside is refused whole",
      await ownsTenants(db, csdJpd1, ["a-jpd1", "c-bsd"]),
      { ok: false, error: "One of these clients is not on your list, so nothing was sent." });
check("an officer with every dormitory is never asked", (await ownsTenants(db, csdAll, ["anything"])).ok, true);

console.log(failures === 0 ? "\nALL CHECKS PASS" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
