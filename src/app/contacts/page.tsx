"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { hydrateFromServer, useDataset } from "@/lib/dataset";
import { useSession, useToast } from "@/lib/session";
import { authHeader } from "@/lib/use-letter-wording";
import { badAddresses, cleanAddresses, MOST_ADDRESSES } from "@/lib/contact-address";
import { downloadCsv } from "@/lib/export";
import { formatDate } from "@/lib/format";
import { usePaged } from "@/lib/use-paged";
import {
  Card,
  CardHeader,
  EmptyState,
  Loading,
  Pagination,
  SearchBox,
  StatTile,
  StatusBadge,
  TenantLink,
  matchesQuery,
} from "@/components/ui";

/**
 * Client Contacts: every client and the email address the system holds for
 * them, as stored in the contacts table that the 12pm run sends to.
 *
 * Asked for on 3 December 2026 so an administrator can see the record rather
 * than learn about a wrong address from a letter that went to it. CSD see the
 * same list read only; an administrator can change a client's address here,
 * and the next letter - from the 12pm run or from Reminder Emails - goes to
 * the new one.
 */

interface Stored {
  customerCode: string;
  companyName: string;
  emails: string[];
  savedAt: string | null;
}

interface Row {
  code: string;
  name: string;
  /** A client account to open, where the client is in this month's report. */
  accountId: string | null;
  dorms: string[];
  emails: string[];
  inReport: boolean;
  savedAt: string | null;
}

type Show = "all" | "with" | "missing" | "other";

export default function ContactsPage() {
  const ds = useDataset();
  const { scope, can } = useSession();
  const { notify } = useToast();

  const [stored, setStored] = useState<Stored[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mayEdit, setMayEdit] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/contacts", { headers: await authHeader(), cache: "no-store" });
      const body = (await r.json()) as { ok?: boolean; error?: string; contacts?: Stored[]; mayEdit?: boolean };
      if (!r.ok || !body.ok) {
        setError(body.error ?? `The server answered ${r.status}.`);
        return;
      }
      setStored(body.contacts ?? []);
      setMayEdit(Boolean(body.mayEdit));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /* One row per client code: a company at two dormitories is one client
     with one set of addresses, which is how the letters treat them. */
  const rows = useMemo<Row[]>(() => {
    const byCode = new Map((stored ?? []).map((c) => [c.customerCode, c]));
    const out = new Map<string, Row>();
    for (const a of scope(ds.accounts)) {
      const row = out.get(a.customerCode);
      if (row) {
        if (a.propertyName && !row.dorms.includes(a.propertyName)) row.dorms.push(a.propertyName);
        continue;
      }
      const s = byCode.get(a.customerCode);
      out.set(a.customerCode, {
        code: a.customerCode,
        name: a.companyName,
        accountId: a.id,
        dorms: a.propertyName ? [a.propertyName] : [],
        emails: s?.emails ?? [],
        inReport: true,
        savedAt: s?.savedAt ?? null,
      });
    }
    for (const s of stored ?? []) {
      if (out.has(s.customerCode)) continue;
      out.set(s.customerCode, {
        code: s.customerCode,
        name: s.companyName,
        accountId: null,
        dorms: [],
        emails: s.emails,
        inReport: false,
        savedAt: s.savedAt,
      });
    }
    return Array.from(out.values()).sort((x, y) => x.name.localeCompare(y.name));
  }, [stored, ds.accounts, scope]);

  const inReport = rows.filter((r) => r.inReport);
  const withEmail = inReport.filter((r) => r.emails.length > 0);
  const missing = inReport.filter((r) => r.emails.length === 0);
  const other = rows.filter((r) => !r.inReport);

  const [show, setShow] = useState<Show>("all");
  const [find, setFind] = useState("");
  const listed = (show === "with" ? withEmail : show === "missing" ? missing : show === "other" ? other : inReport).filter(
    (r) => matchesQuery(find, [r.code, r.name, ...r.emails]),
  );
  const page = usePaged(listed, `${show}|${find}`);

  /* The one row being changed, and what it says so far. */
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const startEdit = (r: Row) => {
    setEditing(r.code);
    setDraft(r.emails.length > 0 ? [...r.emails] : [""]);
    setProblem(null);
  };
  const stopEdit = () => {
    setEditing(null);
    setDraft([]);
    setProblem(null);
  };

  async function save(r: Row) {
    const emails = cleanAddresses(draft);
    const bad = badAddresses(emails);
    if (bad.length > 0) {
      setProblem(`${bad.map((e) => `"${e}"`).join(", ")} ${bad.length === 1 ? "is not an email address" : "are not email addresses"}.`);
      return;
    }
    if (emails.length > MOST_ADDRESSES) {
      setProblem(`At most ${MOST_ADDRESSES} addresses for one client.`);
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      const res = await fetch("/api/contacts", {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...(await authHeader()) },
        body: JSON.stringify({ customerCode: r.code, companyName: r.name, emails }),
      });
      const body = (await res.json()) as { ok?: boolean; error?: string; emails?: string[] };
      if (!res.ok || !body.ok) {
        setProblem(body.error ?? `The server answered ${res.status}.`);
        return;
      }
      const saved = body.emails ?? emails;
      setStored((list) => {
        const rest = (list ?? []).filter((c) => c.customerCode !== r.code);
        return saved.length === 0
          ? rest
          : [...rest, { customerCode: r.code, companyName: r.name, emails: saved, savedAt: new Date().toISOString() }];
      });
      stopEdit();
      notify(
        `${r.name}'s address saved`,
        saved.length === 0
          ? "No address now, so their letters go to Manual send on Reminder Emails."
          : `Letters now go to ${saved.join(", ")}.`,
      );
      /* Every other screen reads addresses from the stored report. */
      void hydrateFromServer({ fresh: true });
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (error) {
    return (
      <Card>
        <EmptyState title="Could not read the client contacts" body={error} />
      </Card>
    );
  }
  if (stored === null) {
    return (
      <Card>
        <Loading label="Loading the client contacts" />
      </Card>
    );
  }

  /* The route decides; the session's answer only hides the button sooner. */
  const editable = mayEdit && can("edit-tenant-emails");

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Clients in this report" value={String(inReport.length)} />
        <StatTile label="With an email address" value={String(withEmail.length)} />
        <StatTile
          label="No email address"
          value={String(missing.length)}
          emphasis={missing.length > 0}
          note={missing.length > 0 ? "Their letters go to Manual send." : undefined}
        />
        <StatTile
          label="Stored, not in this report"
          value={String(other.length)}
          note="Kept for when they appear in a report."
        />
      </div>

      <Card>
        <CardHeader
          title="Client email addresses"
          hint={
            editable
              ? "What the system holds for each client. Reminders go to these addresses. Change one here and the next letter goes to the new one."
              : "What the system holds for each client. Reminders go to these addresses. Only an administrator can change one."
          }
          right={
            <button
              type="button"
              onClick={() =>
                downloadCsv(
                  "client-contacts.csv",
                  ["Client ID", "Client name", "Dormitory", "Email addresses", "In this report"],
                  listed.map((r) => [r.code, r.name, r.dorms.join("; "), r.emails.join("; "), r.inReport ? "yes" : "no"]),
                )
              }
              className="rounded border border-line-hair px-3 py-1.5 text-xs text-ink-secondary hover:border-line-strong"
            >
              Download this list
            </button>
          }
        />

        <div className="flex flex-col gap-3 border-b border-line-hair px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div
            className="flex gap-1 overflow-x-auto rounded-md bg-surface-alt p-1 sm:inline-flex"
            role="group"
            aria-label="Which clients to show"
          >
            {(
              [
                ["all", "All clients", inReport.length],
                ["with", "With email", withEmail.length],
                ["missing", "No email", missing.length],
                ["other", "Not in this report", other.length],
              ] as [Show, string, number][]
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                onClick={() => setShow(key)}
                aria-pressed={show === key}
                className={`flex-1 whitespace-nowrap rounded px-3 py-1.5 text-xs sm:flex-none ${
                  show === key
                    ? "bg-surface font-medium text-accent-text shadow-sm"
                    : "text-ink-muted hover:text-ink-secondary"
                }`}
              >
                {label} <span className="tabular opacity-70">{count}</span>
              </button>
            ))}
          </div>
          <SearchBox
            value={find}
            onChange={setFind}
            placeholder="Find a client, code or email"
            label="Find a client or email address"
          />
        </div>

        {listed.length === 0 ? (
          <EmptyState
            title={find.trim() ? "Nothing matches that search" : show === "missing" ? "Every client has an address" : "No clients here"}
            body={
              find.trim()
                ? "Try part of the name, the client code, or the email address."
                : show === "other"
                  ? "Every stored address belongs to a client in this month's report."
                  : "Upload this month's AR report to list its clients."
            }
          />
        ) : (
          <div className="overflow-x-auto" data-paged>
            <table className="w-full border-collapse text-sm sm:min-w-[720px]">
              <thead>
                <tr className="border-b border-line-grid text-left">
                  <th className="px-4 py-2.5 text-xs font-medium text-ink-muted sm:px-5">Client ID</th>
                  <th className="px-3 py-2.5 text-xs font-medium text-ink-muted">Client name</th>
                  <th className="hidden px-3 py-2.5 text-xs font-medium text-ink-muted md:table-cell">Dormitory</th>
                  <th className="px-3 py-2.5 text-xs font-medium text-ink-muted">Email address</th>
                  {editable ? (
                    <th className="px-4 py-2.5 text-right text-xs font-medium text-ink-muted sm:px-5">
                      <span className="sr-only">Change</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {page.shown.map((r) => {
                  const open = editing === r.code;
                  return (
                    <tr key={r.code} className="border-b border-line-hair align-top last:border-0">
                      <td className="mono whitespace-nowrap px-4 py-3 text-[12px] text-ink-secondary sm:px-5">{r.code}</td>
                      <td className="px-3 py-3">
                        <TenantLink id={r.accountId} name={r.name} className="text-ink" />
                        {!r.inReport ? (
                          <div className="mt-0.5 text-[11px] text-ink-muted">Not in this month&rsquo;s report</div>
                        ) : null}
                      </td>
                      <td className="hidden px-3 py-3 text-ink-secondary md:table-cell">
                        {r.dorms.length > 0 ? r.dorms.join(", ") : "-"}
                      </td>
                      <td className="px-3 py-3">
                        {open ? (
                          <div className="space-y-2">
                            {draft.map((value, i) => (
                              <div key={i} className="flex items-center gap-2">
                                <input
                                  type="email"
                                  value={value}
                                  autoFocus={i === 0}
                                  onChange={(e) =>
                                    setDraft((d) => d.map((x, j) => (j === i ? e.target.value : x)))
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") void save(r);
                                    if (e.key === "Escape") stopEdit();
                                  }}
                                  aria-label={`Email address ${i + 1} for ${r.name}`}
                                  placeholder="name@company.com"
                                  className="w-full min-w-[200px] rounded-md border bg-surface px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-muted"
                                />
                                <button
                                  type="button"
                                  onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}
                                  aria-label={`Remove address ${i + 1}`}
                                  title="Remove this address"
                                  className="shrink-0 rounded border border-line-hair px-2 py-1 text-xs text-ink-secondary hover:border-line-strong"
                                >
                                  Remove
                                </button>
                              </div>
                            ))}
                            {draft.length < MOST_ADDRESSES ? (
                              <button
                                type="button"
                                onClick={() => setDraft((d) => [...d, ""])}
                                className="text-xs font-medium text-accent-text underline underline-offset-4"
                              >
                                Add another address
                              </button>
                            ) : null}
                            {cleanAddresses(draft).length === 0 ? (
                              <p className="text-[11px] text-warn-ink">
                                With no address, this client&rsquo;s letters go to Manual send on Reminder Emails.
                              </p>
                            ) : null}
                            {problem ? (
                              <p className="text-[11px] text-crit-ink" role="alert">
                                {problem}
                              </p>
                            ) : null}
                          </div>
                        ) : r.emails.length > 0 ? (
                          <ul className="space-y-0.5">
                            {r.emails.map((e) => (
                              <li key={e} className="break-all text-ink">
                                {e}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <StatusBadge kind="warning" label="No email address" />
                        )}
                        {!open && r.savedAt ? (
                          <div className="mt-1 text-[11px] text-ink-muted">Saved {formatDate(r.savedAt)}</div>
                        ) : null}
                      </td>
                      {editable ? (
                        <td className="whitespace-nowrap px-4 py-3 text-right sm:px-5">
                          {open ? (
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={stopEdit}
                                disabled={saving}
                                className="rounded border border-line-hair px-3 py-1.5 text-xs text-ink-secondary hover:border-line-strong disabled:opacity-50"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => void save(r)}
                                disabled={saving}
                                className="rounded bg-accent px-3 py-1.5 text-xs font-medium text-accent-ink hover:bg-accent-strong disabled:opacity-50"
                              >
                                {saving ? "Saving" : "Save"}
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => startEdit(r)}
                              disabled={editing !== null}
                              className="rounded border border-line-hair px-3 py-1.5 text-xs text-ink-secondary hover:border-line-strong disabled:opacity-40"
                            >
                              {r.emails.length > 0 ? "Change" : "Add address"}
                            </button>
                          )}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <Pagination {...page.pager} />
          </div>
        )}
      </Card>
    </div>
  );
}
