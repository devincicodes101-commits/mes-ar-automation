import "server-only";

import { serverSupabase } from "./supabase-server";
import type { Capability, Role } from "./auth";
import { ROLE_FROM_DB } from "./roles";
import {
  type Access,
  type Task,
  accessFromRow,
  allows,
  effectiveAccess,
  hasTask,
  maySendTemplate,
} from "./access";

/**
 * Who is asking an API route.
 *
 * The routes hold the service role key, which bypasses every policy in
 * 0002_security.sql. Without this, /api/dataset would hand all 190 tenants,
 * their balances and their addresses to anybody who typed the URL, and
 * /api/upload would let anybody replace a month.
 *
 * The session the browser keeps in local storage is not evidence. It is a
 * JSON object the browser wrote and could rewrite, so a route that trusted it
 * would be trusting the caller's own claim about who they are. What is
 * evidence is the Supabase access token: signed by the project, verifiable
 * here, and impossible to forge without the project's secret.
 *
 * So the browser sends its token and this asks Supabase whose it is, then
 * reads the role out of the profiles table rather than out of anything the
 * caller sent.
 */

export interface Caller {
  userId: string;
  email: string | null;
  role: Role;
  /** Which manager's book they see. Null for everyone but an RM. */
  rmKey: string | null;
  /**
   * Dormitories and tasks this login was narrowed to, read from the profile
   * here and never from the request. Full access for an administrator.
   */
  access: Access;
}

export type CallerResult =
  | { ok: true; caller: Caller }
  | { ok: false; status: 401 | 403; error: string };

function bearer(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1]! : null;
}

/**
 * Verifies the caller, or explains why not.
 *
 * Returns rather than throws, so a route decides its own status code and the
 * reason reaches the person: "sign in again" and "you are not allowed to do
 * this" need different actions from them, and a single 403 for both would send
 * somebody looking in the wrong place.
 */
export async function identify(request: Request): Promise<CallerResult> {
  const token = bearer(request);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: "No access token was sent. Sign in and try again.",
    };
  }

  const db = serverSupabase();

  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) {
    return {
      ok: false,
      status: 401,
      error: "That session is not valid any more. Sign in again.",
    };
  }

  /*
   * dorms and tasks arrived in 0029. Asked for, and asked again without them
   * if this database does not have them yet: a route that could not read its
   * caller's profile would refuse every signed-in person, which is a heavy
   * price for a migration not yet run. Without the columns nothing can have
   * been narrowed, so full access is what is true.
   */
  const read = (columns: string) =>
    db.from("profiles").select(columns).eq("id", data.user.id).maybeSingle();
  let profile = await read("role, rm_key, dorms, tasks");
  if (profile.error && /dorms|tasks/.test(profile.error.message) && /column|schema cache/i.test(profile.error.message)) {
    profile = await read("role, rm_key");
  }

  if (profile.error || !profile.data) {
    return {
      ok: false,
      status: 403,
      error:
        "That account has no role assigned yet, so it cannot read or change " +
        "anything. Ask a super admin to finish setting it up.",
    };
  }

  const row = profile.data as unknown as Record<string, unknown>;
  const role = ROLE_FROM_DB[row.role as string];
  if (!role) {
    return {
      ok: false,
      status: 403,
      error: `That account holds a role this build does not know: ${String(row.role)}.`,
    };
  }

  return {
    ok: true,
    caller: {
      userId: data.user.id,
      email: data.user.email ?? null,
      role,
      rmKey: (row.rm_key as string | null) ?? null,
      access: effectiveAccess(role, accessFromRow(row)),
    },
  };
}

/* ------------------------------------------------ what the caller may do */

/** The role's answer, narrowed by the tasks this caller was given. */
export function callerCan(caller: Caller, capability: Capability): boolean {
  return allows(caller.role, caller.access, capability);
}

/** Whether the caller was given this task, and their role allows it. */
export function callerHasTask(caller: Caller, task: Task): boolean {
  return hasTask(caller.role, caller.access, task);
}

/** Whether the caller may write this letter to a tenant. See access.ts. */
export function callerMaySend(caller: Caller, templateId: string | null | undefined): boolean {
  return maySendTemplate(caller.role, caller.access, templateId);
}

/**
 * The roles that may replace a month.
 *
 * The same set 0009_admin_roles.sql widened is_csd() to, and deliberately the
 * same list rather than a new one: a person who may upload through the screens
 * may upload through the API, and nobody else may.
 */
export const MAY_UPLOAD: readonly Role[] = ["CSD", "admin", "super-admin"];

export function mayUpload(caller: Caller): boolean {
  /* And, since 0029, a login given the Upload task: an officer who only
     makes calls may not replace the month either. */
  return MAY_UPLOAD.includes(caller.role) && callerHasTask(caller, "upload");
}

/**
 * Why mayUpload() said no, for the refusal message.
 *
 * Two different answers, and they send somebody to different places: a role
 * that never uploads is told so, and an officer whose login was not given the
 * task is told to ask an administrator, rather than told their role cannot
 * do what their colleague in the same role does every week.
 */
export function uploadRefusal(caller: Caller, roleMessage: string): string {
  return MAY_UPLOAD.includes(caller.role)
    ? "Your login has not been given Upload reports. Ask an administrator."
    : roleMessage;
}
