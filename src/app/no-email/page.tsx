"use client";

import { useMemo, useState } from "react";
import { formatSgd, overdueTotal } from "@/lib/data";
import { exactOverdue, sumExact } from "@/lib/money";
import { downloadCsv } from "@/lib/export";
import { Account } from "@/lib/types";
import { useSession, useToast } from "@/lib/session";
import { useDataset, withManualEmails } from "@/lib/dataset";
import {
  recordEmail,
  setManualEmails,
  useStore,
  type SentEmail,
} from "@/lib/store";
import { currentPeriod, inSingapore } from "@/lib/schedule";
import { letterById, renderLetter } from "@/lib/letters";
import {
  linesByAccount,
  lettersToWrite,
  remindersDueOn,
  sentReminders,
  type PlannedLetter,
} from "@/lib/reminder-timing";
import { useReminderWindow } from "@/lib/use-reminder-window";
import {
  Card,
  CardHeader,
  EmptyState,
  Modal,
  StatTile,
  StatusBadge,
  Pagination,
  TenantLink,
} from "@/components/ui";
import { usePaged } from "@/lib/use-paged";
import { formatDate } from "@/lib/format";
import { HandComposer } from "@/components/HandComposer";
import { renderWording } from "@/lib/letter-wording";
import { useLetterWording } from "@/lib/use-letter-wording";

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
 */
export default function NoEmailPage() {
  const { scope, canAct, maySend } = useSession();
  /*
   * The letters this login may send by hand (0029). An officer given only the
   * final notice sees only final notices due here, and can write only those.
   * Saving an address found on the phone is part of either reminder, so it
   * stays on canAct.
   */
  const stages = (["first-reminder", "final-notice"] as const).filter((s) =>
    maySend(s === "final-notice" ? "final-21st" : "reminder-7th"),
  );
  const store = useStore();
  const ds = withManualEmails(useDataset(), store.manualEmails);
  const { notify } = useToast();
  /* The tenant, and the letter due today, when one is open. */
  const [open, setOpen] = useState<{ account: Account; letter: PlannedLetter } | null>(null);
  const timing = useReminderWindow();
  const { wording } = useLetterWording();
  const [query, setQuery] = useState("");
  /*
   * The screen only ever showed tenants still waiting, so somebody working
   * down the list watched rows disappear as they went with no way to look
   * back at one - and no way to answer "did I already do this one" after a
   * tea break. Three views over the same list instead.
   */
  const [show, setShow] = useState<"todo" | "sent" | "all">("todo");

  const noAddress = useMemo(
    () =>
      scope(ds.accounts)
        .filter((a) => !a.hasContact)
        .filter((a) => a.status === "Live")
        .filter((a) => overdueTotal(a) > 0 || a.total > 0)
        .sort((x, y) => overdueTotal(y) - overdueTotal(x)),
    [ds, scope],
  );
  const missing = useMemo(() => {
    const q = query.trim().toLowerCase();
    return noAddress.filter((a) =>
      q === ""
        ? true
        : a.companyName.toLowerCase().includes(q) || a.customerCode.toLowerCase().includes(q),
    );
  }, [noAddress, query]);

  /*
   * The letters due today for tenants with no address, decided exactly as
   * the 12pm run and the Reminder Emails tabs decide them: each billing date on
   * its own day, asking for that date's total. This screen used to offer any
   * letter to any tenant, for the whole balance, whatever the day - a second
   * set of rules for the same job (24 October). A letter marked sent by hand
   * counts as that bill's letter, so it leaves this list.
   */
  const todayIso = inSingapore().iso;
  const dueToday = useMemo(() => {
    const plan = lettersToWrite(
      remindersDueOn(noAddress, linesByAccount(noAddress, ds.invoices), todayIso, timing.window),
      sentReminders(store.emails),
      timing.window,
    );
    const by = new Map<string, PlannedLetter[]>();
    for (const l of plan.write) {
      if (!stages.includes(l.stage)) continue;
      by.set(l.accountId, [...(by.get(l.accountId) ?? []), l]);
    }
    return by;
    // `stages` is rebuilt each render; its contents are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noAddress, ds.invoices, todayIso, timing.window, store.emails, stages.join()]);

  /*
   * The letters already sent by hand, this billing month.
   *
   * A hand send is recorded like any other letter, with one difference that
   * makes it recognisable: the recipient list is empty, because there was no
   * address to send to. That is the whole marker - no new table, no new flag.
   *
   * Scoped to the current period, the same way the reminder screen decides
   * whether a tenant has had this month's wording. Last month's hand send is
   * not this month's.
   */
  const handSent = useMemo(() => {
    const period = currentPeriod();
    const byAccount = new Map<string, SentEmail>();
    for (const e of store.emails) {
      if (e.to.length > 0) continue;
      if (e.period && e.period !== period) continue;
      const prev = byAccount.get(e.accountId);
      if (!prev || e.at > prev.at) byAccount.set(e.accountId, e);
    }
    return byAccount;
  }, [store.emails]);

  /* The rows the table shows: a letter due today, a hand send, or a tenant. */
  const rows = useMemo(() => {
    if (show === "todo") {
      return missing.flatMap((a) => (dueToday.get(a.id) ?? []).map((letter) => ({ a, letter })));
    }
    const list = show === "sent" ? missing.filter((a) => handSent.has(a.id)) : missing;
    return list.map((a) => ({ a, letter: (dueToday.get(a.id) ?? [])[0] ?? null }));
  }, [missing, show, handSent, dueToday]);

  const doneCount = missing.filter((a) => handSent.has(a.id)).length;
  const dueCount = missing.reduce((n, a) => n + (dueToday.get(a.id)?.length ?? 0), 0);
  /* One dormitory in the report: a column saying so on every row says nothing. */
  const manyDorms = new Set(missing.map((a) => a.property)).size > 1;
  const rowPage = usePaged(rows, `${show}|${query}`);

  const reachable = useMemo(
    () => scope(ds.accounts).filter((a) => a.hasContact && a.status === "Live").length,
    [ds, scope],
  );
  const owed = sumExact(missing, exactOverdue);
  /* Anyone may be written to by hand, not only those with no address. */
  const everyone = useMemo(
    () => [...scope(ds.accounts)].sort((x, y) => x.companyName.localeCompare(y.companyName)),
    [ds, scope],
  );
  const total = missing.length + reachable;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
        <StatTile
          label="Cannot be emailed"
          value={String(missing.length)}
          note={total > 0 ? `of ${total} clients` : "no clients loaded"}
          emphasis
        />
        <StatTile
          label="Overdue we cannot chase"
          prefix="SGD"
          value={formatSgd(owed)}
        />
        <StatTile
          label="We can email"
          value={String(reachable)}
        />
      </div>

      <HandComposer accounts={everyone} invoices={ds.invoices} stages={stages} />

      <Card>
        <CardHeader
          title="Clients with no email address"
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

        {/*
          * Which of the three, and how many are in each. The counts are on
          * the buttons because "Sent manually" reading 0 answers the question
          * without anybody having to click it.
          */}
        <div className="border-b border-line-hair px-4 py-3 sm:px-5">
        <div
          className="flex gap-1 overflow-x-auto rounded-md bg-surface-alt p-1 sm:inline-flex"
          role="group"
          aria-label="Which clients to show"
        >
          {(
            [
              ["todo", "Due today", dueCount],
              ["sent", "Sent manually", doneCount],
              ["all", "All", missing.length],
            ] as ["todo" | "sent" | "all", string, number][]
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
        </div>

        {rows.length === 0 ? (
          <EmptyState
            title={
              missing.length === 0
                ? "Every client has an address"
                : show === "sent"
                  ? "None sent manually yet this month"
                  : "No letters due for a manual send today"
            }
            body={
              missing.length === 0
                ? "Nothing needs a manual send. Reminders go out on their own, counted from each client's billing date."
                : show === "sent"
                  ? "Open a letter and mark it sent once you have posted it from Outlook."
                  : "A client with no address gets their letter here on its day, as everyone else gets theirs by email. All lists every client without an address."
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
                  <th className="hidden px-3 py-2.5 text-xs font-medium text-ink-muted sm:table-cell">Sent manually</th>
                  <th className="px-4 py-2.5 text-right text-xs font-medium text-ink-muted sm:px-5">Letter</th>
                </tr>
              </thead>
              <tbody>
                {rowPage.shown.map(({ a, letter }) => (
                  <tr key={`${a.id}|${letter?.stage ?? ""}`} className="border-b border-line-hair last:border-0">
                    <td className="px-4 py-2.5 sm:px-5">
                      <TenantLink id={a.id} name={a.companyName} className="text-ink" />
                      <div className="mono text-[11px] text-ink-muted">{a.customerCode}</div>
                      {letter ? (
                        <div className="mt-0.5 text-[11px] text-ink-secondary">
                          {letterById(letter.stage).name} due today · billed{" "}
                          {letter.bills.map((b) => formatDate(b.billedOn)).join(" and ")} · SGD {formatSgd(letter.amount)}
                        </div>
                      ) : null}
                      {/* On a phone the figures fold in under the name. */}
                      <div className="tabular mt-1 text-[11px] text-ink-secondary sm:hidden">
                        Overdue {formatSgd(overdueTotal(a))} of {formatSgd(a.total)}
                        {handSent.has(a.id) ? ` · sent manually ${formatDate(handSent.get(a.id)!.at)}` : ""}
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
                    <td className="hidden px-3 py-2.5 text-[11px] sm:table-cell">
                      {handSent.has(a.id) ? (
                        <span className="text-ink-secondary">
                          {handSent.get(a.id)!.templateName.replace(" (by hand)", "")}
                          <span className="block text-ink-muted">
                            {formatDate(handSent.get(a.id)!.at)}
                          </span>
                        </span>
                      ) : (
                        <span className="text-ink-muted">Not yet</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right align-top sm:px-5 sm:align-middle">
                      {/*
                        * The wording's name is on the button, not just in the
                        * dropdown above. The dropdown chose which letter gets
                        * written and changed nothing you could see until a
                        * modal opened, which reads exactly like a control that
                        * does not work.
                        */}
                      {letter ? (
                        <button
                          type="button"
                          onClick={() => setOpen({ account: a, letter })}
                          className="rounded border border-line-hair px-2.5 py-1 text-[11px] text-ink-secondary hover:border-line-grid"
                        >
                          Read the {letterById(letter.stage).name.toLowerCase()}
                        </button>
                      ) : (
                        <span className="text-[11px] text-ink-muted">Nothing due today</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination {...rowPage.pager} />
      </Card>

      {open ? (
        <LetterModal
          account={open.account}
          letter={open.letter}
          asOf={ds.asOf}
          canAct={canAct}
          maySendIt={stages.includes(open.letter.stage)}
          onClose={() => setOpen(null)}
          alreadySent={handSent.get(open.account.id)?.at ?? null}
          onSent={() => {
            const { account, letter } = open;
            const spec = letterById(letter.stage);
            const written = {
              ...renderLetter(letter.stage, {
                companyName: account.companyName,
                grandTotal: letter.amount,
                sentOn: ds.asOf ?? new Date().toISOString().slice(0, 10),
              }),
              ...renderWording(letter.stage, wording[letter.stage], {
                companyName: account.companyName,
                grandTotal: letter.amount,
                sentOn: ds.asOf ?? new Date().toISOString().slice(0, 10),
              }),
            };
            recordEmail({
              accountId: account.id,
              companyName: account.companyName,
              period: currentPeriod(),
              /* The reminder's own ids, so it counts as this bill's letter. */
              templateId: letter.stage === "final-notice" ? "final-21st" : "reminder-7th",
              templateName: `${spec.name} (by hand)`,
              subject: written.subject,
              body: written.body,
              billedOn: letter.bills.map((b) => b.billedOn),
              /* Empty on purpose: this is the marker for a hand send. */
              to: [],
            });
            notify(
              `${account.companyName} marked as sent`,
              `${spec.name} recorded for the bill of ${letter.bills.map((b) => formatDate(b.billedOn)).join(" and ")}. It moves to the Sent manually list.`,
            );
            setOpen(null);
          }}
          onSaved={(emails) => {
            const account = open.account;
            setManualEmails(account.id, account.companyName, emails);
            notify(
              `${account.companyName} can now be emailed`,
              `${emails.length} address${emails.length === 1 ? "" : "es"} saved. They rejoin the automatic send.`,
            );
            setOpen(null);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * The letter, written out, with the address box beside it.
 *
 * Both are on the same screen deliberately. Whoever is working through this
 * list is already looking the tenant up to send the letter, which is the
 * moment they are most likely to have found an address. Making them go
 * somewhere else to record it is how the list stays 185 long.
 */
function LetterModal({
  account,
  letter,
  asOf,
  canAct,
  maySendIt,
  alreadySent,
  onClose,
  onSent,
  onSaved,
}: {
  account: Account;
  /** The letter due today: which one, for which bills, for how much. */
  letter: PlannedLetter;
  asOf: string | null;
  /** May save an address found for them: either reminder. */
  canAct: boolean;
  /** May mark this letter sent: this login was given this letter (0029). */
  maySendIt: boolean;
  alreadySent: string | null;
  onClose: () => void;
  onSent: () => void;
  onSaved: (emails: string[]) => void;
}) {
  const { notify } = useToast();
  const [typed, setTyped] = useState("");
  const { wording } = useLetterWording();

  /* In the wording saved on Settings, the same words the 12pm run sends. */
  const rendered = useMemo(() => {
    const c = {
      companyName: account.companyName,
      grandTotal: letter.amount,
      sentOn: asOf ?? new Date().toISOString().slice(0, 10),
    };
    return { ...renderLetter(letter.stage, c), ...renderWording(letter.stage, wording[letter.stage], c) };
  }, [letter, account, asOf, wording]);

  // A placeholder that never filled would otherwise go out reading
  // "{{Company_Name}}" to a real tenant. The outbox found one of these on a
  // record that had been sent, so it is checked before sending, not after.
  const leftovers = Array.from(
    new Set(rendered.body.match(/\{\{\w+\}\}/g) ?? []),
  );

  const addresses = typed
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s));

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(`${what} copied`, "Paste it into Outlook.");
    } catch {
      notify("Could not copy", "Select the text and copy it by hand.");
    }
  };

  return (
    <Modal title={account.companyName} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <StatusBadge kind="warning" label="No email address" />
          <span className="text-[11px] text-ink-muted">
            {letterById(letter.stage).name} for the bill of{" "}
            {letter.bills.map((b) => formatDate(b.billedOn)).join(" and ")} &middot; SGD {formatSgd(letter.amount)}
          </span>
        </div>

        {leftovers.length > 0 ? (
          <div className="rounded border border-line-hair bg-surface-alt px-3 py-2">
            <StatusBadge kind="critical" label="Do not send yet" />
            <p className="mt-1.5 text-[11px] leading-relaxed text-ink-secondary">
              {leftovers.join(", ")} did not fill in. Sending this would show
              the client the placeholder.
            </p>
          </div>
        ) : null}

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-xs font-medium text-ink-secondary">Subject</span>
            <button
              type="button"
              onClick={() => copy(rendered.subject, "Subject")}
              className="rounded border border-line-hair px-2 py-0.5 text-[11px] text-ink-secondary hover:border-line-grid"
            >
              Copy
            </button>
          </div>
          <p className="rounded border border-line-hair bg-surface-alt px-3 py-2 text-sm text-ink">
            {rendered.subject}
          </p>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-xs font-medium text-ink-secondary">
              Letter &middot; deadline {rendered.deadline}
            </span>
            <button
              type="button"
              onClick={() => copy(rendered.body, "Letter")}
              className="rounded border border-line-hair px-2 py-0.5 text-[11px] text-ink-secondary hover:border-line-grid"
            >
              Copy
            </button>
          </div>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded border border-line-hair bg-surface-alt px-3 py-2 text-[12px] leading-relaxed text-ink-secondary">
            {rendered.body}
          </pre>
        </div>

        {/*
          * Copying the letter was the end of the road: nothing recorded that
          * it went, so the tenant stayed on the list looking untouched and
          * the audit trail had a gap exactly where a chase had happened.
          */}
        <div className="border-t border-line-hair pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!maySendIt || leftovers.length > 0}
              onClick={onSent}
              className="rounded border border-line-hair px-3 py-2 text-xs text-ink-secondary hover:border-line-grid disabled:cursor-not-allowed disabled:opacity-40"
            >
              {alreadySent ? "Mark as sent again" : "I have sent this manually"}
            </button>
            <span className="text-[11px] text-ink-muted">
              {alreadySent
                ? `Last marked sent on ${alreadySent.slice(0, 10)}.`
                : "Records the chase against this client and this month."}
            </span>
          </div>
        </div>

        <div className="border-t border-line-hair pt-3">
          <span className="mb-1.5 block text-xs font-medium text-ink-secondary">
            Found their address? Add it and they rejoin the automatic send.
          </span>
          <div className="flex flex-wrap gap-2">
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="name@company.com, second@company.com"
              disabled={!canAct}
              className="min-w-[260px] flex-1 rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted disabled:opacity-50"
            />
            <button
              type="button"
              disabled={!canAct || addresses.length === 0}
              onClick={() => onSaved(addresses)}
              className="rounded border border-accent bg-accent px-3 py-2 text-xs font-medium text-accent-ink hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Save {addresses.length > 0 ? `${addresses.length} address${addresses.length === 1 ? "" : "es"}` : "address"}
            </button>
          </div>
          <p className="mt-1.5 text-[11px] text-ink-muted">
            Several addresses can be separated by commas. MES send to all of
            them, not just the first.
          </p>
        </div>
      </div>
    </Modal>
  );
}
