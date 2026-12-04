/**
 * What one person may do, on top of what their role allows.
 *
 * ---------------------------------------------------------------------------
 * Why this exists
 *
 * MES share the collections work between several officers (November). The
 * role says what kind of work somebody does; an administrator now also decides,
 * for each login:
 *
 *   - which dormitories they see and work on: User A handles JPD1 and JPD2
 *     only;
 *   - which tasks they may do: User A sends the first reminder, User B sends
 *     the final notice and makes the calls.
 *
 * Both only ever narrow. A role is the ceiling and this is a ceiling under
 * it: nobody can be given a task their role does not allow, so a relationship
 * manager cannot be handed Upload by ticking a box.
 *
 * ---------------------------------------------------------------------------
 * Null means "everything"
 *
 * A login nobody has narrowed has `dorms: null` and `tasks: null`, and works
 * exactly as before. That is every login that existed before this, so
 * switching it on changes nothing until an administrator chooses to.
 *
 * Administrators are never narrowed. An admin manages logins and settings for
 * every dormitory, and a super admin is the one person who can always put
 * things right, so whatever is stored against either is ignored.
 *
 * ---------------------------------------------------------------------------
 * Where it is enforced
 *
 * Three times, like the roles: the screens (session.tsx), the API routes
 * (api-auth.ts, scope-server.ts) and the database (0029_user_access.sql). The
 * 12pm run is not a person and is not narrowed: it still sends every
 * reminder that falls due. These settings decide who may act by hand.
 *
 * No "use client" and no "server-only" here, for the reason roles.ts gives:
 * a module both sides import must carry neither directive.
 */

import {
  ROLE_CAPABILITIES,
  ROUTE_CAPABILITY,
  isPublicRoute,
  type Capability,
  type Role,
} from "./auth.ts";

/* ------------------------------------------------------------- dormitories */

/** MES's four dormitories, in the order their own reports list them. */
export const DORMITORIES: readonly { code: string; name: string }[] = [
  { code: "JPD1", name: "Jurong Penjuru Dormitory 1" },
  { code: "JPD2", name: "Jurong Penjuru Dormitory 2" },
  { code: "BSD", name: "Blue Stars Dormitory" },
  { code: "LEO", name: "The Leo" },
];

/** A dormitory's name, or its code for one this list does not know. */
export function dormName(code: string): string {
  return DORMITORIES.find((d) => d.code === code)?.name ?? code;
}

/* ------------------------------------------------------------------- tasks */

/**
 * The parts of the month an administrator can hand to somebody.
 *
 * Named for the work, as the officers would say it, rather than for the
 * capabilities underneath. The first and final reminder are separate because
 * that is the split MES asked for.
 */
export type Task =
  | "upload"
  | "first-reminder"
  | "final-notice"
  | "calls"
  | "promises"
  | "late-fees"
  | "reports";

export const TASKS: readonly Task[] = [
  "upload",
  "first-reminder",
  "final-notice",
  "calls",
  "promises",
  "late-fees",
  "reports",
];

export const TASK_LABEL: Record<Task, string> = {
  upload: "Upload reports",
  "first-reminder": "First reminder",
  "final-notice": "Final notice",
  calls: "Calls",
  promises: "Payment promises",
  "late-fees": "Late payment fees",
  reports: "Reports & export",
};

/** What ticking the box lets them do, for the screen that sets it. */
export const TASK_NOTE: Record<Task, string> = {
  upload: "Bring in the AR report and the contact list.",
  "first-reminder": "Send first reminders, by email or as a manual send.",
  "final-notice": "Send final notices (the second reminder), by email or as a manual send.",
  calls: "Log calls on the Call List.",
  promises: "Record promises to pay and send their confirmations.",
  "late-fees": "Raise the late payment fee.",
  reports: "Download and email reports, and the file for NetSuite.",
};

/**
 * Which capabilities each task covers.
 *
 * A capability no task names (seeing tenants, editing settings, managing
 * users, reading the log) is decided by the role alone. send-reminders is
 * named by both reminders: holding either lets somebody open Reminder Emails,
 * and which letters they may send there is asked letter by letter (see
 * maySendTemplate).
 */
export const TASK_CAPABILITIES: Record<Task, readonly Capability[]> = {
  upload: ["upload-reports"],
  "first-reminder": ["send-reminders"],
  "final-notice": ["send-reminders"],
  calls: ["log-calls"],
  promises: ["record-promises"],
  "late-fees": ["raise-late-fees"],
  reports: ["generate-reports", "email-reports"],
};

/* ------------------------------------------------------------------ access */

export interface Access {
  /** Dormitory codes they see. Null: every dormitory. */
  dorms: string[] | null;
  /** Tasks they may do. Null: every task their role allows. */
  tasks: Task[] | null;
}

export const FULL_ACCESS: Access = Object.freeze({ dorms: null, tasks: null }) as Access;

/** Administrators always see and do everything their role allows. */
export function isRestrictable(role: Role | null): boolean {
  return role === "CSD" || role === "RM" || role === "Management";
}

/** The access that applies, which for an administrator is all of it. */
export function effectiveAccess(role: Role | null, access: Access | null | undefined): Access {
  if (!role || !isRestrictable(role) || !access) return FULL_ACCESS;
  return { dorms: access.dorms ?? null, tasks: access.tasks ?? null };
}

const roleHas = (role: Role, c: Capability) => ROLE_CAPABILITIES[role].includes(c);

/** The tasks a role could ever be given, in the order the screen lists them. */
export function tasksForRole(role: Role | null): Task[] {
  if (!role) return [];
  return TASKS.filter((t) => TASK_CAPABILITIES[t].some((c) => roleHas(role, c)));
}

/** Whether this person may do this task: their role allows it and so do they. */
export function hasTask(role: Role | null, access: Access | null | undefined, task: Task): boolean {
  if (!role || !tasksForRole(role).includes(task)) return false;
  const a = effectiveAccess(role, access);
  return a.tasks === null || a.tasks.includes(task);
}

/**
 * The capability check every screen and route asks: the role's answer, then
 * narrowed by the tasks this person was given.
 */
export function allows(
  role: Role | null,
  access: Access | null | undefined,
  capability: Capability,
): boolean {
  if (!role || !roleHas(role, capability)) return false;
  const a = effectiveAccess(role, access);
  if (a.tasks === null) return true;
  const gating = TASKS.filter((t) => TASK_CAPABILITIES[t].includes(capability));
  if (gating.length === 0) return true;
  return gating.some((t) => a.tasks!.includes(t));
}

/** Whether this person sees tenants in this dormitory. */
export function seesDorm(
  role: Role | null,
  access: Access | null | undefined,
  property: string | null | undefined,
): boolean {
  const a = effectiveAccess(role, access);
  if (a.dorms === null) return true;
  return Boolean(property) && a.dorms.includes(String(property));
}

/** Whether anything about this person is narrower than their role. */
export function isNarrowedAccess(role: Role | null, access: Access | null | undefined): boolean {
  const a = effectiveAccess(role, access);
  return a.dorms !== null || a.tasks !== null;
}

/**
 * Whether this person may open a screen: canOpen() in auth.ts, with their
 * tasks applied. A login given only Calls does not see Reminder Emails in the
 * menu, and is sent back to the board if they type its address.
 */
export function mayOpen(role: Role | null, access: Access | null | undefined, pathname: string): boolean {
  if (isPublicRoute(pathname)) return true;
  if (!role) return false;
  const needed = ROUTE_CAPABILITY[pathname];
  return needed ? allows(role, access, needed) : true;
}

/* --------------------------------------------------------------- letters */

/**
 * The task a letter belongs to, from the template it was written from.
 *
 * The template ids are named for the 7th and the 21st, which they no longer
 * mean, but they are what every letter on record carries, so they are what
 * this reads. Null for anything that is not one of these three, such as the
 * 1FM note: that needs either reminder.
 */
export function taskForTemplate(templateId: string | null | undefined): Task | null {
  if (templateId === "reminder-7th") return "first-reminder";
  if (templateId === "final-21st") return "final-notice";
  if (templateId === "promise-confirmation") return "promises";
  return null;
}

/**
 * Whether this person may write this letter to a tenant.
 *
 * Writing to a tenant needs the role's sending permission in every case, so a
 * relationship manager who records a promise still cannot send its
 * confirmation. Then the task: a first reminder needs First reminder, a final
 * notice Final notice, a promise confirmation Payment promises, and anything
 * else either reminder.
 */
export function maySendTemplate(
  role: Role | null,
  access: Access | null | undefined,
  templateId: string | null | undefined,
): boolean {
  if (!role || !roleHas(role, "send-reminders")) return false;
  const task = taskForTemplate(templateId);
  if (task) return hasTask(role, access, task);
  return hasTask(role, access, "first-reminder") || hasTask(role, access, "final-notice");
}

/* ------------------------------------------------------------- validation */

const DORM_CODE = /^[A-Z0-9][A-Z0-9-]{0,19}$/;

export type CleanAccess = { ok: true; access: Access } | { ok: false; error: string };

/**
 * Anything sent or stored, as access that is safe to keep for this role.
 *
 * Used by the route that saves it and by the screen before it sends, so the
 * two agree on what is allowed. Refuses rather than repairs where the person
 * setting it would want to know: a task the role cannot do, a dormitory code
 * that is not one, or an empty dormitory list, which would be a login that
 * sees nothing and looks broken.
 */
export function cleanAccess(raw: unknown, role: Role): CleanAccess {
  if (!isRestrictable(role)) return { ok: true, access: FULL_ACCESS };
  const v = (raw && typeof raw === "object" ? raw : {}) as { dorms?: unknown; tasks?: unknown };

  let dorms: string[] | null = null;
  if (v.dorms !== null && v.dorms !== undefined) {
    if (!Array.isArray(v.dorms)) return { ok: false, error: "Send the dormitories as a list, or none for all of them." };
    dorms = Array.from(new Set(v.dorms.map((d) => String(d).trim().toUpperCase()).filter(Boolean)));
    const wrong = dorms.find((d) => !DORM_CODE.test(d));
    if (wrong) return { ok: false, error: `${wrong} is not a dormitory code.` };
    if (dorms.length === 0) {
      return { ok: false, error: "Choose at least one dormitory, or all of them." };
    }
  }

  let tasks: Task[] | null = null;
  if (v.tasks !== null && v.tasks !== undefined) {
    if (!Array.isArray(v.tasks)) return { ok: false, error: "Send the tasks as a list, or none for all of them." };
    const asked = Array.from(new Set(v.tasks.map(String)));
    const unknown = asked.find((t) => !(TASKS as readonly string[]).includes(t));
    if (unknown) return { ok: false, error: `${unknown} is not a task this system knows.` };
    const possible = tasksForRole(role);
    const beyond = asked.find((t) => !possible.includes(t as Task));
    if (beyond) {
      return { ok: false, error: `This role cannot be given ${TASK_LABEL[beyond as Task]}.` };
    }
    /* In the screen's order, so the same choice always reads the same. */
    tasks = TASKS.filter((t) => asked.includes(t));
  }

  return { ok: true, access: { dorms, tasks } };
}

/**
 * What a login keeps when its role changes.
 *
 * Tasks the new role cannot do are dropped rather than left to be ignored, so
 * what the screen shows is what is stored. Moving to an administrator clears
 * both, because an administrator is never narrowed.
 */
export function accessForRole(access: Access | null | undefined, role: Role): Access {
  if (!isRestrictable(role) || !access) return FULL_ACCESS;
  const possible = tasksForRole(role);
  return {
    dorms: access.dorms && access.dorms.length > 0 ? [...access.dorms] : null,
    tasks: access.tasks === null ? null : access.tasks.filter((t) => possible.includes(t)),
  };
}

/** Access as the database row holds it: two nullable text arrays. */
export function accessFromRow(row: { dorms?: unknown; tasks?: unknown } | null | undefined): Access {
  if (!row) return FULL_ACCESS;
  const list = (x: unknown) => (Array.isArray(x) ? x.map(String) : null);
  const dorms = list(row.dorms);
  const tasks = list(row.tasks)?.filter((t): t is Task => (TASKS as readonly string[]).includes(t)) ?? null;
  return { dorms: dorms && dorms.length > 0 ? dorms : null, tasks };
}

/** And back: the two columns as an update writes them. */
export function accessForRow(access: Access): { dorms: string[] | null; tasks: string[] | null } {
  return {
    dorms: access.dorms === null ? null : [...access.dorms],
    tasks: access.tasks === null ? null : [...access.tasks],
  };
}

/* ---------------------------------------------------------------- wording */

/** "JPD1 and BSD", or "All dormitories". */
export function describeDorms(access: Access): string {
  if (access.dorms === null) return "All dormitories";
  const list = access.dorms;
  return list.length <= 2 ? list.join(" and ") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/** "First reminder, Calls", "View only", or "Every task the role allows". */
export function describeTasks(access: Access): string {
  if (access.tasks === null) return "Every task the role allows";
  if (access.tasks.length === 0) return "View only";
  return access.tasks.map((t) => TASK_LABEL[t]).join(", ");
}
