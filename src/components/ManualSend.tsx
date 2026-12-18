"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { formatSgd, overdueTotal } from "@/lib/data";
import { downloadCsv } from "@/lib/export";
import { Account } from "@/lib/types";
import { useSession, useToast } from "@/lib/session";
import { useDataset, withManualEmails } from "@/lib/dataset";
import { useStore } from "@/lib/store";
import { currentPeriod, inSingapore } from "@/lib/schedule";
import { billRuns, linesByAccount, sentReminders } from "@/lib/reminder-timing";
import { manualSendState, type ManualSendState } from "@/lib/manual-send";
import { useReminderWindow } from "@/lib/use-reminder-window";
import {
  Card,
  CardHeader,
  EmptyState,
  Modal,
  StatTile,
  StatusBadge,
  Pagination,
} from "@/components/ui";
import { usePaged } from "@/lib/use-paged";
import { formatDate } from "@/lib/format";
import { ComposeForm, HandComposer } from "@/components/HandComposer";

/**
 * Tenants the system cannot email, and the letter each of them should get.
 *
 * Raman described the process on 14 September: "when they upload and bulk send
 * to all the client, those that don't have email, it will just generate an
 * exception report, Excel or CSV, which will list those clients. Then the user
 * will enter it and re-upload only that one for emailing. You can do a manual
 * email for exception list."
 *
 * Two halves, and the second is the one that was missing. Exporting a list of
 * names is easy and half useless: whoever gets it still has to find the right
 * wording, the right balance and the right deadline for each tenant, by hand,
 * which is exactly the work this system exists to remove. So the letter is
 * written here, per tenant, ready to copy into Outlook. Only the sending is
 * manual.
 *
 * He was picturing a handful. At Blue Stars it is 185 of 190, because the
 * contact list MES sent covers 49 companies and only 6 of them rent there.
 * The screen says the number out loud rather than presenting it as an edge
 * case.
 *
 * 19 December: every client without an address is listed, not only those
 * with a letter due that day. A row opens the letter, ready to send: the
 * officer types the address they found and sends it from here, and the
 * client moves to Sent, under Manual send, until another letter is needed
 * (see lib/manual-send.ts).
 */
export function ManualSend({ onShowSent }: { onShowSent?: () => void }) {
  const { scope, maySend } = useSession();
  /*
   * The letters this login may send by hand (0029). An officer given only the
   * final notice can write only that one.
   */
  const stages = (["first-reminder", "final-notice"] as const).filter((s) =>
    maySend(s === "final-notice" ? "final-21st" : "reminder-7th"),
  );
  const store = useStore();
  const ds = withManualEmails(useDataset(), store.manualEmails);
  const { notify } = useToast();
  const timing = useReminderWindow();
  const [query, setQuery] = useState("");
  /* "todo": still to be written to. "all": every client without an address,
     the ones already sent included, marked as such. */
  const [show, setShow] = useState<"todo" | "all">("todo");
  /* The client whose letter is open. */
  const [open, setOpen] = useState<Account | null>(null);
  const [dirty, setDirty] = useState(false);

  const noAddress = useMemo(
    () =>
      scope(ds.accounts)
        .filter((a) => !a.hasContact)
        .filter((a) => a.status === "Live")
        .filter((a) => overdueTotal(a) > 0 || a.total > 0)
        .sort((x, y) => overdueTotal(y) - overdueTotal(x)),
    [ds, scope],
  );

  /* Where each of them stands: decided from what has really been sent. */
  const todayIso = inSingapore().iso;
  const states = useMemo(() => {
    const period = currentPeriod();
    const lines = linesByAccount(noAddress, ds.invoices);
    const sentBy = new Map<string, ReturnType<typeof sentReminders>>();
    for (const s of sentReminders(store.emails)) {
      sentBy.set(s.tenantId, [...(sentBy.get(s.tenantId) ?? []), s]);
    }
    const out = new Map<string, ManualSendState>();
    for (const a of noAddress) {
      out.set(a.id, manualSendState(billRuns(lines(a)), sentBy.get(a.id) ?? [], todayIso, timing.window, period));
    }
    return out;
  }, [noAddress, ds.invoices, store.emails, todayIso, timing.window]);

  const missing = useMemo(() => {
    const q = query.trim().toLowerCase();
    return noAddress.filter((a) =>
      q === ""
        ? true
        : a.companyName.toLowerCase().includes(q) || a.customerCode.toLowerCase().includes(q),
    );
  }, [noAddress, query]);

  const toSend = useMemo(
    () =>
      missing
        .filter((a) => !states.get(a.id)?.done)
        /* Due ones first, then the ones whose day has not come; most owed first in each. */
        .sort((x, y) => Number(Boolean(states.get(y.id)?.due)) - Number(Boolean(states.get(x.id)?.due))),
    [missing, states],
  );
  const rows = show === "todo" ? toSend : missing;
  const dueCount = toSend.filter((a) => states.get(a.id)?.due).length;
  const doneCount = missing.length - toSend.length;

  /* One dormitory in the report: a column saying so on every row says nothing. */
  const manyDorms = new Set(missing.map((a) => a.property)).size > 1;
  const rowPage = usePaged(rows, `${show}|${query}`);

  const reachable = useMemo(
    () => scope(ds.accounts).filter((a) => a.hasContact && a.status === "Live").length,
    [ds, scope],
  );
  /* Anyone may be written to by hand, not only those with no address. */
  const everyone = useMemo(
    () => [...scope(ds.accounts)].sort((x, y) => x.companyName.localeCompare(y.companyName)),
    [ds, scope],
  );
  const total = missing.length + reachable;

  const closeLetter = () => {
    if (dirty && !window.confirm("Close the letter? What you typed will be lost.")) return;
    setOpen(null);
    setDirty(false);
  };

  const openState = open ? states.get(open.id) : undefined;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
        <StatTile
          label="Cannot be emailed"
          value={String(missing.length)}
          note={total > 0 ? `of ${total} clients` : "no clients loaded"}
          emphasis
        />
      </div>

      <Card>
        <CardHeader
          title="Clients with no email address"
          hint="Click a client to open their letter, type the address you have for them and send it. Once sent, it moves to Sent, under Manual send."
          right={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={missing.length === 0}
                onClick={() => {
                  // The shape the contact list parser reads back, so the file
                  // that comes out can be filled in and uploaded straight
                  // back. Raman, 14 September: "it will just generate an
                  // exception report, Excel or CSV, which will list those
                  // clients. Then the user will enter it and re-upload only
                  // that one for emailing."
                  //
                  // Column A is "DORM-x COMPANY" because that is what the
                  // parser splits on, and the header must read Company Name
                  // and Email Address or it will not be recognised.
                  downloadCsv(
                    `exceptions-no-email-${ds.asOf ?? "latest"}.csv`,
                    ["Company Name", "Dormitory", "Outstanding", "Email Address"],
                    missing.map((a) => [
                      `${a.customerCode} ${a.companyName}`,
                      a.propertyName,
                      overdueTotal(a).toFixed(2),
                      "",
                    ]),
                  );
                  notify(
                    "Exception list downloaded",
                    `${missing.length} clients. Fill in the Email Address column and upload it as a contact list.`,
                  );
                }}
                className="rounded border border-line-hair px-2.5 py-1.5 text-xs text-ink-secondary hover:border-line-grid disabled:cursor-not-allowed disabled:opacity-40"
              >
                Download the list
              </button>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a client"
                className="w-44 rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-muted"
              />
            </div>
          }
        />

        <div className="flex flex-wrap items-center gap-3 border-b border-line-hair px-4 py-3 sm:px-5">
          <div
            className="flex gap-1 overflow-x-auto rounded-md bg-surface-alt p-1 sm:inline-flex"
            role="group"
            aria-label="Which clients to show"
          >
            {(
              [
                ["todo", "To send", toSend.length],
                ["all", "All", missing.length],
              ] as ["todo" | "all", string, number][]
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
          <span className="text-[11px] text-ink-muted">
            {dueCount > 0 ? `${dueCount} due now · ` : ""}
            {doneCount} already sent{" "}
            {onShowSent ? (
              <button type="button" onClick={onShowSent} className="font-medium text-accent-text underline">
                see them in Sent
              </button>
            ) : (
              <Link href="/reminders?tab=sent" className="font-medium text-accent-text underline">
                see them in Sent
              </Link>
            )}
          </span>
        </div>

        {rows.length === 0 ? (
          <EmptyState
            title={
              noAddress.length === 0
                ? "Every client has an address"
                : missing.length === 0
                  ? "No client matches"
                  : "Nothing left to send"
            }
            body={
              noAddress.length === 0
                ? "Nothing needs a manual send. Reminders go out on their own, counted from each client's billing date."
                : missing.length === 0
                  ? "Try another name or DORM code."
                  : "Every client without an address has had their letter. They come back here when a new bill arrives or their final notice falls due."
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm sm:min-w-[640px]">
              <thead>
                <tr className="border-b border-line-grid text-left">
                  <th className="px-4 py-2.5 text-xs font-medium text-ink-muted sm:px-5">Client</th>
                  {manyDorms ? (
                    <th className="hidden px-3 py-2.5 text-xs font-medium text-ink-muted md:table-cell">Dormitory</th>
                  ) : null}
                  <th className="hidden px-3 py-2.5 text-right text-xs font-medium text-ink-muted sm:table-cell">Owed</th>
                  <th className="hidden px-3 py-2.5 text-right text-xs font-medium text-ink-muted sm:table-cell">Overdue</th>
                  <th className="hidden px-3 py-2.5 text-xs font-medium text-ink-muted sm:table-cell">Letter</th>
                  <th className="px-4 py-2.5 text-right text-xs font-medium text-ink-muted sm:px-5">
                    <span className="sr-only">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rowPage.shown.map((a) => {
                  const st = states.get(a.id);
                  return (
                    <tr
                      key={a.id}
                      onClick={() => setOpen(a)}
                      className="cursor-pointer border-b border-line-hair last:border-0 hover:bg-surface-alt"
                    >
                      <td className="px-4 py-2.5 sm:px-5">
                        <span className="font-medium text-ink">{a.companyName}</span>
                        <div className="mono text-[11px] text-ink-muted">{a.customerCode}</div>
                        {/* On a phone the figures and the letter fold in under the name. */}
                        <div className="tabular mt-1 text-[11px] text-ink-secondary sm:hidden">
                          Overdue {formatSgd(overdueTotal(a))} of {formatSgd(a.total)}
                        </div>
                        <div className="mt-1 sm:hidden">
                          <Standing state={st} />
                        </div>
                      </td>
                      {manyDorms ? (
                        <td className="hidden px-3 py-2.5 text-ink-secondary md:table-cell">{a.propertyName}</td>
                      ) : null}
                      <td className="tabular hidden px-3 py-2.5 text-right text-ink-secondary sm:table-cell">
                        {formatSgd(a.total)}
                      </td>
                      <td className="tabular hidden px-3 py-2.5 text-right font-medium text-ink sm:table-cell">
                        {formatSgd(overdueTotal(a))}
                      </td>
                      <td className="hidden px-3 py-2.5 sm:table-cell">
                        <Standing state={st} />
                      </td>
                      <td className="px-4 py-2.5 text-right align-top sm:px-5 sm:align-middle">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpen(a);
                          }}
                          className="whitespace-nowrap rounded-md border border-accent px-3 py-1.5 text-xs font-medium text-accent-text hover:bg-accent-wash"
                        >
                          {st?.done ? "Write again" : "Write and send"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pagination {...rowPage.pager} />
      </Card>

      <HandComposer
        accounts={everyone}
        invoices={ds.invoices}
        stages={stages}
        title="Write to any other client"
        hint="For a client not in the list above, including one who has an address. It starts in the wording saved on Settings, and you can change anything before sending."
      />

      {open ? (
        <Modal wide title={`${open.companyName}`} onClose={closeLetter}>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <StatusBadge kind="warning" label="No email address on file" />
              <span className="mono text-[11px] text-ink-muted">{open.customerCode}</span>
              <span className="tabular text-[11px] text-ink-secondary">
                owes SGD {formatSgd(open.total)}, SGD {formatSgd(overdueTotal(open))} overdue
              </span>
            </div>
            {openState?.done && openState.lastSentAt ? (
              <p className="rounded-md border border-line-hair bg-surface-alt px-3 py-2 text-xs text-ink-secondary">
                Already sent on {formatDate(openState.lastSentAt.slice(0, 10))}. Sending again writes to them a
                second time.
              </p>
            ) : null}
            {stages.length === 0 ? (
              <p className="text-sm text-ink-secondary">Your login cannot send reminders.</p>
            ) : (
              <ComposeForm
                key={open.id}
                tenant={open}
                invoices={ds.invoices}
                stages={stages}
                initialStage={openState?.stage}
                noAddress
                onDirty={setDirty}
                onDone={() => {
                  setOpen(null);
                  setDirty(false);
                }}
              />
            )}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

/** Which letter a client is waiting for, or that they have had it. */
function Standing({ state }: { state: ManualSendState | undefined }) {
  if (!state) return null;
  if (state.done) {
    return (
      <span className="text-[11px] text-ink-secondary">
        <StatusBadge kind="good" label="Sent" />
        {state.lastSentAt ? (
          <span className="ml-1.5 text-ink-muted">{formatDate(state.lastSentAt.slice(0, 10))}</span>
        ) : null}
      </span>
    );
  }
  const name = state.stage === "final-notice" ? "Final notice" : "First reminder";
  if (state.due) {
    return <StatusBadge kind={state.stage === "final-notice" ? "critical" : "warning"} label={`${name} due`} />;
  }
  return (
    <span className="text-[11px] text-ink-muted">
      {name} not due yet{state.dueOn ? ` · from ${formatDate(state.dueOn)}` : ""}
    </span>
  );
}
