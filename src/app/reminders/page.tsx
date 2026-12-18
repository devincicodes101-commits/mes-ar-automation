"use client";

import { useReminderWindow } from "@/lib/use-reminder-window";
import { useMemo, useState } from "react";
import {
  formatSgd,
  overdueTotal,
} from "@/lib/data";
import { Account, type QueueItem } from "@/lib/types";
import {
  Template,
  type SentEmail,
  billingMonthsOf,
  deliveredOnly,
  hydrateActivity,
  useStore,
} from "@/lib/store";
import { sendLetters, sendLettersPaced, describe, type Outgoing } from "@/lib/send-letters";
import { useSession, useToast } from "@/lib/session";
import { useDataset, withManualEmails } from "@/lib/dataset";
import { currentPeriod, inSingapore } from "@/lib/schedule";
import {
  linesByAccount,
  lettersToWrite,
  remindersDueOn,
  sentReminders,
  type PlannedLetter,
} from "@/lib/reminder-timing";
import { LetterView } from "@/components/LetterView";
import { usePageTab } from "@/components/PageTabs";
import { ManualSend } from "@/components/ManualSend";
import { isManualSend } from "@/lib/manual-send";
import {
  DEADLINE_DAYS,
  LETTER_DATE_FORMAT,
  addDays,
  fillLetter,
  type LetterId,
} from "@/lib/letters";
import {
  Card,
  CardHeader,
  EmptyState,
  Modal,
  StatusBadge,
  Tag,
  TenantLink,
  PageSkeleton,
  Pagination,
} from "@/components/ui";
import { usePaged } from "@/lib/use-paged";
import { formatDate, formatDateTime, formatMonth, shownTemplateName } from "@/lib/format";
import { MailboxStrip } from "@/components/MailAccounts";
import { ChaseTimeline } from "@/components/ChaseTimeline";
import { useLetterWording } from "@/lib/use-letter-wording";

/**
 * Fills the {{placeholders}} in a template from one account.
 *
 * Two things here used to be wrong, and both showed up in the letter a tenant
 * would actually receive.
 *
 * The date was `new Date()`. Every other figure on every other screen is keyed
 * off the date inside the uploaded AR report, because MES's Flow tab opens
 * with "Pivot: AR Report Date". A letter quoting a balance as at 17 August and
 * dating itself today is quoting a figure it does not carry the date for.
 *
 * The deadline was six days for both letters. MES's own samples give six on
 * the first reminder and seven on the final notice, and the wording sits next
 * to a threat to disrupt services, so a day short is not a rounding matter.
 *
 * Both now come from letters.ts, which is also where the wording itself lives,
 * so the preview on this screen and the letter a simulation renders cannot
 * drift apart again.
 */
function merge(
  text: string,
  a: Account,
  asOf: string,
  templateId: string,
  /*
   * The billing dates a reminder is about. Its amount is their invoices'
   * total, not the tenant's whole balance. Absent for letters that are not
   * about one bill.
   */
  letter?: PlannedLetter,
): string {
  const id: LetterId | null =
    templateId === "reminder-7th"
      ? "first-reminder"
      : templateId === "final-21st"
        ? "final-notice"
        : null;

  // Templates that answer something rather than going out on a fixed day (the
  // promise confirmation, the 1FM note) have no sample from MES, so they take
  // the first reminder's spacing and its long date form.
  const fmt = LETTER_DATE_FORMAT[id ?? "first-reminder"];
  const days = DEADLINE_DAYS[id ?? "first-reminder"];

  return fillLetter(text, {
    company: a.companyName,
    code: a.customerCode,
    property: a.propertyName,
    amount: letter?.amount ?? a.total,
    overdue: overdueTotal(a),
    today: fmt.today(asOf),
    dueBy: fmt.dueBy(addDays(asOf, days)),
  });
}

/** One letter due today: the tenant, and which of their bills it is about. */
type Pending = QueueItem & { letter: PlannedLetter };

/** "15 Sep 2026", "15 Aug 2026 and 15 Sep 2026", or for more than two,
    "on 12 dates, 15 Mar 2026 to 15 Sep 2026" rather than all twelve. */
const billedDates = (l: PlannedLetter) =>
  l.bills.length <= 2
    ? l.bills.map((b) => formatDate(b.billedOn)).join(" and ")
    : `on ${l.bills.length} dates, ${formatDate(l.bills[0]!.billedOn)} to ${formatDate(l.bills[l.bills.length - 1]!.billedOn)}`;

/**
 * One letter, built once.
 *
 * The three places that send used to each merge the wording themselves, which
 * is three chances for the automatic run on the 7th to say something slightly
 * different from the one an officer reads on screen before approving it.
 */
function letterFor(
  { account, letter }: Pending,
  template: Template,
  asOf: string,
): Outgoing {
  return {
    tenantId: account.id,
    companyName: account.companyName,
    to: account.emails,
    subject: merge(template.subject, account, asOf, template.id, letter),
    body: merge(template.body, account, asOf, template.id, letter),
    templateId: template.id,
    templateName: template.name,
    billedOn: letter.bills.map((b) => b.billedOn),
    /* Which month's letter this is — from the calendar, not from asOf. The
       7th's reminder is November's reminder because it is November. */
    period: currentPeriod(),
  };
}

export default function RemindersPage() {
  const store = useStore();
  const { scope, maySend } = useSession();
  /*
   * Which of the two reminders this login may send (0029). MES split the work
   * between officers - one sends the first reminder, another the final notice
   * - so each tab is offered only to somebody given that letter. Somebody
   * given neither cannot open this screen at all.
   */
  const mayFirst = maySend("reminder-7th");
  const mayFinal = maySend("final-21st");
  const { notify } = useToast();
  /* When the 12pm run sends each wording, for the text on this screen. */
  const timing = useReminderWindow();
  const ds = withManualEmails(useDataset(), store.manualEmails);
  const [templateId, setTemplateId] = useState(mayFirst || !mayFinal ? "reminder-7th" : "final-21st");
  const [drafting, setDrafting] = useState<Pending | null>(null);
  /* The two reminders' wording, as saved on Settings and sent by the 12pm run. */
  const letterWording = useLetterWording();
  // Which sent letter is open. The Sent list below is the only place an
  // officer can see what actually went out to a tenant.
  const [opened, setOpened] = useState<string | null>(null);

  const stored =
    store.templates.find((t) => t.id === templateId) ?? store.templates[0];
  /* A reminder sent from here goes in the same words as the 12pm run's. */
  const saved =
    stored.id === "reminder-7th"
      ? letterWording.wording["first-reminder"]
      : stored.id === "final-21st"
        ? letterWording.wording["final-notice"]
        : null;
  const template: Template = saved ? { ...stored, ...saved } : stored;

  /*
   * Who is due which letter today - decided exactly as the 12pm run decides it.
   *
   * This screen used to list everyone more than 15 days past due, which was
   * the right group while letters went out on the 7th and the 21st. The run
   * now counts from each tenant's own billing date, so on MES's September file
   * the screen said 150 first reminders while the run wrote 242: two rules for
   * one question. Same functions, same window, same "really sent since this
   * bill" memory, same promise hold as src/app/api/cron/route.ts.
   */
  const todayIso = inSingapore().iso;
  const plan = useMemo(() => {
    const owing = scope(ds.accounts).filter((a) => a.total > 0);
    const due = remindersDueOn(owing, linesByAccount(owing, ds.invoices), todayIso, timing.window);
    const sent = sentReminders(store.emails);
    const decided = lettersToWrite(due, sent, timing.window);
    const promised = new Set(
      store.promises.filter((pr) => pr.promisedFor >= todayIso).map((pr) => pr.accountId),
    );
    const byId = new Map(owing.map((a) => [a.id, a]));
    /* overdue is what this letter asks for: its invoices' total. */
    const item = (a: Account, l: PlannedLetter): Pending => ({ account: a, reasons: [], priority: 0, overdue: l.amount, letter: l });
    const first: Pending[] = [];
    const final: Pending[] = [];
    /* Tenants, not letters: one tenant can be due two letters today. */
    const noEmail = new Map<string, Account>();
    for (const l of decided.write) {
      const a = byId.get(l.accountId);
      if (!a || promised.has(a.id)) continue;
      if (!a.hasContact) noEmail.set(a.id, a);
      else (l.stage === "final-notice" ? final : first).push(item(a, l));
    }
    const byOverdue = (x: QueueItem, y: QueueItem) => y.overdue - x.overdue;
    return {
      first: first.sort(byOverdue),
      final: final.sort(byOverdue),
      noEmail: Array.from(noEmail.values()),
      /* Held back by the minimum on Settings: due today, and not sent. */
      underMinimum: decided.held.filter((h) => h.reason === "minimum"),
    };
  }, [ds, scope, store.emails, store.promises, timing.window, todayIso]);


  /**
   * Automatic sending, which MES asked for and confirmed through DeVinci.
   *
   * On the 7th and the 21st the batch goes out on its own. Nobody reads it
   * first: that is the point of the request, and it overrides the review step
   * in proposal 4.5, so the screen states which mode it is in.
   *
   * Two guards that are not optional. It only ever fires for the wording due
   * today, and only for tenants who have not already had that wording, so a
   * page refresh cannot send a second copy. A tenant with no email address is
   * skipped and stays on the call list rather than being counted as chased.
   *
   * This runs in the browser because there is no scheduler yet. When the
   * backend exists this same decision moves there and the screen only reports
   * what it did. Nothing about the rules changes.
   */
  /*
   * Retired on 4 October.
   *
   * A sender lived here: on the 7th or the 21st, whenever anybody opened this
   * screen with automatic sending on, the browser sent the whole batch. It was
   * written "because there is no scheduler yet", and said that when one
   * existed the decision would move there. It exists - the 12pm run -
   * and reminders are now counted from each tenant's billing date. Left here,
   * this would have chased a tenant on the 7th as well as on their own date,
   * and how often depended on who happened to open which page.
   *
   * The screen still sends: an officer can send any group, or any one letter,
   * by hand. Those go through /api/send with the same template ids, and the
   * schedule counts them, so it does not send the same letter again for that
   * bill.
   */

  /*
   * One view at a time, instead of the whole month stacked down the page.
   *
   * This screen printed every stage at once - who is due a first reminder,
   * who cannot be emailed, and everything already sent - and the client read
   * that as the system explaining its own workflow at them rather than
   * showing them today's work. Same content, one part at a time, chosen here.
   *
   * "By hand" and "Sent" were also their own entries in the left menu, which
   * made three places for one job. They are tabs now and those entries are
   * hidden; the pages still answer on their own URLs.
   */
  /* "byhand": Send By Hand, one menu entry with the reminders since 24
     October - the same letters, for the tenants with no address. */
  type View = "first" | "final" | "sent" | "all" | "byhand";
  const views: View[] = [
    ...(mayFirst ? (["first"] as const) : []),
    ...(mayFinal ? (["final"] as const) : []),
    "sent",
    "all",
    "byhand",
  ];
  const [view, setView] = usePageTab<View>(views, views[0]!);

  /* Finding one tenant, which is how an officer actually uses this: somebody
     rings up asking whether their reminder went out. */
  const [find, setFind] = useState("");
  const matches = (hay: (string | null | undefined)[]) => {
    const q = find.trim().toLowerCase();
    if (q === "") return true;
    return hay.some((h) => (h ?? "").toLowerCase().includes(q));
  };

  const [bulk, setBulk] = useState(false);
  /* Sending now goes over the network, so the button has to be able to say so
     and to refuse a second press while the first batch is still going. */
  const [sending, setSending] = useState(false);
  /* How far a paced "Send all" has got, for the button. */
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const pending = (view === "final" ? plan.final : plan.first).filter((q) =>
    matches([q.account.companyName, q.account.customerCode, ...q.account.emails]),
  );
  /* Whether this login may send the letters on the tab in front of them. */
  const mayThis = view === "final" ? mayFinal : mayFirst;


  /* Tab counts, from the same plan the lists use, so a number on a tab and
     the list behind it can never disagree - and neither can disagree with
     what the 12pm run will write. */
  const pendingFirst = plan.first.length;
  const pendingFinal = plan.final.length;

  /* Which wording the Sent list shows. "all" keeps every letter, including
     the ones that are neither reminder, such as a promise confirmation. */
  const [sentKind, setSentKind] = useState<"all" | "first" | "final" | "manual">("all");
  /* Which billing month the Sent list shows (30 November: MES want each
     letter filed under the billing month it chased, not the day it went).
     "all", a month as YYYY-MM, or "none" for letters with no billing date. */
  const [sentMonth, setSentMonth] = useState<string>("all");
  const sentMatching = store.emails.filter((e) =>
    matches([e.companyName, e.subject, e.templateName]),
  );
  /* Every month any letter was about, newest first. From all letters rather
     than the searched ones, so a month does not vanish from the list while
     somebody is typing a name. */
  const sentMonths = Array.from(new Set(store.emails.flatMap(billingMonthsOf))).sort().reverse();
  const sentUndated = store.emails.some((e) => billingMonthsOf(e).length === 0);
  const inSentMonth = (e: (typeof store.emails)[number]) => {
    if (sentMonth === "all") return true;
    const months = billingMonthsOf(e);
    return sentMonth === "none" ? months.length === 0 : months.includes(sentMonth);
  };
  const sentFound = sentMatching.filter(inSentMonth);
  const sentFirst = sentFound.filter((e) => e.templateId === "reminder-7th");
  const sentFinal = sentFound.filter((e) => e.templateId === "final-21st");
  /* Sent from the Manual send tab, or marked there as sent from Outlook. */
  const sentManual = sentFound.filter(isManualSend);
  const sentShown =
    sentKind === "first"
      ? sentFirst
      : sentKind === "final"
        ? sentFinal
        : sentKind === "manual"
          ? sentManual
          : sentFound;

  /* A page at a time: a month's first reminders run to a few hundred. */
  const listKey = `${view}|${find}|${sentKind}|${sentMonth}`;
  const pendingPage = usePaged(pending, listKey);
  const sentPage = usePaged(sentShown, listKey);

  /* Until the reminder timing has arrived, the page's shape rather than a
     list worked out from the built-in default days. */
  if (timing.source === "loading" || letterWording.source === "loading") return <PageSkeleton />;

  return (
    <div className="space-y-5">
      {/* Where somebody first notices nothing has gone out, so the answer
          and the button are here rather than a screen away. */}
      <MailboxStrip />

      {/* The four tiles that were here said the same four numbers the tabs
          below now carry, one row apart - ready to send, sent so far, no email
          address, and a count of wordings nobody acts on. A figure stated
          twice on one screen is a figure somebody has to reconcile. */}

      {/* One row to pick the part of the job, and one box to find a tenant. */}
      <Card className="flex flex-col gap-3 px-4 py-3 sm:px-5 lg:flex-row lg:items-center">
        <div className="flex flex-wrap gap-1 rounded-lg bg-surface-alt p-1" role="tablist" aria-label="Which reminders to show">
          {([
            ["first", "First reminder", pendingFirst],
            ["final", "Final notice", pendingFinal],
            /* Delivered only. The list below still shows the rest, marked
               "not delivered", so a letter that did not go is findable. */
            ["sent", "Sent", deliveredOnly(store.emails).length],
            /* Every tenant and where they stand, which used to sit on The
               Schedule and repeat these tabs there. */
            ["all", "All clients", null],
            ["byhand", "Manual send", null],
          ] as const)
            /* Only the reminders this login was given. */
            .filter(([key]) => (views as readonly string[]).includes(key))
            .map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={view === key}
              onClick={() => {
                setView(key);
                if (key === "first") setTemplateId("reminder-7th");
                if (key === "final") setTemplateId("final-21st");
              }}
              className={`min-w-[30%] flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-[13px] sm:min-w-0 lg:flex-none ${
                view === key
                  ? "bg-surface font-medium text-accent-text shadow-sm"
                  : "text-ink-muted hover:text-ink-secondary"
              }`}
            >
              {label}
              {count !== null ? <span className="ml-1.5 tabular opacity-70">{count}</span> : null}
            </button>
          ))}
        </div>

        {view !== "all" && view !== "byhand" ? (
        <label className="flex items-center gap-2 lg:ml-auto">
          <span className="sr-only">Find a client</span>
          <input
            id="reminder-find"
            type="search"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            placeholder="Find a client or email address"
            className="w-full rounded-md border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted sm:py-1.5 sm:text-xs lg:w-64"
          />
        </label>
        ) : null}
      </Card>

      {view === "byhand" ? (
        <ManualSend
          onShowSent={() => {
            setView("sent");
            setSentKind("manual");
          }}
        />
      ) : null}

      {/* The tenants due a letter with no address to send it to. Their list
          is on the Manual send tab; one line here rather than the same list twice. */}
      {/* Held back by the minimum on Settings, said rather than left out:
          a tenant missing from the list with no reason looks like a fault. */}
      {(view === "first" || view === "final") && timing.window.minAmount > 0 && plan.underMinimum.length > 0 ? (
        <div className="rounded-lg border border-line-hair bg-surface px-4 py-3 text-sm text-ink-secondary sm:px-5">
          <b className="text-ink">
            {plan.underMinimum.length} {plan.underMinimum.length === 1 ? "letter" : "letters"}
          </b>{" "}
          due today {plan.underMinimum.length === 1 ? "is" : "are"} for less than the SGD{" "}
          {formatSgd(timing.window.minAmount)} minimum set on Settings, so{" "}
          {plan.underMinimum.length === 1 ? "it is" : "they are"} not sent. All clients marks{" "}
          {plan.underMinimum.length === 1 ? "it" : "them"}.
        </div>
      ) : null}

      {(view === "first" || view === "final") && plan.noEmail.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line-hair bg-surface px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <span className="text-ink-secondary">
            <b className="text-ink">
              {plan.noEmail.length} {plan.noEmail.length === 1 ? "client" : "clients"}
            </b>{" "}
            due a letter today {plan.noEmail.length === 1 ? "has" : "have"} no email address.
          </span>
          <button
            type="button"
            onClick={() => setView("byhand")}
            className="self-start rounded border border-line-hair px-3 py-1.5 text-xs text-ink-secondary sm:self-auto"
          >
            Send theirs manually
          </button>
        </div>
      ) : null}

      {view === "first" || view === "final" ? (
      <Card>
        <CardHeader
          title={view === "final" ? "Final notices due" : "First reminders due"}
          hint={`The 12pm run sends these ${(() => {
            const n = view === "final" ? timing.window.final : timing.window.first;
            return `${n} ${n === 1 ? "day" : "days"}`;
          })()} after each client's billing date. You can send them early from here.`}
          right={
            <div className="flex flex-wrap items-center gap-2">
              {/* The wording follows the tab. A dropdown here as well was a
                  second way to choose the same thing, which is what made this
                  screen read as two screens stacked. */}
              {/* MES send these as one batch, not one at a time. Their
                  workflow calls the 7th and the 21st a bulk email. */}
              <button
                type="button"
                onClick={() => setBulk(true)}
                disabled={pending.length === 0 || !mayThis}
                className="rounded-md border border-accent bg-accent px-3.5 py-1.5 text-xs font-medium text-accent-ink"
              >
                {pending.length === 0 ? "Nothing to send" : `Send all ${pending.length}`}
              </button>
            </div>
          }
        />

        {pending.length === 0 ? (
          <EmptyState
            title={`No clients for the ${template.name.toLowerCase()}`}
            body={
              view === "final"
                ? "Nobody is due a final notice today."
                : "Nobody is due a first reminder today."
            }
          />
        ) : (
          <ul className="divide-y divide-line-grid">
            {pendingPage.shown.map((item) => (
              <li
                key={item.account.id}
                className="flex flex-col gap-2 px-4 py-3.5 hover:bg-surface-alt sm:flex-row sm:items-center sm:gap-4 sm:px-5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <TenantLink
                      id={item.account.id}
                      name={item.account.companyName}
                      className="font-medium text-ink"
                    />
                    {item.account.isOneFm ? <Tag>1FM</Tag> : null}
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-ink-muted">
                    {item.account.emails.join(", ")}
                  </p>
                </div>
                <div className="tabular shrink-0 text-xs text-ink-secondary sm:text-right">
                  SGD {formatSgd(item.overdue)}
                  <div className="text-[11px] text-ink-muted">
                    {item.letter.bills.reduce((n, b) => n + b.invoices.length, 0)} invoices billed {billedDates(item.letter)}
                  </div>
                </div>
                {mayThis ? (
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      onClick={() => setDrafting(item)}
                      className="rounded-md border border-accent px-3 py-1.5 text-xs font-medium text-accent-text hover:bg-accent-wash"
                    >
                      Read and send
                    </button>
                  </div>
                ) : (
                  <span className="shrink-0 text-[11px] text-ink-muted">
                    View only
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <Pagination {...pendingPage.pager} />
      </Card>
      ) : null}

      {view === "sent" ? (
        <Card>
          <CardHeader
            title="Sent"
            hint={
              store.emails.length > deliveredOnly(store.emails).length
                ? `${deliveredOnly(store.emails).length} delivered · ${store.emails.length - deliveredOnly(store.emails).length} not sent, marked below`
                : "Newest first. Open one to read the letter."
            }
            right={
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <select
                value={sentMonth}
                onChange={(e) => setSentMonth(e.target.value)}
                aria-label="Billing month"
                className="w-full rounded-md border bg-surface px-2.5 py-2 text-sm text-ink sm:w-auto sm:py-1.5 sm:text-xs"
              >
                <option value="all">All billing months</option>
                {sentMonths.map((m) => (
                  <option key={m} value={m}>
                    {formatMonth(m)} billing ({sentMatching.filter((e) => billingMonthsOf(e).includes(m)).length})
                  </option>
                ))}
                {sentUndated ? (
                  <option value="none">
                    No billing month ({sentMatching.filter((e) => billingMonthsOf(e).length === 0).length})
                  </option>
                ) : null}
              </select>
              <div className="flex gap-1 rounded-md bg-surface-alt p-1" role="group" aria-label="Which letters to show">
                {(
                  [
                    ["all", "All", sentFound.length],
                    ["first", "First reminder", sentFirst.length],
                    ["final", "Final notice", sentFinal.length],
                    ["manual", "Manual send", sentManual.length],
                  ] as const
                ).map(([key, label, count]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSentKind(key)}
                    aria-pressed={sentKind === key}
                    className={`whitespace-nowrap rounded px-3 py-1 text-xs ${
                      sentKind === key
                        ? "bg-surface font-medium text-accent-text shadow-sm"
                        : "text-ink-muted hover:text-ink-secondary"
                    }`}
                  >
                    {label} <span className="tabular opacity-70">{count}</span>
                  </button>
                ))}
              </div>
              </div>
            }
          />
          {sentShown.length === 0 ? (
            <EmptyState
              title={
                (sentKind === "first"
                  ? "No first reminders sent"
                  : sentKind === "final"
                    ? "No final notices sent"
                    : sentKind === "manual"
                      ? "Nothing sent manually"
                      : "Nothing sent yet") +
                (sentMonth === "all"
                  ? ""
                  : sentMonth === "none"
                    ? " without a billing month"
                    : ` for ${formatMonth(sentMonth)} billing`)
              }
              body="Letters appear here as soon as they go out."
            />
          ) : null}
          <ul className="divide-y divide-line-grid">
            {sentPage.shown.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  onClick={() => setOpened(e.id)}
                  className="flex w-full flex-col gap-2 px-4 py-3 text-left hover:bg-surface-alt sm:flex-row sm:gap-4 sm:px-5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">
                      {e.companyName}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-ink-muted">
                      {e.subject}
                    </p>
                    <BillingLine email={e} />
                    <p className="mt-0.5 text-[11px] font-medium text-accent-text">
                      Read the letter
                    </p>
                  </div>
                  <div className="shrink-0 text-[11px] text-ink-muted sm:text-right">
                    <StatusBadge
                      kind={e.simulated ? "critical" : "good"}
                      label={e.simulated ? `${shownTemplateName(e.templateName)} · not sent` : shownTemplateName(e.templateName)}
                    />
                    <div className="mt-1">{formatDateTime(e.at)}</div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
          <Pagination {...sentPage.pager} />
        </Card>
      ) : null}

      {view === "all" ? <ChaseTimeline /> : null}

      {opened ? (
        (() => {
          const e = store.emails.find((x) => x.id === opened);
          if (!e) return null;
          return (
            <Modal
              wide
              title={`Sent to ${e.companyName}`}
              onClose={() => setOpened(null)}
            >
              <LetterView email={e} compact />
            </Modal>
          );
        })()
      ) : null}

      {drafting ? (
        <Draft
          item={drafting}
          template={template}
          asOf={ds.asOf}
          onClose={() => setDrafting(null)}
        />
      ) : null}


      {bulk ? (
        <Modal
          wide
          title={`Send the ${template.name.toLowerCase()} to ${pending.length} clients`}
          onClose={() => setBulk(false)}
        >
          <p className="text-xs leading-relaxed text-ink-secondary">
            The same wording goes to everyone below, with each client&apos;s own
            name and the total for that billing date filled in. Nothing has
            been sent yet.
          </p>

          <div className="mt-3 max-h-[42vh] overflow-auto rounded-md border border-line-hair">
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 bg-surface-alt">
                <tr className="text-left">
                  <th className="border-b border-line-grid px-3 py-2 font-medium text-ink-muted">
                    Client
                  </th>
                  <th className="border-b border-line-grid px-3 py-2 font-medium text-ink-muted">
                    Going to
                  </th>
                  <th className="border-b border-line-grid px-3 py-2 text-right font-medium text-ink-muted">
                    Asked for
                  </th>
                </tr>
              </thead>
              <tbody>
                {pending.map((q) => (
                  <tr key={`${q.account.id}|${q.letter.billedOn}`} className="border-b border-line-grid">
                    <td className="px-3 py-1.5 text-ink">
                      {q.account.companyName}
                    </td>
                    <td className="px-3 py-1.5 text-ink-muted">
                      {q.account.emails.join(", ")}
                    </td>
                    <td className="tabular px-3 py-1.5 text-right text-ink">
                      {formatSgd(q.letter.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line-hair pt-4">
            <button
              type="button"
              disabled={sending}
              onClick={async () => {
                setSending(true);
                setProgress(null);
                /* In batches with a pause between, the same pace as the 12pm
                   run, so a long list cannot outrun the route or the inbox
                   providers. See sendLettersPaced. */
                const report = await sendLettersPaced(
                  pending.map((q) => letterFor(q, template, ds.asOf)),
                  (done, total) => setProgress({ done, total }),
                );
                setSending(false);
                setProgress(null);
                const said = describe(report, template.name);
                notify(said.title, said.detail);
                await hydrateActivity(true);
                /* Kept open when any were refused, so the tenants that did not
                   go are still in front of the person who pressed it. */
                if (report.sent > 0 && report.blocked + report.failed === 0) setBulk(false);
              }}
              className="rounded-md border border-accent bg-accent px-4 py-2 text-sm font-medium text-accent-ink"
            >
              {sending
                ? progress
                  ? `Sending... ${progress.done} of ${progress.total}`
                  : "Sending..."
                : `Send all ${pending.length}`}
            </button>
            <button
              type="button"
              onClick={() => setBulk(false)}
              className="rounded border border-line-hair px-4 py-2 text-sm text-ink-secondary hover:border-line-strong hover:text-ink"
            >
              Cancel
            </button>
            <p className="text-[11px] text-ink-muted">
              {pending.reduce((n, q) => n + q.account.emails.length, 0)}{" "}
              recipients in total
            </p>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function Draft({
  item,
  template,
  asOf,
  onClose,
}: {
  /** The tenant, and the bills this letter is about. */
  item: Pending;
  template: Template;
  /** The uploaded report's date, which is what the letter dates itself by. */
  asOf: string;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const { account, letter } = item;
  const [subject, setSubject] = useState(
    merge(template.subject, account, asOf, template.id, letter),
  );
  const [body, setBody] = useState(
    merge(template.body, account, asOf, template.id, letter),
  );

  const [sending, setSending] = useState(false);

  /*
   * The subject and body are the ones on screen, not the template's.
   *
   * This letter can be edited before it goes, and the point of reading it is
   * being able to change it. Sending the unedited template while showing the
   * edited one would make the review step a decoration.
   */
  async function send() {
    setSending(true);
    const report = await sendLetters([
      {
        tenantId: account.id,
        companyName: account.companyName,
        to: account.emails,
        subject,
        body,
        templateId: template.id,
        templateName: template.name,
        period: currentPeriod(),
        billedOn: letter.bills.map((b) => b.billedOn),
      },
    ]);
    setSending(false);

    const said = describe(report, template.name);
    notify(
      report.sent > 0 ? `${template.name} sent to ${account.companyName}` : said.title,
      report.sent > 0
        ? `${account.emails.length} recipient${account.emails.length === 1 ? "" : "s"}, accepted by the mail server`
        : said.detail,
    );
    await hydrateActivity(true);

    /* Closed only when it went. A letter that was refused leaves the window
       open with the reason on screen, rather than vanishing as though it had
       been sent. */
    if (report.sent > 0) onClose();
  }

  return (
    <Modal
      wide
      title={`${template.name} to ${account.companyName}`}
      onClose={onClose}
    >
      <div className="space-y-4">
        <div className="rounded border border-line-hair bg-surface-alt px-3 py-2">
          <p className="text-[11px] text-ink-muted">To</p>
          <p className="mt-0.5 break-all text-xs text-ink">
            {account.emails.join("; ")}
          </p>
        </div>

        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-ink-secondary">
            Subject
          </span>
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            className="w-full rounded-md border bg-surface px-3 py-2 text-sm text-ink"
          />
        </label>

        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-ink-secondary">
            Message, edit anything you want before sending
          </span>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={14}
            className="w-full rounded-md border bg-surface px-3 py-2 text-sm leading-relaxed text-ink"
          />
        </label>

        <div className="flex flex-wrap items-center gap-2 border-t border-line-hair pt-4">
          <button
            type="button"
            onClick={send}
            disabled={sending}
            className="rounded-md border border-accent bg-accent px-4 py-2 text-sm font-medium text-accent-ink"
          >
            {sending ? "Sending..." : "Send this email"}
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
    </Modal>
  );
}

/**
 * Which billing month a sent letter chased, under its subject in the Sent list.
 *
 * The month, then the billing dates themselves: an officer asked "which bill
 * was this about" needs the date, and the month is what the filter above
 * files it under. Nothing for a letter that is not a reminder.
 */
function BillingLine({ email }: { email: SentEmail }) {
  const months = billingMonthsOf(email);
  const reminder = email.templateId === "reminder-7th" || email.templateId === "final-21st";
  if (months.length === 0) {
    return reminder ? (
      <p className="mt-0.5 text-[11px] text-ink-muted">Billing month not recorded</p>
    ) : null;
  }
  const dates = Array.from(new Set(email.billedOn ?? [])).sort();
  return (
    <p className="mt-0.5 text-[11px] text-ink-secondary">
      <span className="font-medium text-ink">{months.map(formatMonth).join(", ")} billing</span>
      {" · "}
      {dates.length <= 2
        ? `${dates.length === 1 ? "bill" : "bills"} of ${dates.map(formatDate).join(" and ")}`
        : `${dates.length} billing dates, ${formatDate(dates[0])} to ${formatDate(dates[dates.length - 1])}`}
    </p>
  );
}
