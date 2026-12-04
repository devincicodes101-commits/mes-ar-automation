"use client";

import { useId } from "react";

import type { Role } from "@/lib/auth";
import { ROLE_LABEL } from "@/lib/auth";
import {
  DORMITORIES,
  TASK_LABEL,
  TASK_NOTE,
  dormName,
  isRestrictable,
  tasksForRole,
  type Access,
  type Task,
} from "@/lib/access";

/**
 * Which dormitories and which tasks one login has, as an administrator sets
 * them on User Management.
 *
 * Two questions, each with "all of them" as the first answer, because that is
 * what every login had before this existed and what most will keep. Ticking
 * "only these" narrows; nothing here can widen a role, because the boxes
 * offered are the tasks the role allows and no others.
 *
 * Shared by Add a login and by the editor on each row, so the two cannot
 * offer different choices.
 */
export function AccessFields({
  role,
  value,
  onChange,
  /** Dormitory codes in the uploaded report, with how many tenants each holds. */
  inReport,
  disabled = false,
}: {
  role: Role;
  value: Access;
  onChange: (next: Access) => void;
  inReport: Map<string, number>;
  disabled?: boolean;
}) {
  const id = useId();
  if (!isRestrictable(role)) {
    return (
      <p className="rounded-md border border-line-hair bg-surface-alt px-3 py-2 text-[11px] leading-relaxed text-ink-secondary">
        Administrators always see every dormitory and can do every task, so there is nothing to narrow.
      </p>
    );
  }

  /* MES's four, then any other code the report or the saved choice names. */
  const codes = Array.from(
    new Set([...DORMITORIES.map((d) => d.code), ...Array.from(inReport.keys()), ...(value.dorms ?? [])]),
  );
  const possible = tasksForRole(role);

  const setDorms = (dorms: string[] | null) => onChange({ ...value, dorms });
  const setTasks = (tasks: Task[] | null) => onChange({ ...value, tasks });
  const toggle = <T,>(list: T[], item: T) =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

  const radio = "mt-0.5 shrink-0";
  const box = "mt-0.5 shrink-0";

  return (
    <div className="grid gap-4">
      <fieldset disabled={disabled} className="min-w-0">
        <legend className="mb-1.5 text-xs font-medium text-ink-secondary">Dormitories they see and work on</legend>
        <div className="space-y-1.5 text-xs text-ink">
          <label className="flex items-start gap-2">
            <input
              type="radio"
              name={`${id}-dorms`}
              className={radio}
              checked={value.dorms === null}
              onChange={() => setDorms(null)}
            />
            <span>All dormitories</span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="radio"
              name={`${id}-dorms`}
              className={radio}
              checked={value.dorms !== null}
              onChange={() => setDorms(value.dorms ?? [])}
            />
            <span>Only the ones ticked below</span>
          </label>
        </div>
        {value.dorms !== null ? (
          <div className="mt-2 grid gap-1.5 rounded-md border border-line-hair px-3 py-2.5 sm:grid-cols-2">
            {codes.map((code) => (
              <label key={code} className="flex items-start gap-2 text-xs text-ink">
                <input
                  type="checkbox"
                  className={box}
                  checked={value.dorms!.includes(code)}
                  onChange={() => setDorms(toggle(value.dorms!, code))}
                />
                <span>
                  {dormName(code)} <span className="text-ink-muted">({code})</span>
                  <span className="block text-[11px] text-ink-muted">
                    {inReport.has(code)
                      ? `${inReport.get(code)} ${inReport.get(code) === 1 ? "client" : "clients"} in the report`
                      : "None in the current report"}
                  </span>
                </span>
              </label>
            ))}
          </div>
        ) : null}
        {value.dorms !== null && value.dorms.length === 0 ? (
          <p className="mt-1.5 text-[11px] text-crit-ink">Tick at least one dormitory, or choose all of them.</p>
        ) : null}
      </fieldset>

      <fieldset disabled={disabled} className="min-w-0">
        <legend className="mb-1.5 text-xs font-medium text-ink-secondary">Tasks they can do</legend>
        <div className="space-y-1.5 text-xs text-ink">
          <label className="flex items-start gap-2">
            <input
              type="radio"
              name={`${id}-tasks`}
              className={radio}
              checked={value.tasks === null}
              onChange={() => setTasks(null)}
            />
            <span>Everything their role allows ({ROLE_LABEL[role]})</span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="radio"
              name={`${id}-tasks`}
              className={radio}
              checked={value.tasks !== null}
              onChange={() => setTasks(value.tasks ?? [])}
            />
            <span>Only the ones ticked below</span>
          </label>
        </div>
        {value.tasks !== null ? (
          <div className="mt-2 grid gap-1.5 rounded-md border border-line-hair px-3 py-2.5">
            {possible.map((t) => (
              <label key={t} className="flex items-start gap-2 text-xs text-ink">
                <input
                  type="checkbox"
                  className={box}
                  checked={value.tasks!.includes(t)}
                  onChange={() => setTasks(toggle(value.tasks!, t))}
                />
                <span>
                  {TASK_LABEL[t]}
                  <span className="block text-[11px] text-ink-muted">{TASK_NOTE[t]}</span>
                </span>
              </label>
            ))}
          </div>
        ) : null}
        {value.tasks !== null && value.tasks.length === 0 ? (
          <p className="mt-1.5 text-[11px] text-ink-muted">
            Nothing ticked: they can look at their dormitories but not act on them.
          </p>
        ) : null}
      </fieldset>

      <p className="text-[11px] leading-relaxed text-ink-muted">
        The 12pm run still sends every reminder that falls due. These choices decide what this person can
        see, and what they can do by hand.
      </p>
    </div>
  );
}

/** Whether the choice can be saved: "only these" dormitories needs one ticked. */
export function accessIsComplete(a: Access): boolean {
  return a.dorms === null || a.dorms.length > 0;
}
