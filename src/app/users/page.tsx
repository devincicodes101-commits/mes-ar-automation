"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { PageTabs, usePageTab } from "@/components/PageTabs";
import AccessPage from "@/app/access/page";
import { ROLE_LABEL, ROLE_SUMMARY, type Role } from "@/lib/auth";
import { authHeader } from "@/lib/use-letter-wording";
import { useDataset } from "@/lib/dataset";
import { useToast } from "@/lib/session";
import { formatDateTime } from "@/lib/format";
import { managerDisplayName } from "@/lib/dispatch";
import {
  FULL_ACCESS,
  accessForRole,
  describeDorms,
  describeTasks,
  isNarrowedAccess,
  isRestrictable,
  type Access,
} from "@/lib/access";
import { AccessFields, accessIsComplete } from "@/components/AccessFields";
import { Card, CardHeader, EmptyState, Modal, StatusBadge, TableSkeleton, Tag } from "@/components/ui";

interface Login {
  id: string;
  name: string;
  role: Role | null;
  manager: string | null;
  /** Dormitories and tasks (0029). Full for an administrator. */
  access: Access;
  email: string | null;
  lastSignIn: string | null;
  off: boolean;
  you: boolean;
}

const ROLES: Role[] = ["super-admin", "admin", "CSD", "RM", "Management"];

/**
 * User Management: the people who can sign in, and the role each holds.
 *
 * This listed a made-up team kept in the code, with add, remove and role
 * controls that changed nothing outside the browser. It now reads and changes
 * the real logins through /api/users, which enforces who may do what.
 */
/**
 * User Management and Access Control, one menu entry (24 October): who can
 * sign in, and what each role lets them do.
 */
export default function UsersPage() {
  const [tab, setTab] = usePageTab(["logins", "roles"] as const, "logins");
  return (
    <div className="space-y-5">
      <Card className="px-4 py-3 sm:px-5">
        <PageTabs
          label="Logins or roles"
          value={tab}
          onChange={setTab}
          tabs={[
            { key: "logins", label: "Logins" },
            { key: "roles", label: "What each role can do" },
          ]}
        />
      </Card>
      {tab === "logins" ? <Logins /> : <AccessPage />}
    </div>
  );
}

function Logins() {
  const { notify } = useToast();
  const [users, setUsers] = useState<Login[] | null>(null);
  const [mayGrantSuper, setMayGrantSuper] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /* Whose password is being reset, if anybody's. */
  const [resetting, setResetting] = useState<Login | null>(null);
  /* Whose dormitories and tasks are being changed, if anybody's. */
  const [narrowing, setNarrowing] = useState<Login | null>(null);
  /* False on a database without 0029: the choices cannot be saved there. */
  const [accessStored, setAccessStored] = useState(true);

  /* The managers the report names, which is what an RM's login must match. */
  const ds = useDataset();
  const managers = useMemo(
    () =>
      Array.from(new Set(ds.accounts.map((a) => (a as { rm?: string }).rm).filter((m): m is string => Boolean(m))))
        .filter((m) => !/do not delete/i.test(m))
        .sort((a, b) => managerDisplayName(a).localeCompare(managerDisplayName(b))),
    [ds.accounts],
  );
  /* The dormitories in the report, and how many tenants each holds. */
  const inReport = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of ds.accounts) m.set(a.property, (m.get(a.property) ?? 0) + 1);
    return m;
  }, [ds.accounts]);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/users", { cache: "no-store", headers: await authHeader() });
      const body = (await r.json()) as {
        ok?: boolean;
        users?: Login[];
        error?: string;
        mayGrantSuperAdmin?: boolean;
        accessStored?: boolean;
      };
      if (!r.ok || !body.ok) setError(body.error ?? `The server answered ${r.status}.`);
      else {
        /* A server from before 0029 sends no access: read as everything. */
        setUsers((body.users ?? []).map((u) => ({ ...u, access: u.access ?? FULL_ACCESS })));
        setMayGrantSuper(Boolean(body.mayGrantSuperAdmin));
        setAccessStored(body.accessStored !== false);
        setError(null);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function change(
    u: Login,
    patch: Partial<{ role: Role; manager: string | null; off: boolean; password: string; access: Access }>,
    said: string,
  ): Promise<boolean> {
    setBusy(u.id);
    try {
      const r = await fetch("/api/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(await authHeader()) },
        body: JSON.stringify({ id: u.id, ...patch }),
      });
      const body = (await r.json()) as { ok?: boolean; error?: string };
      const ok = r.ok && Boolean(body.ok);
      if (!ok) notify("Not changed", body.error ?? `The server answered ${r.status}.`);
      else notify(said);
      setBusy(null);
      await load();
      return ok;
    } catch (e) {
      notify("Not changed", (e as Error).message);
      setBusy(null);
      return false;
    }
  }

  const roles = ROLES.filter((r) => r !== "super-admin" || mayGrantSuper);

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title="People who can use the system"
          hint={users ? `${users.filter((u) => !u.off).length} active ${users.filter((u) => !u.off).length === 1 ? "login" : "logins"}` : undefined}
          right={
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="rounded-md border border-accent bg-accent px-3.5 py-1.5 text-xs font-medium text-accent-ink"
            >
              Add a login
            </button>
          }
        />
        {error ? (
          <EmptyState title="Could not read the logins" body={error} />
        ) : users === null ? (
          <TableSkeleton rows={5} />
        ) : users.length === 0 ? (
          <EmptyState title="No logins yet" body="Nobody has been given a login." />
        ) : (
          <ul className="divide-y divide-line-grid">
            {users.map((u) => {
              const locked = u.you || (u.role === "super-admin" && !mayGrantSuper);
              return (
                <li key={u.id} className={`flex flex-col gap-3 px-4 py-3.5 sm:px-5 lg:flex-row lg:items-center lg:gap-4 ${u.off ? "opacity-60" : ""}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{u.name || u.email || "Unnamed"}</span>
                      {u.you ? <Tag>you</Tag> : null}
                      {u.off ? <StatusBadge kind="neutral" label="Switched off" /> : null}
                    </div>
                    <p className="mt-0.5 break-all text-xs text-ink-secondary">{u.email ?? "-"}</p>
                    <p className="mt-0.5 text-[11px] text-ink-muted">
                      {u.lastSignIn ? `Last signed in ${formatDateTime(u.lastSignIn)}` : "Never signed in"}
                      {u.role && !isNarrowedAccess(u.role, u.access) ? ` · ${ROLE_SUMMARY[u.role]}` : ""}
                    </p>
                    {/* What this login was narrowed to, said on the row, so
                        nobody has to open the editor to find out why a
                        colleague sees fewer tenants. */}
                    {u.role && isNarrowedAccess(u.role, u.access) ? (
                      <p className="mt-1 flex flex-wrap gap-1.5">
                        <Tag>{describeDorms(u.access)}</Tag>
                        <Tag>{describeTasks(u.access)}</Tag>
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Role for ${u.name}`}
                      value={u.role ?? ""}
                      disabled={locked || busy === u.id || u.off}
                      onChange={(e) => {
                        const role = e.target.value as Role;
                        if (role === "RM" && !u.manager && managers.length > 0) {
                          void change(u, { role, manager: managers[0] }, `${u.name} is now ${ROLE_LABEL[role]} for ${managerDisplayName(managers[0])}`);
                        } else {
                          void change(u, { role }, `${u.name} is now ${ROLE_LABEL[role]}`);
                        }
                      }}
                      className="rounded-md border bg-surface px-2.5 py-1.5 text-xs text-ink disabled:opacity-60"
                    >
                      {(locked && u.role === "super-admin" ? ROLES : roles).map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                    {u.role === "RM" ? (
                      <select
                        aria-label={`Manager book for ${u.name}`}
                        value={u.manager ?? ""}
                        disabled={locked || busy === u.id || u.off}
                        onChange={(e) =>
                          void change(u, { manager: e.target.value }, `${u.name} now sees ${managerDisplayName(e.target.value)}'s clients`)
                        }
                        className="rounded-md border bg-surface px-2.5 py-1.5 text-xs text-ink disabled:opacity-60"
                      >
                        {u.manager && !managers.includes(u.manager) ? <option value={u.manager}>{u.manager}</option> : null}
                        {managers.map((m) => (
                          <option key={m} value={m}>
                            {managerDisplayName(m)}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    {/* Dormitories and tasks: only for the roles that can be
                        narrowed, and never your own. */}
                    {u.role && isRestrictable(u.role) && !u.you ? (
                      <button
                        type="button"
                        disabled={busy === u.id || u.off}
                        onClick={() => setNarrowing(u)}
                        className="rounded border border-line-hair px-3 py-1.5 text-xs text-ink-secondary hover:border-line-strong hover:text-ink disabled:opacity-60"
                      >
                        Dormitories &amp; tasks
                      </button>
                    ) : null}
                    {/* Anybody's but a super admin's, unless you are one. */}
                    {u.role !== "super-admin" || mayGrantSuper ? (
                      <button
                        type="button"
                        disabled={busy === u.id}
                        onClick={() => setResetting(u)}
                        className="rounded border border-line-hair px-3 py-1.5 text-xs text-ink-secondary hover:border-line-strong hover:text-ink"
                      >
                        Reset password
                      </button>
                    ) : null}
                    {!locked ? (
                      <button
                        type="button"
                        disabled={busy === u.id}
                        onClick={() =>
                          void change(u, { off: !u.off }, u.off ? `${u.name} can sign in again` : `${u.name} can no longer sign in`)
                        }
                        className="rounded border border-line-hair px-3 py-1.5 text-xs text-ink-secondary hover:border-line-strong hover:text-ink"
                      >
                        {u.off ? "Switch on" : "Switch off"}
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {narrowing && narrowing.role ? (
        <EditAccess
          login={narrowing}
          role={narrowing.role}
          inReport={inReport}
          stored={accessStored}
          busy={busy === narrowing.id}
          onClose={() => setNarrowing(null)}
          onSave={async (access) => {
            const ok = await change(
              narrowing,
              { access },
              isNarrowedAccess(narrowing.role, access)
                ? `${narrowing.name}: ${describeDorms(access)} · ${describeTasks(access)}`
                : `${narrowing.name} can now see and do everything their role allows`,
            );
            if (ok) setNarrowing(null);
          }}
        />
      ) : null}
      {resetting ? (
        <ResetPassword
          login={resetting}
          busy={busy === resetting.id}
          onClose={() => setResetting(null)}
          onSet={async (password) => {
            const ok = await change(
              resetting,
              { password },
              `New password set for ${resetting.name}. Give it to them yourself; nothing is emailed.`,
            );
            if (ok) setResetting(null);
          }}
        />
      ) : null}
      {adding ? (
        <AddLogin
          roles={roles}
          managers={managers}
          inReport={inReport}
          accessStored={accessStored}
          onClose={() => setAdding(false)}
          onAdded={async (name) => {
            notify(`Login created for ${name}`, "Give them the first password; they can sign in straight away.");
            await load();
          }}
        />
      ) : null}
    </div>
  );
}

function AddLogin({
  roles,
  managers,
  inReport,
  accessStored,
  onClose,
  onAdded,
}: {
  roles: Role[];
  managers: string[];
  inReport: Map<string, number>;
  accessStored: boolean;
  onClose: () => void;
  onAdded: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("CSD");
  const [manager, setManager] = useState(managers[0] ?? "");
  /* Everything, until somebody narrows it. Re-fitted when the role changes,
     so a task the new role cannot do is not left ticked. */
  const [access, setAccess] = useState<Access>(FULL_ACCESS);
  const [password, setPassword] = useState(() => makePassword());
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    setProblem(null);
    try {
      const r = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeader()) },
        body: JSON.stringify({
          name,
          email,
          role,
          manager: role === "RM" ? manager : null,
          password,
          /* Sent only when narrowed, so a database without 0029 can still
             create an ordinary login. */
          ...(isNarrowedAccess(role, access) ? { access } : {}),
        }),
      });
      const body = (await r.json()) as { ok?: boolean; error?: string };
      if (!r.ok || !body.ok) {
        setProblem(body.error ?? `The server answered ${r.status}.`);
        setSaving(false);
        return;
      }
      await onAdded(name);
      onClose();
    } catch (e) {
      setProblem((e as Error).message);
      setSaving(false);
    }
  }

  const ready =
    name.trim() &&
    /@/.test(email) &&
    password.length >= 10 &&
    (role !== "RM" || manager) &&
    accessIsComplete(access) &&
    (accessStored || !isNarrowedAccess(role, access));
  const input = "w-full rounded-md border bg-surface px-3 py-2 text-sm text-ink";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/45 p-4 sm:p-8" role="dialog" aria-modal="true" aria-label="Add a login">
      <div className="w-full max-w-lg rounded-lg border border-line-hair bg-surface shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-line-hair px-5 py-3.5">
          <h2 className="text-[15px] font-semibold text-ink">Add a login</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded px-1.5 text-ink-muted hover:text-ink">
            ✕
          </button>
        </div>
        <div className="grid gap-4 px-5 py-4">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Full name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} className={input} />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Email address (their username)</span>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={input} />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Role</span>
              <select
                value={role}
                onChange={(e) => {
                  const next = e.target.value as Role;
                  setRole(next);
                  setAccess((a) => accessForRole(a, next));
                }}
                className={input}
              >
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
            </label>
            {role === "RM" ? (
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Their clients</span>
                <select value={manager} onChange={(e) => setManager(e.target.value)} className={input}>
                  {managers.map((m) => (
                    <option key={m} value={m}>
                      {managerDisplayName(m)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          <p className="-mt-2 text-[11px] text-ink-muted">{ROLE_SUMMARY[role]}</p>
          {isRestrictable(role) ? (
            accessStored ? (
              <AccessFields role={role} value={access} onChange={setAccess} inReport={inReport} />
            ) : (
              <p className="text-[11px] text-ink-muted">
                Dormitories and tasks can be narrowed once the database has 0029_user_access.sql applied.
              </p>
            )
          ) : null}
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-secondary">First password</span>
            <span className="flex gap-2">
              <input value={password} onChange={(e) => setPassword(e.target.value)} className={`${input} font-mono`} />
              <button
                type="button"
                onClick={() => setPassword(makePassword())}
                className="shrink-0 rounded border border-line-hair px-3 text-xs text-ink-secondary hover:border-line-strong"
              >
                New
              </button>
            </span>
            <span className="mt-1 block text-[11px] text-ink-muted">
              At least 10 characters. Give it to them yourself; nothing is emailed.
            </span>
          </label>
          {problem ? <p className="text-xs text-crit-ink">{problem}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line-hair px-5 py-4">
          <button
            type="button"
            disabled={!ready || saving}
            onClick={() => void save()}
            className="rounded-md border border-accent bg-accent px-4 py-2 text-sm font-medium text-accent-ink"
          >
            {saving ? "Creating..." : "Create the login"}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-line-hair px-4 py-2 text-sm text-ink-secondary hover:border-line-strong hover:text-ink"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Which dormitories and tasks one login has (November). An administrator
 * narrows an officer to the dormitories they look after and the parts of the
 * month they do; the role stays the ceiling. Saved on its own, so changing it
 * never touches the role, and written to the Activity Log.
 */
function EditAccess({
  login,
  role,
  inReport,
  stored,
  busy,
  onClose,
  onSave,
}: {
  login: Login;
  role: Role;
  inReport: Map<string, number>;
  /** False on a database without 0029. */
  stored: boolean;
  busy: boolean;
  onClose: () => void;
  onSave: (access: Access) => Promise<void>;
}) {
  const [access, setAccess] = useState<Access>(login.access);
  const changed = JSON.stringify(access) !== JSON.stringify(login.access);
  return (
    <Modal title={`Dormitories and tasks for ${login.name}`} onClose={onClose}>
      {stored ? (
        <AccessFields role={role} value={access} onChange={setAccess} inReport={inReport} />
      ) : (
        <p className="text-xs leading-relaxed text-ink-secondary">
          This database does not have 0029_user_access.sql applied yet, so dormitories and tasks cannot be
          saved. Every login sees and does everything its role allows until it is.
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line-hair pt-4">
        <button
          type="button"
          disabled={!stored || busy || !changed || !accessIsComplete(access)}
          onClick={() => void onSave(access)}
          className="rounded-md border border-accent bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:opacity-60"
        >
          {busy ? "Saving..." : "Save"}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded border border-line-hair px-4 py-2 text-sm text-ink-secondary hover:border-line-strong hover:text-ink"
        >
          Cancel
        </button>
        {/* Only where saving can happen: beside a disabled Save it read as a
            promise the screen could not keep. */}
        {stored ? (
          <p className="text-[11px] text-ink-muted">
            Applies at once to what the system sends them; if they are signed in, their menu catches up when
            they refresh. Recorded in the Activity Log.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/**
 * A new password for somebody who has forgotten theirs (25 October). The
 * sign-in page sends them to an administrator, and this is what the
 * administrator presses. Their old password stops working at once.
 */
function ResetPassword({
  login,
  busy,
  onClose,
  onSet,
}: {
  login: Login;
  busy: boolean;
  onClose: () => void;
  onSet: (password: string) => Promise<void>;
}) {
  const [password, setPassword] = useState(() => makePassword());
  const input = "w-full rounded-md border bg-surface px-3 py-2 text-sm text-ink font-mono";
  return (
    <Modal title={`Reset the password for ${login.name}`} onClose={onClose}>
      <p className="text-xs leading-relaxed text-ink-secondary">
        Their old password stops working straight away. Give them the new one yourself; nothing is
        emailed.
      </p>
      <label className="mt-4 block">
        <span className="mb-1.5 block text-xs font-medium text-ink-secondary">New password</span>
        <span className="flex gap-2">
          <input
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={input}
            aria-label="New password"
          />
          <button
            type="button"
            onClick={() => setPassword(makePassword())}
            className="shrink-0 rounded border border-line-hair px-3 text-xs text-ink-secondary hover:border-line-strong"
          >
            New
          </button>
        </span>
        <span className="mt-1 block text-[11px] text-ink-muted">At least 10 characters.</span>
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line-hair pt-4">
        <button
          type="button"
          disabled={busy || password.length < 10}
          onClick={() => void onSet(password)}
          className="rounded-md border border-accent bg-accent px-4 py-2 text-sm font-medium text-accent-ink"
        >
          {busy ? "Saving..." : "Set the new password"}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded border border-line-hair px-4 py-2 text-sm text-ink-secondary hover:border-line-strong hover:text-ink"
        >
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** A first password that is easy to read out: no 0/O or 1/l. */
function makePassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = new Uint32Array(14);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}
