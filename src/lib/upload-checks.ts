import type { ParseResult, ParsedContacts } from "./parser.ts";
import type { HeldLine, ParsedAgingDetail } from "./aging-detail.ts";
import type { Dataset } from "./dataset.ts";

/**
 * What is wrong with an upload, before anybody acts on it.
 *
 * The parser already reports rows it could not read. These are the other kind
 * of fault: files that each parsed perfectly and are wrong *together*, or
 * wrong for the moment they were uploaded. Nothing in a single file can catch
 * those, and every one of them has already happened on this project:
 *
 *   - a contact list for JPD uploaded against a Blue Stars AR report, so 185
 *     of 190 tenants silently became unreachable
 *   - a contact list three months older than the balances it addresses
 *   - the AR report uploaded on its own, so the reminder run had nobody to
 *     send to and said nothing about why
 *
 * Each finding says what is wrong, what it means, and what to do. A warning
 * nobody can act on is noise, and noise is how the real ones get ignored.
 */

export type Severity = "error" | "warning" | "note";

export interface Finding {
  severity: Severity;
  /** Short enough to scan in a list. */
  title: string;
  /** What it means and what to do about it. */
  detail: string;
  /**
   * The file itself has to be fixed and uploaded again (18 December 2026).
   *
   * Said apart from severity on purpose. Severity is what the 12pm run reads,
   * and an "error" stops every letter and fee for every client until somebody
   * overrules it. A line held out for a missing date is not that: the rest of
   * the report is right and is used. But it is not a shrug either - money is
   * missing from the totals until the file is fixed - so Report Warnings and
   * the upload screen put it first, in red, and the menu counts it.
   */
  reupload?: boolean;
  /** The lines it is about, where there are some. At most LINES_KEPT. */
  lines?: HeldLine[];
  /** How many lines there were, when more than LINES_KEPT. */
  lineCount?: number;
}

/** Stored with the upload, so a damaged file cannot make the row enormous. */
export const LINES_KEPT = 200;

const sgd = (n: number) =>
  n.toLocaleString("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const pct = (n: number, of: number) => (of === 0 ? 0 : Math.round((n / of) * 100));

/** Days between two ISO dates, or null if either is unreadable. */
function daysBetween(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  const t1 = Date.parse(a);
  const t2 = Date.parse(b);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return null;
  return Math.round((t1 - t2) / 86_400_000);
}

export function checkUpload(
  results: ParseResult[],
  /** What every screen is using now, so a step backwards can be spotted. */
  active: Dataset | null,
): Finding[] {
  const out: Finding[] = [];

  const aging = results.find((r) => r.kind === "ar-aging-detail") as
    | ParsedAgingDetail
    | undefined;
  const summary = results.find((r) => r.kind === "ar-summary");
  const contacts = results.find((r) => r.kind === "contact-list") as
    | ParsedContacts
    | undefined;
  const unreadable = results.filter((r) => r.kind === "unreadable");

  /* ------------------------------------------------------- the AR report */

  if (unreadable.length > 0) {
    out.push({
      severity: "error",
      title: `${unreadable.length} file${unreadable.length === 1 ? "" : "s"} could not be read at all`,
      detail:
        "Nothing in them was used. The reasons are listed below, row by row.",
    });
  }

  /*
   * A contact list on its own is a normal thing to upload - the Send By Hand
   * screen asks for exactly that - and was reported as an error, "nothing to
   * show", above a list that could not be saved. It is saved by itself now,
   * and the report every screen is using stays as it is.
   */
  if (!aging && !summary && contacts && unreadable.length === 0) {
    out.push({
      severity: "note",
      title: "A contact list on its own",
      detail:
        "Its addresses can be saved by themselves. The AR report every screen " +
        "is using stays as it is, and addresses already stored are kept.",
    });
    return out;
  }

  if (!aging && !summary) {
    out.push({
      severity: "error",
      title: "No AR report in this upload",
      detail:
        "Every figure on every screen comes from the AR report, so without " +
        "one there is nothing to show. Add the Custom A/R Aging Detail export.",
    });
    return out;
  }

  if (aging && !aging.asOf) {
    out.push({
      severity: "error",
      title: "The AR report carries no date",
      detail:
        'Aging is worked out from the "As of" row above the column headers. ' +
        "Without it nothing can be aged, and the figures must not be used.",
    });
  }

  /*
   * Lines with no date, first because it is the one that asks for the file
   * again. See HeldLine. Not an error: the rest of the report is right and the
   * run may act on it. It is a re-upload, which every screen that lists
   * findings puts ahead of the rest.
   */
  const held = aging?.held ?? [];
  if (held.length > 0) {
    const clients = Array.from(new Set(held.map((h) => `${h.customerCode} ${h.companyName}`)));
    const owed = held.reduce((n, h) => n + h.amount, 0);
    const noBilling = held.filter((h) => h.missing.includes("Date")).length;
    const noDue = held.filter((h) => h.missing.includes("Due Date")).length;
    const lines = (n: number) => `${n} line${n === 1 ? "" : "s"}`;
    const which = [
      noBilling > 0 ? `the billing date (Date column) on ${lines(noBilling)}` : null,
      noDue > 0 ? `the Due Date on ${lines(noDue)}` : null,
    ]
      .filter(Boolean)
      .join(", and ");
    out.push({
      severity: "warning",
      reupload: true,
      title:
        `${held.length} charge line${held.length === 1 ? " has" : "s have"} no date. ` +
        "Upload the AR report again",
      detail:
        `Left out of every total, so SGD ${sgd(owed)} owed by ` +
        (clients.length <= 3 ? clients.join(", ") : `${clients.length} clients`) +
        ` is not counted, chased or charged a late fee. Missing: ${which}. ` +
        "Every other line is used as usual. Put the date back in NetSuite, " +
        "export the report again and upload it.",
      lines: held.slice(0, LINES_KEPT),
      ...(held.length > LINES_KEPT ? { lineCount: held.length } : {}),
    });
  }

  if (aging) {
    const total = aging.accounts.reduce((n, a) => n + a.total, 0);
    /*
     * Each of MES's subtotals rounded to the cent before adding, as ours are.
     *
     * MES total the raw amounts, and their September export carries 283 lines
     * with three or four decimals - 6.752, 15.1926. Our customer totals are
     * rounded to the cent; theirs were added raw, so 258 customers each a
     * fraction of a cent apart summed to an 8 cent "mismatch" and the file was
     * marked do-not-use. Customer by customer the two agreed exactly. Rounding
     * both the same way keeps the check strict - a mis-read row still moves a
     * customer's total by its whole amount - and stops it failing on
     * arithmetic.
     */
    const theirs = aging.subtotals.reduce((n, s) => n + Math.round(s.total * 100) / 100, 0);
    /* MES's subtotals still count the lines held out for a missing date. They
       are named in the finding above, so they are added back here: this check
       is for money mis-read, and those lines were read correctly. */
    const heldOut = held.reduce((n, h) => n + Math.round(h.amount * 100) / 100, 0);
    if (aging.subtotals.length > 0 && Math.abs(total + heldOut - theirs) > 0.02) {
      out.push({
        severity: "error",
        title: "Our total does not match MES's own subtotals",
        detail:
          `We read ${total.toFixed(2)} but the file's own "Total - DORM-x" ` +
          `lines add to ${theirs.toFixed(2)}. Something was mis-read, or the ` +
          "export is inconsistent. Do not act on these figures.",
      });
    }

    /*
     * Nobody in the file is only a fault when the file was supposed to have
     * somebody in it.
     *
     * This was a flat error, which made the month MES finally collect
     * everything unstorable and told them to check they had exported the right
     * report. The reader has already made that judgement and made it on better
     * evidence: it knows whether the header row and the report date are there,
     * which is what separates a genuine export with nothing outstanding from a
     * file that was never this report. Deciding it a second time here, by a
     * cruder rule, could only disagree with it.
     *
     * So it defers. The reader's error stands and is reported elsewhere; what
     * is added is a warning, because replacing a month of figures with an
     * empty one is worth stopping to look at even when it is correct.
     */
    const heldRows = new Set(held.map((h) => `${h.sheet}|${h.row}`));
    const readerRefusedIt = aging.problems.some(
      (p) => p.severity === "error" && !(p.row !== null && heldRows.has(`${p.sheet}|${p.row}`)),
    );

    /* Every line held for a date is not "nobody owes anything": the
       re-upload above already says what is wrong. */
    if (aging.accounts.length === 0 && held.length === 0) {
      /*
       * Still said, either way. Deferring quietly would leave worst() with
       * nothing to report on a file the reader had already rejected, and a
       * check that goes silent on the bad case is worse than one that is
       * wrong on the good case.
       */
      out.push(
        readerRefusedIt
          ? {
              severity: "error",
              title: "No client accounts were found",
              detail:
                "The file was read but produced no customers, and it does " +
                "not look like the aging detail export. Check it is not a " +
                "summary or a different report.",
            }
          : {
              severity: "warning",
              title: "Nobody owes anything in this report",
              detail:
                "The file was read and holds no outstanding charges. If that " +
                "is right, every client has paid. Applying it will take every " +
                "figure on every screen to zero, so check the export ran over " +
                "the period you meant before you do.",
            },
      );
    }

    /*
     * Uploading an older report than the one in use is almost always an
     * accident, and now that the last upload is the one shown, it takes
     * effect rather than being quietly ignored.
     *
     * Which is the right way round — an upload that changes nothing is the
     * worse surprise — but it makes this warning matter more than it did.
     * It used to describe a thing that would not happen; it now describes
     * what is about to.
     */
    if (active && active.source === "uploaded" && aging.asOf) {
      const gap = daysBetween(aging.asOf, active.asOf);
      if (gap !== null && gap < 0) {
        out.push({
          severity: "warning",
          title: "This report is older than the one currently loaded",
          detail:
            `It is dated ${aging.asOf}; the system is using ${active.asOf}. ` +
            `Applying it will move every figure back ${Math.abs(gap)} days, ` +
            "because the last report uploaded is the one the system works " +
            "from. Check you picked the right export.",
        });
      }
    }
  }

  /* ----------------------------------------------------- the contact list */

  const accounts = aging?.accounts ?? [];

  if (!contacts) {
    out.push({
      severity: "warning",
      title: "No contact list in this upload",
      detail:
        "Addresses already in the system are kept, so this is only a problem " +
        "if none were loaded before. Without them no reminder can be emailed.",
    });
  } else {
    const codes = new Set(contacts.contacts.map((c) => c.customerCode.toUpperCase()));
    const matched = accounts.filter((a) => codes.has(a.customerCode.toUpperCase()));
    const reach = pct(matched.length, accounts.length);

    out.push({
      severity: "note",
      title: `${contacts.contacts.length} companies on the contact list`,
      detail:
        `${contacts.contacts.reduce((n, c) => n + c.emails.length, 0)} addresses ` +
        `in total, across ${contacts.sheets.length} sheets.`,
    });

    // The one that matters. Two files that each parsed perfectly can still be
    // about different dormitories, and nothing inside either one says so.
    if (accounts.length > 0 && reach < 50) {
      out.push({
        severity: "warning",
        title: `Only ${matched.length} of ${accounts.length} clients can be emailed`,
        detail:
          `The contact list matches ${reach}% of the accounts in this AR ` +
          "report. The two files are probably about different dormitories. " +
          `The other ${accounts.length - matched.length} can only be phoned.`,
      });
    } else if (accounts.length > 0 && reach < 100) {
      out.push({
        severity: "note",
        title: `${matched.length} of ${accounts.length} clients can be emailed`,
        detail: `${accounts.length - matched.length} have no address and stay on the call list.`,
      });
    }

    // An address list older than the balances it addresses will be missing
    // whoever moved in since.
    const gap = daysBetween(aging?.asOf ?? null, contacts.asOf);
    if (gap !== null && gap > 45) {
      out.push({
        severity: "warning",
        title: `The contact list is ${gap} days older than the AR report`,
        detail:
          `It is dated ${contacts.asOf}, the AR report ${aging?.asOf}. Any ` +
          "client who moved in since will have no address on it.",
      });
    }

    if (contacts.contacts.length === 0) {
      out.push({
        severity: "error",
        title: "The contact list has no email addresses in it",
        detail:
          "Only the combined sheet carries addresses; the per-dormitory sheets " +
          "are names and status. Check the right workbook was uploaded.",
      });
    }
  }

  return out;
}

/** Whether the file has to be fixed and uploaded again. See Finding.reupload. */
export function needsReupload(findings: readonly { reupload?: boolean }[]): boolean {
  return findings.some((f) => f.reupload === true);
}

/** The worst severity present, for a badge at the top of the panel. */
export function worst(findings: Finding[]): Severity | null {
  if (findings.some((f) => f.severity === "error")) return "error";
  if (findings.some((f) => f.severity === "warning")) return "warning";
  return findings.length > 0 ? "note" : null;
}
