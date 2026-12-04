import { feeAge, feeBillsOf, type FeeBill } from "./billing-cycles.ts";
import raw from "./mock/arData.json" with { type: "json" };
import { exactOverdue, exactSevere, sumExact } from "./money.ts";
import { formatDate as formatDay } from "./format.ts";
import type {
  Account,
  ArData,
  BucketKey,
  Invoice,
  QueueItem,
  QueueReason,
} from "./types";

/**
 * Prototype data layer.
 *
 * Every value here is parsed from the two workbooks MES supplied, so the
 * screens show their real tenants and real balances. When the FastAPI backend
 * lands, only this module changes: the components read from these functions,
 * never from the JSON directly.
 */
export const data = raw as unknown as ArData;

export const AS_OF = data.asOfSummary;

export function allAccounts(): Account[] {
  return data.accounts;
}

export function accountById(id: string): Account | undefined {
  return data.accounts.find((a) => a.id === id);
}

const norm = (s: string) => s.trim().replace(/\.$/, "").toUpperCase();

/**
 * Invoice lookups take the invoice list explicitly. Screens pass whatever the
 * active dataset holds, so an uploaded file is used rather than the sample.
 * The default keeps older call sites working.
 */
/**
 * An account's lines: by customer code and dormitory, as the 12pm run joins them.
 *
 * This matched on company name, and the name on a line is not the name on the
 * account. The account takes its name from the customer's heading row; each
 * line carries NetSuite's Company Name column, which in MES's September export
 * differs from the heading for 54 customers - a trailing full stop, a renamed
 * company, sometimes another customer entirely. Those 54 had no lines on any
 * screen that asked this function: no billing date on the Schedule ("54 carry
 * no billing date in this file"), none on their Call List row or their own
 * page, and a late fee worked out from the buckets instead of their lines -
 * while the 12pm run and Reminder Emails, which join on the code, saw every
 * bill. The run's join is the right one: a code is what NetSuite keys on.
 *
 * A line with no code (the sample data, and older summary uploads) still
 * falls back to the name, which is the only thing it has.
 */
export function invoicesForAccount(
  account: Account,
  invoices: Invoice[] = data.invoices as Invoice[],
): Invoice[] {
  const key = norm(account.companyName);
  return invoices.filter((i) => {
    const line = i as Invoice & { customerCode?: string; property?: string };
    return line.customerCode && line.property
      ? `${line.customerCode}-${line.property}`.toLowerCase() === account.id
      : norm(i.companyName) === key;
  });
}

/** Balance sitting at 30 days or worse. This is what MES actually chases. */
/**
 * What is past the trigger line, meaning everything outside Current.
 *
 * Worth knowing what that is in days. MES count anything up to and including
 * 15 days past due as Current, so this is "more than 15 days overdue", not
 * "more than 30". The proposal and MES both call it the 30-day trigger line
 * because the first bucket past it is labelled "30 days", and that name is
 * kept here so the screens match the language MES use.
 *
 * It is the right measure for deciding who to chase. It is the wrong measure
 * for the late payment fee, which falls due at 14 days and is therefore still
 * inside Current: see feesDue.
 */
export function overdueTotal(a: Account): number {
  /*
   * Never below nothing. A credit note sitting in an old bucket nets against
   * what is overdue, which is right, but a tenant whose old buckets are all
   * credit owes nothing overdue - not -365.83 of it. That figure reached the
   * tenant page, the manager balances and every total as a negative debt
   * (found 24 October).
   */
  return Math.max(0, a.buckets.d30 + a.buckets.d60 + a.buckets.d90 + a.buckets.d90plus);
}

export function severeTotal(a: Account): number {
  return Math.max(0, a.buckets.d90 + a.buckets.d90plus);
}

/**
 * Money whose due date has passed, per account.
 *
 * ---------------------------------------------------------------------------
 * Why this is not overdueTotal
 *
 * There are two meanings of "late" in this system and they are not the same
 * number. overdueTotal above adds the four aging buckets, which is how MES
 * present a balance on a report. Their first bucket, "Current", holds anything
 * up to fifteen days past its due date - it is a reporting band, not a claim
 * that the money is not yet owed.
 *
 * Chasing runs off the deadline instead. MES bill on the 15th, payment falls
 * due around the 30th, and the first reminder goes out on the 7th: about a
 * week late. Asking overdueTotal who to chase answered "nobody", because a
 * week late is still Current, and the tenant was not written to until the 7th
 * of the month after - every reminder a month late.
 *
 * Hamad found it with the plainest possible case, which is the one MES's whole
 * cycle is built around: billed 15 July, due 30 July, reminded 7 August.
 *
 * Counted from the lines rather than the buckets because the bucket is a band
 * and the line carries the actual day count. A credit note past its date
 * subtracts, so an account in credit is still not chased.
 */
export function pastDueByAccount(
  invoices: readonly {
    customerCode?: string;
    property?: string;
    age: number | null;
    openBalance: number;
  }[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of invoices) {
    // Due today is not late. Negative means the date has not arrived.
    if (line.age === null || line.age <= 0) continue;
    if (!line.customerCode || !line.property) continue;
    // The same id the parser and the database both give an account.
    const id = `${line.customerCode}-${line.property}`.toLowerCase();
    out.set(id, Math.round(((out.get(id) ?? 0) + line.openBalance) * 100) / 100);
  }
  return out;
}

export function isInCredit(a: Account): boolean {
  return a.total < 0;
}

export interface Kpis {
  outstanding: number;
  overdue: number;
  severe: number;
  actionable: number;
  inCredit: number;
  accounts: number;
}

export function kpis(accounts: Account[]): Kpis {
  const counted = accounts.reduce<Kpis>(
    (acc, a) => {
      acc.accounts += 1;
      acc.outstanding += a.total;
      acc.overdue += overdueTotal(a);
      acc.severe += severeTotal(a);
      if (isInCredit(a)) acc.inCredit += 1;
      // An account in credit is never chased, whatever its aging columns say.
      if (!isInCredit(a) && overdueTotal(a) > 0) acc.actionable += 1;
      return acc;
    },
    {
      outstanding: 0,
      overdue: 0,
      severe: 0,
      actionable: 0,
      inCredit: 0,
      accounts: 0,
    },
  );
  /* The money, made the way MES make their own totals: exact, rounded once.
     The counts above still decide on the rounded figures. */
  return {
    ...counted,
    outstanding: sumExact(accounts, (x) => x.total),
    overdue: sumExact(accounts, exactOverdue),
    severe: sumExact(accounts, exactSevere),
  };
}

export function bucketTotals(accounts: Account[]): Record<BucketKey, number> {
  /* Exact, rounded once per column - see money.ts. */
  return {
    current: sumExact(accounts, (x) => x.buckets.current),
    d30: sumExact(accounts, (x) => x.buckets.d30),
    d60: sumExact(accounts, (x) => x.buckets.d60),
    d90: sumExact(accounts, (x) => x.buckets.d90),
    d90plus: sumExact(accounts, (x) => x.buckets.d90plus),
  };
}

/**
 * Deterministic queue ranking. No AI anywhere near this: MES asked for
 * predictable behaviour on anything involving money.
 */
export function buildQueue(
  accounts: Account[],
  /**
   * Fees this system has raised, counted per tenant.
   *
   * MES escalate a tenant at three late fees. That test read only the late
   * fee lines in the uploaded report, which is NetSuite's count, and a fee
   * raised on the 16th does not reach NetSuite until somebody at MES enters
   * it. So a tenant this system had charged three months running still
   * counted as zero, and the rule MES asked for never once fired.
   *
   * Optional: left out, the count is NetSuite's alone, which is the old
   * behaviour and is what the sample data has.
   */
  raisedByUs: ReadonlyMap<string, number> = new Map(),
  /**
   * Money past its due date, per account, from pastDueByAccount.
   *
   * Optional, so every existing caller keeps the behaviour it had. Supplied,
   * a tenant inside their first fortnight of lateness produces a reason and
   * stays in the queue - without it they produced none and were dropped here,
   * before stillOwing ever saw them.
   */
  pastDue: ReadonlyMap<string, number> = new Map(),
): QueueItem[] {
  const items: QueueItem[] = [];

  for (const account of accounts) {
    // Never chase a tenant who is in credit.
    if (isInCredit(account)) continue;

    const overdue = overdueTotal(account);
    const reasons: QueueReason[] = [];

    /* Both counts, added. A fee is a fee whether MES have billed it yet or
       not — the tenant has been charged either way, and the escalation is
       about their behaviour, not about how far the paperwork has got. */
    const fees = account.lateFeeCount + (raisedByUs.get(account.id) ?? 0);

    const due = pastDue.get(account.id) ?? 0;

    if (due > 0) reasons.push("past-due");
    if (overdue > 0) reasons.push("aging-30");
    if (severeTotal(account) > 0) reasons.push("aging-90");
    if (fees >= 3) reasons.push("repeat-late-fees");
    if (!account.hasContact && (overdue > 0 || due > 0)) reasons.push("no-contact");
    if (account.legacyNote) reasons.push("promise-broken");

    if (reasons.length === 0) continue;

    let priority = 0;
    priority += severeTotal(account) * 3;
    priority += account.buckets.d60 * 2;
    priority += account.buckets.d30;
    priority += fees * 500;
    if (account.status === "Terminated") priority *= 0.6;

    items.push({ account, reasons, priority, overdue });
  }

  return items.sort((a, b) => b.priority - a.priority);
}

export function formatSgd(value: number, opts?: { sign?: boolean }): string {
  const abs = Math.abs(value);
  const s = abs.toLocaleString("en-SG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (value < 0) return opts?.sign ? `(${s})` : `-${s}`;
  return s;
}

/** "22 Oct 2026", Singapore time, the one date format on every screen. */
export function formatDate(iso: string | null): string {
  if (!iso) return "";
  return formatDay(iso);
}

/** The worst bucket an account has money sitting in. Used on the call form. */
export function worstBucket(a: Account): string {
  if (a.buckets.d90plus > 0) return "More than 90 days";
  if (a.buckets.d90 > 0) return "90 days";
  if (a.buckets.d60 > 0) return "60 days";
  if (a.buckets.d30 > 0) return "30 days";
  return "Current";
}

/* ------------------------------------------------ revenue type segmentation */

/** The detailed report labels buckets in words. Map them onto our keys. */
const BUCKET_FROM_LABEL: Record<string, BucketKey> = {
  Current: "current",
  "30 days": "d30",
  "60 days": "d60",
  "90 days": "d90",
  "More than 90 days": "d90plus",
};

/**
 * How overdue a charge is, from MES's own formula. Their Formula tab spells it
 * out, and it agrees with the Aging column on all 173 rows of their export:
 *
 *   IF(Age<=15,"Current", 16..45 "30 days", 46..75 "60 days",
 *      76..105 "90 days", else "More than 90 days")
 *
 * Fifteen days rather than zero because that is the grace period: rent falls
 * due on the 1st and the late fee lands on the 15th.
 *
 * Worth computing rather than copying their label. The label is a formula in
 * their spreadsheet and a formula can be dragged one row short. Calculating it
 * here means a disagreement is visible instead of inherited.
 */
export function bucketForAge(age: number): BucketKey {
  if (age <= 15) return "current";
  if (age <= 45) return "d30";
  if (age <= 75) return "d60";
  if (age <= 105) return "d90";
  return "d90plus";
}

/** The label MES print, for the same age. */
export function bucketLabelForAge(age: number): string {
  return BUCKET_LABEL[bucketForAge(age)];
}

/**
 * Which age group a line belongs in, counted from its billing date.
 *
 * MES, 14 October: "We can ignore these 2 columns. Pls take reference from
 * Billing date." The two columns are Age and Aging, and their own screenshot
 * showed why: ages of -1 sitting in Current. So the groups are counted from
 * the billing date to the report date, and the Age column is not read.
 *
 * The boundaries are MES's own formula moved onto the billing date. Their
 * formula counted from the due date with 15 days' grace - Current up to 15
 * days past due - and the due date is the billing date plus 15 days on 4,933
 * of the 5,214 September lines. So Current is up to 30 days after billing,
 * and each group after it another 30. On those 4,933 lines nothing moves.
 * The 281 lines with a different credit period now age from when they were
 * billed, which is what MES asked for. Not yet confirmed by MES.
 */
export function bucketForBillingAge(daysSinceBilled: number): BucketKey {
  if (daysSinceBilled <= 30) return "current";
  if (daysSinceBilled <= 60) return "d30";
  if (daysSinceBilled <= 90) return "d60";
  if (daysSinceBilled <= 120) return "d90";
  return "d90plus";
}

/** The label MES print for an age group. */
export function bucketLabel(key: BucketKey): string {
  return BUCKET_LABEL[key];
}

const BUCKET_LABEL: Record<BucketKey, string> = {
  current: "Current",
  d30: "30 days",
  d60: "60 days",
  d90: "90 days",
  d90plus: "More than 90 days",
};

export interface RevenueRow {
  type: string;
  buckets: Record<BucketKey, number>;
  total: number;
  invoices: number;
  companies: number;
  isOneFm: boolean;
}

/**
 * Splits the outstanding balance by what it is actually for, so the officer can
 * see whether a balance is rent, maintenance raised through 1FM, or a fee.
 * Proposal 4.3.
 *
 * Built from the invoice level report, which in the sample covers fewer
 * tenants than the summary. The screen says so rather than hiding it.
 */
export function revenueBreakdown(
  accounts: Account[],
  invoices: Invoice[] = data.invoices as Invoice[],
): RevenueRow[] {
  const names = new Set(accounts.map((a) => norm(a.companyName)));
  const rows = new Map<string, RevenueRow>();

  for (const inv of invoices) {
    if (!names.has(norm(inv.companyName))) continue;

    const row =
      rows.get(inv.revenueType) ??
      ({
        type: inv.revenueType,
        buckets: { current: 0, d30: 0, d60: 0, d90: 0, d90plus: 0 },
        total: 0,
        invoices: 0,
        companies: 0,
        isOneFm: false,
      } as RevenueRow);

    const key = BUCKET_FROM_LABEL[inv.bucket];
    if (key) row.buckets[key] += inv.openBalance;
    row.total += inv.openBalance;
    row.invoices += 1;
    if (inv.isOneFm) row.isOneFm = true;
    rows.set(inv.revenueType, row);
  }

  // Count distinct companies per revenue type.
  const out = Array.from(rows.values());
  for (const row of out) {
    row.companies = new Set(
      invoices
        .filter(
          (i) => i.revenueType === row.type && names.has(norm(i.companyName)),
        )
        .map((i) => norm(i.companyName)),
    ).size;
  }

  return out.sort((a, b) => b.total - a.total);
}

/** Every revenue type present in the data, for filter menus. */
export function revenueTypes(
  invoices: Invoice[] = data.invoices as Invoice[],
): string[] {
  return Array.from(new Set(invoices.map((i) => i.revenueType))).sort();
}

/* ------------------------------------------------------- recurring reports */

/**
 * Proposal 4.7. Three reports go out on a schedule and each one is a
 * different thing. They previously shared a single export, which meant the
 * security deposit report contained no deposits and each manager received
 * every manager's tenants.
 */

export interface DepositRow {
  account: Account;
  deposits: number;
  offsetting: boolean;
  outstanding: number;
}

/**
 * Security deposit reconciliation, to CSD every Monday.
 *
 * Deposits come from invoice lines, and an account is treated as offsetting
 * when the officer has noted it against the balance. In the sample that note
 * reads "Offset SD" in the old spreadsheet's Update column.
 */
export function depositReport(
  accounts: Account[],
  invoices: Invoice[] = data.invoices as Invoice[],
): DepositRow[] {
  return accounts
    .map((a) => {
      const deposits = invoicesForAccount(a, invoices)
        .filter((i) => i.revenueType === "Security Deposit")
        .reduce((s, i) => s + i.openBalance, 0);
      const offsetting = /offset\s*sd/i.test(a.legacyNote ?? "");
      return { account: a, deposits, offsetting, outstanding: overdueTotal(a) };
    })
    .filter((r) => r.deposits > 0 || r.offsetting)
    .sort((x, y) => y.deposits - x.deposits);
}

export interface RmReport {
  key: string;
  name: string;
  accounts: Account[];
  outstanding: number;
  overdue: number;
}

/**
 * Outstanding balance logs, one per relationship manager. A manager receives
 * only their own tenants, which is the same rule the database enforces.
 */
export function rmReports(
  accounts: Account[],
  managers: { key: string; name: string }[] = (
    data as unknown as { managers?: { key: string; name: string }[] }
  ).managers ?? [],
): RmReport[] {

  const rows = managers.map((m) => {
    const mine = accounts.filter(
      (a) => (a as Account & { rm?: string }).rm === m.key,
    );
    return {
      key: m.key,
      name: m.name,
      accounts: mine,
      outstanding: sumExact(mine, (x) => x.total),
      overdue: sumExact(mine, exactOverdue),
    };
  });

  // Tenants nobody owns are worth surfacing rather than losing.
  const unassigned = accounts.filter(
    (a) => !(a as Account & { rm?: string }).rm,
  );
  if (unassigned.length > 0) {
    rows.push({
      key: "unassigned",
      name: "No manager assigned",
      accounts: unassigned,
      outstanding: sumExact(unassigned, (x) => x.total),
      overdue: sumExact(unassigned, exactOverdue),
    });
  }
  return rows;
}

/* ------------------------------------------------------- late payment fees */

export type FeeBasis = "flat" | "percent";

export interface FeeRule {
  basis: FeeBasis;
  /** Dollar amount when flat, percentage points when percent. */
  value: number;
  /** Only charge accounts owing at least this much. */
  minimumBalance: number;
  /** Skip accounts that have already moved out. */
  skipTerminated: boolean;
  /**
   * How many days past its due date a charge must be before it attracts the
   * fee. Fourteen, from MES's own letter: rent falls due on the 1st and the
   * fee applies if payment has not arrived by the 15th.
   */
  minimumAgeDays: number;
  /** Count those days from the due date (agreed 24 October) or the billing
      date, as Settings say. */
  from?: "due" | "billing";
}

/**
 * Default reflects what the sample data actually shows: the same flat charge
 * repeating each month. MES has not confirmed the rule, so it is editable on
 * screen rather than hard coded. Proposal 4.8.
 */
/**
 * MES's own first reminder letter states the rule outright:
 *
 *   "if payment is not received by the 15th day of each calendar month, an
 *    administrative fee for late payment amounting to $100.00 (before
 *    prevailing GST) will be charged."
 *
 * Flat, not a percentage. It was an open item for months and two of our
 * sources disagreed; the letter settles it.
 */
export const DEFAULT_FEE_RULE: FeeRule = {
  basis: "flat",
  value: 100,
  minimumBalance: 0,
  skipTerminated: false,
  minimumAgeDays: 14,
};

/**
 * Charged when a tenant pays by cheque, from 1 August 2022, per the same
 * letter. Nothing raises it yet: the AR report does not say how anyone paid,
 * so this is recorded rather than applied.
 */
export const CHEQUE_ADMIN_FEE = 50;

export interface FeeLine {
  account: Account;
  /** What the fee is being charged on: due at least minimumAgeDays ago. */
  overdue: number;
  fee: number;
  /**
   * Late fee lines MES have billed, counted from the uploaded report.
   *
   * NetSuite's answer, not ours. A fee raised by this system does not appear
   * here until somebody at MES enters it, which is why this alone read as
   * "first time" for a tenant the system had charged three months running.
   */
  billedByMes: number;
  /** Fees this system has raised, in any month. */
  raisedByUs: number;
  /** The months those fees were for, oldest first, as YYYY-MM. */
  raisedIn: string[];
  /** Whether this system already raised one for the month being charged. */
  raisedThisPeriod: boolean;
  /**
   * True when the figure came from the aging buckets rather than from invoice
   * dates, because the upload carried no line detail. The buckets cannot
   * express "14 days", so the selection is approximate and the screen says so.
   */
  approximate: boolean;
  /** The billing dates the fee is charged on, oldest first. See feeBillsOf. */
  feeBills: FeeBill[];
}

/**
 * Who the late payment fee falls on.
 *
 * MES's letter states the rule as a date, not a bucket: the fee applies "if
 * payment is not received by the 15th day of each calendar month". Rent falls
 * due on the 1st, so that is fourteen days past the due date.
 *
 * This used to select on the aging buckets, taking everything outside
 * Current. That looks equivalent and is not. MES count anything up to and
 * including 15 days past due as Current, so on the 16th, when the fee is
 * raised, the month that has just gone unpaid is 15 days old and sits in
 * Current. The rule was therefore charging older debt and never charging the
 * month the letter is actually about, which is precisely backwards.
 *
 * So the invoice dates decide it. Where an upload carries no line detail, and
 * MES have sent one where every amount was blank, the buckets are used as a
 * fallback and the line is marked approximate rather than presented as fact.
 */
export function feesDue(
  accounts: Account[],
  rule: FeeRule,
  invoices: Invoice[] = data.invoices as Invoice[],
  /**
   * What this system has already raised, and for which month.
   *
   * Optional, and left out nothing changes: the listing reads the report
   * alone, which is what it did before and what made it offer the same tenant
   * the same fee on every day of the month.
   */
  raised: readonly { tenantId: string; period: string }[] = [],
  period: string | null = null,
): FeeLine[] {
  /*
   * Counted two ways because two different questions are being asked. How
   * many times we have ever charged them decides whether they are a repeat
   * defaulter; whether we charged them this month decides whether they may be
   * charged again today.
   */
  const everRaised = new Map<string, number>();
  const thisPeriod = new Set<string>();
  /*
   * And which months, not only how many.
   *
   * The screen read "1 raised by us", which is a number with no date attached
   * and is read as "last month" by everybody who sees it. It can be any month
   * at all, and getting that wrong changes what an officer does next: a fee
   * raised eleven months ago and one raised last month are different tenants.
   */
  const months = new Map<string, string[]>();
  for (const r of raised) {
    everRaised.set(r.tenantId, (everRaised.get(r.tenantId) ?? 0) + 1);
    if (period && r.period === period) thisPeriod.add(r.tenantId);
    months.set(r.tenantId, [...(months.get(r.tenantId) ?? []), r.period.slice(0, 7)].sort());
  }

  return accounts
    .filter((a) => !isInCredit(a))
    .filter((a) => (rule.skipTerminated ? a.status !== "Terminated" : true))
    .map((a) => {
      const lines = invoicesForAccount(a, invoices);
      const dated = lines.filter((i) => i.age !== null);
      if (dated.length === 0) {
        return { account: a, overdue: overdueTotal(a), approximate: true, feeBills: [] as FeeBill[] };
      }
      /*
       * Rounded to the cent before anything is decided on it.
       *
       * Charges and credits that cancel exactly do not cancel in binary: in
       * MES's September export DORM-1595 TESHA ENGINEERING owes 0.00 and their
       * overdue lines summed to 0.0000000000009, which is "more than nothing"
       * and put a $100 fee on screen, ready to raise, against a customer who
       * has paid in full. The 12pm run already skipped them; this screen did not.
       */
      const overdue = Math.round(
        dated
          .filter((i) => (feeAge(i, rule.from) ?? -1) >= rule.minimumAgeDays)
          .reduce((n, i) => n + i.openBalance, 0) * 100,
      ) / 100;
      return { account: a, overdue, approximate: false, feeBills: feeBillsOf(dated, rule.minimumAgeDays, rule.from) };
    })
    .filter((r) => r.overdue > rule.minimumBalance)
    .map((r) => ({
      account: r.account,
      overdue: r.overdue,
      approximate: r.approximate,
      feeBills: r.feeBills,
      fee:
        rule.basis === "flat"
          ? rule.value
          : Math.round(r.overdue * (rule.value / 100) * 100) / 100,
      billedByMes: r.account.lateFeeCount,
      raisedByUs: everRaised.get(r.account.id) ?? 0,
      raisedThisPeriod: thisPeriod.has(r.account.id),
      raisedIn: months.get(r.account.id) ?? [],
    }))
    .sort((a, b) => b.overdue - a.overdue);
}

/** Written for the officer reading the screen, not for the spec. */
export const REASON_LABEL: Record<QueueReason, string> = {
  "repeat-late-fees": "Charged late fees repeatedly",
  // The deadline has passed. True from one day late, which is why it is not
  // the same reason as the aging bands below.
  "past-due": "Past the payment deadline",
  "first-reminder-passed": "First reminder date passed",
  "final-notice-passed": "Final notice date passed",
  // Set whenever any money sits outside the Current bucket, which begins at
  // sixteen days past due. It read "more than 30 days", which put a tenant
  // twenty days late under a label saying thirty.
  "aging-30": "Overdue more than 15 days",
  "aging-90": "Owed for over 90 days",
  "promise-broken": "Promised to pay",
  "no-contact": "No email address",
};

/**
 * The reason as the officer should read it, given the account it is about.
 *
 * `repeat-late-fees` carries a count because "charged 7 times" and "charged 3
 * times" are different conversations, and a number baked into the string would
 * be wrong the moment the data moves. Everything else is fixed text.
 */
export function reasonLabel(reason: QueueReason, a: Account, fees?: number): string {
  if (reason === "repeat-late-fees") {
    return `Charged late fees ${fees ?? a.lateFeeCount} times`;
  }
  if (reason === "promise-broken" && a.legacyNote) {
    return `Promise: ${a.legacyNote}`;
  }
  return REASON_LABEL[reason];
}
